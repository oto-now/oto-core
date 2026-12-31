// Niveaux d'accès, décisions et refus « à qui demander » (E01-S04, E01-S07 ; H65 à H68, ADR-012
// § 3). Les niveaux se calculent en TypeScript (`access-levels.ts`) sur les faits lus sous le jeton de
// la personne (`access-facts.ts`) : chaque service décide ici, avant sa requête, et aucun niveau ne
// se lit plus par RPC. Les fonctions SQL de niveau qui restent en base (`node_level_for`,
// `node_level_of`) ne servent que la recherche (`search_content`, `route_candidates`), la lecture
// publique par lien (`public_node_by_token`) et le test de parité des nœuds (E01-S12 partie c).
// Sans ce module, chaque service formulerait son refus, et « à qui demander » divergerait d'une
// porte à l'autre.
//
// Repris de la maquette (`mcp-test/src/proto/identity.ts` l. 105-110, `describeTeam`) : la forme
// « team Ventes (lead: Claire Morel) ». Retiré : l'admin qui lit tout, le repli anonyme « the
// organisation admins » (H68 nomme les personnes). Repris d'Oto (`capabilities/_authz.py` l. 26-49) :
// un refus nomme le périmètre et propose une issue ; retiré : l'administrateur désigné par son rôle,
// sans nom.
import { nodeOwner, nodeOwners, readAccountFacts, readMemberCallers, readNodeChains, type ReadNodeChain } from "./access-facts"
import { ACCESS_LEVELS, ACCOUNT_LEVELS, accountLevelOf, callerOf, effectiveOwner, exposureOf, namesPrivateOwner, nodeLevelOf, subjectPairs } from "./access-levels"
import type { AccessLevel, AccountLevel, Caller, NodeChain, NodeExposure, Owner } from "./access-levels"
import type { PlatformDb } from "./db"
import { leadNames, leadWord, memberDirectory, teamsWithLeads, type DirectoryEntry } from "./directory"
import { fromDatabaseError, inTransaction, PlatformError } from "./errors"
import type { Identity } from "./identity"

export { ACCESS_LEVELS, ACCOUNT_LEVELS, emailFor, isOrgAdmin, isStaffWithGrant, leadsTeam, mayCleanDepartedAccount, namesPrivateOwner, requiredAccountLevel } from "./access-levels"
export type { AccessLevel, AccountLevel, Caller, NodeExposure, NodeOwner, Owner } from "./access-levels"
export { nodeOwner } from "./access-facts"
// Chemins de l'arbre (H50, H51), sans décision : `server/nodes/` les lit ici, `access-levels.ts` lui
// étant fermé (ESLint) ; sans eux, `lookup.ts` recopiait racine, ancêtres et profondeur (E03-S03).
export { ancestorPaths, nodeDepth, ROOT_PATH } from "./access-levels"

/**
 * Ce que l'appelant tente sur un nœud, et le niveau que cela exige : écrire le brouillon et publier
 * (H63 ; écrire publie, fiche D135, E11-S02), renommer par le titre publié (le chemin qui suit le titre,
 * HN-E11S02-18), poser ou retirer une règle d'accès (fiche D4, E05-S03), déplacer (H71, E03-S07),
 * changer son propriétaire (E08-S06, N19). L'action fixe le niveau et le verbe du refus.
 */
const NODE_ACTIONS = {
  write: ACCESS_LEVELS.write,
  publish: ACCESS_LEVELS.write,
  rename: ACCESS_LEVELS.write,
  share: ACCESS_LEVELS.manage,
  move: ACCESS_LEVELS.manage,
  transfer: ACCESS_LEVELS.manage,
  // E05-S10 : mettre à la corbeille, en restaurer (le niveau de « Déplacer »).
  trash: ACCESS_LEVELS.manage,
  restore: ACCESS_LEVELS.manage,
} as const

export type NodeAction = keyof typeof NODE_ACTIONS

/** Ce que l'appelant tente, sur un nœud ou un compte (`use`) : le verbe du refus et son issue. */
export type AccessAction = NodeAction | "use"

