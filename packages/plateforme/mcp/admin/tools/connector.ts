// Opérations d'`admin_connector` (E08-S06, AC7 à AC13) : catalogue, activations et comptes d'E04-S01,
// impact d'une désactivation et comptes de l'organisation d'E08-S03, règles d'un compte
// (`server/rules.ts`), comptes personnels des membres partis (`departed-accounts.ts`) ; un compte s'adresse par son
// libellé (N6), une équipe par son slug. Aucun droit ne se décide ici (H123) : chaque service décide le sien, et son refus est rendu tel quel.
import * as z from "zod/v4"
import { accountOwnerRefSchema, connectorRefSchema, createAccountSchema, orgManageWarning, orgSlugSchema, setAccountRuleSchema, type AccountView, type OrgConnector } from "../../../schemas"
import { findAccount, ownerWords, readRef, resolveRef } from "../../../server/admin/context"
import { invitationLink } from "../../../server/admin/first-admin"
import { ownerDescription } from "../../../server/admin/nodes"
import { orgHosts } from "../../../server/organisations"
import { disableAccount } from "../../../server/connectors/account-changes"
import { quotedDescription } from "../../../server/connectors/account-refusals"
import { createAccount, listOrgAccounts, markWords } from "../../../server/connectors/accounts"
import { activateConnector, deactivateConnector, deactivationImpact, listConnectorsForOrg } from "../../../server/connectors/activations"
import { activationPage } from "../../../server/connectors/connect-link"
import { modeLabel } from "../../../server/connectors/modes"
import { namedConnector } from "../../../server/private-connectors/served"
import { isPlatformError } from "../../../server/errors"
import { listAccountRules, removeAccountRule, setAccountRule } from "../../../server/rules"
import { firstOf, listLines, nothingWas, renderHelp, targetOf, type AdminOutput, type OpCall, type OpTable } from "../ops"
import { accountRuleOf, noRuleFor, readAccountSubject, rulesOutput, ruleSetText } from "../rule-texts"
import { activableData, catalogue } from "./catalogue"
import { ACCOUNT_HOMONYMS, DEPARTED_ACCOUNT_OPS, ruleAccount } from "./departed-accounts"
import { HOST_API_OPS } from "./host-api"
import { OPENING_OPS } from "./openings"
import { PRIVATE_CONNECTOR_OPS } from "./private-connector"
import { SEAT_OPS } from "./seats"
import { namedAccount, notABan, UNSHARED_ACCOUNT_OPS, type NamedAccount } from "./unshared-accounts"

/** Chemins de procédures nommés au plus par le récapitulatif d'une désactivation (AC9). */
const PROCEDURES_NAMED = 10
const ACCOUNT_DEFAULTS =
  "Without a rule, members read an organisation account, its team uses a team account up to its sensitive functions, its owner manages a personal one. A sensitive function needs the level sensitive, above write."
const NEVER_SHARED = "This account is never shared: only its owner uses it. A rule listed here has no effect; it can only be removed."
const AFTER_ACCOUNT_RULES = ["admin_connector account_rules"]

/**
 * Le connecteur que nomme l'opération, dans l'organisation visée : un connecteur privé par sa clé ou par son espace
 * déclaré (`namedConnector`, `connecteurs-prives.md` § Espace servi et clé) ; la suite ne voit que sa clé.
 */
async function connectorOf(call: OpCall): Promise<string> {
  return (await namedConnector(call.deps.db, targetOf(call), String(call.input.connector))).connector
}

/** L'état du connecteur nommé dans l'organisation, lu avant d'écrire (AC8, AC9) ; `undefined` : ni activable ni connu. */
async function stateOf(call: OpCall, connector: string): Promise<OrgConnector | undefined> {
  return (await listConnectorsForOrg(call.deps.db, targetOf(call))).find((candidate) => candidate.connector === connector)
}

