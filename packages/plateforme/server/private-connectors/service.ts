// Les connecteurs privés d'une organisation (`connecteurs-prives.md` § Stockage et § Service) : leur lecture, par les
// membres, et leur écriture, réservée à l'équipe plateforme. Un contrôle à blanc (`checkPrivateConnector`) rend tous les
// problèmes d'une définition sans rien écrire ; un enregistrement (`savePrivateConnector`) la contrôle de même et, refusée,
// laisse servie la version précédente ; acceptée, une version s'ajoute et devient celle servie. Un retrait
// (`removePrivateConnector`) cesse de servir le connecteur, son historique gardé ; un retour (`restorePrivateConnector`)
// réenregistre une version passée, contrôlée à nouveau, comme une version neuve. Les écritures passent sous le rôle du
// serveur, une fois le droit décidé ici. Sans ce module, aucune organisation n'aurait de connecteur décrit en données.
import { randomBytes } from "node:crypto"
import type { PlatformDb } from "../db"
import { changedMeanwhile, inTransaction, PlatformError } from "../errors"
import { reservedNamespaces, servedHost } from "../host-api/served"
import type { Identity } from "../identity"
import { isJsonObject } from "../json"
import type { Tx } from "../sql"
import { connectorApplicationStates, type ApplicationState } from "./application"
import { isConsentBinding } from "./binding"
import { PRIVATE_CONNECTOR_FORBIDDEN } from "./forbidden"
import { secretOrigin } from "./served"
import { agreementProblems } from "./terms"
import { privateConnectorProblems, type PrivateConnectorProblem } from "./validation"

/**
 * Une version d'un connecteur privé : son numéro, sa date, la version qu'elle reprend (un retour), et sa purge (son
 * document remplacé par un tombeau vide, par la commande de l'hôte).
 */
export type PrivateConnectorVersion = { version: number; savedAt: string; restoredFrom: number | null; purgedAt: string | null }

/** Un connecteur privé, tel que l'administration le montre : la version servie et son document, ou retiré. */
export type PrivateConnectorView = {
  /** La clé interne (`custom_<8 hex>`), que nomment ses comptes et ses fonctions servies, montrée telle quelle aux assistants. */
  key: string
  namespace: string
  label: string
  version: number
  savedAt: string
  removedAt: string | null
  functions: number
  document: Record<string, unknown>
}

/** Un connecteur privé et ses versions, de la plus récente à la plus ancienne. */
export type PrivateConnectorDetail = PrivateConnectorView & { versions: PrivateConnectorVersion[] }

/**
 * Le changement d'origine d'une définition acceptée par rapport à la version servie (`from`, `to` : `secretOrigin`) et
 * les comptes dont le secret, posé pour l'ancienne, sera refusé jusqu'à sa nouvelle saisie (`accounts`). `mode` : comment on
 * s'y connectait et comment on s'y connectera, quand la définition passe d'une clé au consentement de chacun ou
 * l'inverse ; `null` : seules des adresses changent.
 */
export type OriginChange = { from: string; to: string; accounts: number; mode: { from: ConnectionMode; to: ConnectionMode } | null }

/** Comment on se connecte à un connecteur privé : par une clé, ou par le consentement de chacun (`oauth2_user`). */
export type ConnectionMode = "key" | "consent"

const modeOf = (binding: string): ConnectionMode => (isConsentBinding(binding) ? "consent" : "key")

/**
 * Ce qu'a donné un contrôle à blanc : l'espace servi lu dans la définition, ses problèmes, ce qui est servi sous lui, et,
 * pour une définition acceptée dont l'origine change, les comptes touchés (`origin`, `null` sinon). `application` : pour
 * une définition acceptée à consentement, l'état qu'aura son application OAuth une fois servie, même si aucune adresse ne
 * change (un connecteur retiré a perdu la sienne) ; `null` sinon. `tokenAddress` : l'adresse du jeton avant et après, quand
 * elle change sous la même liaison (son chemin seul) : comptes et application servent toujours, à la nouvelle adresse ;
 * `null` sinon.
 */