const ACTIONS: Record<AccessAction, { verb: string; ask: string }> = {
  write: { verb: "Writing", ask: "Ask them for access." },
  publish: { verb: "Publishing", ask: "Ask them to publish it." },
  rename: { verb: "Renaming", ask: "Ask them to rename it." },
  share: { verb: "Sharing", ask: "Ask them to share it." },
  move: { verb: "Moving", ask: "Ask them to move it." },
  transfer: { verb: "Changing the owner of", ask: "Ask them to change it." },
  trash: { verb: "Deleting", ask: "Ask them to delete it." },
  restore: { verb: "Restoring", ask: "Ask them to restore it." },
  use: { verb: "Using", ask: "Ask them for access." },
}

/** Au plus autant d'administrateurs nommés dans un refus, puis « and <n> more » (AC21). */
const MAX_NAMED = 3

/** Un niveau et le propriétaire qui dit à qui demander ; `owner` nul pour une cible invisible. */
type Decision = { level: AccessLevel; owner: Owner | null }

const INVISIBLE: Decision = { level: ACCESS_LEVELS.none, owner: null }

/**
 * Niveau de l'appelant sur chacun des nœuds, en une lecture, une transaction
 * (`access-facts.ts`) ; 0 pour un nœud inconnu, invisible ou d'une autre organisation. Pour les listes :
 * jamais au-dessus du niveau de la base, exact au seuil de la lecture (niveau ≥ 1). Un nœud dont un
 * ancêtre manque à la lecture (un chemin sans nœud ; la RLS n'en cache plus depuis E01-S08) est ramené à
 * la lecture : sans `node_owner`, son propriétaire effectif peut être faux (HN-E01S07-4, HN-E01S07-19). Une décision à
 * l'écriture ou à la gestion passe par `nodeLevel` ou `requireNodeLevel`. `trashed` : les nœuds à la corbeille se
 * décident aussi, au niveau qu'ils auraient vivants (`node.describe` : dire « à la corbeille » à qui le lisait).
 */
export async function nodeLevels(
  db: PlatformDb,
  identity: Identity,
  nodeIds: readonly string[],
  options: { trashed?: boolean } = {},
): Promise<Map<string, AccessLevel>> {
  const caller = callerOf(identity)
  const chains = await readNodeChains(db, identity.org.id, nodeIds, options)
  return new Map(
    nodeIds.map((id) => {
      const chain = chains.get(id)
      if (!chain) return [id, ACCESS_LEVELS.none]
      const level = nodeLevelOf(caller, chain)
      return [id, chain.complete || level <= ACCESS_LEVELS.read ? level : ACCESS_LEVELS.read]
    }),
  )
}

/**
 * La chaîne lue d'un nœud, prête pour une décision : incomplète (un chemin d'ancêtre sans nœud ; la
 * RLS n'en cache plus depuis E01-S08), elle reçoit son propriétaire effectif de `node_owner` (HN-E01S07-4).
 */
async function completedChain(db: PlatformDb, nodeId: string, read: ReadNodeChain): Promise<NodeChain> {
  return read.complete ? read : { ...read, owner: await nodeOwner(db, nodeId) }
}

/**
 * Décision sur un nœud : une chaîne incomplète reçoit son propriétaire de `node_owner`. `trashed` : un
 * nœud à la corbeille se décide aussi (E05-S10, restauration) ; sinon il vaut 0.
 */
async function nodeDecision(db: PlatformDb, identity: Identity, nodeId: string, trashed = false): Promise<Decision> {
  const read = (await readNodeChains(db, identity.org.id, [nodeId], { trashed })).get(nodeId)
  if (!read) return INVISIBLE
  const chain = await completedChain(db, nodeId, read)
  return { level: nodeLevelOf(callerOf(identity), chain), owner: effectiveOwner(chain) }
}

/**
 * Niveau de l'appelant sur un nœud, pour une décision ; 0 pour un nœud inconnu, invisible ou d'une
 * autre organisation. Exact : l'écart résiduel de HN-E01S07-4 (c), un ancêtre que l'appelant ne voyait
 * pas, est parti avec la RLS de niveau (E01-S08), qui n'isole plus que l'organisation.
 */
export async function nodeLevel(db: PlatformDb, identity: Identity, nodeId: string): Promise<AccessLevel> {
  return (await nodeDecision(db, identity, nodeId)).level
}