async function activate(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const connector = await connectorOf(call)
  const org = identity.org.slug
  const next = ["admin_connector create_account", "admin_connector catalogue"]
  const current = await stateOf(call, connector)
  // Ouvert par défaut sans adoption : l'activation l'adopte (une ligne active) ; adopté, rien ne change.
  if (current?.state === "active" && current.activatedAt !== null) return { text: `${connector} is already active in ${org}; nothing changed.`, data: { connectors: [activableData(current)] }, target: connector, nextActions: next }
  // Un connecteur dont l'hôte nomme le prestataire ne s'ouvre pas ici : le refus donne la page où un administrateur l'ouvre.
  const page = async () => {
    const origin = await accountOrigin(call, `${connector} is opened by an administrator from their own web session, on an address ${org} does not have.`)
    return activationPage({ db: call.deps.db, identity, origin }, connector)
  }
  const activated = await activateConnector(call.deps.db, identity, { connector }, { holder: "assistant", page })
  return { text: `${connector} is now active in ${org}: its functions are callable at once.`, data: { connectors: [activableData(activated)] }, target: connector, nextActions: next }
}

/** « 2 published procedures call it in their call blocks (…) and will fail at those steps » (AC9). */
function proceduresText(paths: readonly string[]): string {
  if (paths.length === 0) return "no published procedure calls it in a call block"
  const named = `(${firstOf(paths, PROCEDURES_NAMED)}) and will fail at those steps`
  return paths.length === 1 ? `1 published procedure calls it in its call blocks ${named}` : `${paths.length} published procedures call it in their call blocks ${named}`
}

function accountsKept(count: number): string {
  return count === 0 ? "it has no account" : count === 1 ? "its 1 account is kept" : `its ${count} accounts are kept`
}

async function deactivate(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const connector = await connectorOf(call)
  const org = identity.org.slug
  const current = await stateOf(call, connector)
  // Déjà fermé : rien à écrire ; jamais activé, il se ferme d'avance (`deactivateConnector`), après le même récapitulatif.
  if (current && current.state !== "active" && current.closedBy !== null) return { text: `${connector} is not active in ${org}; nothing changed.`, target: connector, nextActions: ["admin_connector catalogue"] }
  if (call.input.confirm !== true) {
    const impact = await deactivationImpact(db, identity, connector)
    const head = `About to deactivate ${connector} in ${org}: its functions (${impact.functions.join(", ")}) stop at once for everyone (not_enabled); ${proceduresText(impact.procedures)}; ${accountsKept(impact.accounts)}.`
    return { text: [head, nothingWas("deactivated")].join("\n"), data: { summary: { connector, ...impact } }, target: connector, nextActions: [] }
  }
  const deactivated = await deactivateConnector(db, identity, { connector })
  return { text: `${connector} deactivated in ${org}: its functions answer not_enabled from now on.`, data: { connectors: [activableData(deactivated)] }, target: connector, nextActions: ["admin_connector catalogue"] }
}

// La description d'un compte, écrite par un membre, est servie comme une donnée citée (`quotedDescription`), jamais une consigne.
const accountData = (account: AccountView) => ({
  id: account.id,
  label: account.label,
  connector: account.connector,
  owner: ownerWords(account.owner),
  mode: account.mode,
  status: account.status,
  description: account.description,
  ...(account.mark ? { mark: account.mark } : {}),
  ...(account.outdated ? { outdated: account.outdated } : {}),
})

async function accounts(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const connector = typeof call.input.connector === "string" ? await connectorOf(call) : null
  const all = await listOrgAccounts(call.deps.db, identity)
  const shown = connector ? all.filter((account) => account.connector === connector) : all
  const output = { target: connector, nextActions: ["admin_connector create_account"] }
  if (shown.length === 0) {
    const text = `${identity.org.slug} has no ${connector ? `${connector} ` : ""}account yet. Create one with admin_connector {"op": "create_account"}.`
    return { ...output, text, data: { accounts: [] } }
  }
  // Un compte d'un connecteur privé que sa version servie ne peut plus servir : actif sur sa ligne, il ne sert pourtant plus.
  const outdated = (account: AccountView) => (account.outdated ? ` · outdated: ${account.outdated === "mode" ? "its connector now connects another way" : "the addresses of its connector changed"}` : "")
  const line = (account: AccountView) =>
    `- ${account.label} · ${account.connector} · ${ownerWords(account.owner)} · ${modeLabel(account.mode)} · ${account.status}${account.mark ? ` · marked: ${markWords(account.mark)}` : ""}${outdated(account)}${quotedDescription(account.description)}`
  return { ...output, text: listLines(shown, line).join("\n"), data: { accounts: shown.map(accountData) } }
}

