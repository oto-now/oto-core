// La garde des sièges au branchement (`connecteurs-et-comptes.md` § Compte de l'hôte et compte rattaché) : pour un
// connecteur dont l'hôte vend des sièges dans l'organisation (`host_seats_max`, `limits.ts`), seule une personne qui
// tient un siège valide a un compte rattaché actif. Valide : désignée par un administrateur (`connector_seats`,
// `seats.ts`), et parmi les `max` premières désignations, rangées par date puis personne (l'ordre que garde
// `syncHostSeats`) : un plafond abaissé sans mise au plafond ne laisse pas brancher les désignations en trop. Lue au
// départ d'un branchement (`startHostedLink`, avant tout appel au tiers), au retour (`platform.link_hosted_account`,
// sous verrou) et à la réactivation d'un compte relié (`enableAccount`). Sans source de limites enregistrée, rien n'est
// lu : pas de sièges. Une source enregistrée qui répond sans `host_seats_max` pour un connecteur à sièges (abonnement
// introuvable, cache vide) refuse en `internal`, comme `syncHostSeats` : une clé absente n'ouvre pas le connecteur à
// tous. Sans ce module, un hôte paierait le compte de quiconque passe le lien hébergé.
import { declaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { OrgLimits } from "../../schemas"
import { orgLimits, orgLimitsRegistered, seatsConnector } from "../limits"
import type { Tx } from "../sql"
import { askAdministrators } from "./adoption"

/**
 * Le plafond de sièges de l'hôte pour ce connecteur dans des capacités déjà lues ; `null` : le connecteur n'a pas de
 * sièges (aucune source de limites enregistrée, ou un connecteur qui ne peut en avoir). Une source enregistrée qui répond
 * sans `host_seats_max` pour un connecteur à sièges : `internal`, avec une ligne au journal du serveur, avant toute
 * écriture ; jamais une garde levée par une absence.
 */
export function seatsMaxIn(limits: OrgLimits, identity: Identity, connector: string): number | null {
  const max = limits.host_seats_max?.[connector]
  if (max !== undefined) return max
  if (!orgLimitsRegistered() || !seatsConnector(connector)) return null
  console.error(`[platform] seat guard: the host's limits for ${identity.org.slug} have no host_seats_max for ${connector}`)
  throw new PlatformError("internal", "Internal error.")
}

/** Le plafond de sièges de l'hôte pour ce connecteur dans l'organisation, lu chez l'hôte (`seatsMaxIn`). */
export async function seatCeiling(identity: Identity, connector: string): Promise<number | null> {
  return seatsMaxIn(await orgLimits(identity.org), identity, connector)
}

/**
 * Vrai si `userId` tient un siège valide du connecteur dans l'organisation, lu par `platform.holds_host_seat` sous sa
 * ligne de membre partagée jusqu'à la fin de la transaction (rôle du serveur) : un retrait de la désignation en cours
 * finit avant la lecture, un retrait suivant attend la transaction qui a lu.
 */
export async function holdsSeatIn(sql: Tx, seat: { orgId: string; userId: string; connector: string; max: number }): Promise<boolean> {
  const [row] = await sql<{ held: boolean }[]>`
    select platform.holds_host_seat(${seat.orgId}::uuid, ${seat.userId}::uuid, ${seat.connector}, ${seat.max}::integer) as held`
  return row?.held === true
}

/**
 * Le refus de la personne connectée sans siège valide (`forbidden`, `reason` et `refusal` : `seat_required`, la seconde
 * pour l'adresse de retour du branchement), qui nomme les administrateurs à qui demander, par leur nom seulement. Un
 * compte personnel n'est géré que par sa personne : celle qui branche ou réactive est toujours celle du siège.
 */
export async function seatRequired(db: PlatformDb, identity: Identity, connector: string): Promise<PlatformError> {
  const { who, admins } = await askAdministrators(db, identity)
  const label = declaredConnector(connector)?.definition.label ?? connector
  const message = `You have no seat for ${label} in ${identity.org.name}: ask ${who} to assign you one.`
  return new PlatformError("forbidden", message, { reason: "seat_required", refusal: "seat_required", administrators: admins })
}

/**
 * Refuse la personne connectée sans siège valide d'un connecteur à sièges (`seatsMax`, lu par l'appelant dans les
 * capacités de l'hôte) ; rien quand le connecteur n'a pas de sièges, sans lecture de la base.
 */
export async function requireSeat(db: PlatformDb, identity: Identity, connector: string, seatsMax: number | null): Promise<void> {
  if (seatsMax === null) return
  const held = await inTransaction(
    db,
    "requireSeat: holds_host_seat",
    (sql) => holdsSeatIn(sql, { orgId: identity.org.id, userId: identity.user.id, connector, max: seatsMax }),
    "server",
  )
  if (!held) throw await seatRequired(db, identity, connector)
}
