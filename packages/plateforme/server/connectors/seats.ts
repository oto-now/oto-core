// Les sièges désignés d'un connecteur à clé de l'hôte (`connecteurs-et-comptes.md` § Compte de l'hôte et compte
// rattaché) : un hôte qui paie chaque compte rattaché d'un connecteur vend des sièges par organisation
// (`host_seats_max`, `limits.ts`) ; un siège est une personne désignée par un administrateur de l'organisation. Lister,
// désigner, retirer, pour l'administrateur seul. La liste vit dans `platform.connector_seats`, écrite sous le rôle du
// serveur ; sa clé vers `members` la garde : une personne retirée de l'organisation perd son siège dans la même
// transaction, et la base désactive ses comptes reliés (déclencheur `members_release_hosted`). Retirer une désignation
// désactive ses comptes de ce connecteur dans l'organisation et rend ceux de leurs identifiants chez le tiers qu'aucun
// compte en usage ne porte plus, à supprimer chez le tiers par l'hôte, mis aussi en attente (`hosted_releases`). Sans ce
// module, un hôte ne pourrait borner ce que lui coûte un connecteur qu'en filtrant les routes du paquet.
import {
  connectorRefSchema,
  connectorSeatSchema,
  hostSeatsPreviewSchema,
  hostSeatsSyncSchema,
  type ConnectorSeat,
  type ConnectorSeatRemoval,
  type ConnectorSeats,
  type HostedRelease,
  type HostSeatsPreview,
  type HostSeatState,
  type HostSeatsSync,
  type OrgConnectorSeats,
} from "../../schemas"
import { hostedReleaseSchema } from "../../schemas/connectors"
import { isOrgAdmin } from "../access"
import { declaredConnectors } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { memberDirectoryIn, type DirectoryEntry } from "../directory"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { billableAccount, hostSeatsMaxIn, orgLimits, orgLimitsRegistered, requireHostSeat, seatsConnector } from "../limits"
import { requireAdmin, unknownMember } from "../members"
import { withRunnerSession, type Tx } from "../sql"
import { keepDeclaredConnector } from "./declaration"
import { hiddenAmong, loadOpenings } from "./openings"
import { holdsSeatIn } from "./seat-guard"

type SeatRow = { user_id: string; assigned_by: string | null; assigned_at: string }

/**
 * Les sièges du connecteur, lus dans la transaction ouverte, nommés par l'annuaire de l'organisation (relu sans lui), et
 * ses comptes branchés dans l'organisation (`billableAccount`) : leur nombre, et pour chaque désignée, si elle en a un.
 */
async function seatsIn(sql: Tx, seats: { orgId: string; connector: string; max: number | null }, directory?: DirectoryEntry[]): Promise<ConnectorSeats> {
  const { orgId, connector, max } = seats
  const rows = await sql<SeatRow[]>`
    select user_id, assigned_by, to_json(assigned_at) #>> '{}' as assigned_at from platform.connector_seats
     where org_id = ${orgId} and connector = ${connector} order by assigned_at, user_id`
  const [{ linked, holders }] = await sql<{ linked: number; holders: string[] }[]>`
    select count(*)::int as linked,
           coalesce(array_agg(distinct a.owner_user_id::text) filter (where a.owner_kind = 'user'), '{}') as holders
      from platform.accounts a where a.org_id = ${orgId} and a.connector = ${connector} and ${billableAccount(sql)}`
  const people = new Map((directory ?? (await memberDirectoryIn(sql, orgId))).map((person) => [person.userId, person.name]))
  const linkedPeople = new Set(holders)
  return {
    max,
    used: rows.length,
    linked,
    seats: rows.map((row) => ({
      user: { id: row.user_id, name: people.get(row.user_id) ?? `user ${row.user_id}` },
      assignedAt: row.assigned_at,
      assignedBy: row.assigned_by === null ? null : { id: row.assigned_by, name: people.get(row.assigned_by) ?? null },
      linked: linkedPeople.has(row.user_id),
    })),
  }
}

/**
 * Le plafond de l'hôte pour ce connecteur dans l'organisation, pour une lecture ; `null` : pas de sièges, ou une source
 * enregistrée qui ne le donne pas (dit au journal du serveur par `hostSeatsMaxIn`).
 */
