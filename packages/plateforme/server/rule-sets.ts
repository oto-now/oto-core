// Le « pour qui » de plusieurs nœuds d'un seul tenant (`PATCH nodes/rules`) et son plan, que l'aperçu reprend
// (`rule-sets-impact.ts`) : chaque nœud reçoit un jeu complet de règles propres, dans une transaction, tout ou rien.
// Les droits sont ceux d'une règle seule (`setNodeRule`, `setGeneralAccess`), décidés avant la requête et pour tous les
// nœuds avant la moindre écriture : la gestion de chaque nœud (`share`), l'administrateur pour une règle `manage` neuve
// ou changée, pas d'accès général dans un espace personnel ni de règle qui nomme sa personne, un sujet de l'organisation,
// l'équipe propriétaire jamais sous toute l'organisation. Un seul refus, et rien ne s'écrit ; la réponse nomme chaque
// nœud qui bloque. Les lectures et l'écriture sont en nombre fixe, quel que soit le nombre de nœuds. Sans lui, « Aligner »
// N sous-pages s'arrête à mi-chemin au premier refus, et « Annuler » n'a pas d'état d'avant.
import { ACCESS_LEVEL_NAMES, nodeRulesBodySchema, type AccessLevelName, type NodeRuleSet, type NodeRulesWritten, type RuleSetInput, type RuleSetRefusal } from "../schemas"
import { ACCESS_LEVELS, describeOwner, isOrgAdmin, namesPrivateOwner, plainCaller, privateOwnerRule, reservedTo, ruleSetFacts, unknownPath, type AccessLevel, type OwnRule, type RuleSetNode } from "./access"
import type { PlatformDb } from "./db"
import { changedMeanwhile, inTransaction, invalidInput, PlatformError } from "./errors"
import type { Identity } from "./identity"
import type { Mutation } from "./members"
import { teamNames } from "./nodes/tree-parts"

/** Un nœud demandé, par son chemin ou son identifiant, et son jeu de règles (`null` : aucune règle propre). */
export type RuleSetEntry = { target: { path: string } | { id: string }; rules: RuleSetInput | null }

type NodeLine = { id: string; path: string; title: string }

/** Un nœud demandé et lu : sa ligne, ce que les droits en savent, ses règles propres une fois le jeu appliqué. */
export type PlannedNode = { node: NodeLine; facts: RuleSetNode; replaced: OwnRule[]; changed: boolean }

/** Le plan d'un « pour qui » en lot : chaque nœud demandé dans l'ordre (`null` : introuvable), et ce qui bloque. */
export type RuleSetPlan = Awaited<ReturnType<typeof ruleSetFacts>> & { entries: (PlannedNode | null)[]; blocked: RuleSetRefusal[]; names: Map<string, string>; replaced: Map<string, OwnRule[]> }

type RuleRow = { id: string; node_id: string; subject_team_id: string | null; subject_user_id: string | null; subject_org: boolean; level: string }

function levelOf(name: string): AccessLevel {
  const rank = ACCESS_LEVEL_NAMES.findIndex((level) => level === name)
  return (rank < 0 ? ACCESS_LEVELS.none : rank) as AccessLevel
}

function nameOf(level: number): AccessLevelName {
  return ACCESS_LEVEL_NAMES[level] ?? "none"
}

/** Le sujet d'une règle, une clé : l'organisation, une équipe ou une personne. */
function keyOf(rule: Pick<OwnRule, "teamId" | "userId" | "org">): string {
  return rule.org ? "org" : rule.teamId !== null ? `team:${rule.teamId}` : `user:${rule.userId}`
}

/** Les règles propres d'un nœud une fois le jeu appliqué ; sans `people`, celles des personnes restent. */
function ownRulesOf(rules: RuleSetInput | null, existing: readonly OwnRule[]): OwnRule[] {
  if (rules === null) return []
  const subject = (kind: "team" | "user") => (rule: { id: string; level: AccessLevelName }) =>
    ({ teamId: kind === "team" ? rule.id.toLowerCase() : null, userId: kind === "user" ? rule.id.toLowerCase() : null, org: false, level: levelOf(rule.level) })
  const general = rules.general === null ? [] : [{ teamId: null, userId: null, org: true, level: levelOf(rules.general) }]
  const people = rules.people === undefined ? existing.filter((rule) => rule.userId !== null) : rules.people.map(subject("user"))
  return [...general, ...rules.teams.map(subject("team")), ...people]
}

/** Les règles d'un côté absentes de l'autre, ou à un autre niveau. */
function differing(from: readonly OwnRule[], to: readonly OwnRule[]): OwnRule[] {
  const levels = new Map(to.map((rule) => [keyOf(rule), rule.level]))
  return from.filter((rule) => levels.get(keyOf(rule)) !== rule.level)
}

