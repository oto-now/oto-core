// Opérations d'`admin_connector` sur les sièges désignés d'un connecteur à clé de l'hôte (`connecteurs-et-comptes.md`
// § Compte de l'hôte et compte rattaché, Sièges désignés) : les lire, désigner un membre, retirer une désignation, dans
// l'organisation visée, sous l'accès plateforme en cours (`resolveAdminOrg`), comme toute opération `target`. Aucun droit
// ni plafond ne se décide ici : `listConnectorSeats`, `assignConnectorSeat` et `removeConnectorSeat` décident, et leur
// refus est rendu tel quel ; l'équipe plateforme sous accès en cours passe le plafond comme toute limite comptée (une
// ligne `limit passed` au journal de l'organisation), et la réponse dit alors la désignation hors des premières. Retirer
// est en deux temps : la personne perd le compte qu'elle a branché. Sans ce module, la mise en place des sièges d'une
// organisation ne passerait que par l'écran de son administrateur.
import * as z from "zod/v4"
import { connectorRefSchema, orgSlugSchema, type ConnectorSeat, type ConnectorSeats } from "../../../schemas"
import { findMember } from "../../../server/admin/context"
import { assignConnectorSeat, listConnectorSeats, removeConnectorSeat } from "../../../server/connectors/seats"
import { PlatformError } from "../../../server/errors"
import { day, listLines, nothingWas, plural, targetOf, type AdminOutput, type OpCall, type OpTable } from "../ops"

const AFTER = ["admin_connector seats"]

/** La personne nommée par `person` : un identifiant tel quel, un email résolu parmi les membres de l'organisation. */
async function personOf(call: OpCall): Promise<string> {
  const ref = String(call.input.person).trim()
  const id = z.uuid().safeParse(ref)
  if (id.success) return id.data
  if (ref.includes("@")) return (await findMember(call.deps.db, targetOf(call), ref)).userId
  throw new PlatformError("invalid_arguments", "person must be the email or the user id of a member of the organisation.")
}

/** Le rang d'une personne parmi les désignations, rangées comme la garde les compte ; -1 : pas désignée. */
const rankOf = (seats: ConnectorSeats, userId: string) => seats.seats.findIndex((seat) => seat.user.id === userId)

/** Une désignation compte parmi les `max` premières : seule celle-là branche, relie ou réactive un compte. */
const within = (seats: ConnectorSeats, rank: number) => seats.max !== null && rank < seats.max

function seatLine(seats: ConnectorSeats, seat: ConnectorSeat, rank: number): string {
  const by = seat.assignedBy ? ` by ${seat.assignedBy.name ?? `user ${seat.assignedBy.id}`}` : ""
  const place = seats.max === null || within(seats, rank) ? "" : ` · beyond the ceiling of ${seats.max}: cannot connect`
  return `- ${seat.user.name} (user ${seat.user.id}) · since ${day(seat.assignedAt)}${by} · ${seat.linked ? "linked" : "not linked"}${place}`
}

function seatsData(connector: string, seats: ConnectorSeats) {
  return {
    connector,
    max: seats.max,
    used: seats.used,
    linked: seats.linked,
    seats: seats.seats.map((seat, rank) => ({
      user_id: seat.user.id,
      name: seat.user.name,
      assigned_at: seat.assignedAt,
      assigned_by: seat.assignedBy?.name ?? null,
      linked: seat.linked,
      within_ceiling: within(seats, rank),
    })),
  }
}

async function seatsOp(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const connector = String(call.input.connector)
  const org = identity.org.slug
  const seats = await listConnectorSeats(call.deps.db, identity, { connector })
  const linked = plural(seats.linked, "linked account", "linked accounts")
  const head =
    seats.max === null
      ? `The host gives ${org} no seat ceiling for ${connector} (max: null): designating is refused there. ${linked} of ${connector} in ${org}.`
      : `${connector} in ${org}: ${seats.used} of ${seats.max} seats designated, ${linked} (active and linked at the third party). Only the first ${seats.max} designations, in this order, connect an account.`
  const lines = seats.seats.length === 0 ? ["No one is designated."] : listLines(seats.seats, (seat) => seatLine(seats, seat, seats.seats.indexOf(seat)))
  return { text: [head, ...lines].join("\n"), data: { seats: seatsData(connector, seats) }, target: `seats:${connector}`, nextActions: ["admin_connector assign_seat"] }
}

