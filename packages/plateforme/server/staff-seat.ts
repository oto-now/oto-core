// Une place chez un client ne se prend pas par l'équipe plateforme (`docs/conception/acces-de-l-equipe-plateforme.md`) :
// aucun de ses membres ne se fait membre ni administrateur de l'organisation d'un client, ni n'y fait entrer un collègue ;
// seul un administrateur du client l'invite. Des gens du client, elle n'invite et ne promeut que le premier
// administrateur, un à la fois : le reste se demande à lui. Une organisation de l'équipe (`platform_orgs`, marquée par l'outillage) n'est
// pas concernée. Sans ce module, un accès de 7 jours se changeait en place permanente. La base en est la seconde barrière
// (`claim_org_admin`, `invitations_staff`, `members_staff_seat`).
import { PlatformError } from "./errors"
import type { Identity, MemberRole } from "./identity"
import type { Tx } from "./sql"

/** Le refus, seul texte servi : ce qui est interdit, et la voie qui reste. */
export function staffSeatRefusal(org: string): PlatformError {
  return new PlatformError(
    "forbidden",
    `${org} is the organisation of a client: a platform team member does not become its member or administrator, nor names a colleague. An administrator of ${org} can invite them; to work on it, use a platform access.`,
    { reason: "staff_seat" },
  )
}

/** Une révocation du client bloque l'équipe plateforme : ni accès ouvert, ni premier administrateur nommé. */
export async function refuseWhileBlocked(sql: Tx, identity: Identity): Promise<void> {
  const [row] = await sql`select 1 from platform.platform_access_blocks where org_id = ${identity.org.id} and lifted_at is null`
  if (!row) return
  throw new PlatformError(
    "forbidden",
    `An administrator of ${identity.org.slug} ended an access of the platform team: no colleague opens or renews one, nor names an administrator, until an administrator of ${identity.org.slug} allows it again in Équipes & accès. Ask them; do not work around it.`,
    { reason: "access_blocked" },
  )
}

/** Le refus d'inviter ou de promouvoir quelqu'un du client, hors de son premier administrateur. */
function staffInviteRefusal(org: string): PlatformError {
  return new PlatformError(
    "forbidden",
    `${org} is the organisation of a client: the platform team only names its first administrator, one at a time. Ask an administrator of ${org} to invite or promote anyone else; if the first one was invited by mistake, revoke that invitation first.`,
    { reason: "staff_invite" },
  )
}

/**
 * Refuse, quand l'appelant est de l'équipe plateforme, une place donnée chez un client à lui-même ou à un collègue, et à
 * quelqu'un du client sauf son premier administrateur.
 */
export async function refuseStaffSeat(sql: Tx, identity: Identity, person: { userId: string | null; email: string; role: MemberRole }): Promise<void> {
  if (!identity.isStaff) return
  const [row] = await sql<{ seat: boolean; invite: boolean }[]>`
    select platform.staff_seat_refused(${identity.org.id}, ${person.userId}, ${person.email}) as seat,
           platform.staff_invite_refused(${identity.org.id}, ${person.email}, ${person.role}) as invite`
  if (row?.seat !== false) throw staffSeatRefusal(identity.org.slug)
  if (row.invite !== false) await refuseWhileBlocked(sql, identity)
  if (row.invite !== false) throw staffInviteRefusal(identity.org.slug)
}

/**
 * Refuse, quand l'appelant est de l'équipe plateforme, de retirer ou de rétrograder le dernier administrateur du client :
 * un collègue administrateur, présent ou passé, ne compte pas (`guardLastAdmin` les compte tous).
 */
export async function refuseLastClientAdmin(sql: Tx, identity: Identity, person: { userId: string; name: string }): Promise<void> {
  if (!identity.isStaff) return
  const [row] = await sql<{ refused: boolean }[]>`select platform.staff_last_admin_refused(${identity.org.id}, ${person.userId}) as refused`
  if (row?.refused === false) return
  throw new PlatformError(
    "conflict",
    `${person.name} is the last administrator of ${identity.org.slug} who is not of the platform team: the platform team neither removes nor demotes them. An administrator of ${identity.org.slug} names another one first.`,
    { reason: "last_client_admin" },
  )
}
