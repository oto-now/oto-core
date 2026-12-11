// Les sièges désignés d'un connecteur à clé de l'hôte (`connecteurs-et-comptes.md` § Compte de l'hôte et compte
// rattaché) : un hôte qui paie chaque compte rattaché d'un connecteur vend des sièges par organisation
// (`host_seats_max`, `limits.ts`) ; un siège est une personne désignée par un administrateur de l'organisation. Lister,
// désigner, retirer, pour l'administrateur seul. La liste vit dans `platform.connector_seats`, écrite sous le rôle du
// serveur ; sa clé vers `members` la garde : une personne retirée de l'organisation perd son siège dans la même
// transaction, et la base désactive ses comptes reliés (déclencheur `members_release_hosted`). Retirer une désignation
// désactive ses comptes de ce connecteur dans l'organisation et rend ceux de leurs identifiants chez le tiers qu'aucun
// compte en usage ne porte plus, à supprimer chez le tiers par l'hôte, mis aussi en attente (`hosted_releases`). Sans ce
// module, un hôte ne pourrait borner ce que lui coûte un connecteur qu'en filtrant les routes du paquet.
import { connectorRefSchema, connectorSeatSchema, type ConnectorSeatRemoval, type ConnectorSeats } from "../../schemas"
import type { PlatformDb } from "../db"
import { memberDirectoryIn, type DirectoryEntry } from "../directory"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { orgLimits, requireHostSeat } from "../limits"
import { requireAdmin, unknownMember } from "../members"
import type { Tx } from "../sql"
import { keepDeclaredConnector } from "./declaration"

type SeatRow = { user_id: string; assigned_by: string | null; assigned_at: string }

/** Les sièges du connecteur, lus dans la transaction ouverte, nommés par l'annuaire de l'organisation (relu sans lui). */
async function seatsIn(sql: Tx, seats: { orgId: string; connector: string; max: number | null }, directory?: DirectoryEntry[]): Promise<ConnectorSeats> {
  const { orgId, connector, max } = seats
  const rows = await sql<SeatRow[]>`
    select user_id, assigned_by, to_json(assigned_at) #>> '{}' as assigned_at from platform.connector_seats
     where org_id = ${orgId} and connector = ${connector} order by assigned_at, user_id`
  const people = new Map((directory ?? (await memberDirectoryIn(sql, orgId))).map((person) => [person.userId, person.name]))
  return {
    max,
    used: rows.length,
    seats: rows.map((row) => ({
      user: { id: row.user_id, name: people.get(row.user_id) ?? `user ${row.user_id}` },
      assignedAt: row.assigned_at,
      assignedBy: row.assigned_by === null ? null : { id: row.assigned_by, name: people.get(row.assigned_by) ?? null },
    })),
  }
}

/** Le plafond de l'hôte pour ce connecteur dans l'organisation ; `null` : pas de sièges. */
async function hostSeatsMax(identity: Identity, connector: string): Promise<number | null> {
  return (await orgLimits(identity.org)).host_seats_max?.[connector] ?? null
}

/** Le refus d'une désignation sur un connecteur sans sièges : l'application ne les vend pas à cette organisation. */
function noSeats(identity: Identity, connector: string): PlatformError {
  return new PlatformError(
    "not_enabled",
    `${connector} has no seats at ${identity.org.name} in this application. Ask whoever runs this application to open them.`,
    { reason: "host_closed" },
  )
}

/**
 * Une désignation sur un connecteur dont l'hôte a retiré les sièges : la personne déjà désignée retrouve la liste telle
 * quelle (désigner deux fois ne change rien) ; toute autre, `not_enabled` (`host_closed`).
 */
async function alreadySeated(db: PlatformDb, identity: Identity, seat: { connector: string; userId: string }): Promise<ConnectorSeats> {
  const { connector, userId } = seat
  const orgId = identity.org.id
  const seats = await inTransaction(db, "assignConnectorSeat: connector_seats", async (sql) => {
    const [held] = await sql`select 1 from platform.connector_seats where org_id = ${orgId} and connector = ${connector} and user_id = ${userId}`
    return held ? seatsIn(sql, { orgId, connector, max: null }) : null
  })
  if (seats === null) throw noSeats(identity, connector)
  return seats
}