async function hostSeatsMax(identity: Identity, connector: string): Promise<number | null> {
  const max = hostSeatsMaxIn(await orgLimits(identity.org), identity.org, connector, "listConnectorSeats")
  return max === "missing" ? null : max
}

/** Le refus d'une désignation sur un connecteur sans sièges : l'application ne les vend pas à cette organisation. */
function noSeats(identity: Identity, connector: string): PlatformError {
  return new PlatformError(
    "not_enabled",
    `${connector} has no seats at ${identity.org.name} in this application. Ask whoever runs this application to open them.`,
    { reason: "host_closed" },
  )
}

/** Le connecteur nommé, pour un administrateur qui lit ses sièges. */
function seatsReader(identity: Identity, input: unknown): string {
  const parsed = connectorRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  requireAdmin(identity, `see the seats of ${parsed.data.connector}`)
  return parsed.data.connector
}

/** Les sièges d'un connecteur dans l'organisation (administrateur) : plafond de l'hôte, compte et personnes désignées. */
export async function listConnectorSeats(db: PlatformDb, identity: Identity, input: unknown): Promise<ConnectorSeats> {
  const connector = seatsReader(identity, input)
  const max = await hostSeatsMax(identity, connector)
  return inTransaction(db, "listConnectorSeats: connector_seats", (sql) => seatsIn(sql, { orgId: identity.org.id, connector, max }))
}

/**
 * Les désignations d'un connecteur dans l'organisation (administrateur), sans lire le plafond chez l'hôte : pour le geste
 * qui le lit lui-même (`assignConnectorSeat`) ou n'en a pas besoin (`removeConnectorSeat`), qui ne le lit ainsi qu'une
 * fois, avec au plus une ligne au journal du serveur quand la clé manque. Interne au paquet (MCP admin).
 */
export async function connectorDesignations(db: PlatformDb, identity: Identity, input: unknown): Promise<ConnectorSeat[]> {
  const connector = seatsReader(identity, input)
  return (await inTransaction(db, "connectorDesignations: connector_seats", (sql) => seatsIn(sql, { orgId: identity.org.id, connector, max: null }))).seats
}

/**
 * Les connecteurs à sièges de l'organisation, pour l'écran Connecteurs (tout membre) : ceux qui y sont actifs (adoptés :
 * une ligne `active` de `connector_activations`, un connecteur payé par la clé de l'hôte n'étant jamais ouvert sans elle)
 * et, pour un administrateur seul, ceux qui ne le sont pas mais gardent des désignations (`active: false`), qu'il ne
 * pourrait sinon retirer que par l'API : désactivés (une ligne `inactive`, `adopted`) ou jamais adoptés (aucune ligne,
 * des sièges désignés d'avance par l'équipe plateforme, `adopted: false`). À un administrateur, l'équipe plateforme sous accès en cours comprise, les sièges
 * de chacun, comme `listConnectorSeats` : le plafond, `null` quand la source enregistrée ne le donne pas (une ligne au
 * journal du serveur), la liste restant lisible pour en retirer ; et `held`. À un membre, seulement `held`, si elle tient
 * un siège valide (`holds_host_seat`, parmi les `max` premières désignations), pour un connecteur actif dont le plafond
 * ouvre des sièges (ni `null` ni 0) : il ne reçoit pas le plafond. Un siège d'un connecteur qui n'est plus actif ne
 * branche rien : `held` y est faux. Les capacités lues chez l'hôte hors de toute transaction, une fois, après les
 * connecteurs retenus. Sans source de limites enregistrée ni connecteur à sièges déclaré, aucune lecture de la base : `[]`.
 */
