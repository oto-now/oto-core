// L'application OAuth par laquelle se connecte un compte d'un connecteur partagé (`application-oauth-d-une-organisation.md`
// § Conception) : celle de l'hôte, ou celle que l'organisation a créée chez le tiers. L'ouverture choisit pour une connexion
// neuve (`chosenApplication`) ; un compte garde celle qui l'a connecté (`accountApplication`), quoi que dise l'ouverture
// depuis : un jeton ne se renouvelle et ne se révoque qu'avec son client. Lue à chaque usage, jamais gardée en mémoire.
// Sans application prête, aucune n'est rendue : jamais celle de l'hôte à la place. Sans ce module, chaque geste choisirait
// la sienne. Le secret ne sort que vers l'adresse pour laquelle un administrateur l'a saisi (`bound_to`).
import { applicationFamily, familyOfProvider, type ConnectorScope, type OrgApplicationFamily } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, isPlatformError } from "../errors"
import type { Identity } from "../identity"
import { applicationGap, gapOf, ORG_APPLICATION_REMEDY, type ApplicationGap, type ApplicationState } from "../private-connectors/application"
import type { Tx } from "../sql"
import type { ConsentApplication } from "./auth"
import type { OAuthApplication } from "./definition"
import { openingIn } from "./openings"
import { boundState, type BoundApplication } from "./org-application-binding"
import { decryptApplicationSecret } from "./vault"

type ApplicationRow = { id: string; provider: string; client_id: string; client_secret_ciphertext: string; revocation_group: string; provider_org_id: string | null } & BoundApplication

/** L'application d'une organisation telle que la rend `open_revocation`, pour une révocation sans personne. */
export type ApplicationSecret = { application_id: string; provider: string; client_id: string; client_secret_ciphertext: string } & BoundApplication

/** L'application d'une connexion : celle de l'hôte (`id` et `domains` nuls), ou celle de l'organisation et les domaines attendus (`claim` nul : le tiers n'en dit aucun, son organisation est retenue à la place, `provider-organization.ts`). */
export type ChosenApplication = { application: ConsentApplication; id: string | null; domains: { claim: string | null; allowed: readonly string[] } | null }

type Unready = Exclude<ApplicationState, "ready">

/** Le compte n'est pas de l'organisation du tiers que tient l'application, ou rien ne le dit : il est à reconnecter. */
export type OtherOrganization = "other_organization"

/**
 * Le verrou de l'application d'une organisation chez un tiers, pris pour la transaction : exclusif pour qui la pose ou la
 * retire, partagé pour qui range un compte. Le compte des comptes qui y tiennent ne change donc pas sous un remplacement.
 */