export type PrivateConnectorCheck = {
  namespace: string | null
  problems: PrivateConnectorProblem[]
  current: PrivateConnectorView | null
  origin: OriginChange | null
  application: ApplicationState | null
  tokenAddress: { from: string; to: string } | null
}

/** Ce qu'a donné un enregistrement ou un retour : une version neuve, rien à changer (déjà servie), ou un refus nommé. */
export type PrivateConnectorOutcome =
  | { kind: "saved" | "unchanged"; view: PrivateConnectorView }
  | { kind: "refused"; problems: PrivateConnectorProblem[]; current: PrivateConnectorView | null }

type ViewRow = { name: string; namespace: string; version: number; saved_at: string; removed_at: string | null; document: Record<string, unknown> }

const VIEW_COLUMNS = `c.name, c.namespace, c.version, to_json(v.created_at)#>>'{}' as saved_at, to_json(c.removed_at)#>>'{}' as removed_at, v.document`

function viewOf(row: ViewRow): PrivateConnectorView {
  const connector = isJsonObject(row.document.connector) ? row.document.connector : {}
  const functions = Array.isArray(row.document.functions) ? row.document.functions.length : 0
  return {
    key: row.name,
    namespace: row.namespace,
    label: typeof connector.label === "string" ? connector.label : row.namespace,
    version: row.version,
    savedAt: row.saved_at,
    removedAt: row.removed_at,
    functions,
    document: row.document,
  }
}

/** Le refus d'une écriture, ou de son aperçu, à qui n'est pas de l'équipe plateforme. */
export function requirePlatformTeam(identity: Identity): void {
  if (!identity.isStaff) throw new PlatformError("forbidden", PRIVATE_CONNECTOR_FORBIDDEN)
}

/** L'espace servi qu'une définition nomme (`connector.name`), ou `null`. */
function namespaceOf(document: unknown): string | null {
  return isJsonObject(document) && isJsonObject(document.connector) && typeof document.connector.name === "string" ? document.connector.name : null
}

async function rowOf(sql: Tx, orgId: string, namespace: string): Promise<ViewRow | null> {
  const [row] = await sql<ViewRow[]>`
    select ${sql.unsafe(VIEW_COLUMNS)}
      from platform.private_connectors c
      join platform.private_connector_versions v on v.private_connector_id = c.id and v.version = c.version
     where c.org_id = ${orgId} and c.namespace = ${namespace}`
  return row ?? null
}

/** Les connecteurs privés de l'organisation, servis ou retirés, par espace. */
export async function listPrivateConnectors(db: PlatformDb, identity: Identity): Promise<PrivateConnectorView[]> {
  const rows = await inTransaction(db, "listPrivateConnectors", (sql) => sql<ViewRow[]>`
    select ${sql.unsafe(VIEW_COLUMNS)}
      from platform.private_connectors c
      join platform.private_connector_versions v on v.private_connector_id = c.id and v.version = c.version
     where c.org_id = ${identity.org.id}
     order by c.namespace`)
  return rows.map(viewOf)
}

/**
 * Un connecteur privé de l'organisation et ses versions ; `version` : le document de cette version-là au lieu de celui
 * servi. Refus : aucun connecteur sous cet espace, ou aucune telle version (`not_found`).
 */