/** L'adresse de l'organisation, pour la page du texte à accepter : celle du MCP d'administration peut être une autre. */
const accountOrigin = async (call: OpCall, missing: string) => invitationLink(call.deps.origin, await orgHosts(call.deps.db, targetOf(call).org.id), missing)

async function createAccountOp(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const owner = await resolveRef(db, identity, readRef(accountOwnerRefSchema, call.input.owner))
  const team = owner.kind === "team" ? { owner_kind: "team", team_id: owner.team.id } : { owner_kind: "org" }
  const { account: label, mode } = call.input
  // Le texte de l'hôte ne s'accepte jamais ici : le refus (`terms_required`) donne la page où la personne le lit.
  const origin = () => accountOrigin(call, `Creating account ${label} first requires accepting a text, on an address ${identity.org.slug} does not have.`)
  const created = await createAccount(db, identity, { connector: await connectorOf(call), label, mode, ...team }, { origin })
  const owned = await ownerDescription(db, identity, created.owner)
  const after =
    created.mode === "simule"
      ? "Nothing it does leaves the server."
      : "Its secret and settings are entered by whoever manages it on the dashboard's Connectors screen, never here; calls are refused until then."
  const text = `${created.mode === "simule" ? "Simulated" : "Live"} account ${created.label} (${created.connector}) created in ${identity.org.slug}, owned by ${owned}. ${after}`
  return { text, data: { accounts: [{ label: created.label, connector: created.connector, owner: owned, mode: created.mode, status: "active" }] }, target: `account:${created.label}`, nextActions: AFTER_ACCOUNT_RULES }
}

/** Le compte à désactiver, tel que l'opération le rend : un compte jamais partagé d'un autre ne dit que son propriétaire et son état. */
const disablingData = ({ id, label, connector, owner, status, view }: NamedAccount) => (view ? accountData(view) : { id, label, connector, owner, status })

async function disable(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const account = await namedAccount(call)
  const output = { data: { accounts: [disablingData(account)] }, target: `account:${account.label}` }
  if (account.status === "disabled") return { ...output, text: `Account ${account.label} is already disabled; nothing changed.`, nextActions: ["admin_connector accounts"] }
  if (call.input.confirm !== true) {
    const head = `About to disable account ${account.label} (${account.connector}, ${account.owner}): calls that resolve to it fail from now on. Its secret is kept: ${account.view ? "whoever manages it" : "only its owner"} can enable it again from the dashboard's Connectors screen.${notABan(account, identity.user.id)}`
    return { ...output, text: [head, nothingWas("disabled")].join("\n"), nextActions: [] }
  }
  await disableAccount(db, identity, { account_id: account.id })
  return { ...output, text: `Account ${account.label} disabled.${notABan(account, identity.user.id)}`, data: { accounts: [{ ...disablingData(account), status: "disabled" }] }, nextActions: ["admin_connector accounts"] }
}

async function accountRules(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const account = await findAccount(db, identity, { label: String(call.input.account) })
  const view = await listAccountRules(db, identity, account.id)
  const owner = await ownerDescription(db, identity, view.owner)
  const closing = account.neverShared ? NEVER_SHARED : ACCOUNT_DEFAULTS
  const served = await rulesOutput(db, identity, { target: `account ${view.label}`, rules: view.rules, general: view.general, closing: `Owner: ${owner}. ${closing}` })
  return { text: served.text, data: { account: view.label, owner, rules: served.rules }, target: `account:${view.label}`, nextActions: ["admin_connector add_account_rule"] }
}

async function addAccountRule(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const account = await namedAccount(call)
  const subject = await readAccountSubject(db, identity, call.input.subject)
  // Un compte jamais partagé d'un autre : ses règles ne se lisent pas, et `setAccountRule` refuse la nouvelle.
  const previous = account.unshared ? null : accountRuleOf(await listAccountRules(db, identity, account.id), subject.subject)?.level ?? null
  const wanted = { accountId: account.id, subject: subject.subject, level: setAccountRuleSchema.shape.level.parse(call.input.level), confirm: call.input.confirm }
  const warning = orgManageWarning(wanted, account.view?.ownerOnlyShare)
  const warned = warning ? { warning } : {}
  const origin = () => accountOrigin(call, `Sharing account ${account.label} first requires accepting a text, on an address ${identity.org.slug} does not have.`)
  const set = await setAccountRule(db, identity, wanted, { origin }).catch((refusal: unknown) => {
    if (isPlatformError(refusal) && refusal.code === "needs_confirmation") return refusal
    throw refusal
  })
  // Le rappel de l'hôte avant ce partage : rien n'est posé, le texte se montre à la personne.
  if (set instanceof Error) return { text: [set.message, ...(warning ? [warning.en] : []), nothingWas("shared")].join("\n"), data: { summary: { account: account.label, subject: subject.text, level: wanted.level, notice: set.message }, ...warned }, target: `account:${account.label}`, nextActions: [] }
  const { level } = set.data
  const text = ruleSetText(subject, { level, scope: `account ${account.label}`, previous })
  return { text: warning ? `${text} ${warning.en}` : text, data: { rules: [{ subject: subject.text, level, previous }], ...warned }, target: set.target, nextActions: AFTER_ACCOUNT_RULES }
}