export async function lockApplication(sql: Tx, orgId: string, provider: string, mode: "shared" | "exclusive"): Promise<void> {
  const key = `platform.org_oauth_applications:${orgId}:${provider}`
  if (mode === "shared") await sql`select pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`
  else await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`
}

const opened = (row: ApplicationRow, family: OrgApplicationFamily): ConsentApplication => ({
  clientId: row.client_id,
  clientSecret: decryptApplicationSecret(row.id, row.client_secret_ciphertext),
  provider: family.label,
  revocationGroup: row.revocation_group,
  remedy: ORG_APPLICATION_REMEDY,
  ...(row.address === null ? {} : { address: row.address, organization: row.provider_org_id }),
})

/**
 * L'application par laquelle l'organisation se connecte à ce connecteur aujourd'hui, dans une transaction du rôle du
 * serveur : celle que dit son ouverture ; sans ouverture, celle de l'hôte (`null` : il n'en a pas fourni). Celle de
 * l'organisation, absente ou saisie pour d'autres adresses : son état, que l'appelant refuse.
 */
export async function chosenApplication(sql: Tx, orgId: string, connector: string, host: OAuthApplication | null): Promise<ChosenApplication | Unready | null> {
  const family = applicationFamily(connector)
  const opening = family && (await openingIn(sql, orgId, connector))
  if (!family || opening?.application !== "org") return host && { application: host, id: null, domains: null }
  const [row] = await sql<ApplicationRow[]>`
    select id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to, address, provider_org_id
      from platform.org_oauth_applications where org_id = ${orgId} and provider = ${family.provider}`
  const state = boundState(row, family)
  if (state !== "ready") return state
  return { application: opened(row, family), id: row.id, domains: { claim: family.domainClaim, allowed: opening.domains } }
}

/**
 * L'application qui a connecté ce compte, dans une transaction du rôle du serveur (celle du verrou des échanges, pour un
 * renouvellement) : celle de l'organisation qu'il retient, sinon celle de l'hôte. Partie ou à ressaisir : son état. Chez un
 * tiers où une adresse se saisit avec elle, le compte doit être de l'organisation du tiers qu'elle tient aujourd'hui, quoi que dise
 * son propre état : `other_organization` sinon.
 */
export async function accountApplication(sql: Tx, accountId: string, host: OAuthApplication | null): Promise<ConsentApplication | Unready | OtherOrganization> {
  const [row] = await sql<{ application_id: string | null; provider_org_id: string | null }[]>`select application_id, provider_org_id from platform.accounts where id = ${accountId}`
  if (!row) return "missing"
  if (row.application_id === null) return host ?? "missing"
  const held = await heldApplication(sql, row.application_id)
  if (typeof held === "string" || held.address === undefined) return held
  return row.provider_org_id !== null && row.provider_org_id === held.organization ? held : "other_organization"
}

/** Cette application d'une organisation, pour un envoi au tiers ; son état si l'hôte ne déclare plus son tiers, ou aux mêmes adresses. */
export async function heldApplication(sql: Tx, id: string): Promise<ConsentApplication | Unready> {
  const [row] = await sql<ApplicationRow[]>`
    select id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to, address, provider_org_id from platform.org_oauth_applications where id = ${id}`
  const family = row ? familyOfProvider(row.provider) : null
  if (!row || !family) return "missing"
  return boundState(row, family) === "ready" ? opened(row, family) : "stale"
}

/** `heldApplication` pour une révocation, que peut permettre un tiers qui n'exige pas le client : illisible ou périmée, `null`. */
export const heldForRevocation = (sql: Tx, id: string): Promise<ConsentApplication | null> => readable(() => heldApplication(sql, id))

/** `heldForRevocation`, l'application déjà lue par la file des révocations. */
export const applicationForRevocation = ({ application_id: id, ...row }: ApplicationSecret): Promise<ConsentApplication | null> =>
  readable(async () => {
    const family = familyOfProvider(row.provider)
    if (!family || boundState(row, family) !== "ready") return "stale"
    // Le groupe ne sert qu'à une empreinte, déjà connue ici.
    return opened({ ...row, id, revocation_group: "", provider_org_id: null }, family)
  })

async function readable(read: () => Promise<ConsentApplication | Unready>): Promise<ConsentApplication | null> {
  try {
    const found = await read()
    return typeof found === "string" ? null : found
  } catch (error) {
    // La clé du coffre a changé, dit au log par le coffre.
    if (isPlatformError(error)) return null
    throw error
  }
}

/** L'état de l'application de l'organisation chez le tiers de ce connecteur, sans client ni secret ; sous le rôle du serveur, seul à lire l'adresse saisie. */
export async function orgApplicationState(db: PlatformDb, identity: Identity, connector: string): Promise<ApplicationState> {
  const family = applicationFamily(connector)
  if (!family) return "missing"
  const [row] = await inTransaction(db, "orgApplicationState", (sql) => sql<BoundApplication[]>`
    select bound_to, address from platform.org_oauth_applications where org_id = ${identity.org.id} and provider = ${family.provider}`, "server")
  return boundState(row, family)
}

/**
 * L'application OAuth qui manque à l'organisation pour que quelqu'un se connecte à ce connecteur : celle d'un connecteur
 * privé, ou la sienne chez le tiers d'un connecteur partagé qu'elle connecte ainsi ; `null` : rien. `address` : l'adresse de
 * l'organisation, où un administrateur la saisit.
 */
export async function missingApplication(where: { db: PlatformDb; identity: Identity }, scope: ConnectorScope, served: { connector: string; label: string }, address: () => string): Promise<ApplicationGap | null> {
  const { db, identity } = where
  const { connector, label } = served
  const origin = scope.secretOrigin(connector)
  if (origin !== null) return applicationGap(db, identity, { key: connector, origin, label }, address)
  if (!scope.byOrgApplication?.(connector)) return null
  const state = await orgApplicationState(db, identity, connector)
  return state === "ready" ? null : gapOf(where, label, state, address)
}