/** Le jeu complet de règles propres d'un nœud, dans la forme d'une écriture ; `null` sans règle propre. */
export function ruleSetView(rules: readonly OwnRule[]): NodeRuleSet | null {
  if (rules.length === 0) return null
  const subjects = (pick: (rule: OwnRule) => string | null) =>
    rules.flatMap((rule) => (pick(rule) === null ? [] : [{ id: pick(rule) as string, level: nameOf(rule.level) }])).sort((a, b) => a.id.localeCompare(b.id))
  const general = rules.find((rule) => rule.org)
  return { general: general ? nameOf(general.level) : null, teams: subjects((rule) => rule.teamId), people: subjects((rule) => rule.userId) }
}

/** Les personnes de l'organisation parmi `userIds`, en une lecture ; aucune sans personne. */
async function knownPeople(db: PlatformDb, orgId: string, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const rows = await inTransaction(db, "rules: rule set people", (sql) => sql<{ user_id: string }[]>`
    select user_id from platform.members where org_id = ${orgId} and user_id = any(${userIds}::uuid[])`)
  return new Set(rows.map((row) => row.user_id))
}

type Refusal = Pick<RuleSetRefusal, "code" | "message">

const invalid = (message: string): Refusal => ({ code: "invalid_arguments", message })

/**
 * La règle refusée d'un nœud lu et géré, sinon `null` ; seulement si son jeu change quelque chose. Les refus d'une règle
 * seule (`setNodeRule`, `setGeneralAccess`), même message : `manage` neuf ou changé, à l'administrateur ; pas d'accès
 * général dans un espace personnel, ni de règle neuve ou changée qui nomme sa personne (`owner_subject`) ; un sujet de
 * l'organisation ; l'équipe propriétaire jamais sous toute l'organisation.
 */
function ruleRefusal(identity: Identity, planned: PlannedNode, context: { organisation: AccessLevel; teams: Map<string, string>; people: Set<string> }): Refusal | null {
  const { node, facts, replaced } = planned
  if (!planned.changed) return null
  if (!isOrgAdmin(identity) && differing(replaced, facts.rules).some((rule) => rule.level === ACCESS_LEVELS.manage)) {
    return { code: "forbidden", message: `Only an administrator of ${identity.org.name} can grant the manage level.` }
  }
  if (facts.owner?.kind === "user" && replaced.some((rule) => rule.org)) {
    return invalid(`${node.path} is in a private space: share it with people or teams, not with the whole organisation.`)
  }
  // Une règle neuve ou changée qui nomme la personne de l'espace personnel ; une règle déjà posée, qui ne compte plus, reste.
  if (differing(replaced, facts.rules).some((rule) => namesPrivateOwner(facts.owner, rule.userId))) return invalid(privateOwnerRule(node.path))
  const team = replaced.find((rule) => rule.teamId !== null && !context.teams.has(rule.teamId))
  if (team) return invalid(`No team ${team.teamId} in ${identity.org.name}.`)
  const person = replaced.find((rule) => rule.userId !== null && !context.people.has(rule.userId))
  if (person) return invalid(`No user ${person.userId} in ${identity.org.name}.`)
  const owned = facts.owner?.kind === "team" ? replaced.find((rule) => rule.teamId === facts.owner?.teamId) : undefined
  if (owned && owned.level < context.organisation) {
    return invalid(`The whole organisation has ${nameOf(context.organisation)} on ${node.path}: its owner team cannot have less. Lower the access of the whole organisation first.`)
  }
  return null
}

/** « Sharing <chemin> is reserved to team Ventes (lead: …). » pour chaque nœud lu sans la gestion ; une description par propriétaire. */
async function shareRefusals(db: PlatformDb, identity: Identity, unmanaged: readonly PlannedNode[]): Promise<Map<string, string>> {
  const owners = new Map(unmanaged.flatMap(({ facts }) => (facts.owner ? [[`${facts.owner.kind}:${facts.owner.teamId}:${facts.owner.userId}`, facts.owner] as const] : [])))
  const described = new Map(await Promise.all([...owners].map(async ([key, owner]) => [key, await describeOwner(db, identity, owner)] as const)))
  return new Map(unmanaged.map(({ node, facts }) => {
    const who = facts.owner ? described.get(`${facts.owner.kind}:${facts.owner.teamId}:${facts.owner.userId}`) : undefined
    return [node.id, who === undefined ? unknownPath(node.path) : reservedTo("share", node.path, who)]
  }))
}