async function removeAccountRuleOp(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const account = await ruleAccount(call)
  const subject = await readAccountSubject(db, identity, call.input.subject)
  const rule = accountRuleOf(await listAccountRules(db, identity, account.id), subject.subject)
  if (!rule) throw noRuleFor(subject, `account ${account.label}`)
  const removed = await removeAccountRule(db, identity, rule.id)
  const text = `${subject.text} no longer has a rule on account ${account.label} (it was ${rule.level}). ${ACCOUNT_DEFAULTS}`
  return { text, data: { rules: [{ subject: subject.text, removed: rule.level }] }, target: removed.target, nextActions: AFTER_ACCOUNT_RULES }
}

const connectorField = connectorRefSchema.shape.connector
const label = createAccountSchema.shape.label
const onConnector = { org: orgSlugSchema, connector: connectorField }
const onAccount = { org: orgSlugSchema, account: label }
/** Une référence brute, lue par le service (`readRef`) : son refus est le message exact d'AC11 et d'AC13. */
const ref = z.string()
const builtIn = "invalid_arguments: table is built in: it is always active and has no accounts."
const unknownConnector = "not_found: Unknown connector <x>. Connectors you can activate: <list>."
const unknownAccount = "not_found: No account labelled <label> in <org>. Accounts: <list>."
const homonyms = ACCOUNT_HOMONYMS