export async function readPrivateConnector(db: PlatformDb, identity: Identity, namespace: string, version?: number): Promise<PrivateConnectorDetail> {
  return inTransaction(db, "readPrivateConnector", async (sql) => {
    const row = await rowOf(sql, identity.org.id, namespace)
    if (!row) throw new PlatformError("not_found", `No private connector ${namespace} in this organisation.`)
    // Les versions sans leur document : seul celui de la version montrée se lit.
    const versions = await sql<PrivateConnectorVersion[]>`
      select v.version, to_json(v.created_at)#>>'{}' as "savedAt", v.restored_from as "restoredFrom", to_json(v.purged_at)#>>'{}' as "purgedAt"
        from platform.private_connector_versions v join platform.private_connectors c on c.id = v.private_connector_id
       where c.org_id = ${identity.org.id} and c.namespace = ${namespace}
       order by v.version desc`
    if (version === undefined || version === row.version) return { ...viewOf(row), versions }
    if (!versions.some((item) => item.version === version)) throw new PlatformError("not_found", `${namespace} has no version ${version}.`)
    const [shown] = await sql<{ document: Record<string, unknown> }[]>`
      select v.document from platform.private_connector_versions v join platform.private_connectors c on c.id = v.private_connector_id
       where c.org_id = ${identity.org.id} and c.namespace = ${namespace} and v.version = ${version}`
    if (!shown) throw changedMeanwhile("readPrivateConnector", `${namespace} v${version}`, `${namespace} changed meanwhile: read it again.`)
    return { ...viewOf(row), document: shown.document, versions }
  })
}

/**
 * L'espace que l'API de l'hôte de l'organisation sert déjà, seul ou en `_act` : un problème à la place du nom, ou rien.
 * Les espaces de l'instance et ceux en `_act` d'un autre connecteur privé sont jugés par la validation (un nom en `_act`
 * est refusé par la déclaration) ; un même espace est une version du même connecteur.
 */
async function hostNamespaceProblem(db: PlatformDb, identity: Identity, namespace: string | null): Promise<PrivateConnectorProblem[]> {
  if (!namespace) return []
  const host = await servedHost(db, identity)
  const taken = new Set((host?.imported.connectors ?? []).map(({ definition }) => definition.name))
  if (!taken.has(namespace) && !taken.has(`${namespace}_act`)) return []
  return [{ code: "private_connector_namespace_taken", path: "connector.name", message: `${namespace} is already served by the API of this organisation's host: choose another name` }]
}

/**
 * Les comptes du connecteur dont le secret a été posé pour une autre origine que `origin`, lus sous la session ; un
 * consentement se reconnaît à ses droits accordés : sans jeton de rafraîchissement, il n'a aucun champ.
 */
async function rekeyedAccounts(db: PlatformDb, identity: Identity, key: string, origin: string): Promise<number> {
  const [row] = await inTransaction(db, "checkPrivateConnector: accounts", (sql) => sql<{ count: number }[]>`
    select count(*)::int as count from platform.accounts
     where org_id = ${identity.org.id} and connector = ${key} and (cardinality(secret_fields) > 0 or granted_scopes is not null)
       and secret_origin is distinct from ${origin}`)
  return row?.count ?? 0
}

/** Les problèmes d'une définition et ce qui est servi sous son espace, lus sous la session de qui appelle. */
async function judged(db: PlatformDb, identity: Identity, document: unknown): Promise<PrivateConnectorCheck> {
  const namespace = namespaceOf(document)
  const problems = [...(await privateConnectorProblems(document, reservedNamespaces())), ...(await hostNamespaceProblem(db, identity, namespace))]
  const row = namespace ? await inTransaction(db, "checkPrivateConnector: current", (sql) => rowOf(sql, identity.org.id, namespace)) : null
  const current = row ? viewOf(row) : null
  if (problems.length > 0) return { namespace, problems, current, origin: null, application: null, tokenAddress: null }
  const to = secretOrigin(document)
  const application = isConsentBinding(to) ? await applicationFor(db, identity, current, to) : null
  const from = current ? secretOrigin(current.document) : null
  if (!current || from === null || from === to) return { namespace, problems, current, origin: null, application, tokenAddress: current ? tokenAddressChange(current.document, document) : null }
  const mode = modeOf(from) === modeOf(to) ? null : { from: modeOf(from), to: modeOf(to) }
  const origin = { from, to, accounts: await rekeyedAccounts(db, identity, current.key, to), mode }
  return { namespace, problems, current, origin, application, tokenAddress: null }
}