async function assignSeat(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const connector = String(call.input.connector)
  const org = identity.org.slug
  const userId = await personOf(call)
  const before = rankOf(await listConnectorSeats(db, identity, { connector }), userId)
  const seats = await assignConnectorSeat(db, identity, { connector, userId })
  const rank = rankOf(seats, userId)
  const name = seats.seats[rank]?.user.name ?? `user ${userId}`
  const output = { data: { seats: seatsData(connector, seats) }, target: `seat:${connector}/${userId}`, nextActions: AFTER }
  if (before >= 0) return { ...output, text: `${name} is already designated on ${connector} in ${org}; nothing changed.` }
  if (!within(seats, rank)) {
    const text = `${name} is designated on ${connector} in ${org}, beyond the ceiling of ${seats.max} seats: the platform team passes the limit (a "limit passed" line in the organisation's journal), but only the first ${seats.max} designations connect an account. ${name} cannot connect one until an earlier designation is removed, and the host's next seat sync removes this one.`
    return { ...output, text }
  }
  return { ...output, text: `${name} is designated on ${connector} in ${org} (${seats.used} of ${seats.max} seats): they can now connect their ${connector} account.` }
}

async function removeSeat(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const connector = String(call.input.connector)
  const org = identity.org.slug
  const userId = await personOf(call)
  const seat = (await listConnectorSeats(db, identity, { connector })).seats.find((candidate) => candidate.user.id === userId)
  if (!seat) throw new PlatformError("not_found", `user ${userId} has no seat of ${connector} in ${org}. See them with admin_connector {"op": "seats"}.`)
  const name = seat.user.name
  const target = `seat:${connector}/${userId}`
  if (call.input.confirm !== true) {
    const account = seat.linked ? `${name} has a linked ${connector} account, which stops at once` : `${name} has no linked ${connector} account`
    const head = `About to remove the seat of ${name} on ${connector} in ${org}: ${account}. Their ${connector} accounts in ${org} are disabled (seat_removed), the ids no account uses any more are queued for deletion at the third party, and ${name} can no longer connect one.`
    return { text: [head, nothingWas("removed")].join("\n"), target, nextActions: [] }
  }
  const removal = await removeConnectorSeat(db, identity, { connector, userId })
  const released = plural(removal.releasedLinkedIds.length, "id", "ids")
  const text = `Seat of ${name} on ${connector} removed in ${org}: their ${connector} accounts there are disabled; ${released} queued for deletion at the third party.`
  return { text, data: { removal: { user_id: removal.userId, released_linked_ids: removal.releasedLinkedIds } }, target, nextActions: AFTER }
}

const onConnector = { org: orgSlugSchema, connector: connectorRefSchema.shape.connector }
/** Une personne, brute : son email, résolu parmi les membres, ou son identifiant, que le service contrôle. */
const person = z.string().max(320)
const notMember = "not_found: No member of <org> has the email <email>. Invite them first from the web app (Équipes). By user id: No member <id> in <org>."
const noSeats = "not_enabled: <connector> has no seats at <org> in this application. Ask whoever runs this application to open them."
const missing = "internal: Internal error. Retry once; if it fails again, report it to the platform developers. (The host's limits name no ceiling for <connector> at <org>; nothing was written.)"

export const SEAT_OPS: OpTable = {
  seats: {
    schema: z.object(onConnector),
    org: "target",
    twoStep: false,
    summary:
      "Lists the designated seats of a connector paid by the host's key: the host's ceiling, who is designated (in order, since when, by whom, linked or not, within the ceiling or not) and the linked accounts.",
    example: { org: "acme", connector: "messaging" },
    refusals: [],
    run: seatsOp,
  },
  assign_seat: {
    schema: z.object({ ...onConnector, person }),
    org: "target",
    twoStep: false,
    summary:
      "Designates a member of the organisation, by email or user id, on a connector with seats: among the first designations up to the host's ceiling, they connect their account. Already designated: nothing changes.",
    example: { org: "acme", connector: "messaging", person: "lea.bernard@acme.test" },
    refusals: [
      notMember,
      "forbidden: <org> is limited to <max> <connector> seats. (A platform team member with a platform access passes it: the designation is then beyond the ceiling and cannot connect.)",
      noSeats,
      missing,
    ],
    run: assignSeat,
  },
  remove_seat: {
    schema: z.object({ ...onConnector, person, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary:
      "Removes the seat of a person, by email or user id: their accounts of the connector in the organisation are disabled, and the ids no account uses any more are queued for deletion at the third party.",
    example: { org: "acme", connector: "messaging", person: "lea.bernard@acme.test" },
    refusals: [notMember, "not_found: user <id> has no seat of <connector> in <org>."],
    run: removeSeat,
  },
}
