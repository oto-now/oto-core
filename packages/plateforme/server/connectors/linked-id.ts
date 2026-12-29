// L'identifiant chez le tiers d'un compte rattaché, au moment d'un appel (`connecteurs-et-comptes.md` § Compte de l'hôte
// et compte rattaché), et le siège de sa propriétaire, lus ensemble par `liveCredential` (`account-secret.ts`), donc pour
// tout ce qui se sert du compte : `call`, `read`, un travail en tâche de fond à son exécution, le test du compte.
// Un seul module pour les deux, pour que rien n'ouvre un compte rattaché sans avoir vérifié le siège.
import type { DeclaredAccess } from "../catalog/connector-source"
import { inTransaction, PlatformError } from "../errors"
import type { MarkRemedy } from "./account-marker"
import type { CallAccount } from "./account-secret"
import type { ConnectWhere } from "./connect-link"
import { seatOfCall, seatRank, seatRequired } from "./seat-guard"

/**
 * L'identifiant chez le tiers du compte d'un connecteur à `accountIdentity` (`linked_id`), lu par
 * `platform.account_linked_id` (jamais accordé en lecture à `authenticated`) et recontrôlé contre le motif déclaré.
 * Aucun : le compte n'est pas branché (`not_enabled`, « connect your account ») ; hors motif : à reconnecter. La même
 * lecture dit le siège de la propriétaire (`seatOfCall`), exigé d'abord : sans lui, reconnecter ne servirait à rien.
 */
export async function linkedIdOf({ db, identity }: ConnectWhere, account: CallAccount, declared: DeclaredAccess, refuse: MarkRemedy["refuse"]): Promise<string> {
  const accountIdentity = declared.definition.accountIdentity
  if (!accountIdentity) {
    console.error(`[platform] liveCredential: ${declared.definition.name} has no accountIdentity`)
    throw new PlatformError("internal", "Internal error.")
  }
  const [seated, [row]] = await Promise.all([
    account.owner.kind === "user" ? seatOfCall(identity, declared.definition.name) : null,
    inTransaction(db, "liveCredential: account_linked_id", (sql) => sql<{ linked_id: string | null; seat_rank: number }[]>`
      select platform.account_linked_id(a.id) as linked_id, ${seatRank(sql)} as seat_rank from platform.accounts a where a.id = ${account.id}`),
  ])
  if (seated && !seated(row?.seat_rank ?? 0)) {
    throw await seatRequired(db, identity, declared.definition.name, account.owner.userId === identity.user.id ? undefined : account.label)
  }
  const label = declared.definition.label
  if (!row?.linked_id) throw await refuse(`Account « ${account.label} » is not connected to ${label} yet.`)
  if (!new RegExp(accountIdentity.pattern).test(row.linked_id)) {
    console.error(`[platform] connector ${declared.definition.name}: account ${account.id} has a linked id out of its pattern`)
    throw await refuse(`Account « ${account.label} » must be connected again to ${label}.`)
  }
  return row.linked_id
}
