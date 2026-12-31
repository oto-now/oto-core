// L'application OAuth d'un connecteur privé `oauth2_user` (`connecteurs-prives.md` § Consentement d'une personne) : un
// administrateur de l'organisation l'a créée chez le tiers et la saisit à l'écran Connecteurs ; chacun y connecte ensuite
// son compte. Une ligne par connecteur (`private_connector_applications`), son secret chiffré par le coffre et lié au
// connecteur, et la liaison pour laquelle elle a été saisie (`binding.ts`) : servie sous une autre, elle est périmée et
// ne part plus, jusqu'à sa nouvelle saisie. Lue à chaque usage, jamais gardée en mémoire : une application remplacée ou
// retirée cesse de servir tout de suite, sur tous les processus. Sans ce module, un connecteur privé ne pourrait être
// qu'à clé. L'hôte peut fournir celle d'un connecteur précis (`privateOauthApplications`) : elle passe alors avant celle
// de la base, et rien ne se saisit. Le secret n'est jamais rendu, ni par un service, ni par un refus, ni par un journal, ni par un log ; le
// client (`client_id`) n'est lu ici que pour l'envoi au tiers (sa vue d'administrateur : `application-view.ts`).
import { connectorApplicationRefSchema, connectorApplicationSchema } from "../../schemas/connectors"
import { isOrgAdmin } from "../access"
import { hostPrivateApplication } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { changedMeanwhile, inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { askAdministrators } from "../connectors/adoption"
import type { ConsentApplication } from "../connectors/auth"
import { decryptApplicationSecret, encryptApplicationSecret } from "../connectors/vault"
import { isConsentBinding } from "./binding"
import { servedPrivateConnectors, type ServedPrivateConnector } from "./served"

/** L'état d'une application : jamais posée, posée pour une autre liaison que celle servie, ou prête. */
export type ApplicationState = "missing" | "stale" | "ready"

/** Un connecteur privé et la liaison de sa version servie : ce qu'il faut pour juger de son application. */
export type BoundConnector = { key: string; origin: string }

/** L'état d'une application saisie pour `secretOrigin`, face aux adresses servies. */
export const stateOf = (secretOrigin: string | undefined, served: string): ApplicationState => (secretOrigin === undefined ? "missing" : secretOrigin === served ? "ready" : "stale")

/**
 * Pourquoi nul ne peut se connecter à un connecteur privé `oauth2_user`, tel qu'un refus, `connector.connect` et la page de
 * connexion le disent : l'état de son application, la raison codée et sa phrase, l'écran où un administrateur la saisit,
 * et les administrateurs à qui demander, par leur nom.
 */
export type ApplicationGap = {
  state: Exclude<ApplicationState, "ready">
  reason: "application_missing" | "application_stale"
  said: string
  url: string
  administrators: { name: string }[]
}

/** L'écran où un administrateur saisit l'application OAuth d'un connecteur privé, sous l'adresse de l'organisation. */
const CONNECTORS_SCREEN = "/admin/connectors"

/** Ce qui manque à l'application de ce connecteur privé pour que quelqu'un s'y connecte ; `null` : rien. `address` : celle de l'organisation. */
export async function applicationGap(db: PlatformDb, identity: Identity, served: BoundConnector & { label: string }, address: () => string): Promise<ApplicationGap | null> {
  const state = (await connectorApplicationStates(db, identity, [served])).get(served.key) ?? "missing"
  return state === "ready" ? null : gapOf({ db, identity }, served.label, state, address)
}

/** Ce qu'un refus et la page de connexion disent d'une application absente ou à ressaisir, privée ou de l'organisation. */
export async function gapOf({ db, identity }: { db: PlatformDb; identity: Identity }, label: string, state: ApplicationGap["state"], address: () => string): Promise<ApplicationGap> {
  const { admins } = await askAdministrators(db, identity)
  return { state, reason: `application_${state}`, said: applicationSaid(label, state), url: new URL(CONNECTORS_SCREEN, address()).toString(), administrators: admins }
}

/** Ce que dit une application qui ne peut pas servir, en une phrase. */
function applicationSaid(label: string, state: Exclude<ApplicationState, "ready">): string {
  return state === "missing"
    ? `${label} has no OAuth application yet.`
    : `The addresses of ${label} changed since its OAuth application was registered: it must be registered again.`
}

/**
 * L'état de l'application de chacun de ces connecteurs privés, par clé, pour tout membre : lu sur la liaison seule, sous
 * sa session, sans le client ni le chiffré ; prête quand l'hôte la fournit.
 */
export async function connectorApplicationStates(db: PlatformDb, identity: Identity, served: readonly BoundConnector[]): Promise<Map<string, ApplicationState>> {
  if (served.length === 0) return new Map()
  const rows = await inTransaction(db, "connectorApplicationStates", (sql) => sql<{ name: string; secret_origin: string }[]>`
    select c.name, a.secret_origin
      from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id
     where c.org_id = ${identity.org.id} and c.name = any(${served.map((item) => item.key)}::text[])`)
  const bound = new Map(rows.map((row) => [row.name, row.secret_origin]))
  return new Map(served.map((item) => [item.key, hostPrivateApplication(item) ? "ready" : stateOf(bound.get(item.key), item.origin)]))
}

/** Ce qu'il faut faire quand le tiers refuse une application que l'organisation a saisie. */
export const ORG_APPLICATION_REMEDY = "ask an administrator of the organisation to check its client id and secret in the Connectors screen"

/** Un connecteur servi et son application en base, dont les trois colonnes sont nulles ensemble sans elle. */
type ApplicationIn = { id: string } & ({ client_id: string; client_secret_ciphertext: string; secret_origin: string } | { client_id: null; client_secret_ciphertext: null; secret_origin: null })

/**
 * L'application du connecteur privé : celle de l'hôte sous sa liaison, tant que le connecteur est servi ; sinon celle de l'organisation, déchiffrée pour un envoi au tiers, seulement si elle est posée pour la liaison
 * servie ; sinon son état, que l'appelant dit par son refus. `sql` : une transaction du rôle du serveur, seul à lire le
 * client et le chiffré ; sous le verrou des échanges d'un compte, celle du verrou.
 */
export async function applicationIn(sql: Tx, orgId: string, served: BoundConnector): Promise<ConsentApplication | Exclude<ApplicationState, "ready">> {
  const [row] = await sql<ApplicationIn[]>`
    select c.id, a.client_id, a.client_secret_ciphertext, a.secret_origin
      from platform.private_connectors c left join platform.private_connector_applications a on a.private_connector_id = c.id
     where c.org_id = ${orgId} and c.name = ${served.key} and c.removed_at is null`
  const given = row ? hostPrivateApplication(served) : null
  if (given) return given
  if (!row || row.secret_origin === null) return "missing"
  if (row.secret_origin !== served.origin) return "stale"
  return {
    clientId: row.client_id,
    clientSecret: decryptApplicationSecret(row.id, row.client_secret_ciphertext),
    remedy: ORG_APPLICATION_REMEDY,
  }
}

/** `applicationIn` dans sa propre transaction : l'application lue au départ, au retour et à l'ouverture d'un compte. */
export function openConnectorApplication(db: PlatformDb, identity: Identity, served: BoundConnector): Promise<ConsentApplication | Exclude<ApplicationState, "ready">> {
  return inTransaction(db, "openConnectorApplication", (sql) => applicationIn(sql, identity.org.id, served), "server")
}

/** Le refus d'une pose ou d'un retrait à qui n'administre pas l'organisation, les administrateurs nommés. */
export async function requireApplicationRight(db: PlatformDb, identity: Identity): Promise<void> {
  if (isOrgAdmin(identity)) return
  const { who, admins } = await askAdministrators(db, identity)
  throw new PlatformError("forbidden", `Only an administrator of ${identity.org.name} registers or removes the OAuth application of a connector. Ask ${who}.`, { administrators: admins })
}

/** Le connecteur privé servi de cette clé ; sinon le refus nommé. */
async function servedConnector(db: PlatformDb, identity: Identity, key: string): Promise<ServedPrivateConnector> {
  const served = (await servedPrivateConnectors(db, identity)).find((item) => item.key === key)
  if (!served) throw new PlatformError("not_found", `No private connector ${key} served in this organisation.`)
  return served
}

/** Le connecteur privé servi de cette clé, qui se connecte par consentement ; sinon le refus nommé. */
async function consentConnector(db: PlatformDb, identity: Identity, key: string): Promise<ServedPrivateConnector> {
  const served = await servedConnector(db, identity, key)
  if (!isConsentBinding(served.origin)) {
    throw new PlatformError("invalid_arguments", `${served.connector.definition.label} does not connect by a person's consent: it takes no OAuth application.`)
  }
  return served
}

/**
 * Pose ou remplace l'application OAuth d'un connecteur privé (`{ connector, client_id, client_secret, bound_to }`), pour un
 * administrateur de l'organisation. Client et secret se saisissent toujours ensemble : un secret gardé sous un nouvel
 * identifiant, ou envoyé à une nouvelle adresse sans ressaisie, serait la fuite que la liaison empêche. `bound_to` : la
 * liaison que l'écran montrait ; si une version l'a changée depuis, `conflict` (`definition_changed`), rien n'est écrit :
 * l'administrateur engage la destination qu'il a lue. Refus, tous avant l'écriture : non administrateur (`forbidden`),
 * saisie, connecteur sans consentement ou dont l'hôte fournit l'application (`invalid_arguments`), connecteur inconnu ou retiré (`not_found`) ; retiré pendant
 * l'écriture, `conflict`, rien n'est gardé.
 */
export async function setConnectorApplication(db: PlatformDb, identity: Identity, input: unknown): Promise<void> {
  await requireApplicationRight(db, identity)
  const parsed = connectorApplicationSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector: key, client_id: clientId, client_secret: secret, bound_to: boundTo } = parsed.data
  const served = await consentConnector(db, identity, key)
  const { label } = served.connector.definition
  // Gardé, ce secret ne servirait pas : celui de l'hôte passe avant.
  if (hostPrivateApplication(served)) throw new PlatformError("invalid_arguments", `The OAuth application of ${label} is given by this application: there is nothing to register.`)
  if (boundTo !== served.origin) {
    throw new PlatformError("conflict", `The addresses of ${label} changed meanwhile: nothing was saved. Reload the page, check where the secret goes, then enter it again.`, {
      reason: "definition_changed",
    })
  }
  const removed = () => changedMeanwhile("setConnectorApplication", key, `${label} was removed meanwhile: nothing was saved.`)
  await inTransaction(db, "setConnectorApplication", async (sql) => {
    const [row] = await sql<{ id: string }[]>`
      select id from platform.private_connectors where org_id = ${identity.org.id} and name = ${key} and removed_at is null`
    if (!row) throw removed()
    await sql`
      insert into platform.private_connector_applications (private_connector_id, org_id, client_id, client_secret_ciphertext, secret_origin)
      values (${row.id}, ${identity.org.id}, ${clientId}, ${encryptApplicationSecret(row.id, secret)}, ${served.origin})
      on conflict (private_connector_id) do update
         set client_id = excluded.client_id, client_secret_ciphertext = excluded.client_secret_ciphertext, secret_origin = excluded.secret_origin`
    // Relu après l'écriture, qui a attendu un retrait en cours (sa clé étrangère, ou la ligne remplacée) : un connecteur
    // retiré entre-temps ne garde pas de secret, l'écriture s'annule. Verrouiller la ligne avant l'écriture serait plus
    // court, mais la politique de mise à jour du connecteur n'y laisse voir aucune ligne à un administrateur.
    const still = await sql`select 1 from platform.private_connectors where id = ${row.id} and removed_at is null`
    if (still.length === 0) throw removed()
  }, "server")
}

/**
 * Retire l'application OAuth d'un connecteur privé servi (`{ connector }`), pour un administrateur de l'organisation : plus
 * personne ne s'y connecte, et les comptes déjà connectés cessent de servir à l'appel suivant. Un connecteur repassé à la
 * clé aussi : son application n'y sert plus, et son secret resterait sinon en base sans qu'aucun administrateur puisse
 * l'effacer. Sans application, `not_found`. Celle d'un connecteur retiré est partie avec lui (`removePrivateConnector`).
 */
export async function removeConnectorApplication(db: PlatformDb, identity: Identity, input: unknown): Promise<void> {
  await requireApplicationRight(db, identity)
  const parsed = connectorApplicationRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const served = await servedConnector(db, identity, parsed.data.connector)
  const rows = await inTransaction(db, "removeConnectorApplication", (sql) => sql`
    delete from platform.private_connector_applications a using platform.private_connectors c
     where c.id = a.private_connector_id and c.org_id = ${identity.org.id} and c.name = ${served.key}
    returning a.private_connector_id`, "server")
  if (rows.length === 0) throw new PlatformError("not_found", `${served.connector.definition.label} has no OAuth application to remove.`)
}