export async function orgConnectorSeats(db: PlatformDb, identity: Identity): Promise<OrgConnectorSeats[]> {
  if (!orgLimitsRegistered()) return []
  const orgId = identity.org.id
  const seated = declaredConnectors().flatMap(({ definition: { name } }) => (seatsConnector(name) ? [name] : []))
  if (seated.length === 0) return []
  const hidden = hiddenAmong(await loadOpenings(db, orgId))
  const declared = seated.filter((name) => !hidden.has(name))
  const admin = isOrgAdmin(identity)
  const found = await inTransaction(db, "orgConnectorSeats: connector_activations", (sql) => sql<{ connector: string; active: boolean; adopted: boolean }[]>`
    select c.connector, coalesce(a.state = 'active', false) as active, a.state is not null as adopted
      from unnest(${declared}::text[]) as c(connector)
      left join platform.connector_activations a on a.org_id = ${orgId} and a.connector = c.connector
     where a.state = 'active'
        or (${admin} and exists (select 1 from platform.connector_seats s where s.org_id = ${orgId} and s.connector = c.connector))`)
  if (found.length === 0) return []
  const limits = await orgLimits(identity.org)
  const ceilings = declared.flatMap((connector) => {
    const row = found.find((candidate) => candidate.connector === connector)
    if (!row) return []
    const max = hostSeatsMaxIn(limits, identity.org, connector, "orgConnectorSeats")
    const ceiling = max === "missing" ? null : max
    return admin || (ceiling !== null && ceiling > 0) ? [{ connector, active: row.active, adopted: row.adopted, max: ceiling }] : []
  })
  if (ceilings.length === 0) return []
  // Sous le rôle du serveur, seul à lire `holds_host_seat`, comme la garde du branchement ; les sièges et l'annuaire s'y
  // lisent comme à la désignation.
  return inTransaction(
    db,
    "orgConnectorSeats: connector_seats",
    async (sql) => {
      const directory = admin ? await memberDirectoryIn(sql, orgId) : undefined
      const read: OrgConnectorSeats[] = []
      for (const { connector, active, adopted, max } of ceilings) {
        const held = active && max !== null && (await holdsSeatIn(sql, { orgId, userId: identity.user.id, connector, max }))
        read.push({ connector, active, adopted, held, seats: directory ? await seatsIn(sql, { orgId, connector, max }, directory) : null })
      }
      return read
    },
    "server",
  )
}

/**
 * Désigne une personne sur un connecteur (administrateur) : un membre de l'organisation, dans la limite de
 * `host_seats_max`, lue chez l'hôte hors de la transaction, comme toute capacité (la source peut lire sa propre base),
 * puis comptée sous le verrou des limites, celui de `trim_host_seats`. Un plafond baissé pendant cette lecture laisse
 * passer une désignation de trop : la plus récente, que le prochain `syncHostSeats` retire. Déjà désignée : rien n'est
 * écrit, rien n'est refusé, même sans `host_seats_max` (la personne déjà désignée retrouve la liste telle quelle). Sans
 * source enregistrée, ou pour un connecteur qui ne peut avoir de sièges, toute autre : `not_enabled` (`host_closed`) ;
 * une source enregistrée qui répond sans `host_seats_max` pour ce connecteur (abonnement introuvable, cache vide) :
 * `internal`, une ligne au journal du serveur, rien n'est écrit ; au plafond : `forbidden` (`reason: "limit"`) ; un
 * non-membre : `not_found`.
 */
export async function assignConnectorSeat(db: PlatformDb, identity: Identity, input: unknown): Promise<ConnectorSeats> {
  const parsed = connectorSeatSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector, userId } = parsed.data
  requireAdmin(identity, `designate a person on ${connector}`)
  const orgId = identity.org.id
  const limits = await orgLimits(identity.org)
  const max = hostSeatsMaxIn(limits, identity.org, connector, "assignConnectorSeat")
  const seats = await inTransaction(db, "assignConnectorSeat: connector_seats", async (sql) => {
    if (typeof max !== "number") {
      const [held] = await sql`select 1 from platform.connector_seats where org_id = ${orgId} and connector = ${connector} and user_id = ${userId}`
      return held ? seatsIn(sql, { orgId, connector, max: null }) : null
    }
    const directory = await memberDirectoryIn(sql, orgId)
    if (!directory.some((person) => person.userId === userId)) throw unknownMember(identity, userId)
    const seat = await requireHostSeat(sql, { db, identity, limits }, { connector, userId, max })
    if (seat === "free") {
      await keepDeclaredConnector(sql, connector)
      // La clé vers `members` refuse une personne retirée entre la lecture de l'annuaire et l'écriture. L'heure de la
      // désignation est celle de l'écriture, sous le verrou : le défaut de la colonne, `clock_timestamp()` (20261217105132),
      // jamais le début de la transaction (`now()`), pris avant d'attendre le verrou ; l'ordre des désignations, qui
      // décide des N premières (`trim_host_seats`), suit celui où elles ont été comptées. Le rôle du serveur n'écrit pas
      // cette colonne (droit d'insertion par colonne) : aucune désignation ne se date elle-même.
      await sql`
        insert into platform.connector_seats (org_id, connector, user_id, assigned_by)
        values (${orgId}, ${connector}, ${userId}, ${identity.user.id})
        on conflict (org_id, connector, user_id) do nothing`
    }
    return seatsIn(sql, { orgId, connector, max }, directory)
  }, "server")
  if (seats === null) throw max === "missing" ? new PlatformError("internal", "Internal error.") : noSeats(identity, connector)
  return seats
}

