// L'application OAuth d'une organisation chez un tiers, tenue par un de ses administrateurs
// (`application-oauth-d-une-organisation.md` § Conception) : il la lit, la saisit, la remplace et la retire. Elle ne se
// change ni ne se retire tant qu'un compte ou une autorisation à révoquer en dépend : leurs jetons ne se renouvellent et ne
// se révoquent qu'avec elle. Sans ce module, le client d'une organisation se remplacerait sous des comptes vivants. Le
// secret n'est jamais rendu.
import { randomUUID } from "node:crypto"
import type { OrgOauthApplication } from "../../schemas/connector-opening"
import { orgOauthApplicationRefSchema, orgOauthApplicationSchema } from "../../schemas/connector-opening"
import { isOrgAdmin } from "../access"
import { consentReturnOrigin, declaredOpenings, familyOfProvider, type OrgApplicationFamily } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { askAdministrators } from "./adoption"
import { connectorConsentRedirectUri } from "./consent-return"
import { lockApplication } from "./org-application"
import { boundFor, boundState, secretHostsIn, accessHostsIn, type BoundApplication } from "./org-application-binding"
import { settingValueProblem } from "./settings"
import { openingsIn, type Openings } from "./openings"
import { mayOpenProvider } from "./provider-notice"
import { encryptApplicationSecret } from "./vault"

type ApplicationRow = { id: string; provider: string; client_id: string; updated_at: string; provider_org_id: string | null } & BoundApplication

/** L'adresse de connexion ou la région telle que l'écran la montre ; `null` : les adresses du tiers sont fixes. */
function loginShown({ login }: OrgApplicationFamily, row: ApplicationRow | undefined): OrgOauthApplication["login"] {
  if (!login) return null
  const admitted = login.type === "choice" ? { host: null, choices: [...login.choices] } : { host: login.host, choices: null }
  return { label: login.label, ...admitted, address: row?.address ?? null, organization: row?.provider_org_id ?? null }
}

/** Les connecteurs du tiers que l'organisation connecte par sa propre application. */
const openedByOwn = (family: OrgApplicationFamily, openings: Openings) => family.connectors.filter((connector) => openings.get(connector)?.application === "org")

const applicationsOf = (sql: Tx, orgId: string) => sql<ApplicationRow[]>`
  select id, provider, client_id, bound_to, address, provider_org_id, to_json(updated_at) #>> '{}' as updated_at from platform.org_oauth_applications where org_id = ${orgId}`

/**
 * L'application OAuth de l'organisation chez chaque tiers où elle en a une, ou où un connecteur lui est ouvert par la sienne :
 * à un administrateur ; une liste vide pour tout autre membre. `origin` : l'adresse d'où l'écran est lu, dont dépend
 * l'adresse de retour sans retour commun.
 */
export async function orgOauthApplications(db: PlatformDb, identity: Identity, options: { origin: string | null }): Promise<OrgOauthApplication[]> {
  if (!isOrgAdmin(identity) || declaredOpenings().families.size === 0) return []
  // Le client se lit sous le rôle du serveur, une fois l'administrateur reconnu.
  const { rows, openings } = await inTransaction(db, "orgOauthApplications", async (sql) => ({ rows: await applicationsOf(sql, identity.org.id), openings: await openingsIn(sql, identity.org.id) }), "server")
  const { origin } = options
  return [...new Set(declaredOpenings().families.values())].flatMap((family) => {
    const row = rows.find((candidate) => candidate.provider === family.provider)
    const connectors = openedByOwn(family, openings)
    if (!row && connectors.length === 0) return []
    const bound = boundFor(family, row?.address ?? null) ?? ""
    return [
      {
        provider: family.provider,
        label: family.label,
        connectors,
        state: boundState(row, family),
        clientId: row?.client_id ?? null,
        updatedAt: row?.updated_at ?? null,
        sentTo: secretHostsIn(bound),
        accessTo: accessHostsIn(bound),
        boundTo: family.boundTo,
        login: loginShown(family, row),
        redirectUri: origin === null && consentReturnOrigin() === null ? null : connectorConsentRedirectUri(origin ?? ""),
      },
    ]
  })
}

/** La famille de ce tiers ; sinon le refus nommé. */
function requireFamily(provider: string): OrgApplicationFamily {
  const family = familyOfProvider(provider)
  if (!family) throw new PlatformError("not_found", `This application has no connectors of ${provider} that an organisation connects through its own OAuth application.`)
  return family
}