/** L'adresse du jeton d'une définition, là où part le secret d'un client ; `null` sans elle. */
function tokenAddressOf(document: unknown): string | null {
  const connector = isJsonObject(document) && isJsonObject(document.connector) ? document.connector : {}
  const address = isJsonObject(connector.auth) ? connector.auth.token_url : undefined
  return typeof address === "string" && URL.canParse(address) ? new URL(address).href : null
}

/** L'adresse du jeton avant et après, si elle change d'une définition à l'autre ; `null` sinon, ou si l'une n'en a pas. */
function tokenAddressChange(served: unknown, next: unknown): PrivateConnectorCheck["tokenAddress"] {
  const [from, to] = [tokenAddressOf(served), tokenAddressOf(next)]
  return from !== null && to !== null && from !== to ? { from, to } : null
}

/** L'état de l'application OAuth du connecteur sous la liaison `to` ; un connecteur neuf n'en a pas. */
async function applicationFor(db: PlatformDb, identity: Identity, current: PrivateConnectorView | null, to: string): Promise<ApplicationState> {
  if (!current) return "missing"
  return (await connectorApplicationStates(db, identity, [{ key: current.key, origin: to }])).get(current.key) ?? "missing"
}

/**
 * Le contrôle à blanc d'une définition, réservé à l'équipe plateforme : tous ses problèmes, et le connecteur servi
 * aujourd'hui sous son espace ; rien n'est écrit. `restoring` : une version passée qu'on reprendrait, à qui l'accord de
 * l'hôte ne demande rien de plus (`agreementProblems`).
 */
export async function checkPrivateConnector(db: PlatformDb, identity: Identity, document: unknown, { restoring = false }: { restoring?: boolean } = {}): Promise<PrivateConnectorCheck> {
  requirePlatformTeam(identity)
  const checked = await judged(db, identity, document)
  return restoring ? checked : { ...checked, problems: [...checked.problems, ...agreementProblems(document)] }
}

/** Le refus de servir à nouveau une version purgée. */
const purgedMessage = (version: number, namespace: string) => `Version ${version} of ${namespace} was purged: it cannot be served again.`

/**
 * Une version à écrire : son espace, son document, la version qu'elle reprend (`null` : un enregistrement), et celle dont
 * elle part (`base`, `requireBase`), absente quand l'appelant n'en dit rien.
 */
type Written = { namespace: string; document: Record<string, unknown>; restoredFrom: number | null; base?: number | null }

/**
 * Refuse (`conflict`) une définition écrite à partir d'une autre version que la dernière, retirée comprise ; `null` :
 * aucun connecteur sous cet espace. Une définition remplace la précédente en entier : partie d'une version périmée, elle
 * retirerait sans le dire ce qu'une autre écriture a ajouté.
 */
export function requireBase(namespace: string, last: number | null, base: number | null): void {
  if (last === base) return
  const now = last === null ? `${namespace} does not exist yet: call again without base_version.` : `${namespace} is at version ${last}: read it again, carry your changes over to it, then pass base_version ${last}.`
  throw new PlatformError("conflict", `${base === null ? "No base_version was given" : `This definition starts from version ${base}`}, but ${now} Nothing was saved.`)
}