/**
 * Retire la désignation d'une personne sur un connecteur (administrateur), même sans `host_seats_max` (une limite
 * retirée par l'hôte laisse ses lignes) ; dans la même transaction, ses comptes de ce connecteur dans l'organisation
 * passent `disabled` (raison `seat_removed`), le tout dans `platform.release_seat_accounts`, qui prend d'abord le verrou
 * des limites de l'organisation (celui de `trim_host_seats`), puis la ligne de membre de la personne. Rend les
 * identifiants à supprimer chez le tiers (`releasedLinkedIds`), aussi mis en attente dans `platform.hosted_releases` :
 * ceux de ses comptes de ce connecteur dans l'organisation, désactivés avant compris, qu'aucun compte en usage de ce
 * connecteur ne porte plus, dans aucune organisation (`hosted_ids_released`), évalués sous le verrou de chaque
 * identifiant ; un identifiant que la personne a relié aussi dans une autre organisation y sert encore. Aucune
 * désignation : `not_found`, rien n'est écrit.
 */
export async function removeConnectorSeat(db: PlatformDb, identity: Identity, input: unknown): Promise<ConnectorSeatRemoval> {
  const parsed = connectorSeatSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector, userId } = parsed.data
  requireAdmin(identity, `remove a seat of ${connector}`)
  const orgId = identity.org.id
  return inTransaction(db, "removeConnectorSeat: connector_seats", async (sql) => {
    // La désignation supprimée par la fonction même, après le verrou des limites de l'organisation puis la ligne de membre,
    // l'ordre de `trim_host_seats` : jamais d'interblocage avec une mise au plafond ni avec un retrait de membre simultané.
    const [{ released }] = await sql<{ released: string[] | null }[]>`
      select platform.release_seat_accounts(${orgId}, ${userId}, ${connector}) as released`
    if (released === null) throw new PlatformError("not_found", `${userId} has no seat of ${connector} at ${identity.org.name}.`)
    return { userId, releasedLinkedIds: released }
  }, "server")
}

/**
 * La session du serveur sans personne (`withRunnerSession`), seule à exécuter `org_slug`, `trim_host_seats`,
 * `preview_host_seats`, `host_seats_usage`, `pending_hosted_releases` et `settle_hosted_release`.
 */
const serverAlone: PlatformDb = { tx: (fn) => withRunnerSession(fn) }

/** Un connecteur qui ne peut avoir de sièges (le contrôle de `host_seats_max`) : `invalid_arguments`. */
function requireSeatsConnector(name: string): void {
  if (!seatsConnector(name)) {
    throw new PlatformError("invalid_arguments", `${name} is not a declared connector with linked accounts on the host's key: it has no seats.`)
  }
}

/** L'adresse courte de l'organisation `id`, lue sans personne (`org_slug`), au nom de `caller` ; inconnue : `not_found`. */
async function orgSlugAlone(caller: string, id: string): Promise<string> {
  const [org] = await inTransaction(serverAlone, `${caller}: org_slug`, (sql) => sql<{ slug: string | null }[]>`select platform.org_slug(${id}) as slug`)
  if (!org?.slug) throw new PlatformError("not_found", `No organisation ${id}.`)
  return org.slug
}

/**
 * Le connecteur, l'organisation et le plafond d'une mise au plafond (`syncHostSeats`) ou de son aperçu
 * (`previewHostSeats`), contrôlés de même, au nom de `caller` : un connecteur qui ne peut avoir de sièges,
 * `invalid_arguments` ; une organisation inconnue, `not_found`. Le plafond projeté (`projected`) est pris tel quel ;
 * sans lui, il est relu chez l'hôte, et l'absence de source enregistrée comme une source qui répond sans `host_seats_max`
 * pour ce connecteur donnent `internal`, avec une ligne au journal du serveur.
 */