/**
 * Le groupe de révocation de ce client chez le tiers ; refusé s'il n'a pas sa forme, ou s'il est celui d'une application de
 * l'hôte : une révocation de l'un couperait alors les comptes de l'autre.
 */
function revocationGroupOf(family: OrgApplicationFamily, clientId: string, address: string | null): string {
  const group = family.revocationGroup(clientId, address)
  if (!group) throw new PlatformError("invalid_arguments", `client_id is not a client id of ${family.label}: copy it from the application the organisation created there.`, { reason: "client_id" })
  if (family.hostGroups.has(group)) {
    throw new PlatformError("invalid_arguments", `client_id belongs to the ${family.label} project of this application, not to one of the organisation: create the OAuth application in a project of the organisation.`, { reason: "host_application" })
  }
  return group
}

/**
 * Les adresses où partira ce secret, l'adresse saisie contrôlée : exigée chez un tiers où chaque organisation a son hôte,
 * refusée chez un autre. Le refus dit la règle, jamais la valeur reçue.
 */
function bindingOf(family: OrgApplicationFamily, address: string | null): string {
  const { label, login } = family
  const refuse = (said: string) => new PlatformError("invalid_arguments", `address: ${said}`, { reason: "address" })
  if (login === null && address !== null) throw refuse(`${label} has fixed addresses, none is entered.`)
  if (login !== null && address === null) throw refuse(`the ${login.label} is needed with the client id and secret: one address for the whole organisation.`)
  const problem = login && address !== null ? settingValueProblem(login, address) : null
  if (login && problem) throw refuse(`the ${login.label} ${problem}.`)
  const boundTo = boundFor(family, address)
  if (boundTo === null) throw refuse("not admitted.")
  return boundTo
}

/**
 * Qui saisit ou retire l'application : un administrateur de l'organisation, hors de l'équipe plateforme sauf dans une
 * organisation à elle, la règle de `mayOpenProvider`, que les policies exigent aussi. Son secret est celui du client.
 */
async function requireOrganisationAdministrator(db: PlatformDb, identity: Identity): Promise<void> {
  if (await inTransaction(db, "requireOrganisationAdministrator", (sql) => mayOpenProvider(sql, identity))) return
  const { who, admins } = await askAdministrators(db, identity)
  throw new PlatformError("forbidden", `Only an administrator of ${identity.org.name}, outside the platform team, registers or removes its OAuth application. Nothing was changed. Ask ${who}.`, { reason: "organisation_administrator_required", administrators: admins })
}

/** Le refus de changer de client ou d'adresse, ou de retirer une application dont dépendent des comptes : leur nombre, sans les nommer. */
const stillHeld = (label: string, count: number, gesture: string) =>
  new PlatformError(
    "conflict",
    `${count} ${count === 1 ? "account or authorization still depends" : "accounts or authorizations still depend"} on the ${label} application of the organisation: they renew and are withdrawn only through it. Disconnect them first, then ${gesture}.`,
    { reason: "application_in_use", count },
  )

const holdersOf = async (sql: Tx, id: string): Promise<number> => (await sql<{ holders: number }[]>`select platform.application_holders(${id}) as holders`)[0].holders

/**
 * Pose l'application OAuth de l'organisation chez un tiers, ou en remplace le secret (`{ provider, client_id, client_secret,
 * bound_to }`, et `address` chez un tiers où chaque organisation a son hôte), pour un administrateur. Le secret se ressaisit à
 * chaque fois, l'adresse avec lui. Un autre client ou une autre adresse ne remplace celui en place que si plus rien n'en
 * dépend ; une autre adresse efface l'organisation du tiers retenue. Refus, rien
 * n'est écrit : non administrateur (`forbidden`), saisie, client qui n'est pas du tiers ou du projet de l'hôte
 * (`invalid_arguments`), tiers non déclaré (`not_found`), aucun connecteur ouvert par la sienne (`not_enabled`), adresses
 * changées depuis l'écran (`conflict`, `definition_changed`), client dont dépendent des comptes (`conflict`,
 * `application_in_use`, `count`).
 */
