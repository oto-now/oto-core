// La page de connexion d'un connecteur (`/connect/<connecteur>?space=…`, `connexion-par-l-agent.md` § Page) : ce qu'elle
// montre à l'ouverture, décidé ici sous la session de la personne. Rien ne s'écrit ni ne part chez un tiers à
// l'ouverture (un GET, qu'un lien forgé ou une navigation d'un autre site peut déclencher) : un consentement ou un
// branchement se démarre par le bouton de la page, en `POST` de même origine sur la porte existante
// (`connector-consent`, `hosted-link`) ; une clé s'y saisit, l'espace posé ; un connecteur éteint demande à un
// administrateur de confirmer l'activation, ou nomme les administrateurs à qui transmettre l'adresse. L'espace de
// l'adresse est revérifié contre les droits de la personne (`planConnection`) : jamais cru. Sans ce module, l'adresse
// d'un refus ne mènerait à aucun geste. L'adresse d'un compte existant (`account_id=<id>`, clé refusée par le tiers ou
// jamais posée) montre la saisie de sa clé, à qui le gère seul.
import { connectionPageSchema, type ConnectAccessChoice, type ConnectionPageInput, type ConnectionStepView } from "../../schemas/connectors"
import { ACCOUNT_LEVELS } from "../access"
import type { PlatformDb } from "../db"
import { ownerNames } from "../directory"
import { invalidInput, isPlatformError, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { connectorScopeFor } from "../private-connectors/served"
import { providerOf, type ConnectorScope, type DeclaredAccess } from "../catalog/connector-source"
import { accountAccess, byHostApplication, openAccesses } from "./accesses"
import { connectorForms } from "./account-secret"
import { offeredLevels } from "./consent-level"
import { connectorAccounts } from "./accounts"
import { accountOwner } from "./account-rows"
import { accountView, managedAccount } from "./accounts"
import { accessChoices, accountSpace, connectorLabel, planConnection, type ConnectWhere } from "./connect-link"
import { parseSpace, spaceParam } from "./connect-url"
import { accountFieldNames } from "./host-fields"
import { hostedLinkedElsewhere } from "./hosted-link"
import { accountTermsToAccept, termsToAccept } from "./agreement-view"
import { FULL_LEVEL } from "./levels"
import { creatableModes } from "./modes"

/**
 * L'étape de la page pour la personne connectée : `authorize` (le bouton qui démarre le consentement ou le branchement,
 * les autres organisations où son compte hébergé est déjà relié, et le texte de l'hôte à accepter avant), `key` (le formulaire du compte, l'espace posé),
 * `activate` (un administrateur confirme l'activation), `ask_admin` (l'adresse à transmettre, les administrateurs
 * nommés). Lecture seule. Refus : saisie invalide (`invalid_arguments`), connecteur inconnu ou natif, espace non permis
 * (`forbidden`, nommé), équipe inconnue (`not_found`). Avec `account_id` : l'étape `account_key` (`accountKeyStep`).
 * Un connecteur à plusieurs accès sans accès nommé : `choose_access`, chaque accès et son geste, après les contrôles du
 * plan (`chooseAccessStep`) ; un accès nommé : son étape, et les autres accès offerts (`others`), sauf à l'activation,
 * commune à tous. Un lien d'accès garde l'espace que l'adresse nomme.
 */
export async function connectionStep(db: PlatformDb, identity: Identity, input: unknown, options: { origin: string }): Promise<ConnectionStepView> {
  const parsed = connectionPageSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  if (parsed.data.account_id) return accountKeyStep(db, identity, options.origin, { ...parsed.data, account_id: parsed.data.account_id })
  const { connector, activate } = parsed.data
  const where = { db, identity, origin: options.origin }
  const scope = await connectorScopeFor(db, identity, connector)
  const { access, space } = openRequest(scope, parsed.data)
  // Un connecteur à plusieurs accès ouverts, sans accès nommé : la personne choisit, jamais un accès pris à sa place.
  const choices = access || activate ? [] : accessChoices(connector, null, scope)
  if (choices.length > 1) return chooseAccessStep(where, connector, choices, space)
  const plan = await planConnection(where, { connector, access, ...(space ? { space: parseSpace(space) } : {}) })
  const base = { connector: plan.connector, label: plan.label, space: spaceParam(plan.space) }
  const accessName = plan.access?.name ?? null
  const others = plan.gesture === "admin_activation" ? [] : keepSpace(accessChoices(plan.connector, accessName, scope), space)
  const offered = others.length > 0 ? { others } : {}
  // Un connecteur privé sans application OAuth qui serve : la page dit à qui la demander, sans bouton (`application`).
  if (plan.application) {
    const { state, url } = plan.application
    return { kind: "authorize", gesture: "oauth", ...base, application: { state, url, administrators: plan.application.administrators } }
  }
  if (!plan.byCaller) return { kind: "ask_admin", ...base, url: plan.url, administrators: plan.administrators, ...offered }
  if (plan.gesture === "admin_activation") {
    const provider = providerOf(plan.connector)
    return { kind: "activate", ...base, ...(provider ? { provider } : {}) }
  }
  // Le texte de l'hôte à accepter avant ce geste, clé, consentement ou branchement ; rien quand la personne l'a déjà fait.
  const asked = plan.access ? await termsToAccept(db, identity, plan.access) : {}
  if (plan.gesture === "oauth" || plan.gesture === "hosted_link") {
    const levels = plan.access ? await levelsToChoose(where, plan.connector, plan.access, scope) : {}
    const elsewhere = plan.gesture === "hosted_link" ? await hostedLinkedElsewhere(db, identity, plan.connector) : []
    return { kind: "authorize", gesture: plan.gesture, ...base, ...(accessName ? { access: accessName } : {}), ...levels, ...(elsewhere.length > 0 ? { elsewhere } : {}), ...asked, ...offered }
  }
  const form = connectorForms(plan.connector, scope.declared(plan.connector)).find((candidate) => (candidate.access?.name ?? null) === accessName) ?? null
  return {
    kind: "key",
    ...base,
    ...asked,
    ...offered,
    ...(form?.access ? { access: form.access } : {}),
    owner: plan.space.kind,
    ...(plan.team ? { team: plan.team } : {}),
    mode: creatableModes(plan.connector)[0] ?? "reel",
    form,
  }
}

/**
 * L'accès et l'espace que l'adresse nomme, sauf si l'accès attend une application OAuth que l'hôte n'a pas fournie alors
 * qu'un autre est ouvert (`openAccesses`) : un lien déjà envoyé mène alors aux accès ouverts, comme un lien qui ne nomme
 * rien. L'espace s'écarte avec l'accès : choisi pour lui (« me » pour un consentement), un autre peut ne pas l'admettre.
 */
function openRequest(scope: ConnectorScope, { connector, access, space }: ConnectionPageInput): Pick<ConnectionPageInput, "access" | "space"> {
  const declared = scope.declared(connector)
  const named = declared?.accesses.find((candidate) => candidate.name === access)
  if (!declared || !named) return { access, space }
  const open = openAccesses(declared, byHostApplication(scope, connector))
  return open.length > 0 && !open.includes(named) ? {} : { access, space }
}

/**
 * Les niveaux d'accès à choisir avant de partir chez le tiers, et celui que garde le compte de la personne (`current`,
 * un niveau restreint d'abord si elle en a plusieurs) : la page le coche, une reconnexion ne l'élargit pas par défaut ; `null` sans compte, ou à un niveau qui n'est plus offert. Rien
 * pour un accès qui n'en offre pas plusieurs.
 */
async function levelsToChoose({ db, identity }: ConnectWhere, connector: string, access: DeclaredAccess, scope: ConnectorScope): Promise<{ levels?: { offered: string[]; current: string | null } }> {
  const offered = offeredLevels(access)
  if (offered.length < 2) return {}
  const own = (await connectorAccounts(db, identity, connector, scope)).filter(({ owner, access: kept }) => owner.userId === identity.user.id && (kept ?? null) === access.name)
  const restricted = own.find(({ accessLevel }) => accessLevel && accessLevel !== FULL_LEVEL) ?? own.at(0)
  const kept = restricted ? (restricted.accessLevel ?? FULL_LEVEL) : null
  return { levels: { offered, current: kept !== null && offered.includes(kept) ? kept : null } }
}

/** Les accès offerts, chacun avec l'espace que l'adresse nomme, que son lien garde ; sans espace nommé, chaque accès prend le sien. */
function keepSpace(choices: ConnectAccessChoice[], space: string | undefined): ConnectAccessChoice[] {
  return space ? choices.map((choice) => ({ ...choice, space })) : choices
}

/**
 * Le choix de l'accès (`choose_access`), servi après les contrôles de chaque accès, ceux de son étape (`planConnection`) :
 * un connecteur inconnu ou natif est refusé comme sans choix ; un espace nommé que la personne ne peut prendre pour aucun
 * accès est refusé nommément (`forbidden`, celui du premier accès), et un accès qu'il ne permet pas n'est pas offert.
 * Chaque lien garde l'espace nommé ; chaque accès dit le genre de l'espace que son plan retient (`owner`), d'où l'écran
 * tire sa façon.
 */
async function chooseAccessStep(where: ConnectWhere, connector: string, choices: ConnectAccessChoice[], space: string | undefined): Promise<ConnectionStepView> {
  const planned = await Promise.allSettled(
    choices.map((choice) => planConnection(where, { connector, access: choice.name, ...(space ? { space: parseSpace(space) } : {}) })),
  )
  const refusals: PlatformError[] = []
  const allowed = choices.flatMap((choice, index): ConnectAccessChoice[] => {
    const outcome = planned[index]
    if (outcome.status === "fulfilled") return [{ ...choice, owner: outcome.value.space.kind }]
    // Seul le refus de l'espace écarte un accès ; tout autre refus (connecteur, équipe, adresse) vaut pour la page.
    if (!isPlatformError(outcome.reason) || outcome.reason.code !== "forbidden" || outcome.reason.details?.reason !== "space") throw outcome.reason
    refusals.push(outcome.reason)
    return []
  })
  if (allowed.length === 0) throw refusals[0]
  return { kind: "choose_access", connector, label: connectorLabel(connector), accesses: keepSpace(allowed, space) }
}

/**
 * La saisie de la clé d'un compte existant (`account_key`) : réservée à qui le gère (`managedAccount` : inconnu ou
 * invisible, `not_found` ; non géré, `forbidden`, qui dit qui le gère). L'adresse est revérifiée contre le compte : son
 * connecteur, son accès et son espace, refusés nommément s'ils ne sont pas les siens (`invalid_arguments`) ; un compte
 * qui ne prend pas de clé (consentement, clé de l'hôte seule) aussi ; le compte personnel d'une autre personne, dont manque
 * l'accord au texte de l'hôte, aussi (`owner_terms_required`). L'envoi passe par `setAccountSecret`, qui revérifie.
 */
async function accountKeyStep(db: PlatformDb, identity: Identity, origin: string, input: ConnectionPageInput & { account_id: string }): Promise<ConnectionStepView> {
  const row = await managedAccount(db, identity, input.account_id, { service: "connectionStep", gesture: "Setting the key of" })
  const scope = await connectorScopeFor(db, identity, row.connector)
  const label = connectorLabel(input.connector, scope)
  if (row.connector !== input.connector) throw new PlatformError("invalid_arguments", `Account « ${row.label} » is not a ${label} account.`)
  if ((input.access ?? null) !== row.access) throw new PlatformError("invalid_arguments", `Account « ${row.label} » does not open by access ${input.access ?? "none"}.`)
  const declared = scope.declared(row.connector)
  if (!declared) throw new PlatformError("invalid_arguments", `Connector ${row.connector} is not declared by this application: its accounts have no key to set.`)
  const access = accountAccess(declared, { label: row.label, access: row.access })
  if (access.auth.kind === "user_consent" || accountFieldNames(access.definition).length === 0) {
    throw new PlatformError("invalid_arguments", `Account « ${row.label} » takes no key: open the link without an account.`)
  }
  const owner = accountOwner(row)
  const { space } = await accountSpace({ db, identity }, owner)
  if (input.space !== undefined && input.space !== spaceParam(space)) {
    throw new PlatformError("invalid_arguments", `Account « ${row.label} » is in ${spaceParam(space)}, not in ${input.space}.`)
  }
  const form = connectorForms(row.connector, declared).find((candidate) => (candidate.access?.name ?? null) === row.access)
  if (!form) {
    console.error(`[platform] connectionStep: no account form for ${row.connector} (access ${row.access ?? "none"})`)
    throw new PlatformError("internal", "Internal error.")
  }
  const asked = await accountTermsToAccept({ db, identity, origin }, access, row)
  const names = await ownerNames(db, identity.org.id, [row])
  return { kind: "account_key", ...asked, connector: row.connector, label, space: spaceParam(space), account: accountView(row, ACCOUNT_LEVELS.manage, names, scope.secretOrigin(row.connector)), form }
}
