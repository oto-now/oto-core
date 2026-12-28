// Opérations d'`admin_connector` sur les sièges désignés d'un connecteur à clé de l'hôte (`connecteurs-et-comptes.md`
// § Compte de l'hôte et compte rattaché, Sièges désignés) : les lire, désigner un membre, retirer une désignation, dans
// l'organisation visée, sous l'accès plateforme en cours (`resolveAdminOrg`), comme toute opération `target`. Aucun droit
// ni plafond ne se décide ici : `listConnectorSeats`, `assignConnectorSeat` et `removeConnectorSeat` décident, et leur
// refus est rendu tel quel ; au plafond, l'équipe plateforme est refusée comme tout administrateur (un siège est un coût
// de l'hôte). Désigner et retirer ne lisent les capacités de l'hôte qu'une fois (`connectorDesignations`). Retirer est en
// deux temps : la personne perd le compte qu'elle a branché. Sans ce module, la mise en place des sièges d'une
// organisation ne passerait que par l'écran de son administrateur.
import * as z from "zod/v4"
import { connectorRefSchema, orgSlugSchema, type ConnectorSeat, type ConnectorSeats } from "../../../schemas"
import { findMember } from "../../../server/admin/context"
import { assignConnectorSeat, connectorDesignations, listConnectorSeats, removeConnectorSeat } from "../../../server/connectors/seats"
import { PlatformError } from "../../../server/errors"
import { orgLimitsRegistered, seatsConnector } from "../../../server/limits"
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

/** Qui branche un compte parmi les désignations, d'après le plafond. */
function connects(max: number): string {
  if (max === 0) return "The ceiling is 0: no designation connects an account."
  if (max === 1) return "Only the first designation connects an account."
  return `Only the first ${max} designations, in this order, connect an account.`
}

/**
 * L'en-tête de la liste sans plafond lu (`max: null`), selon sa cause : un connecteur qui ne peut avoir de sièges
 * (inconnu, ou sans compte rattaché sur la clé de l'hôte), aucune source de limites dans l'application, ou une source qui
 * ne donne pas sa clé.
 */
function withoutCeiling(connector: string, org: string, linked: string): string {
  if (!seatsConnector(connector)) {
    return `${connector} is not a connector with seats in this application: it does not exist, or has no linked accounts on the application's key. See the connectors with admin_connector {"op": "catalogue"}.`
  }
  if (!orgLimitsRegistered()) return `This application gives no seats (no host limits are registered): designating is refused. ${linked} of ${connector} in ${org}.`
  return `The host's limits for ${org} give no seat ceiling for ${connector} (max: null): designating is refused until the host gives one; listing and removing still work. ${linked} of ${connector} in ${org}.`
}

async function seatsOp(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const connector = String(call.input.connector)
  const org = identity.org.slug
  const seats = await listConnectorSeats(call.deps.db, identity, { connector })
  const linked = plural(seats.linked, "linked account", "linked accounts")
  // Un nom inconnu, ou un connecteur sans sièges, que rien ne désigne : un refus, jamais une liste vide.
  if (seats.max === null && seats.used === 0 && !seatsConnector(connector)) {
    throw new PlatformError("not_found", withoutCeiling(connector, org, linked))
  }
  const head =
    seats.max === null
      ? withoutCeiling(connector, org, linked)
      : `${connector} in ${org}: ${seats.used} of ${plural(seats.max, "seat", "seats")} designated, ${linked} (active and linked at the third party). ${connects(seats.max)}`
  const lines = seats.seats.length === 0 ? ["No one is designated."] : listLines(seats.seats, (seat) => seatLine(seats, seat, seats.seats.indexOf(seat)))
  return { text: [head, ...lines].join("\n"), data: { seats: seatsData(connector, seats) }, target: `seats:${connector}`, nextActions: ["admin_connector assign_seat"] }
}

async function assignSeat(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const connector = String(call.input.connector)
  const org = identity.org.slug
  const userId = await personOf(call)
  // Les désignations d'avant, sans le plafond : seul `assignConnectorSeat` lit les capacités de l'hôte.
  const before = (await connectorDesignations(db, identity, { connector })).some((seat) => seat.user.id === userId)
  const seats = await assignConnectorSeat(db, identity, { connector, userId })
  const name = seats.seats.find((seat) => seat.user.id === userId)?.user.name ?? `user ${userId}`
  const output = { data: { seats: seatsData(connector, seats) }, target: `seat:${connector}/${userId}`, nextActions: AFTER }
  if (before) return { ...output, text: `${name} is already designated on ${connector} in ${org}; nothing changed.` }
  const counted = seats.max === null ? "" : ` (${seats.used} of ${plural(seats.max, "seat", "seats")})`
  return { ...output, text: `${name} is designated on ${connector} in ${org}${counted}: they can now connect their ${connector} account.` }
}

async function removeSeat(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const connector = String(call.input.connector)
  const org = identity.org.slug
  const userId = await personOf(call)
  const seat = (await connectorDesignations(db, identity, { connector })).find((candidate) => candidate.user.id === userId)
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
    reads: true,
    summary:
      "Lists the designated seats of a connector paid by the host's key: the host's ceiling, who is designated (in order, since when, by whom, linked or not, within the ceiling or not) and the linked accounts.",
    example: { org: "acme", connector: "messaging" },
    refusals: [
      "not_found: <connector> is not a connector with seats in this application: it does not exist, or has no linked accounts on the application's key.",
    ],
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
      "forbidden: <org> is limited to <max> <connector> seats. (The platform team does not pass it: a seat is a cost of the host.)",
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