/**
 * Décision sur chacun des nœuds d'une liste qui décide au-delà de la lecture (E03-S06 : brouillon
 * servi à partir de l'écriture, P24 ; équipe propriétaire effective, H52) : niveau exact et
 * propriétaire effectif, comme `nodeDecision`, sur des faits lus en un lot (HN-E01S07-3) ; `node_owner`
 * pour une chaîne incomplète seulement. `nodeLevels` n'est exact qu'au seuil de la lecture
 * (HN-E01S07-19). Un nœud inconnu, invisible ou d'une autre organisation : niveau 0, sans propriétaire.
 * `trashed` : les nœuds à la corbeille se décident aussi (E05-S10, liste de la corbeille).
 */
export async function nodeDecisions(
  db: PlatformDb,
  identity: Identity,
  nodeIds: readonly string[],
  options: { trashed?: boolean } = {},
): Promise<Map<string, { level: AccessLevel; owner: Owner | null }>> {
  const caller = callerOf(identity)
  const chains = await readNodeChains(db, identity.org.id, nodeIds, options)
  const decisions = new Map<string, Decision>()
  for (const id of nodeIds) {
    const read = chains.get(id)
    // Un chemin d'ancêtre sans nœud (la RLS n'en cache plus depuis E01-S08) : une lecture de
    // `node_owner` par chaîne incomplète.
    const chain = read && !read.complete ? { ...read, owner: await nodeOwner(db, id) } : read
    decisions.set(id, chain ? { level: nodeLevelOf(caller, chain), owner: effectiveOwner(chain) } : INVISIBLE)
  }
  return decisions
}

/** Une règle posée sur un nœud même : son sujet (une équipe, une personne ou toute l'organisation) et son niveau. */
export type OwnRule = { teamId: string | null; userId: string | null; org: boolean; level: AccessLevel }

/**
 * Ce que l'arbre des écrans sait d'un nœud : `visible`, le niveau de l'identité de membre, qui filtre l'arbre (exact au
 * seuil de la lecture, comme `nodeLevels`) ; `level`, le niveau exact de l'identité réelle, jamais sous `visible` (un
 * administrateur garde la gestion) ; `rules`, les règles posées sur le nœud même.
 */
export type TreeAccess = { visible: AccessLevel; level: AccessLevel; rules: OwnRule[] }

/**
 * `TreeAccess` de chacun des nœuds, sur les chaînes lues une fois pour les deux identités (`identity`, la réelle, et
 * `member`, son identité de membre pour l'arbre ; la réelle par défaut) : une lecture des faits, et une de `node_owner`
 * pour toutes les chaînes incomplètes, s'il en est (`nodeDecisions` en fait une par chaîne). Un nœud inconnu, à la
 * corbeille ou d'une autre organisation manque à la carte. `trashed` : les nœuds à la corbeille se décident aussi, comme
 * vivants (`nodeLevels`). Sans `member`, `visible` est le niveau de `nodeLevels`, le filtre de `node.describe` : celui de
 * la lecture en lot de l'écran (`GET nodes/describe`), qui passe `trashed`.
 */
export async function treeAccess(
  db: PlatformDb,
  identity: Identity,
  nodeIds: readonly string[],
  { member = identity, trashed = false }: { member?: Identity; trashed?: boolean } = {},
): Promise<Map<string, TreeAccess>> {
  const chains = await readNodeChains(db, identity.org.id, nodeIds, { trashed })
  const owners = await nodeOwners(db, [...chains.values()].filter((chain) => !chain.complete).map((chain) => chain.node.id))
  const [real, asMember] = [callerOf(identity), callerOf(member)]
  const access = new Map<string, TreeAccess>()
  for (const [id, read] of chains) {
    const seen = nodeLevelOf(asMember, read)
    const visible = read.complete || seen <= ACCESS_LEVELS.read ? seen : ACCESS_LEVELS.read
    const exact = nodeLevelOf(real, read.complete ? read : { ...read, owner: owners.get(id) ?? null })
    const rules = read.rules.filter((rule) => rule.targetId === id).map(({ teamId, userId, org, level }) => ({ teamId, userId, org: org === true, level }))
    access.set(id, { visible, level: exact > visible ? exact : visible, rules })
  }
  return access
}