async function hostSeatsCeiling(caller: string, input: { orgId: string; connector: string; max?: number }): Promise<{ id: string; name: string; max: number }> {
  const parsed = hostSeatsPreviewSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { orgId: id, connector: name, max: projected } = parsed.data
  requireSeatsConnector(name)
  if (projected === undefined && !orgLimitsRegistered()) {
    console.error(`[platform] ${caller}: no source of the host's limits registered (registerOrgLimits) in this process`)
    throw new PlatformError("internal", "Internal error.")
  }
  const slug = await orgSlugAlone(caller, id)
  if (projected !== undefined) return { id, name, max: projected }
  // Source enregistrée et connecteur à sièges : la clé absente seule ne donne pas de nombre.
  const max = hostSeatsMaxIn(await orgLimits({ id, slug }), { slug }, name, caller)
  if (typeof max !== "number") throw new PlatformError("internal", "Internal error.")
  return { id, name, max }
}

/**
 * Ramène les sièges d'un connecteur d'une organisation à son plafond, pour le serveur de l'hôte, sans personne connectée
 * (tâche planifiée, webhook de paiement), quand le plafond baisse ou que l'offre descend. Le plafond est celui des
 * capacités de l'hôte (`orgLimits`, l'organisation lue par son identifiant), un nombre explicite : l'hôte qui ne l'ouvre
 * plus répond 0. Une source qui répond sans `host_seats_max` pour ce connecteur (abonnement introuvable, cache vide),
 * comme l'absence de source enregistrée dans le processus qui appelle, donne `internal`, avec une ligne au journal du
 * serveur : jamais un plafond de 0 déduit d'une absence, qui retirerait toutes les désignations et rendrait leurs
 * identifiants à supprimer chez le tiers, sans retour. Un connecteur qui ne peut avoir de sièges (non déclaré, sans
 * compte rattaché ou sans clé de l'hôte, le contrôle de `host_seats_max`) : `invalid_arguments`. Rien n'est écrit sur un
 * refus. Sous le verrou des limites de l'organisation, les désignations au-delà du plafond, les plus
 * récentes (rangées par date de désignation puis personne, les premières gardées), sont retirées avec le même effet que
 * `removeConnectorSeat` (comptes désactivés, identifiants libérés mis en attente et rendus) ; une ligne au journal de
 * l'organisation, sans personne, quand il en retire. Sous le plafond : rien. Idempotent. Une organisation inconnue :
 * `not_found`, rien n'est écrit.
 */
export async function syncHostSeats(orgId: string, connector: string): Promise<HostSeatsSync> {
  const { id, name, max } = await hostSeatsCeiling("syncHostSeats", { orgId, connector })
  const rows = await inTransaction(serverAlone, "syncHostSeats: trim_host_seats", (sql) =>
    sql<{ user_id: string; released: string[] }[]>`select user_id, released from platform.trim_host_seats(${id}, ${name}, ${max})`,
  )
  const removed = rows.map((row) => ({ userId: row.user_id, releasedLinkedIds: row.released }))
  return { removed, releasedLinkedIds: [...new Set(removed.flatMap((removal) => removal.releasedLinkedIds))].sort() }
}

/**
 * L'aperçu de `syncHostSeats`, pour le serveur de l'hôte sans personne connectée, avant de baisser un plafond : combien de
 * désignations elle retirerait (`removedDesignations`, rangées comme elle les garde) et combien de comptes elle passerait
 * `disabled` (`disabledAccounts`, ceux de ces personnes sur ce connecteur dans l'organisation qui ne le sont pas déjà),
 * au plafond `max` projeté par l'hôte, pas encore écrit chez lui, ou, sans lui, à celui que ses capacités rendent, avec
 * les mêmes refus que `syncHostSeats`. Rien n'est écrit : ni désignation, ni compte, ni identifiant en attente, ni ligne
 * au journal ; aucun verrou, l'aperçu est un instantané qu'une désignation ou un retrait simultanés peuvent changer.
 */
