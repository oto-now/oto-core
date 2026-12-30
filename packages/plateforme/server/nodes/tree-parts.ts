// Les parties de l'arbre des écrans servies à la demande (`GET nodes/tree?include=rules,file,links`), chacune en une
// lecture pour tout l'arbre, jamais une par nœud : les règles propres d'un nœud (les équipes nommées, les personnes
// comptées, sans nom), le fichier d'une page réduite à lui, les liens sortants publiés d'une procédure. Rien qu'un
// lecteur ne lise déjà nœud par nœud (`GET rules`, `GET nodes/view`, `GET nodes/links`). Sans elles, un écran qui lit
// par l'API relit chaque nœud de l'arbre.
import { ACCESS_LEVEL_NAMES, type AccessLevelName, type TreeFile, type TreeLink, type TreePart, type TreeRules } from "../../schemas"
import { ACCESS_LEVELS, nodeLevels, type OwnRule, type TreeAccess } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"

/** Un nœud gardé dans l'arbre : son identifiant et son genre (`node.kind` en base). */
type Kept = { id: string; kind: string }

/** Ce que les parties demandées ajoutent à chaque nœud gardé, par identifiant. */
export type TreeParts = { rules?: Map<string, TreeRules | null>; file?: Map<string, TreeFile>; links?: Map<string, TreeLink[]> }

/** Le nom d'un niveau de règle (`ACCESS_LEVEL_NAMES`) : son rang. */
function levelName(level: number): AccessLevelName {
  return ACCESS_LEVEL_NAMES[level] ?? "none"
}

/** Les équipes que nomment des règles, par identifiant ; aucune lecture sans équipe. */
export async function teamNames(db: PlatformDb, orgId: string, teamIds: readonly string[]): Promise<Map<string, string>> {
  if (teamIds.length === 0) return new Map()
  const rows = await inTransaction(db, "nodes: tree teams", (sql) => sql<{ id: string; name: string }[]>`
    select id, name from platform.teams where org_id = ${orgId} and id = any(${teamIds}::uuid[])`)
  return new Map(rows.map((row) => [row.id, row.name]))
}

/** Les règles propres d'un nœud en partie de l'arbre ; `null` sans règle propre. Une équipe illisible garde son identifiant pour nom, comme `GET rules`. */
export function rulesView(rules: readonly OwnRule[], names: ReadonlyMap<string, string>): TreeRules | null {
  if (rules.length === 0) return null
  const general = rules.find((rule) => rule.org)
  const teams = rules
    .flatMap((rule) => (rule.teamId === null ? [] : [{ id: rule.teamId, name: names.get(rule.teamId) ?? rule.teamId, level: levelName(rule.level) }]))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"))
  return { general: general ? levelName(general.level) : null, teams, people: rules.filter((rule) => rule.userId !== null).length }
}

/** Les règles propres de chaque nœud gardé ; les noms des équipes en une lecture. */
async function treeRules(db: PlatformDb, identity: Identity, kept: readonly Kept[], access: ReadonlyMap<string, TreeAccess>): Promise<Map<string, TreeRules | null>> {
  const own = new Map(kept.map((node) => [node.id, access.get(node.id)?.rules ?? []]))
  const teamIds = [...new Set([...own.values()].flatMap((rules) => rules.flatMap((rule) => (rule.teamId === null ? [] : [rule.teamId]))))]
  const names = await teamNames(db, identity.org.id, teamIds)
  return new Map([...own].map(([id, rules]) => [id, rulesView(rules, names)]))
}

/**
 * Le fichier de chaque nœud gardé dont le seul bloc publié est un bloc `file`, en une lecture : les blocs `file` publiés
 * de ces nœuds sans autre bloc publié. Les champs du fichier sont ceux du bloc (`file_id`, `name`, `mime`, `size`).
 */
