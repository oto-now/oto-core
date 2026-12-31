// « Refermer et révoquer » (`application-oauth-d-une-organisation.md` § L'ouverture) : une fois un connecteur refermé à une
// organisation, les autorisations de ses comptes retirées chez le tiers, à la demande de l'équipe plateforme, sous les
// verrous d'une déconnexion et par l'application qui a connecté chaque compte. La révocation confirmée, ou l'autorisation
// tenue ailleurs, le compte perd ses jetons et reste à reconnecter, avec ses partages ; sinon il les garde, de quoi la
// redemander. Sans ce module, refermer laisserait ces autorisations vivantes chez le tiers. Des nombres, aucun compte nommé.
import { declaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { changedMeanwhile, inTransaction, isPlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { consentOf, revokeAndRemove, type GrantSession, type Opened } from "./disconnect"
import { requireStaff } from "./opening-changes"
import { isOnOpening } from "./openings"
import { requireRevocable } from "./staff-closed"

/** Ce qu'a donné la révocation : autorisations retirées, comptes vidés dont l'autorisation est tenue ailleurs, comptes qui gardent la leur sans confirmation. */
export type ClosedGrants = { revoked: number; kept: number; left: number }

type ClosedAccount = Opened & { id: string; access: string | null }

const WITHDRAWN = "its authorization was withdrawn when the connector was closed"

/** Les comptes d'un connecteur refermé, chiffrés compris : la base les refuse à toute autre personne, et tant qu'il est ouvert. */
const closedAccounts = (sql: Tx, orgId: string, connector: string) => sql<ClosedAccount[]>`
  select id, access, provider_grant, secret, token, shared, application_id from platform.opened_accounts(${orgId}, ${connector}, true)`

/**
 * Révoque les autorisations des comptes d'un connecteur que `closeConnector` vient de refermer ; se relance tant qu'il en
 * reste. D'un connecteur ouvert à tous, seuls les comptes connectés par l'application de l'organisation : les autres servent
 * encore. Un compte qu'un autre geste tient compte parmi ceux qui restent. Refusé pour un connecteur fermé à l'équipe
 * plateforme (`requireRevocable`), que la base refuse aussi.
 */
export async function revokeClosed(db: PlatformDb, identity: Identity, connector: string): Promise<ClosedGrants> {
  requireStaff(identity)
  requireRevocable(identity, connector)
  const orgId = identity.org.id
  const grants: GrantSession = {
    transaction: (service, fn) => inTransaction(db, service, fn, "server"),
    read: async (sql, id) => (await closedAccounts(sql, orgId, connector)).find((account) => account.id === id) ?? null,
  }
  const accounts = await inTransaction(db, "revokeClosed: opened_accounts", (sql) => closedAccounts(sql, orgId, connector), "server")
  const counts: ClosedGrants = { revoked: 0, kept: 0, left: 0 }
  for (const row of accounts.filter((account) => isOnOpening(connector) || account.application_id !== null)) {
    const { id } = row
    const account = consentOf(declaredConnector(connector), false, { id, connector, access: row.access, application_id: row.application_id })
    if (!account) continue
    let kept = false
    const erasure = {
      id,
      account,
      service: "revokeClosed",
      lost: () => changedMeanwhile("revokeClosed", id, "An account changed meanwhile. Run it again."),
      async remove(sql: Tx, answer: string, opened: Opened) {
        kept = opened.provider_grant !== null && opened.shared
        if (kept || answer === "confirmed") await sql`select platform.empty_closed_account(${orgId}, ${id}, ${WITHDRAWN})`
      },
    }
    const outcome = await revokeAndRemove(grants, erasure).catch((error: unknown) => {
      if (isPlatformError(error)) return "unconfirmed" as const
      throw error
    })
    counts[kept ? "kept" : outcome === "confirmed" ? "revoked" : "left"]++
  }
  console.warn(`[platform] revokeClosed: ${connector} closed by ${identity.user.id}, ${counts.revoked} revoked, ${counts.kept} kept, ${counts.left} left`)
  return counts
}