/**
 * Écrit une version acceptée, sous le rôle du serveur : le connecteur neuf reçoit sa clé interne et sa version 1 ; un
 * connecteur existant (servi ou retiré) monte d'une version et redevient servi. Le même document déjà servi ne change
 * rien. Deux enregistrements simultanés d'un même connecteur neuf : l'insertion sans effet (`on conflict do nothing`)
 * attend le premier, puis le second prend la branche d'une version suivante, sur la ligne verrouillée. Un retour relit
 * sa source sous ce verrou, non purgée (`purged_at is null`), et écrit ce document-là : une purge passée entre le
 * contrôle et l'écriture refuse le retour (`conflict`), et une purge qui tient déjà le verrou le fait attendre, puis
 * relire l'état qu'elle a validé. Cela tient tant que `db.tx` reste en READ COMMITTED : en REPEATABLE READ, la
 * relecture sous le verrou lirait l'instantané pris avant la purge, une source périmée. La vue rendue se lit dans la
 * même transaction, sous ce verrou : celle d'une transaction suivante montrerait la version qu'une écriture
 * concurrente aurait validée entre-temps, son numéro et son document, au lieu de celle-ci.
 *
 * `sql.json` attend un `JSONValue` de postgres.js, que `Record<string, unknown>` ne satisfait pas sans copie (sa valeur
 * `unknown` n'est pas un `JSONValue`) ; le document vient d'un `JSON.parse` contrôlé par le profil : `as never` le passe.
 */
async function writeVersion(db: PlatformDb, identity: Identity, { namespace, document, restoredFrom, base }: Written): Promise<PrivateConnectorOutcome> {
  const orgId = identity.org.id
  const { kind, row } = await inTransaction(
    db,
    "savePrivateConnector",
    async (sql) => {
      const outcome = async (kind: "saved" | "unchanged") => ({ kind, row: await rowOf(sql, orgId, namespace) })
      // Un retour vise un connecteur qui existe : seul un enregistrement en crée un.
      const key = `custom_${randomBytes(4).toString("hex")}`
      const [created] =
        restoredFrom === null
          ? await sql<{ id: string }[]>`
              insert into platform.private_connectors (org_id, name, namespace, version) values (${orgId}, ${key}, ${namespace}, 1)
              on conflict (org_id, namespace) do nothing returning id`
          : []
      if (created) {
        if (base !== undefined) requireBase(namespace, null, base)
        await sql`insert into platform.private_connector_versions (private_connector_id, org_id, version, document) values (${created.id}, ${orgId}, 1, ${sql.json(document as never)})`
        return outcome("saved")
      }
      const [held] = await sql<{ id: string; version: number; removed: boolean }[]>`
        select id, version, removed_at is not null as removed from platform.private_connectors
         where org_id = ${orgId} and namespace = ${namespace} for update`
      if (!held) throw changedMeanwhile("savePrivateConnector", namespace, `${namespace} changed meanwhile: save it again.`)
      if (base !== undefined) requireBase(namespace, held.version, base)
      let written = document
      if (restoredFrom !== null) {
        const [source] = await sql<{ document: Record<string, unknown> }[]>`
          select document from platform.private_connector_versions
           where private_connector_id = ${held.id} and version = ${restoredFrom} and purged_at is null`
        if (!source) throw new PlatformError("conflict", purgedMessage(restoredFrom, namespace))
        written = source.document
      }
      const [served] = await sql<{ same: boolean }[]>`
        select document = ${sql.json(written as never)} as same from platform.private_connector_versions
         where private_connector_id = ${held.id} and version = ${held.version}`
      if (served?.same && !held.removed) return outcome("unchanged")
      const next = held.version + 1
      await sql`
        insert into platform.private_connector_versions (private_connector_id, org_id, version, document, restored_from)
        values (${held.id}, ${orgId}, ${next}, ${sql.json(written as never)}, ${restoredFrom})`
      await sql`update platform.private_connectors set version = ${next}, removed_at = null where id = ${held.id}`
      return outcome("saved")
    },
    "server",
  )
  if (!row) throw new PlatformError("internal", "Internal error.")
  return { kind, view: viewOf(row) }
}

/**
 * Enregistre une définition, réservé à l'équipe plateforme : contrôlée d'abord (`checkPrivateConnector`) ; refusée, rien
 * n'est écrit et la version précédente reste servie ; acceptée, elle devient la version servie de son espace. Avec `base`,
 * la version dont elle part, relue sous le verrou de l'écriture (`requireBase`).
 */
