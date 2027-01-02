// Équipe porteuse d'un appel (H84, N1, N2) et compte résolu (H83, P37, N3 à N7). Les décisions
// sont pures (`chooseTeam`, `chooseAccount`), testées sans base ; les lectures (journal du `ctx`,
// propriétaire d'un nœud, comptes et niveaux) les précèdent. Sans ce module, `call` (E03-S04)
// n'aurait ni équipe ni compte, et `context` ne dirait pas avec quel compte le modèle écrit. Face SQL
// (E01-S10, lot d1) : chaque lecture dans une transaction `db.tx`, les niveaux d'`access.ts` hors d'elle.
//
// Repris de la maquette (`mcp-test/src/proto/services/call.ts` l. 11-25) : la forme du refus
// « … Ask them for access. » ; retiré : « la première équipe qui a le droit » (H84) et
// `teams.connectors`. Repris d'Oto (`docs\roles-and-resolution.md:42-76`) : un seul ordre écrit, un
// compte nommé introuvable n'a jamais de repli ; retiré : paliers tenant et plateforme, clé membre,
// instance cross-org, compte par défaut `is_default`, axe `_account=` (architecture § 10). Repris
// d'Oto (`oto_mcp\grants_chain.py:19-31, 98-113`) : la règle qui nomme l'appelant prime (déjà dans
// le calcul des niveaux, `accountLevelOf` d'`access-levels.ts`) ; retiré : l'arête « tout le monde »
// et les clés tenant et plateforme.
import { NODE_PATH_PATTERN, nodePathSchema, normalizeTitle, type AccountMode } from "../../schemas"
import { ACCESS_LEVELS, nodeLevels, nodeOwner, requiredAccountLevel, type AccountLevel } from "../access"
import type { CatalogFunction } from "../catalog/define"
import type { PlatformDb } from "../db"
import { memberDirectory } from "../directory"
import { boundedList, inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { isFinishedLine } from "../journal-marks"
import { connectorScopeFor } from "../private-connectors/served"
import { accountRefusal, ASK_WHICH, refusalWords } from "./account-refusals"
import type { AccountOwner } from "./account-rows"
import { connectorAccounts, levelName, type ConnectorAccount, type LevelName } from "./accounts"
import { isPersonalConnector } from "./consent-accounts"
import { hostKeyedAccounts } from "./host-fields"
import { closedToStaff, isClosedToCaller } from "./staff-closed"

/** Lignes du journal du `ctx` relues pour trouver la dernière procédure, les plus récentes d'abord (N11). */
const JOURNAL_LOOKBACK = 50

export type TeamRef = { id: string; slug: string; name: string }

export type RunningTeam = TeamRef & { source: "argument" | "table" | "procedure" | "only_team" }

export type ResolvedAccount = {
  id: string
  label: string
  connector: string
  /** L'accès qui ouvre le compte, pour un connecteur à plusieurs accès : l'appel se signe par lui. */
  access?: string
  mode: AccountMode
  owner: AccountOwner
  level: LevelName
  source: "named" | "personal" | "team" | "organisation"
  /**
   * Le nom de la personne dont c'est le compte personnel, posé par `resolveAccount` (l'appelant ou celle qui le lui a
   * partagé) : la réponse le dit, l'équivalent du `lent_by` d'oto 1 (`droits-d-acces.md` § Partage d'un compte de connecteur).
   */
  ownerName?: string
  /**
   * Servi par la clé de l'hôte alors que le client avait son propre compte du connecteur, sous le niveau qu'exige la
   * fonction ou en erreur (`bypassMarked`) : le grand livre le marque (`client_key_bypassed`).
   */
  clientKeyBypassed?: true
}

/** Ce que les décisions lisent d'une fonction du catalogue. */
export type FunctionTraits = Pick<CatalogFunction, "name" | "connector" | "class" | "origin" | "servedAt">

export type TeamChoiceInput = {
  fn: FunctionTraits
  /** Les équipes de la personne. */
  teams: readonly TeamRef[]
  /** `call.team` : slug ou nom d'une équipe de la personne, sans casse ni accent (N2). */
  argument?: string
  /** Équipe propriétaire du tableau visé par une fonction `table.*`. */
  tableTeam?: TeamRef | null
  /** Équipe propriétaire de la dernière procédure du `ctx`. */
  procedureTeam?: TeamRef | null
  /** Équipes qui ont un compte actif du connecteur au niveau exigé ; absent pour une fonction sans compte. */
  capable?: ReadonlySet<string>
  /**
   * La personne a un compte personnel actif du connecteur : il porte l'appel avant celui d'une équipe (H83), donc
   * plusieurs équipes capables ne rendent pas l'appel ambigu.
   */
  ownAccount?: boolean
}

export type TeamChoice =
  | { kind: "team"; team: RunningTeam | null }
  | { kind: "unknown"; wanted: string; teams: TeamRef[] }
  | { kind: "ambiguous"; teams: TeamRef[]; named?: string }

export type AccountChoiceInput = {
  fn: FunctionTraits
  /** Les comptes du connecteur que la personne voit, tous états (`connectorAccounts`). */
  accounts: readonly ConnectorAccount[]
  team: TeamRef | null
  /** `call.account` : libellé (sans casse ni accent) ou identifiant (N3). */
  account?: string
  /** L'appelant : son compte personnel porte l'appel sans être nommé, en tête ; celui d'un autre ne sert que nommé. */
  caller: string
  /**
   * Un connecteur dont chaque personne connecte le sien (consentement, compte rattaché, `isPersonalConnector`) : faute
   * de compte, la personne connecte le sien (ou reconnecte le sien en erreur) au lieu d'en demander un.
   */
  personal?: boolean
  /**
   * Les comptes servis par la clé de l'hôte (`hostKeyedAccounts`) : ils passent après tout compte du client, quelle que
   * soit leur étape ; nommés, ils servent.
   */
  hostKeyed?: ReadonlySet<string>
}

/**
 * Un refus faute de compte nomme les comptes personnels que d'autres ont partagés avec l'appelant (`shared`) : actifs, à
 * son niveau, d'une personne encore membre ; il ne les prend pas, il les montre.
 */
export type AccountRefusal =
  | { kind: "unknown_named"; wanted: string; usable: ConnectorAccount[] }
  | { kind: "ambiguous_named"; wanted: string; accounts: ConnectorAccount[] }
  | { kind: "named_below_level"; account: ConnectorAccount }
  | { kind: "named_unavailable"; account: ConnectorAccount }
  /** Le compte nommé, connecté à un niveau d'accès qui ne couvre pas la fonction (`servedAt`). */
  | { kind: "named_outside_level"; account: ConnectorAccount }
  /** Le compte personnel nommé d'une personne qui a quitté l'organisation : il ne sert plus aux autres. */
  | { kind: "named_owner_left"; account: ConnectorAccount }
  | { kind: "ambiguous_step"; team: TeamRef | null; accounts: ConnectorAccount[] }
  | { kind: "below_level"; accounts: ConnectorAccount[]; shared: ConnectorAccount[] }
  /**
   * Un compte actif de l'appelant est connecté à un niveau d'accès qui ne couvre pas la fonction, et l'appel n'en nomme
   * aucun : il le reconnecte à un autre niveau, ou nomme un de ceux qui peuvent servir (`able`, sans choix à sa place).
   */
  | { kind: "outside_level"; account: ConnectorAccount; able: ConnectorAccount[]; shared: ConnectorAccount[] }
  | { kind: "none"; team: TeamRef | null; shared: ConnectorAccount[] }
  /** Connecteur à comptes personnels : aucun compte de la personne (`account` nul), ou le sien est à reconnecter. */
  | { kind: "connect_needed"; account: ConnectorAccount | null; shared: ConnectorAccount[] }

export type AccountChoice = { kind: "account"; account: ResolvedAccount } | AccountRefusal

/** Sans casse, sans accent ni espace de bord (`normalizeTitle`), espaces intérieurs réduits. */
function comparable(text: string): string {
  return normalizeTitle(text).replace(/\s+/g, " ")
}

/** Équipes qui peuvent porter l'appel : un compte actif de l'équipe, au niveau exigé (N1). */
export function capableTeams(accounts: readonly ConnectorAccount[], needed: AccountLevel): Set<string> {
  return new Set(
    accounts.flatMap((account) =>
      account.owner.kind === "team" && account.owner.teamId && account.status === "active" && account.level >= needed
        ? [account.owner.teamId]
        : [],
    ),
  )
}

const bySlug = (teams: readonly TeamRef[]) => [...teams].sort((a, b) => a.slug.localeCompare(b.slug))

function running(team: TeamRef, source: RunningTeam["source"]): TeamChoice {
  return { kind: "team", team: { id: team.id, slug: team.slug, name: team.name, source } }
}

function teamOfArgument(teams: readonly TeamRef[], argument: string): TeamChoice {
  const wanted = argument.trim()
  const key = comparable(wanted)
  const slugged = teams.find((team) => team.slug === key)
  if (slugged) return running(slugged, "argument")
  const named = teams.filter((team) => comparable(team.name) === key)
  if (named.length === 1) return running(named[0], "argument")
  if (named.length > 1) return { kind: "ambiguous", teams: bySlug(named), named: wanted }
  return { kind: "unknown", wanted, teams: bySlug(teams) }
}

/**
 * Équipe porteuse, dans l'ordre de H84 : argument, tableau, dernière procédure ; puis, pour une fonction
 * de connecteur, la seule équipe de la personne qui peut porter l'appel, plusieurs → ambiguïté (la
 * personne dit laquelle), sauf quand son propre compte porte l'appel (`ownAccount`) : pas d'équipe ; aucune → pas
 * d'équipe (la résolution du compte décide). Une fonction sans compte n'a pas d'équipe et n'est jamais ambiguë. Plus
 * d'équipe par défaut (E05-S13, fiche D128). Jamais « la première équipe qui a le droit ».
 */
export function chooseTeam(input: TeamChoiceInput): TeamChoice {
  if (input.argument !== undefined) return teamOfArgument(input.teams, input.argument)
  if (input.tableTeam) return running(input.tableTeam, "table")
  if (input.procedureTeam) return running(input.procedureTeam, "procedure")
  const none: TeamChoice = { kind: "team", team: null }
  if (input.fn.origin !== "connecteur") return none
  const capable = input.capable ?? new Set<string>()
  const able = bySlug(input.teams.filter((team) => capable.has(team.id)))
  if (able.length === 1) return running(able[0], "only_team")
  if (able.length > 1 && input.ownAccount !== true) return { kind: "ambiguous", teams: able }
  return none
}

const teamList = (teams: readonly TeamRef[]) => boundedList(teams.map((team) => `${team.slug} (${team.name})`))

/**
 * Refus d'un choix d'équipe (AC10, AC13 c, N29) ; les équipes sont triées par slug, 20 au plus dans
 * le texte (N32), toutes dans `details.teams`.
 */
export function teamRefusal(choice: Exclude<TeamChoice, { kind: "team" }>, fnName: string): PlatformError {
  if (choice.kind === "unknown") {
    const yours = choice.teams.length > 0 ? `Your teams: ${teamList(choice.teams)}.` : "You belong to no team."
    return new PlatformError("not_found", `Unknown team ${choice.wanted}. ${yours}`)
  }
  const several = choice.named ? `Several of your teams are named ${choice.named}` : `Several of your teams can run ${fnName}`
  return new PlatformError("ambiguous_team", `${several}: ${teamList(choice.teams)}. ${ASK_WHICH} Then call again with team: "<slug>".`, {
    teams: choice.teams.map(({ slug, name }) => ({ slug, name })),
  })
}

function resolved(account: ConnectorAccount, source: ResolvedAccount["source"]): AccountChoice {
  const { id, label, connector, access, mode, owner, level } = account
  return { kind: "account", account: { id, label, connector, ...(access !== undefined ? { access } : {}), mode, owner, level: levelName(level), source } }
}

/** Vrai si le compte sert la fonction au niveau d'accès qu'il garde. */
const coveredBy = (account: ConnectorAccount, fn: FunctionTraits) => fn.servedAt?.(account.access ?? null, account.accessLevel ?? null) ?? true

/** Vrai pour un compte actif qui atteint le niveau exigé, et dont le niveau d'accès couvre la fonction. */
const canServe = (account: ConnectorAccount, fn: FunctionTraits, needed: AccountLevel) => account.status === "active" && account.level >= needed && coveredBy(account, fn)

/** Le compte personnel d'une autre personne que l'appelant. */
const othersPersonal = (account: ConnectorAccount, caller: string) => account.owner.kind === "user" && account.owner.userId !== caller

/** Le compte personnel d'une personne partie, pour un autre que lui : il ne sert plus (`ownerLeft`). */
const goneFor = (account: ConnectorAccount, caller: string) => othersPersonal(account, caller) && account.ownerLeft === true

/** Compte nommé (N3) : par identifiant, sinon par libellé sans casse ni accent ; jamais de repli (H83). */
function namedAccount(input: AccountChoiceInput, wanted: string, needed: AccountLevel): AccountChoice {
  const byId = input.accounts.find((account) => account.id === wanted.toLowerCase())
  const found = byId ? [byId] : input.accounts.filter((account) => comparable(account.label) === comparable(wanted))
  if (found.length === 0) {
    const usable = input.accounts.filter((account) => canServe(account, input.fn, needed) && !goneFor(account, input.caller))
    return { kind: "unknown_named", wanted, usable }
  }
  if (found.length > 1) return { kind: "ambiguous_named", wanted, accounts: found }
  if (goneFor(found[0], input.caller)) return { kind: "named_owner_left", account: found[0] }
  if (found[0].level < needed) return { kind: "named_below_level", account: found[0] }
  if (found[0].status !== "active") return { kind: "named_unavailable", account: found[0] }
  if (!coveredBy(found[0], input.fn)) return { kind: "named_outside_level", account: found[0] }
  return resolved(found[0], "named")
}

/**
 * La clé du client contournée (oto-now/oto-core#353, décidé par JB le 15/12) : le compte résolu sort sur la clé de
 * l'hôte alors que le client avait son propre compte du connecteur, actif ou en erreur, à l'une des étapes de l'appel
 * (le personnel de l'appelant, celui de l'équipe porteuse, celui de l'organisation), et qu'aucun compte actif du client
 * n'atteignait le niveau qu'exige la classe de la fonction (la lecture seule sur le compte de l'organisation pour une
 * fonction qui écrit, par exemple) ; ou un compte du client en erreur (`status` `error` : son autorisation expirée ou
 * retirée, à reconnecter), que la résolution ne prend jamais (décidé par JB le 15/12, même marque, sans raison à
 * part). Un compte désactivé ne compte pas : il l'a été exprès. L'appel reste servi par l'hôte ; la marque le fait voir
 * à part. Nommé, un compte de l'hôte n'est marqué que dans ce même cas (un compte actif du client au niveau, écarté par
 * la personne, n'est pas contourné) : l'exécutant des travaux, qui nomme le compte résolu à la mise en file, garde ainsi
 * la marque.
 */
function bypassMarked(choice: AccountChoice, steps: readonly { accounts: readonly ConnectorAccount[] }[], hostKeyed: ReadonlySet<string>, needed: AccountLevel): AccountChoice {
  if (choice.kind !== "account" || !hostKeyed.has(choice.account.id)) return choice
  const client = steps.flatMap(({ accounts }) => accounts).filter((account) => !hostKeyed.has(account.id) && (account.status === "active" || account.status === "error"))
  if (client.length === 0 || client.some((account) => account.status === "active" && account.level >= needed)) return choice
  return { kind: "account", account: { ...choice.account, clientKeyBypassed: true } }
}

/**
 * Compte d'un appel (H83 ; `droits-d-acces.md` § Partage d'un compte de connecteur) : le compte nommé, sinon le compte
 * personnel de l'appelant, sinon celui de l'équipe porteuse, sinon celui de l'organisation, pour tout connecteur (plus
 * d'étape de slot, P37). À chaque étape, seul compte un compte actif dont le niveau atteint celui de la classe (H67), et dont le niveau d'accès choisi au
 * consentement couvre la fonction (`servedAt`) ; un compte de l'appelant écarté par ce seul niveau refuse l'appel qui n'en nomme aucun ;
 * deux à la même étape → ambiguïté, jamais de choix silencieux (N5). Le compte personnel d'un autre, même partagé, ne
 * sert que nommé : faute de compte, le refus le nomme avec son propriétaire, sans le prendre ; celui d'une personne
 * partie ne sert plus à personne d'autre. La clé du client passe avant celle de l'hôte : les trois étapes se jouent
 * d'abord sur les comptes du client, puis sur ceux que sert la clé de l'hôte (`hostKeyed`), pour qu'un appel ne soit
 * jamais payé par l'hôte quand le client a posé sa clé à un niveau qui sert l'appel ; le compte nommé reste prioritaire.
 * Servi par l'hôte quand le client avait un compte sous ce niveau, ou en erreur, le compte résolu le dit (`bypassMarked`).
 */
export function chooseAccount(input: AccountChoiceInput): AccountChoice {
  const needed = requiredAccountLevel(input.fn.class)
  const { team, caller } = input
  const own = input.accounts.filter((account) => account.owner.kind === "user" && account.owner.userId === caller)
  const byOwner: { source: ResolvedAccount["source"]; accounts: ConnectorAccount[] }[] = [
    { source: "personal", accounts: own },
    ...(team ? [{ source: "team" as const, accounts: input.accounts.filter((account) => account.owner.kind === "team" && account.owner.teamId === team.id) }] : []),
    { source: "organisation", accounts: input.accounts.filter((account) => account.owner.kind === "org") },
  ]
  const hostKeyed = input.hostKeyed ?? new Set<string>()
  if (input.account !== undefined) return bypassMarked(namedAccount(input, input.account.trim(), needed), byOwner, hostKeyed, needed)
  const steps = [true, false].flatMap((client) =>
    byOwner.map(({ source, accounts }) => ({ source, accounts: accounts.filter((account) => hostKeyed.has(account.id) !== client) })),
  )
  const shared = input.accounts.filter(
    (account) => othersPersonal(account, caller) && canServe(account, input.fn, needed) && account.ownerLeft !== true,
  )
  // Un compte que l'appelant a connecté pour moins ne se remplace pas en silence par un autre des siens, de l'équipe ou de l'organisation.
  const narrow = own.find((account) => account.status === "active" && account.level >= needed && !coveredBy(account, input.fn))
  if (narrow) return { kind: "outside_level", account: narrow, able: steps.flatMap(({ accounts }) => accounts.filter((account) => canServe(account, input.fn, needed))), shared }
  for (const { source, accounts } of steps) {
    const usable = accounts.filter((account) => canServe(account, input.fn, needed))
    if (usable.length === 1) return bypassMarked(resolved(usable[0], source), byOwner, hostKeyed, needed)
    if (usable.length > 1) return { kind: "ambiguous_step", team: source === "team" ? team : null, accounts: usable }
  }
  // Le sien est à reconnecter (un consentement que le tiers ne reconnaît plus) : la personne le reconnecte. Celui d'un
  // connecteur privé passé de la clé au consentement ne se cite qu'à défaut d'un consentement à reconnecter.
  const failed = own.filter((account) => account.status === "error")
  const broken = failed.find((account) => account.outdated !== "mode") ?? failed[0]
  if (input.personal === true && broken) return { kind: "connect_needed", account: broken, shared }
  const seen = steps.flatMap((step) => (step.source === "personal" ? [] : step.accounts)).filter((account) => account.status === "active")
  if (seen.length > 0) return { kind: "below_level", accounts: seen, shared }
  return input.personal === true ? { kind: "connect_needed", account: null, shared } : { kind: "none", team, shared }
}

/**
 * Compte d'un appel à une fonction de connecteur (H83) : les comptes visibles du connecteur, la
 * décision de `chooseAccount`, et un refus qui dit à qui demander. Le compte résolu dit à qui il est quand il est
 * personnel (`ownerName`) : l'appelant, ou la personne qui le lui a partagé, lue dans l'annuaire. Une fonction sans
 * compte (`table.*`, ERP) n'est pas résolue : son appelant ne l'appelle pas (E03-S04).
 */
export async function resolveAccount(
  db: PlatformDb,
  identity: Identity,
  input: { fn: FunctionTraits; team: TeamRef | null; account?: string; origin: string },
): Promise<ResolvedAccount> {
  const scope = await connectorScopeFor(db, identity, input.fn.connector)
  const accounts = await connectorAccounts(db, identity, input.fn.connector, scope)
  const choice = chooseAccount({
    fn: input.fn,
    accounts,
    team: input.team,
    account: input.account,
    caller: identity.user.id,
    personal: isPersonalConnector(input.fn.connector, scope),
    hostKeyed: hostKeyedAccounts(input.fn.connector, accounts),
  })
  if (choice.kind !== "account" && isClosedToCaller(identity, input.fn.connector)) throw closedToStaff(identity, input.fn.connector)
  if (choice.kind !== "account") throw accountRefusal(choice, input.fn, await refusalWords(db, identity, choice, { origin: input.origin, connector: input.fn.connector }))
  const { owner } = choice.account
  if (owner.kind !== "user") return choice.account
  if (owner.userId === identity.user.id) return { ...choice.account, ownerName: identity.user.name }
  // Le compte d'une personne partie ne se résout jamais (`named_owner_left`) : sa propriétaire est dans l'annuaire.
  const name = (await memberDirectory(db, identity.org.id)).find((person) => person.userId === owner.userId)?.name
  if (name === undefined) {
    console.error(`[platform] resolveAccount: no directory name for the owner of account ${choice.account.id}`)
    throw new PlatformError("internal", "Internal error.")
  }
  return { ...choice.account, ownerName: name }
}

/** Équipe propriétaire effective d'un nœud (`node_owner`), si c'est une équipe. */
async function ownerTeam(db: PlatformDb, identity: Identity, nodeId: string): Promise<TeamRef | null> {
  const owner = await nodeOwner(db, nodeId)
  if (owner?.kind !== "team" || !owner.teamId) return null
  const mine = identity.teams.find((team) => team.id === owner.teamId)
  if (mine) return { id: mine.id, slug: mine.slug, name: mine.name }
  const teamId = owner.teamId
  const [team] = await inTransaction(
    db,
    "runningTeam: teams",
    (sql) => sql<TeamRef[]>`select id, slug, name from platform.teams where id = ${teamId} and org_id = ${identity.org.id}`,
  )
  return team ?? null
}

/** Les nœuds de `nodes` que la personne lit (niveau 1 au moins), décidé ici (E01-S07 AC23). */
async function readable<Node extends { id: string }>(db: PlatformDb, identity: Identity, nodes: readonly Node[]): Promise<Node[]> {
  const levels = await nodeLevels(db, identity, nodes.map((node) => node.id))
  return nodes.filter((node) => (levels.get(node.id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read)
}

/** Tableau visible à ce chemin : son équipe propriétaire ; un chemin invisible ou d'un autre type ne décide pas. */
async function tableTeam(db: PlatformDb, identity: Identity, tablePath: string): Promise<TeamRef | null> {
  const path = nodePathSchema.safeParse(tablePath)
  if (!path.success) return null
  const [node] = await inTransaction(
    db,
    "runningTeam: nodes",
    (sql) => sql<{ id: string }[]>`select id from platform.nodes where org_id = ${identity.org.id} and path = ${path.data} and kind = 'table'`,
  )
  const [table] = node ? await readable(db, identity, [node]) : []
  return table ? ownerTeam(db, identity, table.id) : null
}

/**
 * Dernière procédure du `ctx` (N11) : parmi les lignes `<p>_context` et `<p>_read` réussies de la
 * personne sous ce code, la plus récente dont la cible est une procédure qu'elle voit. Une ligne
 * pas encore écrite (le journal s'écrit sans retenir la réponse, H07) n'est pas vue.
 */
export async function lastProcedure(db: PlatformDb, identity: Identity, ctxCode: string): Promise<{ id: string; path: string } | null> {
  const orgId = identity.org.id
  const prefix = identity.org.prefix
  const lines = await inTransaction(db, "lastProcedure: journal", (sql) => sql<{ target: string | null }[]>`
    select j.target from platform.journal j where j.org_id = ${orgId} and j.user_id = ${identity.user.id} and j.ctx = ${ctxCode}
       and j.tool in (${`${prefix}_context`}, ${`${prefix}_read`}) and ${isFinishedLine(sql)} and j.is_error = false and j.target is not null
     order by j.ts desc, j.id desc limit ${JOURNAL_LOOKBACK}`)
  // Une cible de `context` peut être une phrase : seuls les chemins partent dans la liste lue (`path =
  // any`), les plus récents d'abord. Une liste liée n'a pas la borne de l'adresse de PostgREST (N22,
  // retirée avec sa face, E01-S10 f2) : `JOURNAL_LOOKBACK` borne les lignes lues.
  const paths: string[] = []
  for (const { target } of lines) {
    if (!target || !NODE_PATH_PATTERN.test(target) || paths.includes(target)) continue
    paths.push(target)
  }
  if (paths.length === 0) return null
  const nodes = await inTransaction(
    db,
    "lastProcedure: nodes",
    (sql) => sql<{ id: string; path: string }[]>`select id, path from platform.nodes where org_id = ${orgId} and kind = 'procedure' and path = any(${paths})`,
  )
  const byPath = new Map((await readable(db, identity, nodes)).map((node) => [node.path, node]))
  return paths.map((path) => byPath.get(path)).find((node) => node !== undefined) ?? null
}

/**
 * Équipe porteuse d'un appel (H84, N1) : ne lit que ce que l'ordre demande (tableau, puis journal
 * du `ctx`, puis comptes pour une fonction de connecteur), puis décide par `chooseTeam`. `null` :
 * aucune équipe ne porte l'appel. Refus : `not_found` (équipe inconnue), `ambiguous_team`.
 */
export async function runningTeam(
  db: PlatformDb,
  identity: Identity,
  input: { fn: FunctionTraits; team?: string; tablePath?: string; ctxCode: string | null },
): Promise<RunningTeam | null> {
  const choice: TeamChoiceInput = {
    fn: input.fn,
    teams: identity.teams.map(({ id, slug, name }) => ({ id, slug, name })),
    argument: input.team,
  }
  if (input.team === undefined) {
    choice.tableTeam = input.tablePath ? await tableTeam(db, identity, input.tablePath) : null
    const procedure = !choice.tableTeam && input.ctxCode ? await lastProcedure(db, identity, input.ctxCode) : null
    choice.procedureTeam = procedure ? await ownerTeam(db, identity, procedure.id) : null
    if (!choice.tableTeam && !choice.procedureTeam && input.fn.origin === "connecteur") {
      const accounts = await connectorAccounts(db, identity, input.fn.connector)
      const needed = requiredAccountLevel(input.fn.class)
      choice.capable = capableTeams(accounts, needed)
      choice.ownAccount = accounts.some(
        (account) => account.owner.kind === "user" && account.owner.userId === identity.user.id && canServe(account, input.fn, needed),
      )
    }
  }
  const decided = chooseTeam(choice)
  if (decided.kind !== "team") throw teamRefusal(decided, input.fn.name)
  return decided.team
}