export async function setOrgOauthApplication(db: PlatformDb, identity: Identity, input: unknown): Promise<void> {
  await requireOrganisationAdministrator(db, identity)
  const parsed = orgOauthApplicationSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { provider, client_id: clientId, client_secret: secret, bound_to: shown, address: given } = parsed.data
  const family = requireFamily(provider)
  const { label } = family
  const orgId = identity.org.id
  const address = given ?? null
  if (shown !== family.boundTo) {
    throw new PlatformError("conflict", `The addresses of ${label} changed meanwhile: nothing was saved. Reload the page, check where the secret goes, then enter it again.`, { reason: "definition_changed" })
  }
  const boundTo = bindingOf(family, address)
  const group = revocationGroupOf(family, clientId, address)
  await inTransaction(db, "setOrgOauthApplication", async (sql) => {
    await lockApplication(sql, orgId, provider, "exclusive")
    const row = (await applicationsOf(sql, orgId)).find((candidate) => candidate.provider === provider)
    if (!row) {
      if (openedByOwn(family, await openingsIn(sql, orgId)).length === 0) {
        throw new PlatformError("not_enabled", `No connector of ${label} is open to ${identity.org.name} through its own OAuth application: ask whoever runs this application to open one first.`)
      }
      const id = randomUUID()
      await sql`
        insert into platform.org_oauth_applications (id, org_id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to, address)
        values (${id}, ${orgId}, ${provider}, ${clientId}, ${encryptApplicationSecret(id, secret)}, ${group}, ${boundTo}, ${address})`
      return
    }
    if (row.client_id !== clientId || row.address !== address) {
      const holders = await holdersOf(sql, row.id)
      if (holders > 0) throw stillHeld(label, holders, row.client_id !== clientId ? "register the other client" : "change its address")
    }
    const written = await sql`
      update platform.org_oauth_applications
         set client_id = ${clientId}, client_secret_ciphertext = ${encryptApplicationSecret(row.id, secret)}, revocation_group = ${group}, bound_to = ${boundTo},
             provider_org_id = case when address is not distinct from ${address}::text then provider_org_id end, address = ${address}
       where id = ${row.id} returning id`
    if (written.length === 0) {
      console.error(`[platform] setOrgOauthApplication: no row written for application ${row.id}`)
      throw new PlatformError("conflict", `The ${label} application of the organisation changed meanwhile. Reload it and retry.`)
    }
  }, "server")
}

/**
 * Oublie l'organisation du tiers que tient l'application (`{ provider }`), pour un administrateur, sans ressaisir le secret : le
 * premier compte connecté ensuite en retient une. Les comptes déjà rangés passent à reconnecter, dans la même transaction
 * (`platform.forget_provider_organization`) : aucun ne sert pour une organisation que plus rien ne vérifie. Sans application, ou
 * sans organisation retenue, `not_found`.
 */
export async function forgetProviderOrganization(db: PlatformDb, identity: Identity, input: unknown): Promise<void> {
  await requireOrganisationAdministrator(db, identity)
  const parsed = orgOauthApplicationRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { label } = requireFamily(parsed.data.provider)
  const orgId = identity.org.id
  await inTransaction(db, "forgetProviderOrganization", async (sql) => {
    await lockApplication(sql, orgId, parsed.data.provider, "exclusive")
    const row = (await applicationsOf(sql, orgId)).find((candidate) => candidate.provider === parsed.data.provider)
    if (!row?.provider_org_id) throw new PlatformError("not_found", `${identity.org.name} keeps no ${label} organization to forget.`)
    await sql`select platform.forget_provider_organization(${row.id}, ${`an administrator asked that its ${label} organization be read again`})`
  }, "server")
}

/**
 * Retire l'application OAuth de l'organisation chez un tiers (`{ provider }`), pour un administrateur : refusé tant qu'un
 * compte ou une autorisation à révoquer en dépend (`conflict`, `application_in_use`). Sans application, `not_found`.
 */
export async function removeOrgOauthApplication(db: PlatformDb, identity: Identity, input: unknown): Promise<void> {
  await requireOrganisationAdministrator(db, identity)
  const parsed = orgOauthApplicationRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { provider } = parsed.data
  // Le tiers que l'hôte ne déclare plus se retire encore : son secret resterait sinon en base.
  const label = familyOfProvider(provider)?.label ?? provider
  const orgId = identity.org.id
  await inTransaction(db, "removeOrgOauthApplication", async (sql) => {
    await lockApplication(sql, orgId, provider, "exclusive")
    const row = (await applicationsOf(sql, orgId)).find((candidate) => candidate.provider === provider)
    if (!row) throw new PlatformError("not_found", `${identity.org.name} has no OAuth application of ${label} to remove.`)
    const holders = await holdersOf(sql, row.id)
    if (holders > 0) throw stillHeld(label, holders, "remove it")
    await sql`delete from platform.org_oauth_applications where id = ${row.id}`
  }, "server")
}