export async function previewHostSeats(orgId: string, connector: string, max?: number): Promise<HostSeatsPreview> {
  const ceiling = await hostSeatsCeiling("previewHostSeats", { orgId, connector, max })
  const [row] = await inTransaction(serverAlone, "previewHostSeats: preview_host_seats", (sql) =>
    sql<{ removed_designations: number; disabled_accounts: number }[]>`
      select removed_designations, disabled_accounts from platform.preview_host_seats(${ceiling.id}, ${ceiling.name}, ${ceiling.max})`,
  )
  return { max: ceiling.max, removedDesignations: row.removed_designations, disabledAccounts: row.disabled_accounts }
}

/**
 * Le décompte des sièges d'un connecteur dans une organisation, pour le serveur de l'hôte sans personne connectée (tâche
 * planifiée, webhook de paiement), qui facture ses sièges : le plafond lu chez l'hôte (`max`, `null` comme dans
 * `orgLimitsView` quand il n'y en a pas : une source enregistrée qui ne le donne pas, dit au journal du serveur, ou
 * aucune source), les personnes désignées (`used`) et les comptes du connecteur branchés dans l'organisation (`linked` :
 * actifs et reliés chez le tiers, ce que l'hôte paie), comptés comme `orgLimitsView`. Une lecture : rien n'est écrit,
 * rien n'est refusé pour un plafond absent. Un connecteur qui ne peut avoir de sièges : `invalid_arguments` ; une
 * organisation inconnue : `not_found`.
 */
export async function hostSeatsUsage(orgId: string, connector: string): Promise<HostSeatState> {
  const parsed = hostSeatsSyncSchema.safeParse({ orgId, connector })
  if (!parsed.success) throw invalidInput(parsed.error)
  const { orgId: id, connector: name } = parsed.data
  requireSeatsConnector(name)
  const slug = await orgSlugAlone("hostSeatsUsage", id)
  const max = hostSeatsMaxIn(await orgLimits({ id, slug }), { slug }, name, "hostSeatsUsage")
  const [row] = await inTransaction(serverAlone, "hostSeatsUsage: host_seats_usage", (sql) =>
    sql<{ used: number; linked: number }[]>`select used, linked from platform.host_seats_usage(${id}, ${name})`,
  )
  return { max: max === "missing" ? null : max, used: row.used, linked: row.linked }
}

/**
 * Les identifiants chez le tiers d'un connecteur en attente de suppression par l'hôte (`hosted_releases`), pour son
 * serveur sans personne connectée : libérés au retrait d'un siège ou d'un membre, ou à la suppression d'un compte relié,
 * et qu'aucun compte en usage de ce connecteur ne porte plus, dans aucune organisation (la file n'a pas d'organisation :
 * l'identifiant est libre partout). Rangés par date de mise en attente. L'hôte supprime chacun chez le tiers, puis le
 * sort de la file (`settleHostedRelease`) ; un identifiant resté en file mais réactivé depuis n'est pas rendu.
 */
export async function pendingHostedReleases(connector: string): Promise<HostedRelease[]> {
  const parsed = connectorRefSchema.safeParse({ connector })
  if (!parsed.success) throw invalidInput(parsed.error)
  const rows = await inTransaction(serverAlone, "pendingHostedReleases: pending_hosted_releases", (sql) =>
    sql<{ linked_id: string; reason: HostedRelease["reason"]; queued_at: string }[]>`
      select linked_id, reason, to_json(queued_at) #>> '{}' as queued_at from platform.pending_hosted_releases(${parsed.data.connector})`,
  )
  return rows.map((row) => ({ linkedId: row.linked_id, reason: row.reason, queuedAt: row.queued_at }))
}

/**
 * Sort de la file un identifiant que l'hôte a supprimé chez le tiers, pour son serveur sans personne connectée : sous le
 * verrou de l'identifiant (celui de la liaison), s'il est toujours libéré. Vrai s'il en est sorti ; faux s'il n'y était
 * plus (relié de nouveau entre-temps, déjà sorti) ou s'il sert de nouveau. Rejouable : un second appel rend faux.
 */
export async function settleHostedRelease(connector: string, linkedId: string): Promise<boolean> {
  const parsed = hostedReleaseSchema.safeParse({ connector, linkedId })
  if (!parsed.success) throw invalidInput(parsed.error)
  const [row] = await inTransaction(serverAlone, "settleHostedRelease: settle_hosted_release", (sql) =>
    sql<{ settled: boolean }[]>`select platform.settle_hosted_release(${parsed.data.connector}, ${parsed.data.linkedId}) as settled`,
  )
  return row.settled
}