export async function savePrivateConnector(db: PlatformDb, identity: Identity, document: unknown, base?: number | null): Promise<PrivateConnectorOutcome> {
  const checked = await checkPrivateConnector(db, identity, document)
  if (checked.problems.length > 0 || !checked.namespace || !isJsonObject(document)) {
    return { kind: "refused", problems: checked.problems, current: checked.current }
  }
  return writeVersion(db, identity, { namespace: checked.namespace, document, restoredFrom: null, base })
}

/** Le refus de servir à nouveau une version purgée : son document n'est plus qu'un tombeau. */
export function requireNotPurged(detail: PrivateConnectorDetail, version: number): void {
  if (detail.versions.find((item) => item.version === version)?.purgedAt) throw new PlatformError("conflict", purgedMessage(version, detail.namespace))
}

/**
 * Le retour à une version passée, réservé à l'équipe plateforme : son document, contrôlé à nouveau (l'instance a pu
 * changer depuis), devient une version neuve qui la nomme (`restoredFrom`). `base` : la version servie que l'appelant a
 * lue, relue sous le verrou de l'écriture (`requireBase`). Refus : connecteur ou version inconnus
 * (`not_found`), version purgée (`conflict`) ; une version refusée aujourd'hui rend ses problèmes, rien n'est écrit.
 */
export async function restorePrivateConnector(db: PlatformDb, identity: Identity, namespace: string, asked: number | { version: number; base: number }): Promise<PrivateConnectorOutcome> {
  requirePlatformTeam(identity)
  const { version, base } = typeof asked === "number" ? { version: asked, base: undefined } : asked
  const detail = await readPrivateConnector(db, identity, namespace, version)
  if (base !== undefined) requireBase(namespace, detail.version, base)
  requireNotPurged(detail, version)
  const checked = await judged(db, identity, detail.document)
  if (checked.problems.length > 0) return { kind: "refused", problems: checked.problems, current: checked.current }
  if (version === detail.version && !detail.removedAt) return { kind: "unchanged", view: detail }
  return writeVersion(db, identity, { namespace, document: detail.document, restoredFrom: version, base })
}

/**
 * Retire un connecteur privé, réservé à l'équipe plateforme : il cesse d'être servi, sa clé et ses versions restent, son
 * application OAuth est supprimée dans la même transaction (rouvert, il en demande une nouvelle saisie) ; un
 * enregistrement ou un retour sous le même espace le rouvre. Refus : aucun connecteur servi sous cet espace (`not_found`).
 */
export async function removePrivateConnector(db: PlatformDb, identity: Identity, namespace: string): Promise<PrivateConnectorView> {
  requirePlatformTeam(identity)
  const orgId = identity.org.id
  // La vue se lit sous le verrou de la ligne, comme celle d'un enregistrement (`writeVersion`).
  const row = await inTransaction(
    db,
    "removePrivateConnector",
    async (sql) => {
      // La ligne d'abord, verrouillée : absente ou déjà retirée, `not_found` ; une mise à jour sans ligne ensuite, un conflit.
      const [held] = await sql<{ id: string }[]>`
        select id from platform.private_connectors where org_id = ${orgId} and namespace = ${namespace} and removed_at is null for update`
      if (!held) throw new PlatformError("not_found", `No private connector ${namespace} served in this organisation.`)
      const removed = await sql`update platform.private_connectors set removed_at = now() where id = ${held.id} and removed_at is null returning id`
      if (removed.length === 0) throw changedMeanwhile("removePrivateConnector", namespace, `${namespace} changed meanwhile: read it again.`)
      await sql`delete from platform.private_connector_applications where private_connector_id = ${held.id}`
      return rowOf(sql, orgId, namespace)
    },
    "server",
  )
  if (!row) throw new PlatformError("internal", "Internal error.")
  return viewOf(row)
}