/** Les sièges d'un connecteur dans l'organisation (administrateur) : plafond de l'hôte, compte et personnes désignées. */
export async function listConnectorSeats(db: PlatformDb, identity: Identity, input: unknown): Promise<ConnectorSeats> {
  const parsed = connectorRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector } = parsed.data
  requireAdmin(identity, `see the seats of ${connector}`)
  const max = await hostSeatsMax(identity, connector)
  return inTransaction(db, "listConnectorSeats: connector_seats", (sql) => seatsIn(sql, { orgId: identity.org.id, connector, max }))
}

/**
 * Désigne une personne sur un connecteur (administrateur) : un membre de l'organisation, dans la limite de
 * `host_seats_max`, comptée sous le verrou des limites. Déjà désignée : rien n'est écrit, rien n'est refusé, même sans
 * `host_seats_max`. Sans `host_seats_max` pour ce connecteur : `not_enabled` (`host_closed`) ; au plafond : `forbidden`
 * (`reason: "limit"`) ; un non-membre : `not_found`.
 */
export async function assignConnectorSeat(db: PlatformDb, identity: Identity, input: unknown): Promise<ConnectorSeats> {
  const parsed = connectorSeatSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector, userId } = parsed.data
  requireAdmin(identity, `designate a person on ${connector}`)
  const limits = await orgLimits(identity.org)
  const max = limits.host_seats_max?.[connector]
  const orgId = identity.org.id
  if (max === undefined) return alreadySeated(db, identity, { connector, userId })
  return inTransaction(db, "assignConnectorSeat: connector_seats", async (sql) => {
    const directory = await memberDirectoryIn(sql, orgId)
    if (!directory.some((person) => person.userId === userId)) throw unknownMember(identity, userId)
    const seat = await requireHostSeat(sql, { db, identity, limits }, { connector, userId, max })
    if (seat === "free") {
      await keepDeclaredConnector(sql, connector)
      // La clé vers `members` refuse une personne retirée entre la lecture de l'annuaire et l'écriture.
      await sql`
        insert into platform.connector_seats (org_id, connector, user_id, assigned_by)
        values (${orgId}, ${connector}, ${userId}, ${identity.user.id})
        on conflict (org_id, connector, user_id) do nothing`
    }
    return seatsIn(sql, { orgId, connector, max }, directory)
  }, "server")
}

/**
 * Retire la désignation d'une personne sur un connecteur (administrateur), même sans `host_seats_max` (une limite
 * retirée par l'hôte laisse ses lignes) ; dans la même transaction, ses comptes de ce connecteur dans l'organisation
 * passent `disabled` (raison `seat_removed`), le tout dans `platform.release_seat_accounts`, qui verrouille d'abord la
 * ligne de membre de la personne. Rend les identifiants chez le tiers à
 * supprimer chez le tiers (`releasedLinkedIds`), aussi mis en attente dans `platform.hosted_releases` : ceux de ses
 * comptes de ce connecteur dans l'organisation, désactivés avant compris, qu'aucun compte en usage de ce connecteur ne
 * porte plus, dans aucune organisation (`hosted_ids_released`), évalués sous le verrou de chaque identifiant ; un
 * identifiant que la personne a relié aussi dans une autre organisation y sert encore. Aucune désignation : `not_found`,
 * rien n'est écrit.
 */
export async function removeConnectorSeat(db: PlatformDb, identity: Identity, input: unknown): Promise<ConnectorSeatRemoval> {
  const parsed = connectorSeatSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector, userId } = parsed.data
  requireAdmin(identity, `remove a seat of ${connector}`)
  const orgId = identity.org.id
  return inTransaction(db, "removeConnectorSeat: connector_seats", async (sql) => {
    // La désignation supprimée par la fonction même, après la ligne de membre : jamais d'interblocage avec un retrait de
    // membre simultané.
    const [{ released }] = await sql<{ released: string[] | null }[]>`
      select platform.release_seat_accounts(${orgId}, ${userId}, ${connector}) as released`
    if (released === null) throw new PlatformError("not_found", `${userId} has no seat of ${connector} at ${identity.org.name}.`)
    return { userId, releasedLinkedIds: released }
  }, "server")
}