/** Un niveau avant et après un changement de règles. */
export type LevelPair = { before: AccessLevel; after: AccessLevel }

/** Ce qu'un « pour qui » en lot sait d'un nœud : le niveau exact de l'identité, son propriétaire effectif, ses règles propres. */
export type RuleSetNode = { level: AccessLevel; owner: Owner | null; rules: OwnRule[] }

/** Un membre que rien ne nomme, d'une équipe (`teamId`) ou d'aucune : ce que lit l'équipe, ou toute l'organisation. */
export function plainCaller(identity: Identity, teamId: string | null): Caller {
  return { userId: "", orgId: identity.org.id, isOrgAdmin: false, teamIds: new Set(teamId === null ? [] : [teamId]), ledTeamIds: new Set() }
}

/**
 * Le « pour qui » de plusieurs nœuds à la fois (`GET nodes/rules/impact`, `PATCH nodes/rules`) : les chaînes lues une
 * fois, le propriétaire des chaînes incomplètes en une lecture (comme `treeAccess`), et sur demande (`members`) les
 * membres de l'organisation (`moveLevels`). `compare` rend, pour un appelant, son niveau sur chaque nœud lu avant et
 * après avoir remplacé les règles propres des nœuds de `replaced` ; la règle d'un nœud hors de la chaîne n'y compte pas.
 * `teamIds` : les équipes que nomme une règle des chaînes ou qui possèdent un nœud.
 * Un nœud inconnu, à la corbeille ou d'une autre organisation manque aux cartes. Calcul pur sur les faits lus.
 */
export async function ruleSetFacts(db: PlatformDb, identity: Identity, nodeIds: readonly string[], { members = false } = {}) {
  const [chains, callers] = await Promise.all([readNodeChains(db, identity.org.id, nodeIds), members ? readMemberCallers(db, identity.org.id) : []])
  const owners = await nodeOwners(db, [...chains.values()].filter((chain) => !chain.complete).map((chain) => chain.node.id))
  const complete = new Map([...chains].map(([id, read]): [string, NodeChain] => [id, read.complete ? read : { ...read, owner: owners.get(id) ?? null }]))
  const own = (id: string, chain: NodeChain) => chain.rules.filter((rule) => rule.targetId === id).map(({ teamId, userId, org, level }) => ({ teamId, userId, org: org === true, level }))
  const real = callerOf(identity)
  const nodes = new Map([...complete].map(([id, chain]): [string, RuleSetNode] => [id, { level: nodeLevelOf(real, chain), owner: effectiveOwner(chain), rules: own(id, chain) }]))
  const compare = (who: Caller, replaced: ReadonlyMap<string, readonly OwnRule[]>): Map<string, LevelPair> => {
    const written = [...replaced].flatMap(([targetId, rules]) => rules.map((rule) => ({ ...rule, targetId })))
    return new Map(
      [...complete].map(([id, chain]) => {
        const rules = [...chain.rules.filter((rule) => !replaced.has(rule.targetId)), ...written]
        return [id, { before: nodeLevelOf(who, chain), after: nodeLevelOf(who, { ...chain, rules }) }]
      }),
    )
  }
  // Les équipes que nomme une règle d'une chaîne, ou qui possèdent un nœud : celles dont l'accès peut changer.
  const teamIds = new Set([...complete.values()].flatMap((chain) => [...chain.rules.map((rule) => rule.teamId), effectiveOwner(chain)?.teamId ?? null]).filter((id) => id !== null))
  return { nodes, callers, compare, teamIds }
}

/**
 * Niveau de l'appelant sur chacun des comptes, sur l'échelle des comptes (`ACCOUNT_LEVELS`), en deux lectures ; 0 pour
 * un compte inconnu ou invisible.
 */
export async function accountLevels(
  db: PlatformDb,
  identity: Identity,
  accountIds: readonly string[],
): Promise<Map<string, AccountLevel>> {
  const caller = callerOf(identity)
  const facts = await readAccountFacts(db, identity.org.id, accountIds)
  return new Map(
    accountIds.map((id) => {
      const account = facts.get(id)
      return [id, account ? accountLevelOf(caller, account) : ACCOUNT_LEVELS.none]
    }),
  )
}

