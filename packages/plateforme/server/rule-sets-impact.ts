// L'aperçu d'un « pour qui » en lot (`GET nodes/rules/impact`) : avant d'écrire un jeu de règles sur un nœud et ceux à
// aligner sur lui, ce qui s'ouvre et ce qui se ferme (toute l'organisation, les équipes par leur nom, les personnes
// comptées, jamais nommées : décidé par Alexis le 08/12/2026), les sous-pages qui suivent, et les nœuds qui bloqueraient
// l'écriture. Le plan de l'écriture (`planRuleSets`), puis un calcul pur des niveaux sur les règles substituées
// (`ruleSetFacts`), comme l'aperçu d'un déplacement (`moveImpact`) ; rien ne s'écrit. Sans lui, l'écran d'un hôte change
// le « pour qui » de N pages sans voir qui perd l'accès, ni lesquelles refuseraient.
import { nodeRulesImpactQuerySchema, type ImpactTeam, type NodeRulesImpact } from "../schemas"
import { ACCESS_LEVELS, ancestorPaths, nodeLevels, plainCaller, ROOT_PATH, type Caller, type LevelPair } from "./access"
import type { PlatformDb } from "./db"
import { inTransaction, invalidInput, PlatformError } from "./errors"
import type { Identity } from "./identity"
import { unknownScreenPath } from "./nodes/lookup"
import { rulesView } from "./nodes/tree-parts"
import { planRuleSets, type PlannedNode, type RuleSetEntry } from "./rule-sets"

/** Sous-pages qui suivent, nommées au plus ; `inheritingTotal` dit le reste. */
const LISTED = 100

/** Sous-pages lues au plus pour trouver celles qui suivent : la borne de l'arbre (`visibleTree`). */
const DESCENDANTS_READ = 5_000

type Descendant = { id: string; path: string; title: string; ruled: boolean }

/**
 * Les sous-pages lues des nœuds écrits qui les suivent : sans règle propre, ni elles ni aucun nœud entre elles et le nœud
 * écrit le plus proche au-dessus. Les descendants en une lecture (chacun avec « porte une règle »), leurs niveaux en un
 * lot (`nodeLevels`, au seuil de la lecture). Un ancêtre précède toujours ses descendants dans l'ordre des chemins : la
 * borne ne coupe jamais l'un sans l'autre.
 */
async function inheriting(db: PlatformDb, identity: Identity, written: readonly PlannedNode[]): Promise<{ nodes: NodeRulesImpact["inheriting"]; total: number }> {
  const paths = new Set(written.map(({ node }) => node.path))
  const prefixes = [...paths].map((path) => (path === ROOT_PATH ? "" : `${path}/`))
  const rows = await inTransaction(db, "rules: impact descendants", (sql) => sql<Descendant[]>`
    select n.id, n.path, n.title, exists (select 1 from platform.access_rules r where r.node_id = n.id) as ruled
      from platform.nodes n
     where n.org_id = ${identity.org.id} and n.deleted_at is null and n.path <> ${ROOT_PATH}
       and exists (select 1 from unnest(${prefixes}::text[]) as p(prefix) where starts_with(n.path, p.prefix))
     order by n.path limit ${DESCENDANTS_READ}`)
  const ruled = new Set(rows.filter((row) => row.ruled).map((row) => row.path))
  const follows = (row: Descendant) => {
    if (row.ruled || paths.has(row.path)) return false
    for (const above of ancestorPaths(row.path).reverse()) {
      if (paths.has(above)) return true
      if (ruled.has(above)) return false
    }
    return false
  }
  const following = rows.filter(follows)
  const levels = await nodeLevels(db, identity, following.map((row) => row.id))
  const read = following.filter((row) => (levels.get(row.id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read)
  return { nodes: read.slice(0, LISTED).map(({ id, path, title }) => ({ id, path, title })), total: read.length }
}

const gains = (pairs: readonly LevelPair[]) => pairs.some((pair) => pair.before === ACCESS_LEVELS.none && pair.after !== ACCESS_LEVELS.none)
const loses = (pairs: readonly LevelPair[]) => pairs.some((pair) => pair.before !== ACCESS_LEVELS.none && pair.after === ACCESS_LEVELS.none)
const shifts = (pairs: readonly LevelPair[]) => pairs.some((pair) => pair.before !== pair.after && pair.before !== ACCESS_LEVELS.none && pair.after !== ACCESS_LEVELS.none)

/**
 * L'effet d'un jeu de règles (`nodeRulesImpactQuerySchema`) sur le nœud et ceux à aligner : le nœud illisible ou inconnu
 * est refusé comme un chemin inconnu (H68) ; un nœud à aligner illisible n'entre pas dans le calcul, il est dit dans
 * `blocked`, introuvable. Les niveaux se comparent sur les nœuds lus seulement, avant et après la substitution des règles
 * propres de tous les nœuds écrits : pour chaque membre (compté), pour un membre de chaque équipe que les chaînes nomment
 * ou qui possède un nœud, et pour un membre que rien ne nomme (l'organisation). Un nombre fixe de lectures.
 */
export async function nodeRulesImpact(db: PlatformDb, identity: Identity, query: unknown): Promise<NodeRulesImpact> {
  const parsed = nodeRulesImpactQuerySchema.safeParse(query)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { path, id, rules, align } = parsed.data
  const head: RuleSetEntry = { target: id !== undefined ? { id } : { path: path ?? "" }, rules }
  const entries = [head, ...align.map((alignId): RuleSetEntry => ({ target: { id: alignId }, rules }))]
  return inTransaction(db, "nodeRulesImpact", async () => {
    const plan = await planRuleSets(db, identity, entries, { members: true })
    if (plan.entries[0] === null) throw id !== undefined ? new PlatformError("not_found", `Unknown id ${id}.`) : unknownScreenPath(path ?? "")
    const readable = [...new Map(plan.entries.filter((entry) => entry !== null).map((entry) => [entry.node.id, entry])).values()]
    const pairsOf = (who: Caller): LevelPair[] => {
      const pairs = plan.compare(who, plan.replaced)
      return readable.flatMap(({ node }) => pairs.get(node.id) ?? [])
    }
    const people = { gained: 0, lost: 0, changed: 0 }
    for (const caller of plan.callers) {
      const pairs = pairsOf(caller)
      people.gained += Number(gains(pairs))
      people.lost += Number(loses(pairs))
      people.changed += Number(shifts(pairs))
    }
    const teamIds = new Set([...plan.teamIds, ...readable.flatMap((entry) => entry.replaced.flatMap((rule) => rule.teamId ?? []))])
    const teams = [...teamIds]
      .map((teamId) => ({ team: { id: teamId, name: plan.names.get(teamId) ?? teamId }, pairs: pairsOf(plainCaller(identity, teamId)) }))
      .sort((a, b) => a.team.name.localeCompare(b.team.name, "fr"))
    const pick = (test: (pairs: readonly LevelPair[]) => boolean): ImpactTeam[] => teams.filter((team) => test(team.pairs)).map((team) => team.team)
    const organisation = pairsOf(plainCaller(identity, null))
    const following = await inheriting(db, identity, readable)
    return {
      nodes: readable.map(({ node, facts }) => ({ id: node.id, path: node.path, title: node.title, rules: rulesView(facts.rules, plan.names) })),
      changes: readable.some((entry) => entry.changed),
      organisation: { gained: gains(organisation), lost: loses(organisation) },
      teams: { gained: pick(gains), lost: pick(loses) },
      people,
      inheriting: following.nodes,
      inheritingTotal: following.total,
      blocked: plan.blocked,
    }
  })
}
