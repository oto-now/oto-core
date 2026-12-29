// La garde des sièges au branchement (`connecteurs-et-comptes.md` § Compte de l'hôte et compte rattaché) : pour un
// connecteur dont l'hôte vend des sièges dans l'organisation (`host_seats_max`, `limits.ts`), seule une personne qui
// tient un siège valide a un compte rattaché actif. Valide : désignée par un administrateur (`connector_seats`,
// `seats.ts`), et parmi les `max` premières désignations, rangées par date puis personne (l'ordre que garde
// `syncHostSeats`) : un plafond abaissé sans mise au plafond ne laisse pas brancher les désignations en trop. Lue au
// départ d'un branchement (`startHostedLink`, avant tout appel au tiers), au retour (`platform.link_hosted_account`,
// sous verrou), à la réactivation d'un compte relié (`enableAccount`) et à chaque appel servi par ce compte
// (`liveCredential`, `seatOfCall`). Sans source de limites enregistrée, rien n'est
// lu : pas de sièges. Une source enregistrée qui répond sans `host_seats_max` pour un connecteur à sièges (abonnement
// introuvable, cache vide) refuse en `internal`, comme `syncHostSeats` : une clé absente n'ouvre pas le connecteur à
// tous. Une source enregistrée donne donc un nombre pour chaque connecteur à sièges, 0 pour le fermer : elle ne peut
// plus le dire « ouvert sans désignation ». Sans ce module, un hôte paierait le compte de quiconque passe le lien hébergé.
import { declaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { OrgLimits } from "../../schemas"
import { hostSeatsMaxIn, orgLimits } from "../limits"
import type { Tx } from "../sql"
import { askAdministrators } from "./adoption"

/**
 * Le plafond de sièges de l'hôte pour ce connecteur dans des capacités déjà lues (`hostSeatsMaxIn`) ; `null` : le
 * connecteur n'a pas de sièges (aucune source de limites enregistrée, ou un connecteur qui ne peut en avoir). Une source
 * enregistrée qui répond sans `host_seats_max` pour un connecteur à sièges : `internal`, avec une ligne au journal du
 * serveur, avant toute écriture ; jamais une garde levée par une absence.
 */
export function seatsMaxIn(limits: OrgLimits, identity: Identity, connector: string): number | null {
  const max = hostSeatsMaxIn(limits, identity.org, connector, "seat guard")
  if (max === "missing") throw new PlatformError("internal", "Internal error.")
  return max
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
 * compte personnel n'est géré que par sa personne : celle qui branche ou réactive est toujours celle du siège. `lent` :
 * le libellé du compte qu'une autre personne a partagé avec l'appelant ; le siège qui manque est celui de cette personne.
 */
export async function seatRequired(db: PlatformDb, identity: Identity, connector: string, lent?: string): Promise<PlatformError> {
  const { who, admins } = await askAdministrators(db, identity)
  const label = declaredConnector(connector)?.definition.label ?? connector
  const message =
    lent === undefined
      ? `You have no seat for ${label} in ${identity.org.name}: ask ${who} to assign you one.`
      : `The owner of account « ${lent} » has no seat for ${label} in ${identity.org.name}: ask ${who} to assign them one.`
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

/**
 * Le rang du siège de la propriétaire du compte `a` parmi les désignations de son organisation pour ce connecteur (1 pour
 * la première), 0 sans désignation : dans l'ordre de `platform.holds_host_seat` (date puis personne). Une colonne de plus
 * d'une lecture d'`accounts a`, sous la session de l'appelant : les membres lisent les désignations.
 */
export const seatRank = (sql: Tx) => sql`(
  select count(*)::integer from platform.connector_seats mine
    join platform.connector_seats s on s.org_id = mine.org_id and s.connector = mine.connector and (s.assigned_at, s.user_id) <= (mine.assigned_at, mine.user_id)
   where mine.org_id = a.org_id and mine.connector = a.connector and mine.user_id = a.owner_user_id)`

/**
 * Le siège exigé à chaque appel servi par un compte rattaché : lit le plafond chez l'hôte (`orgLimits`) et rend le
 * contrôle du rang (`seatRank`) de la propriétaire du compte ; `null` quand le connecteur n'a pas de sièges. Le plafond
 * se lit à l'appel, comme la désignation : la valeur du moment chez l'hôte est celle qui vaut. Une source en panne ou sans la clé du connecteur refuse l'appel (`internal`, `seat_unread`), et le
 * refus dit de réessayer, jamais de demander un siège.
 */
export async function seatOfCall(identity: Identity, connector: string): Promise<((rank: number) => boolean) | null> {
  const max = await orgLimits(identity.org)
    .then((limits) => seatsMaxIn(limits, identity, connector))
    .catch(() => {
      // La cause est déjà au journal du serveur (`orgLimits`, `hostSeatsMaxIn`).
      const label = declaredConnector(connector)?.definition.label ?? connector
      throw new PlatformError("internal", `The seats for ${label} could not be checked: nothing was sent. Retry in a moment.`, { reason: "seat_unread" })
    })
  return max === null ? null : (rank) => rank >= 1 && rank <= max
}
