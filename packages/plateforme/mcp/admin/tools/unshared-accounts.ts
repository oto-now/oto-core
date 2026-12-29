// Opérations d'`admin_connector` sur les comptes jamais partagés (droits d'accès, § Compte jamais partagé) : lister ceux
// des autres, trouver celui que `disable_account` débranche ou dont `add_account_rule` se fait refuser la règle. Aucun
// droit ne se décide ici : `listUnsharedAccounts`, `disableAccount` et `setAccountRule` décident le leur, et leur refus
// est rendu tel quel.
import * as z from "zod/v4"
import { orgSlugSchema, type AccountView, type UnsharedAccountView } from "../../../schemas"
import { isOrgAdmin } from "../../../server/access"
import { ownerWords, pickAccount } from "../../../server/admin/context"
import { listOrgAccounts } from "../../../server/connectors/accounts"
import { listUnsharedAccounts } from "../../../server/connectors/unshared-accounts"
import { listLines, targetOf, type AdminOutput, type OpCall, type OpTable } from "../ops"

/** Un compte que nomme une opération : visible de l'appelant (`view`), ou jamais partagé, à un autre (`unshared`). */
export type NamedAccount = { id: string; label: string; connector: string; status: AccountView["status"]; owner: string } & (
  | { view: AccountView; unshared?: undefined }
  | { unshared: UnsharedAccountView; view?: undefined }
)

const unsharedOwner = ({ owner }: UnsharedAccountView): string =>
  owner.kind === "org" ? "organisation, serves no one" : owner.kind === "team" ? `team ${owner.name ?? "?"}, serves no one` : `personal, ${owner.name ?? "?"}`

/** Le compte que nomme l'opération : parmi ceux que l'appelant voit et, pour un administrateur, les comptes jamais partagés des autres. */
export async function namedAccount(call: OpCall): Promise<NamedAccount> {
  const { db } = call.deps
  const identity = targetOf(call)
  const visible = (await listOrgAccounts(db, identity)).map((view): NamedAccount => ({ id: view.id, label: view.label, connector: view.connector, status: view.status, owner: ownerWords(view.owner), view }))
  const others = isOrgAdmin(identity) ? await listUnsharedAccounts(db, identity) : []
  const unshared = others.map((account): NamedAccount => ({ id: account.id, label: account.label, connector: account.connector, status: account.status, owner: unsharedOwner(account), unshared: account }))
  return pickAccount([...visible, ...unshared], identity, { label: String(call.input.account) }, { owner: (account) => account.owner })
}

/** Ce que débrancher le compte d'une autre personne ne fait pas ; vide pour le sien, celui d'une équipe ou de l'organisation. */
export function notABan({ view, unshared, connector }: NamedAccount, callerId: string): string {
  const someoneElses = view ? view.owner.kind === "user" && view.owner.userId !== callerId : unshared.owner.kind === "user"
  return someoneElses
    ? ` This is not a ban: its owner can connect it again. To prevent it, remove their seat (a connector with seats), block ${connector} for the organisation (deactivate) or remove the member. Their session stays open at ${connector}.`
    : ""
}

async function unsharedAccounts(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const accounts = await listUnsharedAccounts(call.deps.db, identity)
  if (accounts.length === 0) return { text: `${identity.org.slug} has no account of another member that is never shared.`, data: { accounts: [] }, target: null, nextActions: [] }
  const head = `Accounts of other members of ${identity.org.slug} that are never shared: only their owner uses them. You may disable them, never use, read or share them.`
  const line = (account: UnsharedAccountView) => `- ${account.label} · ${account.connector} · ${unsharedOwner(account)} · ${account.status}`
  return { text: [head, ...listLines(accounts, line)].join("\n"), data: { accounts }, target: null, nextActions: ["admin_connector disable_account"] }
}

export const UNSHARED_ACCOUNT_OPS: OpTable = {
  unshared_accounts: {
    schema: z.object({ org: orgSlugSchema }),
    org: "target",
    twoStep: false,
    reads: true,
    summary:
      "Lists the accounts of other members for the connectors whose accounts are never shared: owner and state only. An administrator disables them (disable_account), never uses, reads or shares them.",
    example: { org: "acme" },
    refusals: ["forbidden: Only an administrator of <org> can see the accounts of other members that are never shared."],
    run: unsharedAccounts,
  },
}