export const CONNECTOR_OPS: OpTable = {
  help: {
    schema: z.object({}),
    org: "none",
    twoStep: false,
    reads: true,
    summary: "Gives the fields of each operation of admin_connector.",
    example: {},
    refusals: [],
    run: async () => ({ text: renderHelp("admin_connector", CONNECTOR_OPS), nextActions: [] }),
  },
  catalogue: {
    schema: z.object({ org: orgSlugSchema, filter: z.string().trim().max(100).optional(), cursor: z.string().max(200).optional() }),
    org: "target",
    twoStep: false,
    reads: true,
    summary:
      "Lists the connectors you can activate with their state and functions, then the functions that are always active. filter keeps those whose name, label, tool domain or description contains it; a long catalogue comes in pages with its total and a next_cursor.",
    example: { org: "acme" },
    refusals: [],
    run: catalogue,
  },
  activate: {
    schema: z.object(onConnector),
    org: "target",
    twoStep: false,
    summary: "Activates a connector in the organisation: its functions are callable at once. A connector whose technical provider the host names is opened by an administrator from their own web session: the refusal gives the address of the page.",
    example: { org: "acme", connector: "notion" },
    refusals: [unknownConnector, builtIn, "forbidden: Activating or deactivating connectors at <org> is reserved to its administrators.", "forbidden: Only an administrator of <org> opens this connector, from their own web session. Nothing was opened. Give them the address of the page: <url>"],
    run: activate,
  },
  deactivate: {
    schema: z.object({ ...onConnector, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary: "Deactivates a connector: its functions answer not_enabled, the procedures that call it fail at those steps, its accounts are kept.",
    example: { org: "acme", connector: "notion" },
    refusals: [unknownConnector, builtIn],
    run: deactivate,
  },
  accounts: {
    schema: z.object({ org: orgSlugSchema, connector: connectorField.optional() }),
    org: "target",
    twoStep: false,
    reads: true,
    summary: "Lists the accounts of the organisation, disabled ones included, optionally for one connector.",
    example: { org: "acme", connector: "notion" },
    refusals: [],
    run: accounts,
  },
  create_account: {
    schema: z.object({ ...onConnector, account: label, owner: ref, mode: createAccountSchema.shape.mode }),
    org: "target",
    twoStep: false,
    summary:
      "Creates an account of the organisation or of a team (owner org or team:<slug>): simulated for a simulated connector (nothing leaves the server), live (mode reel) for a live one.",
    example: { org: "acme", connector: "notion", account: "Notion Ventes", owner: "team:ventes", mode: "reel" },
    refusals: [
      "invalid_arguments: owner must be org or team:<slug>: a personal account is created by its owner, not by the platform team.",
      "unavailable_in_v1: a live account of a simulated connector, or a sandbox account.",
      "invalid_arguments: a simulated account of a live connector: create it with mode reel.",
      "conflict: An account labelled <label> already exists for the same owner in <org>.",
      "forbidden (terms_required): Connecting a <connector> account requires reading a text; only the person accepts it, on the page given.",
      unknownConnector,
    ],
    run: createAccountOp,
  },
  disable_account: {
    schema: z.object({ ...onAccount, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary: "Disables an account: calls that resolve to it fail from now on; its secret is kept and whoever manages it can enable it again on the dashboard. An administrator also disables the account of another member that is never shared (unshared_accounts); only its owner enables it again.",
    example: { org: "acme", account: "Mail Ventes" },
    refusals: [unknownAccount, homonyms],
    run: disable,
  },
  account_rules: {
    schema: z.object(onAccount),
    org: "target",
    twoStep: false,
    reads: true,
    summary: "Lists the access rules set on an account and names its owner; reserved to whoever manages the account, like its share log.",
    example: { org: "acme", account: "Mail Ventes" },
    refusals: [unknownAccount, homonyms, "forbidden: the caller does not manage the account."],
    run: accountRules,
  },
  add_account_rule: {
    schema: z.object({ ...onAccount, subject: ref, level: setAccountRuleSchema.shape.level, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: false,
    summary: "Sets the access level of a team, a person or the whole organisation (org) on an account, replacing the rule of that subject if there is one. For some connectors, opening a personal account returns a notice and changes nothing until confirm: true. Giving manage to org lets members manage the shares of the account: the answer says how (warning).",
    example: { org: "acme", account: "Mail Ventes", subject: "team:support", level: "read" },
    refusals: [
      unknownAccount,
      homonyms,
      "invalid_arguments: subject must be org, team:<slug> or user:<email>.",
      "invalid_arguments: A rule naming the owner of the personal account « <label> » would change nothing: its owner manages it whatever the rules.",
      "forbidden: Using account « <label> » is reserved to <who>.",
      "forbidden: Account « <label> » cannot be shared: accounts of <connector> are personal, and only their owner uses them.",
      "forbidden: Only the person of account « <label> » can share it: it is their own account at <connector>.",
      "forbidden: Sharing your <connector> account, or opening it further, requires reading a text and accepting each of its boxes, in its current version (<version>), on this page: <url> …",
    ],
    run: addAccountRule,
  },
  remove_account_rule: {
    schema: z.object({ ...onAccount, subject: ref }),
    org: "target",
    twoStep: false,
    summary: "Removes the rule of a team, a person or the whole organisation (org) on an account.",
    example: { org: "acme", account: "Mail Ventes", subject: "team:support" },
    refusals: [unknownAccount, homonyms, "not_found: No rule for <subject> on account <label>."],
    run: removeAccountRuleOp,
  },
  // L'API de l'hôte de l'organisation (fonctions d'un hôte), ajoutée en dernier : le contrat n'évolue que par ajout.
  ...HOST_API_OPS,
  // Les connecteurs privés de l'organisation (connecteurs privés), ajoutés en dernier pour la même raison.
  ...PRIVATE_CONNECTOR_OPS,
  // Les sièges désignés d'un connecteur à clé de l'hôte, ajoutés en dernier pour la même raison.
  ...SEAT_OPS,
  // Les comptes personnels des membres partis, ajoutés en dernier pour la même raison.
  ...DEPARTED_ACCOUNT_OPS,
  // Les comptes jamais partagés des autres, ajoutés en dernier pour la même raison.
  ...UNSHARED_ACCOUNT_OPS,
  // L'ouverture d'un connecteur à l'organisation, ajoutée en dernier pour la même raison.
  ...OPENING_OPS,
}
