// Accès plateforme d'une organisation (E08-S02, AC19 ; fiche D2, H73) : accorder un accès à un
// collègue de l'équipe plateforme, révoquer un accès en cours. L'accès est une ligne datée, avec son
// auteur, révoquée par une date, jamais supprimée. Sans ce module, un collègue n'entrerait dans une
// organisation que par l'outillage.
//
// Repris d'Oto (`db/schema/entitlements.py` l. 18-35) : la ligne datée, son auteur, sa révocation
// datée ; retiré : les droits commerciaux.
//
// Face SQL (E01-S10, lot d2) : une fonction de la base clôt l'accès d'avant et ouvre le neuf en une instruction.
import { grantAccessSchema, platformAccessSchema } from "../../schemas"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { listPlatformAccess, revokePlatformAccess } from "../members"
import { refuseWhileBlocked } from "../staff-seat"
import { findStaff, requireStaffAdmin } from "./context"

/** Un accès ouvert, ses dates en texte comme PostgREST les rendait (`to_json`). */
type GrantRow = { id: string; granted_at: string; expires_at: string; renewed: boolean }

/** Ce que rend un accès ouvert : sa fin, et s'il en a remplacé un, en cours ou échu. */
export type GrantedAccess = { id: string; email: string; grantedAt: string; expiresAt: string; renewed: boolean }

/**
 * Accorde ou renouvelle un accès plateforme (AC19, N13 ; `acces-de-l-equipe-plateforme.md`) : 7 jours, avec un motif.
 * L'appelant administre l'organisation comme membre de l'équipe plateforme, le destinataire en est ; décidés avant
 * l'écriture, `open_platform_access` n'en étant que la seconde barrière. L'accès d'avant est clos et une ligne neuve
 * ouverte, dans la même instruction : chaque période garde son auteur, son motif et ses dates.
 */
export async function grantAccess(db: PlatformDb, identity: Identity, input: unknown): Promise<GrantedAccess> {
  const parsed = grantAccessSchema.pick({ email: true, reason: true }).safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  requireStaffAdmin(identity, "grant_access")
  const { email, reason } = parsed.data
  const colleague = await findStaff(db, email)
  const [granted] = await inTransaction(db, "grantAccess: open_platform_access", async (sql) => {
    await refuseWhileBlocked(sql, identity)
    return sql<GrantRow[]>`
    select id, to_json(granted_at) #>> '{}' as granted_at, to_json(expires_at) #>> '{}' as expires_at, renewed
      from platform.open_platform_access(${identity.org.id}, ${colleague.userId}, ${reason})`
  })
  if (!granted) throw new PlatformError("internal", "Internal error.")
  return { id: granted.id, email, grantedAt: granted.granted_at, expiresAt: granted.expires_at, renewed: granted.renewed }
}

/**
 * Révoque l'accès en cours d'une personne, en deux temps (AC19) : retrouvé par `listPlatformAccess`,
 * révoqué par `revokePlatformAccess` d'E05-S03, qui décident leur droit (administrateur ou équipe
 * plateforme, fiche D2). Son propre accès se révoque aussi (`own`).
 */
export async function revokeAccess(
  db: PlatformDb,
  identity: Identity,
  input: unknown,
): Promise<{ email: string; grantedAt: string; grantedBy: string | null; own: boolean; revoked: boolean }> {
  const parsed = platformAccessSchema.pick({ email: true, confirm: true }).safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { email, confirm } = parsed.data
  const { accesses } = await listPlatformAccess(db, identity)
  const access = accesses.find((candidate) => candidate.open && candidate.email?.toLowerCase() === email)
  if (!access) throw new PlatformError("not_found", `${email} has no platform access to ${identity.org.slug} in progress.`)
  const summary = { email, grantedAt: access.grantedAt, grantedBy: access.grantedByName, own: access.userId === identity.user.id }
  if (confirm !== true) return { ...summary, revoked: false }
  await revokePlatformAccess(db, identity, access.id)
  return { ...summary, revoked: true }
}