async function treeFiles(db: PlatformDb, identity: Identity, kept: readonly Kept[]): Promise<Map<string, TreeFile>> {
  if (kept.length === 0) return new Map()
  const ids = kept.map((node) => node.id)
  const rows = await inTransaction(db, "nodes: tree files", (sql) => sql<{ node_id: string; file_id: string; name: string; mime: string; size: number }[]>`
    select b.node_id, b.data ->> 'file_id' as file_id, b.data ->> 'name' as name, b.data ->> 'mime' as mime, (b.data ->> 'size')::int as size
      from platform.blocks b
     where b.org_id = ${identity.org.id} and b.state = 'published' and b.type = 'file' and b.node_id = any(${ids}::uuid[])
       and not exists (select 1 from platform.blocks o where o.node_id = b.node_id and o.state = 'published' and o.id <> b.id)`)
  return new Map(rows.map((row) => [row.node_id, { id: row.file_id, name: row.name, mime: row.mime, size: row.size }]))
}

/**
 * Les liens sortants publiés de chaque procédure gardée vers un nœud que la personne lit, en une lecture : la cible d'un
 * lien est le nœud à son chemin, sinon celui dont c'est un ancien chemin, comme `read` le relit (`resolveTargets`).
 * Les niveaux des cibles hors de l'arbre lu, en un lot (`nodeLevels`, au seuil de la lecture). Triés par chemin, une
 * fois par cible. Les liens sont résolus une fois (`materialized`) : la RLS de `links` coûte une décision de niveau par
 * ligne, et des statistiques qui ignorent l'organisation font relire les liens une fois par nœud (57014).
 */
async function treeLinks(db: PlatformDb, identity: Identity, kept: readonly Kept[], access: ReadonlyMap<string, TreeAccess>): Promise<Map<string, TreeLink[]>> {
  const procedures = kept.filter((node) => node.kind === "procedure").map((node) => node.id)
  if (procedures.length === 0) return new Map()
  const rows = await inTransaction(db, "nodes: tree links", (sql) => sql<{ source: string; id: string; path: string }[]>`
    with targets as materialized (
      select l.source_node_id as source, coalesce(t.id, a.node_id) as target_id
        from platform.links l
        left join platform.nodes t on t.org_id = l.org_id and t.path = l.target_path
        left join platform.node_aliases a on t.id is null and a.org_id = l.org_id and a.old_path = l.target_path
       where l.org_id = ${identity.org.id} and l.source_node_id = any(${procedures}::uuid[]))
    select distinct r.source, m.id, m.path
      from targets r
      join platform.nodes m on m.org_id = ${identity.org.id} and m.id = r.target_id`)
  const unread = [...new Set(rows.map((row) => row.id).filter((id) => !access.has(id)))]
  const levels = await nodeLevels(db, identity, unread)
  const readable = (id: string) => (access.get(id)?.level ?? levels.get(id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read
  const links = new Map<string, TreeLink[]>(procedures.map((id) => [id, []]))
  for (const row of rows) if (readable(row.id)) links.get(row.source)?.push({ id: row.id, path: row.path })
  for (const list of links.values()) list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return links
}

/**
 * Les parties demandées pour les nœuds gardés (`kept`), sur les niveaux et règles déjà lus de l'arbre (`access`) ;
 * aucune lecture pour une partie qu'on ne demande pas.
 */
export async function treeParts(
  db: PlatformDb,
  identity: Identity,
  { kept, access }: { kept: readonly Kept[]; access: ReadonlyMap<string, TreeAccess> },
  parts: ReadonlySet<TreePart>,
): Promise<TreeParts> {
  const [rules, file, links] = await Promise.all([
    parts.has("rules") ? treeRules(db, identity, kept, access) : undefined,
    parts.has("file") ? treeFiles(db, identity, kept) : undefined,
    parts.has("links") ? treeLinks(db, identity, kept, access) : undefined,
  ])
  return { rules, file, links }
}
