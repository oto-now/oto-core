// Les comptes jamais partagés vus de l'administration (`droits-d-acces.md` § Compte jamais partagé) : pour un connecteur
// qui déclare `accountsNeverShared`, l'administrateur voit que le compte d'un autre existe (`listUnsharedAccounts`) et le
// débranche (`disconnectUnsharedAccount`, par `disableAccount`), sans le lire, le tester, le renommer, le réactiver ni
// appeler par lui : son niveau sur ce compte reste 0 (`accountLevelOf`). Le droit se décide ici, avant la requête ; la
// base relit que l'appelant administre l'organisation (`platform.disconnect_account`). Le compte personnel d'un membre
// parti reste à `departed-accounts.ts`, qui le supprime.
import type { UnsharedAccountView } from "../../schemas"
import { isOrgAdmin } from "../access"
import { accountsNeverShared } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { memberDirectory } from "../directory"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { requireAdmin } from "../members"
import { accountRows, type AccountRow } from "./account-rows"
import { accessOf, accountStatus } from "./accounts"
import { isClosedToCaller } from "./staff-closed"

/**
 * Un compte qu'un administrateur voit et débranche sans s'en servir : d'un connecteur dont les comptes ne se partagent
 * jamais, à un autre que lui, dont la personne est toujours membre. Un compte d'équipe ou d'organisation créé avant la
 * marque en est : il ne sert plus à personne. Jamais, pour un membre de l'équipe plateforme, celui d'un connecteur qui lui
 * est fermé chez ce client (`staff-closed.ts`).
 */
const isUnsharedOther = (identity: Identity, row: AccountRow) =>
  accountsNeverShared(row.connector) && !isClosedToCaller(identity, row.connector) && !row.owner_left && !(row.owner_kind === "user" && row.owner_user_id === identity.user.id)

/**
 * Les comptes jamais partagés des autres (`GET admin/accounts/unshared`, `admin_connector unshared_accounts`),
 * désactivés compris, triés par libellé : à l'administrateur seul (`forbidden` sinon). Ni secret, ni réglages, ni
 * description, ni partages.
 */
export async function listUnsharedAccounts(db: PlatformDb, identity: Identity): Promise<UnsharedAccountView[]> {
  requireAdmin(identity, "see the accounts of other members that are never shared")
  const rows = (await inTransaction(db, "listUnsharedAccounts: accounts", (sql) => accountRows(sql, identity.org.id))).filter((row) => isUnsharedOther(identity, row))
  if (rows.length === 0) return []
  const names = new Map((await memberDirectory(db, identity.org.id)).map((person) => [person.userId, person.name]))
  const ownerName = (row: AccountRow) => (row.owner_kind === "user" ? (names.get(row.owner_user_id ?? "") ?? null) : row.team_name)
  return rows
    .map((row): UnsharedAccountView => ({
      id: row.id,
      label: row.label,
      connector: row.connector,
      ...accessOf(row),
      status: accountStatus(row.status),
      owner: { kind: row.owner_kind === "user" || row.owner_kind === "team" ? row.owner_kind : "org", name: ownerName(row) },
      createdAt: new Date(row.created_at).toISOString(),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "fr"))
}

/**
 * Débranche le compte jamais partagé d'un autre, pour l'administrateur : `disabled`, plus aucun appel ne le résout, sa
 * clé ou son branchement gardé pour sa personne, qui seule le réactive. `null`, rien d'écrit : ce n'est pas un tel compte,
 * ou l'appelant n'administre pas ; `disableAccount` décide alors comme pour tout compte. Déjà désactivé : rien n'est
 * écrit. La base qui refuse après la décision est un conflit.
 */
export async function disconnectUnsharedAccount(db: PlatformDb, identity: Identity, id: string): Promise<AccountRow | null> {
  if (!isOrgAdmin(identity)) return null
  const [row] = await inTransaction(db, "disconnectUnsharedAccount: accounts", (sql) => accountRows(sql, identity.org.id, { id }))
  if (!row || !isUnsharedOther(identity, row)) return null
  if (row.status === "disabled") return row
  const [{ disconnected }] = await inTransaction(
    db,
    "disconnectUnsharedAccount: disconnect_account",
    (sql) => sql<{ disconnected: boolean }[]>`select platform.disconnect_account(${id}) as disconnected`,
    "server",
  )
  if (!disconnected) {
    console.error(`[platform] disconnectUnsharedAccount: account ${id} not disabled`)
    throw new PlatformError("conflict", `Account « ${row.label} » changed meanwhile. Reload it and retry.`)
  }
  return row
}