/** L'entrée d'un nœud introuvable : ce que la demande en disait, rien de plus (H68). */
function notFound(entry: RuleSetEntry): RuleSetRefusal {
  if ("id" in entry.target) return { id: entry.target.id, path: null, code: "not_found", message: `Unknown id ${entry.target.id}.` }
  return { id: null, path: entry.target.path, code: "not_found", message: unknownPath(entry.target.path) }
}

/**
 * Le plan d'un jeu de règles sur des nœuds : leurs lignes en une lecture, leurs chaînes et niveaux (`ruleSetFacts`, et
 * les membres sur demande, pour l'aperçu), les équipes et personnes nommées en une lecture chacune ; puis, pour chaque
 * nœud dans l'ordre, ce qui le bloquerait. Un nœud inconnu, à la corbeille ou illisible est introuvable (H68) ; un nœud
 * donné deux fois est refusé à sa seconde place. Rien ne s'écrit.
 */
export async function planRuleSets(db: PlatformDb, identity: Identity, entries: readonly RuleSetEntry[], options: { members?: boolean } = {}): Promise<RuleSetPlan> {
  const ids = entries.flatMap((entry) => ("id" in entry.target ? [entry.target.id.toLowerCase()] : []))
  const paths = entries.flatMap((entry) => ("path" in entry.target ? [entry.target.path] : []))
  const lines = await inTransaction(db, "rules: rule set nodes", (sql) => sql<NodeLine[]>`
    select id, path, title from platform.nodes
     where org_id = ${identity.org.id} and deleted_at is null and (id = any(${ids}::uuid[]) or path = any(${paths}::text[]))`)
  const facts = await ruleSetFacts(db, identity, lines.map((line) => line.id), options)
  const [byId, byPath] = [new Map(lines.map((line) => [line.id, line])), new Map(lines.map((line) => [line.path, line]))]
  const entriesPlanned = entries.map((entry): PlannedNode | null => {
    const line = "id" in entry.target ? byId.get(entry.target.id.toLowerCase()) : byPath.get(entry.target.path)
    const known = line ? facts.nodes.get(line.id) : undefined
    if (!line || !known || known.level < ACCESS_LEVELS.read) return null
    const replaced = ownRulesOf(entry.rules, known.rules)
    return { node: line, facts: known, replaced, changed: differing(replaced, known.rules).length + differing(known.rules, replaced).length > 0 }
  })
  const planned = entriesPlanned.filter((entry) => entry !== null)
  const replaced = new Map(planned.map((entry) => [entry.node.id, entry.replaced]))
  const named = (pick: (rule: OwnRule) => string | null) => [...new Set(planned.flatMap((entry) => entry.replaced.flatMap((rule) => pick(rule) ?? [])))]
  const [names, people] = await Promise.all([
    teamNames(db, identity.org.id, [...new Set([...named((rule) => rule.teamId), ...(options.members ? facts.teamIds : [])])]),
    knownPeople(db, identity.org.id, named((rule) => rule.userId)),
  ])
  const organisation = facts.compare(plainCaller(identity, null), replaced)
  const unmanaged = planned.filter((entry) => entry.facts.level < ACCESS_LEVELS.manage)
  const share = await shareRefusals(db, identity, unmanaged)
  const seen = new Set<string>()
  const blocked = entries.flatMap((entry, rank): RuleSetRefusal[] => {
    const plannedNode = entriesPlanned[rank]
    if (plannedNode === null) return [notFound(entry)]
    const { id, path } = plannedNode.node
    const twice = seen.has(id)
    seen.add(id)
    const shareRefusal = share.get(id)
    const refusal = twice
      ? invalid(`Each node once: ${path} is given twice.`)
      : shareRefusal !== undefined
        ? ({ code: "forbidden", message: shareRefusal } as const)
        : ruleRefusal(identity, plannedNode, { organisation: organisation.get(id)?.after ?? ACCESS_LEVELS.none, teams: names, people })
    return refusal === null ? [] : [{ id, path, ...refusal }]
  })
  return { ...facts, entries: entriesPlanned, blocked, names, replaced }
}

/** Le refus d'une écriture bloquée : le code et le message du premier nœud qui bloque, et la liste entière (`details.blocked`). */
export function blockedError(blocked: readonly RuleSetRefusal[]): PlatformError {
  const [first] = blocked
  const count = blocked.length === 1 ? "a node blocks" : `${blocked.length} nodes block`
  return new PlatformError(first.code, `Nothing was written: ${count} the change. ${first.message}`, { reason: "blocked", blocked: [...blocked] })
}