async function accountDecision(db: PlatformDb, identity: Identity, accountId: string): Promise<{ level: AccountLevel; owner: Owner | null }> {
  const facts = (await readAccountFacts(db, identity.org.id, [accountId])).get(accountId)
  if (!facts) return { level: ACCOUNT_LEVELS.none, owner: null }
  return { level: accountLevelOf(callerOf(identity), facts), owner: facts.account.owner }
}

/** Niveau de l'appelant sur un compte de connecteur (`ACCOUNT_LEVELS`) ; 0 pour un compte inconnu ou invisible. */
export async function accountLevel(db: PlatformDb, identity: Identity, accountId: string): Promise<AccountLevel> {
  return (await accountDecision(db, identity, accountId)).level
}

/** « Ada Martin », « A and B », « A, B and C », « A, B, C and 2 more ». */
function namesList(names: string[]): string {
  if (names.length > MAX_NAMED) {
    return `${names.slice(0, MAX_NAMED).join(", ")} and ${names.length - MAX_NAMED} more`
  }
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

/** Noms des administrateurs : « Ada Martin », « A and B », « A, B, C and 2 more » ; vide sans administrateur. */
export function administratorNames(directory: DirectoryEntry[]): string {
  // Tri en mémoire, en français, comme les équipes de l'identité : l'ordre ne dépend pas de la
  // collation de la base de l'hôte.
  const names = directory
    .filter((person) => person.role === "admin")
    .map((person) => person.name)
    .sort((a, b) => a.localeCompare(b, "fr"))
  return namesList(names)
}

/** « the administrators of Acme (Ada Martin) », ou sans parenthèse quand l'organisation n'en a pas. */
export function administrators(identity: Identity, directory: DirectoryEntry[]): string {
  const names = administratorNames(directory)
  const who = `the administrators of ${identity.org.name}`
  return names ? `${who} (${names})` : who
}

/** « lead: Claire Morel », « leads: Claire Morel, Paul Girard » : les responsables nommés d'une équipe. */
function leadsWords(names: readonly string[]): string {
  return `${leadWord(names.length)}: ${names.join(", ")}`
}

/**
 * À qui demander (H68), d'après le propriétaire : « team Ventes (lead: Claire Morel) », « team Ventes
 * (leads: Claire Morel, Léa Roux) » (E05-S13), « team Support » (sans responsable), « the administrators
 * of Acme (Ada Martin) », « its owner ». Les noms viennent de `member_directory` (`memberDirectory`,
 * `directory.ts`), lus avec l'équipe et ses responsables dans une transaction (face SQL, E01-S10), où
 * `memberDirectory` reprend la sienne.
 */
export async function describeOwner(db: PlatformDb, identity: Identity, owner: Owner): Promise<string> {
  if (owner.kind === "user") return "its owner"
  const { teamId } = owner
  if (owner.kind === "org" || !teamId) return administrators(identity, await memberDirectory(db, identity.org.id))
  return inTransaction(db, "describeOwner", async (sql) => {
    const directory = await memberDirectory(db, identity.org.id)
    const [team] = await teamsWithLeads(sql, identity.org.id, teamId).catch((error) => {
      throw fromDatabaseError(error, "describeOwner: teams")
    })
    // Une équipe illisible (supprimée entre deux lectures) : ses administrateurs restent ceux à qui
    // demander.
    if (!team) return administrators(identity, directory)
    const names = leadNames(team.leads, (userId) => directory.find((person) => person.userId === userId)?.name)
    return names.length > 0 ? `team ${team.name} (${leadsWords(names)})` : `team ${team.name}`
  })
}

/** Même réponse qu'un chemin inexistant : un nœud invisible est introuvable (H68). */
export function unknownPath(path: string): string {
  return `Unknown path ${path}.`
}

/** Le refus d'une règle qui nommerait la personne d'un espace personnel sur l'un de ses nœuds (`namesPrivateOwner`). */
export function privateOwnerRule(path: string): string {
  return `A rule naming the owner of the private space of ${path} would change nothing: its owner manages it whatever the rules. Share it with a team or another person.`
}

/**
 * Refuse, avant toute écriture, une règle qui nommerait (`userId`) la personne de l'espace personnel qui porte le nœud
 * (`invalid_arguments`, `details.reason` `owner_subject`), comme sur son compte personnel (décidé par Alexis le 18/12/2026).
 */
export function refusePrivateOwnerRule(owner: Parameters<typeof namesPrivateOwner>[0], userId: string, path: string): void {
  if (namesPrivateOwner(owner, userId)) throw new PlatformError("invalid_arguments", privateOwnerRule(path), { reason: "owner_subject" })
}

/**
 * « Writing ventes/devis is reserved to team Ventes (lead: Claire Morel). Ask them for access. » `reader` : l'appelant lit
 * le nœud qu'il ne peut pas écrire ; le refus d'écrire propose d'abord le changement par un commentaire, l'appel exact de
 * `comment.add` au préfixe de l'organisation, puis l'accès si la personne doit écrire elle-même.
 */
export function reservedTo(action: AccessAction, target: string, who: string, reader?: { prefix: string }): string {
  const { verb, ask } = ACTIONS[action]
  if (action !== "write" || !reader) return `${verb} ${target} is reserved to ${who}. ${ask}`
  const call = `${reader.prefix}_call {"function": "comment.add", "arguments": {"path": ${JSON.stringify(target)}, "block": "<ref>", "quote": "<passage>", "text": "<the change>"}}`
  return `${verb} ${target} is reserved to ${who}. You can read it: suggest the change with ${call}, then tell the user it waits for them. If the user must write it themselves, ask them for access.`
}

/**
 * Exige sur un nœud le niveau de l'action (écrire et publier : 2, gérer : 3) et rend le niveau de
 * l'appelant. Invisible : `not_found` (H68) ; visible sans le niveau : `forbidden`, qui dit à qui
 * demander, et à qui lit le nœud sans l'écrire, de proposer d'abord le changement par un commentaire (`reservedTo`).
 * Décidé comme `nodeLevel`, exact depuis E01-S08.
 */
export async function requireNodeLevel(
  db: PlatformDb,
  identity: Identity,
  node: { id: string; path: string },
  action: NodeAction,
): Promise<AccessLevel> {
  // Restaurer décide sur un nœud à la corbeille, que toute autre action tient pour absent (E05-S10).
  const { level, owner } = await nodeDecision(db, identity, node.id, action === "restore")
  if (level >= NODE_ACTIONS[action]) return level
  if (level === ACCESS_LEVELS.none || !owner) throw new PlatformError("not_found", unknownPath(node.path))
  const reader = level === ACCESS_LEVELS.read ? { prefix: identity.org.prefix } : undefined
  throw new PlatformError("forbidden", reservedTo(action, node.path, await describeOwner(db, identity, owner), reader))
}

/**
 * Exige un niveau sur un compte de connecteur (H67, échelle des comptes) et rend le niveau de l'appelant. Invisible :
 * `not_found` ; visible sans le niveau : `forbidden`, qui dit à qui demander.
 */
export async function requireAccountLevel(
  db: PlatformDb,
  identity: Identity,
  account: { id: string; label: string },
  needed: AccountLevel,
): Promise<AccountLevel> {
  const { level, owner } = await accountDecision(db, identity, account.id)
  if (level >= needed) return level
  if (level === ACCOUNT_LEVELS.none || !owner) throw new PlatformError("not_found", `Unknown account « ${account.label} ».`)
  throw new PlatformError("forbidden", reservedTo("use", `account « ${account.label} »`, await describeOwner(db, identity, owner)))
}

/**
 * Les niveaux de chaque membre sur un nœud avant et après un déplacement, et son propriétaire effectif ; `teams` et
 * `org`, ceux d'un membre que rien d'autre ne nomme, pour chaque équipe qu'une règle comptée nomme d'un côté ou de
 * l'autre (hors de l'équipe propriétaire) et pour toute l'organisation : ce que la réponse de `node.move` nomme.
 */
export type MoveLevels = {
  callers: Caller[]
  before: Map<string, AccessLevel>
  after: Map<string, AccessLevel>
  owners: { before: Owner | null; after: Owner | null }
  teams: Map<string, LevelPair>
  org: LevelPair
}

/** `NodeExposure` d'un nœud, sur sa chaîne lue une fois ; `null` quand il manque. Calcul pur sur les faits lus. */
export async function nodeExposure(db: PlatformDb, identity: Identity, nodeId: string): Promise<NodeExposure | null> {
  const read = (await readNodeChains(db, identity.org.id, [nodeId])).get(nodeId)
  if (!read) return null
  return exposureOf({ userId: identity.user.id, orgId: identity.org.id }, await completedChain(db, nodeId, read))
}

/**
 * Ce qu'un déplacement changerait (E05-S10, AC-b7) : le niveau de chaque membre de l'organisation sur
 * le nœud à sa place, puis sous `parentId` au chemin `newPath` (ses règles propres le suivent, celles de
 * ses anciens ancêtres restent, H71), et le propriétaire effectif de chaque place ; `null` quand le nœud
 * ou le parent manque. `owner` : le propriétaire qu'il prendrait en passant dans un autre espace (décidé par JB le
 * 17/12/2026), sinon il garde le sien. Calcul pur sur les faits lus (H66), sans rien écrire.
 */
export async function moveLevels(db: PlatformDb, identity: Identity, move: { nodeId: string; parentId: string; newPath: string; owner?: Owner }): Promise<MoveLevels | null> {
  const [chains, callers] = await Promise.all([readNodeChains(db, identity.org.id, [move.nodeId, move.parentId]), readMemberCallers(db, identity.org.id)])
  const read = chains.get(move.nodeId)
  const parent = chains.get(move.parentId)
  if (!read || !parent) return null
  const current = await completedChain(db, move.nodeId, read)
  const moved: NodeChain = {
    node: { ...current.node, path: move.newPath, ...(move.owner ? { owner: move.owner } : {}) },
    ancestors: [...parent.ancestors, parent.node],
    rules: [...parent.rules, ...current.rules.filter((rule) => rule.targetId === move.nodeId)],
  }
  return {
    callers,
    before: new Map(callers.map((caller) => [caller.userId, nodeLevelOf(caller, current)])),
    after: new Map(callers.map((caller) => [caller.userId, nodeLevelOf(caller, moved)])),
    owners: { before: effectiveOwner(current), after: effectiveOwner(moved) },
    ...subjectPairs(identity.org.id, current, moved),
  }
}

/** Le niveau d'un membre sur un nœud, et celui qu'il aurait sans la règle qui le nomme sur ce nœud même. */
export type MemberLevel = { level: AccessLevel; inherited: AccessLevel }

/**
 * Les niveaux des membres d'une équipe sur un nœud (1.4.12, droits par personne) : chacun tel que le calcul le décide
 * (`nodeLevelOf`, sur les faits de chaque membre, comme `moveLevels`), et ce qu'il aurait sans sa règle nominative sur ce
 * nœud (`inherited`), ce que « Rétablir » rend. Avec eux, l'accès par défaut de l'équipe (`team`) : le niveau d'un membre sans
 * règle qui le nomme ni responsabilité, et celui qu'il aurait sans la règle de l'équipe sur ce nœud. `null` quand le nœud
 * manque. Calcul pur sur les faits lus, sans rien écrire.
 */
export async function teamMemberLevels(db: PlatformDb, identity: Identity, nodeId: string, teamId: string): Promise<{ members: Map<string, MemberLevel>; team: MemberLevel } | null> {
  const [chains, callers] = await Promise.all([readNodeChains(db, identity.org.id, [nodeId]), readMemberCallers(db, identity.org.id)])
  const read = chains.get(nodeId)
  if (!read) return null
  const chain = await completedChain(db, nodeId, read)
  const members = new Map(
    callers
      .filter((caller) => caller.teamIds.has(teamId))
      .map((caller): [string, MemberLevel] => {
        const without: NodeChain = { ...chain, rules: chain.rules.filter((rule) => rule.targetId !== nodeId || rule.userId !== caller.userId) }
        return [caller.userId, { level: nodeLevelOf(caller, chain), inherited: nodeLevelOf(caller, without) }]
      }),
  )
  // Un membre de l'équipe que rien ne nomme : aucune règle de personne ne le vise (identifiant vide), aucune équipe qu'il mène.
  const plain: Caller = { userId: "", orgId: identity.org.id, isOrgAdmin: false, teamIds: new Set([teamId]), ledTeamIds: new Set() }
  const withoutTeam: NodeChain = { ...chain, rules: chain.rules.filter((rule) => rule.targetId !== nodeId || rule.teamId !== teamId) }
  return { members, team: { level: nodeLevelOf(plain, chain), inherited: nodeLevelOf(plain, withoutTeam) } }
}

/**
 * Le niveau d'un simple membre d'une équipe sur chacun des nœuds, en un lot (les partages d'une équipe) : un membre
 * que rien ne nomme, comme `plain` de `teamMemberLevels` ; ce que l'équipe lit, sans personne en particulier. Exact au
 * seuil de la lecture, comme `nodeLevels` : une chaîne incomplète est ramenée à la lecture. 0 pour un nœud inconnu.
 */
export async function teamReadLevels(db: PlatformDb, identity: Identity, teamId: string, nodeIds: readonly string[]): Promise<Map<string, AccessLevel>> {
  const plain: Caller = { userId: "", orgId: identity.org.id, isOrgAdmin: false, teamIds: new Set([teamId]), ledTeamIds: new Set() }
  const chains = await readNodeChains(db, identity.org.id, nodeIds)
  return new Map(
    nodeIds.map((id) => {
      const chain = chains.get(id)
      if (!chain) return [id, ACCESS_LEVELS.none]
      const level = nodeLevelOf(plain, chain)
      return [id, chain.complete || level <= ACCESS_LEVELS.read ? level : ACCESS_LEVELS.read]
    }),
  )
}

/**
 * Les membres de l'organisation qui lisent un nœud (niveau 1 au moins), par identifiant : ceux qu'un commentaire de la
 * page peut mentionner. Chacun tel que le calcul le décide (`nodeLevelOf`, sur les faits de chaque membre, comme
 * `teamMemberLevels`) ; vide quand le nœud manque. `trashed` : un nœud à la corbeille se décide aussi, comme vivant (qui
 * lisait le dossier supprimé que l'email de la corbeille nomme). Calcul pur sur les faits lus, sans rien écrire.
 */
export const nodeReaders = async (db: PlatformDb, identity: Identity, nodeId: string, options: { trashed?: boolean } = {}): Promise<Set<string>> =>
  (await nodesReaders(db, identity, [nodeId], options)).get(nodeId) ?? new Set()

/** `nodeReaders` de plusieurs nœuds, sur des faits lus en un lot (les sources d'une page) ; un nœud qui manque n'y est pas. */
export async function nodesReaders(db: PlatformDb, identity: Identity, nodeIds: readonly string[], options: { trashed?: boolean } = {}): Promise<Map<string, Set<string>>> {
  const [chains, callers] = await Promise.all([readNodeChains(db, identity.org.id, nodeIds, options), readMemberCallers(db, identity.org.id)])
  const decided = await Promise.all([...chains].map(async ([id, read]) => [id, await completedChain(db, id, read)] as const))
  return new Map(decided.map(([id, chain]) => [id, new Set(callers.filter((caller) => nodeLevelOf(caller, chain) >= ACCESS_LEVELS.read).map((caller) => caller.userId))]))
}

/**
 * L'accès de toute l'organisation sur un nœud (1.4.13) : le niveau d'un membre qu'aucune règle ne nomme, ni lui ni une
 * équipe, donc la règle d'organisation la plus proche, posée sur le nœud ou héritée d'un dossier, ou le défaut du
 * propriétaire (Tout le monde lit) ; et celui qu'il aurait sans la règle d'organisation du nœud même (`inherited`).
 * `null` quand le nœud manque. Calcul pur sur les faits lus, sans rien écrire.
 */
export async function organisationLevel(db: PlatformDb, identity: Identity, nodeId: string): Promise<MemberLevel | null> {
  const read = (await readNodeChains(db, identity.org.id, [nodeId])).get(nodeId)
  if (!read) return null
  const chain = await completedChain(db, nodeId, read)
  const anyone: Caller = { userId: "", orgId: identity.org.id, isOrgAdmin: false, teamIds: new Set(), ledTeamIds: new Set() }
  const withoutOrg: NodeChain = { ...chain, rules: chain.rules.filter((rule) => rule.targetId !== nodeId || rule.org !== true) }
  return { level: nodeLevelOf(anyone, chain), inherited: nodeLevelOf(anyone, withoutOrg) }
}
