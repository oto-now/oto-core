// Opérations d'`admin_connector` sur les comptes personnels des membres partis (droits d'accès, § Partage d'un compte de
// connecteur, Départ ; décidé par Alexis le 15/12/2026) : les lister avec leurs partages, en supprimer un en deux temps,
// et trouver le compte dont `remove_account_rule` retire une règle. Aucun droit ne se décide ici : `listDepartedAccounts`,
// `deleteAccount` et `removeAccountRule` décident le leur, et leur refus est rendu tel quel.
import * as z from "zod/v4"
import { createAccountSchema, orgSlugSchema, type DepartedAccountView } from "../../../schemas"
import { isOrgAdmin } from "../../../server/access"
import { ownerWords, pickAccount } from "../../../server/admin/context"
import { listOrgAccounts } from "../../../server/connectors/accounts"
import { deleteAccount, listDepartedAccounts } from "../../../server/connectors/departed-accounts"
import { listLines, nothingWas, targetOf, type AdminOutput, type OpCall, type OpTable } from "../ops"

/** Le refus de deux comptes de même libellé, commun aux opérations qui nomment un compte. */
export const ACCOUNT_HOMONYMS = "ambiguous_account: Several accounts are labelled <label> in <org>: <list with ids>. Ask which one is meant, then name it by its id."

/** Le propriétaire d'un compte d'un membre parti, tel qu'une ligne ou un refus le dit : jamais son nom, que l'annuaire ne garde plus. */
const FORMER_MEMBER = "personal, former member"

/**
 * Le compte dont retirer une règle : parmi ceux que l'appelant voit et, pour un administrateur, les comptes personnels
 * des membres partis, dont il retire les partages sans s'en servir (`removeAccountRule` décide).
 */
export async function ruleAccount(call: OpCall): Promise<{ id: string; label: string }> {
  const { db } = call.deps
  const identity = targetOf(call)
  const visible = (await listOrgAccounts(db, identity)).map((account) => ({ id: account.id, label: account.label, owner: ownerWords(account.owner) }))
  const departed = isOrgAdmin(identity) ? await listDepartedAccounts(db, identity) : []
  const former = departed.filter((account) => !visible.some((seen) => seen.id === account.id)).map((account) => ({ id: account.id, label: account.label, owner: FORMER_MEMBER }))
  return pickAccount([...visible, ...former], identity, { label: String(call.input.account) }, { owner: (account) => account.owner })
}

/** « team Support (read) », « Léa Roux (write) », « the whole organisation (read) ». */
function shareWords(share: DepartedAccountView["shares"][number]): string {
  const who = share.subject.kind === "org" ? "the whole organisation" : share.subject.kind === "team" ? `team ${share.subject.name}` : share.subject.name
  return `${who} (${share.level})`
}

const sharesText = (shares: DepartedAccountView["shares"]) => (shares.length === 0 ? "not shared" : `shared with ${shares.map(shareWords).join(", ")}`)

async function departedAccounts(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const accounts = await listDepartedAccounts(call.deps.db, identity)
  if (accounts.length === 0) return { text: `${identity.org.slug} has no account of a former member.`, data: { accounts: [] }, target: null, nextActions: [] }
  const head = `Personal accounts of former members of ${identity.org.slug}: they serve no one. You may remove their shares or delete them, never use them; until deleted, each comes back to its owner if they rejoin.`
  const line = (account: DepartedAccountView) => `- ${account.label} · ${account.connector} · ${account.status} · ${sharesText(account.shares)}`
  const text = [head, ...listLines(accounts, line)].join("\n")
  return { text, data: { accounts }, target: null, nextActions: ["admin_connector remove_account_rule", "admin_connector delete_account"] }
}

async function deleteAccountOp(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const words = { one: "account of a former member", many: "Accounts of former members" }
  const account = pickAccount(await listDepartedAccounts(db, identity), identity, { label: String(call.input.account) }, { owner: () => FORMER_MEMBER, words })
  const output = { data: { accounts: [account] }, target: `account:${account.label}` }
  if (call.input.confirm !== true) {
    const head = `About to delete account ${account.label} (${account.connector}) of a former member, with its key and its shares (${sharesText(account.shares)}): it will not come back if its owner rejoins.`
    return { ...output, text: [head, nothingWas("deleted")].join("\n"), nextActions: [] }
  }
  const deleted = await deleteAccount(db, identity, account.id)
  return { ...output, text: `Account « ${deleted.label} » of a former member deleted, with its key and its shares.`, nextActions: ["admin_connector departed_accounts"] }
}

const onAccount = { org: orgSlugSchema, account: createAccountSchema.shape.label }

export const DEPARTED_ACCOUNT_OPS: OpTable = {
  departed_accounts: {
    schema: z.object({ org: orgSlugSchema }),
    org: "target",
    twoStep: false,
    reads: true,
    summary:
      "Lists the personal accounts of former members, with their shares: they serve no one. An administrator removes their shares (remove_account_rule) or deletes them (delete_account), never uses them.",
    example: { org: "acme" },
    refusals: ["forbidden: Only an administrator of <org> can see the accounts of former members."],
    run: departedAccounts,
  },
  delete_account: {
    schema: z.object({ ...onAccount, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary: "Deletes the personal account of a former member, with its key and its shares: it will not come back if its owner rejoins. No other account is deleted.",
    example: { org: "acme", account: "Mail Direction" },
    refusals: [
      "not_found: No account of a former member labelled <label> in <org>. Accounts of former members: <list>.",
      ACCOUNT_HOMONYMS,
      "forbidden: Only an administrator of <org> can see the accounts of former members.",
      "forbidden: The owner of « <label> » is a member again: only they manage it.",
    ],
    run: deleteAccountOp,
  },
}