/** Les règles d'une ligne de `access_rules`, en règle propre. */
function ownRule(row: RuleRow): OwnRule {
  return { teamId: row.subject_team_id, userId: row.subject_user_id, org: row.subject_org, level: levelOf(row.level) }
}

/**
 * Écrit les jeux de règles de `input` (`nodeRulesBodySchema`) sur leurs nœuds, tout ou rien, dans une transaction : le
 * plan d'abord (`planRuleSets`), refusé en entier au premier nœud qui bloque (`blockedError`) ; puis les règles propres
 * de ces nœuds relues avec leurs identifiants, et l'écart écrit en une instruction (retirées, changées, ajoutées), dont
 * les trois parties se décident sur le même état, celui d'avant. Une ligne de moins qu'attendu : les règles ont changé
 * entre-temps, un conflit, et rien ne reste écrit. La réponse rend les règles d'avant de chaque nœud (« Annuler »).
 */
export async function setNodesRules(db: PlatformDb, identity: Identity, input: unknown): Promise<Mutation<NodeRulesWritten>> {
  const parsed = nodeRulesBodySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const entries = parsed.data.nodes.map((node): RuleSetEntry => ({ target: node.id !== undefined ? { id: node.id } : { path: node.path ?? "" }, rules: node.rules }))
  const org = identity.org.id
  return inTransaction(db, "setNodesRules", async (sql) => {
    const plan = await planRuleSets(db, identity, entries)
    if (plan.blocked.length > 0) throw blockedError(plan.blocked)
    const planned = plan.entries.filter((entry) => entry !== null)
    const ids = planned.map((entry) => entry.node.id)
    const rows = await sql<RuleRow[]>`
      select id, node_id, subject_team_id, subject_user_id, subject_org, level from platform.access_rules where org_id = ${org} and node_id = any(${ids}::uuid[])`
    const removed: string[] = []
    const changed: { id: string; level: string }[] = []
    const added: (OwnRule & { nodeId: string })[] = []
    const nodes = planned.map(({ node, replaced }) => {
      const own = rows.filter((row) => row.node_id === node.id)
      const wanted = new Map(replaced.map((rule) => [keyOf(rule), rule]))
      const current = new Set(own.map((row) => keyOf(ownRule(row))))
      for (const row of own) {
        const rule = wanted.get(keyOf(ownRule(row)))
        if (!rule) removed.push(row.id)
        else if (rule.level !== levelOf(row.level)) changed.push({ id: row.id, level: nameOf(rule.level) })
      }
      for (const rule of replaced) if (!current.has(keyOf(rule))) added.push({ ...rule, nodeId: node.id })
      const before = own.map(ownRule)
      return { id: node.id, path: node.path, before: ruleSetView(before), rules: ruleSetView(replaced), changed: differing(before, replaced).length + differing(replaced, before).length > 0 }
    })
    if (removed.length + changed.length + added.length > 0) {
      // Les sujets ajoutés en texte, équipe et personne vides pour l'organisation : le pilote ne lie ni un tableau de
      // booléens ni un `null` dans un tableau.
      const [counts] = await sql<{ removed: number; changed: number; added: number }[]>`
        with removed as (
          delete from platform.access_rules where org_id = ${org} and id = any(${removed}::uuid[]) returning id
        ), changed as (
          update platform.access_rules r set level = c.level
            from unnest(${changed.map((rule) => rule.id)}::uuid[], ${changed.map((rule) => rule.level)}::text[]) as c(id, level)
           where r.org_id = ${org} and r.id = c.id returning r.id
        ), added as (
          insert into platform.access_rules (org_id, node_id, subject_team_id, subject_user_id, subject_org, level, created_by)
          select ${org}, a.node_id, nullif(a.team_id, '')::uuid, nullif(a.user_id, '')::uuid, a.team_id = '' and a.user_id = '', a.level, ${identity.user.id}
            from unnest(${added.map((rule) => rule.nodeId)}::uuid[], ${added.map((rule) => rule.teamId ?? "")}::text[], ${added.map((rule) => rule.userId ?? "")}::text[],
                        ${added.map((rule) => nameOf(rule.level))}::text[]) as a(node_id, team_id, user_id, level)
          on conflict do nothing returning id
        )
        select (select count(*) from removed)::int as removed, (select count(*) from changed)::int as changed, (select count(*) from added)::int as added`
      if (counts.removed !== removed.length || counts.changed !== changed.length || counts.added !== added.length) {
        throw changedMeanwhile("setNodesRules", ids[0], "The rules of these nodes changed meanwhile: reload them and try again.")
      }
    }
    const first = planned[0]
    return { data: { nodes }, target: first.node.path, teamId: first.facts.owner?.kind === "team" ? first.facts.owner.teamId : null }
  })
}
