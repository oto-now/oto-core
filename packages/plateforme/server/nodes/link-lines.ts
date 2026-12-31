// Liens sortants et entrants de l'en-tête de `read` (E03-S07, AC4, AC5, AC10 ; H57, N10, N11), lus dans
// `links` sans parcourir le contenu : sortants relus pour le lecteur (`resolveTargets` : chemin, alias,
// bloc visé ; une cible invisible est « sans cible ») ; entrants = les liens dont la cible est le nœud,
// ou nulle mais écrite vers son chemin ou l'un de ses anciens chemins, dont la source est lisible du
// lecteur (niveau ≥ 1 calculé en un lot, avant la borne de 20, HN-E01S07-8) : sous la RLS d'isolation
// d'E01-S08, `links` rend toutes les lignes de l'organisation, et le service filtre (H123). Sans lui,
// l'en-tête ne dirait ni ce que la page cite ni qui la cite. Les sources de la page et les pages qui la citent comme source
// (`sources-d-une-page.md` § Lire) se lisent et se jugent avec eux, sans requête de plus. Fichier à part de `links.ts` (borne de 300 lignes).
//
// Repris de la maquette (`mcp-test/src/proto/services/read.ts` l. 38-44) : l'en-tête en lignes courtes
// `clé: valeur`. Retiré : l'équipe portée par une colonne du nœud (→ propriétaire hérité, H52).
import { NODE_PATH_PATTERN, type NodeKind, type NodeLinksView } from "../../schemas"
import { ACCESS_LEVELS, nodeLevels, type AccessLevel } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { formatCount } from "./document"
import { LINKS_SHOWN } from "./limits"
import { resolveTargets, targetKey, type LinkTarget, type TargetResolution } from "./link-resolution"
import { sourcesFields, sourcesHeader } from "./source-lines"
import { citedByPage, readableSources } from "./sources"
import { kindOf } from "./view"

/** Un lien sortant tel que `read` le sert en champs (`links_out`, AC4). */
export type LinkView = {
  path: string
  key?: string
  title?: string
  status: "ok" | "missing" | "moved"
  moved_to?: string
  key_found?: boolean
}

/** Une source d'un lien entrant (`links_in`) : son chemin et son titre. */
type IncomingView = { path: string; title: string }

/** Une source d'un lien entrant telle que l'écran la lit (`GET nodes/links`) : avec son identifiant et son genre. */
type IncomingSource = IncomingView & { id: string; kind: NodeKind }

type Side<T> = { links: T[]; total: number }

function compareTargets(a: LinkTarget, b: LinkTarget): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1
  if (a.key === b.key) return 0
  if (a.key === null || b.key === null) return a.key === null ? -1 : 1
  return a.key < b.key ? -1 : 1
}

function linkView(target: TargetResolution): LinkView {
  return {
    path: target.path,
    ...(target.key === null ? {} : { key: target.key }),
    ...(target.node ? { title: target.node.title } : {}),
    status: target.status,
    ...(target.status === "moved" && target.node ? { moved_to: target.node.path } : {}),
    ...(target.keyFound === undefined ? {} : { key_found: target.keyFound }),
  }
}

/**
 * Les liens sortants d'un nœud (AC4, AC5, AC10), ses lignes `links` lues avec ses sources (`citedByPage`) ; un même
 * chemin et une même clé cités par deux blocs comptent une fois ; triés par chemin puis clé ; les 20 premiers relus pour
 * le lecteur, le total compté.
 */
async function outgoingLinks(db: PlatformDb, identity: Identity, rows: readonly { target_path: string; target_key: string | null }[]): Promise<{ resolved: TargetResolution[]; total: number }> {
  const targetsOf = rows.map((row): LinkTarget => ({ path: row.target_path, key: row.target_key }))
  const targets = [...new Map(targetsOf.map((target) => [targetKey(target), target])).values()].sort(compareTargets)
  return { resolved: await resolveTargets(db, identity, targets.slice(0, LINKS_SHOWN)), total: targets.length }
}

/** Les anciens chemins d'un nœud (`node_aliases`) dans l'organisation. */
async function oldPathsOf(sql: Tx, orgId: string, nodeId: string): Promise<string[]> {
  const rows = await sql<{ old_path: string }[]>`select old_path from platform.node_aliases where org_id = ${orgId} and node_id = ${nodeId}`
  return rows.map((row) => row.old_path)
}

type Source = { source_node_id: string }

/**
 * Les sources des liens d'un nœud en attente de cible, écrits vers l'un des chemins donnés (validés par
 * leur format avant le filtre) ; aucune lecture sans chemin.
 */
async function pendingAt(sql: Tx, orgId: string, paths: readonly string[]): Promise<Source[]> {
  const valid = paths.filter((path) => NODE_PATH_PATTERN.test(path))
  if (valid.length === 0) return []
  return sql<Source[]>`select source_node_id from platform.links where org_id = ${orgId} and target_node_id is null and target_path = any(${valid})`
}

/** Les pages qui mènent à un nœud, avant les droits : par un lien, ou en le citant comme source. */
type Incoming = { linking: string[]; citing: string[] }

/**
 * Les pages dont un lien mène à un nœud (AC4, AC5, AC10) : liens dont la cible est le nœud, ou nulle et écrite vers son
 * chemin ou l'un de ses anciens chemins ; et celles qui le citent comme source, lues dans la même
 * instruction. Une fois chacune. Les liens vers le chemin courant se lisent en même temps que les anciens chemins ; ceux
 * vers les anciens chemins ensuite, pour un nœud déplacé seulement : une lecture en série de moins pour les autres (N24).
 */
async function incomingPages(sql: Tx, orgId: string, node: { id: string; path: string }): Promise<Incoming> {
  const [resolved, pendingHere, oldPaths] = await Promise.all([
    sql<(Source & { cites: boolean })[]>`
      select source_node_id, false as cites from platform.links where org_id = ${orgId} and target_node_id = ${node.id}
      union all
      select node_id, true from platform.citations where org_id = ${orgId} and target_node_id = ${node.id} and state = 'published'`,
    pendingAt(sql, orgId, [node.path]),
    oldPathsOf(sql, orgId, node.id),
  ])
  const pendingBefore = await pendingAt(sql, orgId, oldPaths)
  const once = (rows: readonly Source[]) => [...new Set(rows.map((row) => row.source_node_id))]
  return { linking: once([...resolved.filter((row) => !row.cites), ...pendingHere, ...pendingBefore]), citing: once(resolved.filter((row) => row.cites)) }
}

/** Celles de ces pages que l'appelant lit, sur des niveaux déjà lus en un lot, triées par chemin ; aucune lecture sans page. */
export async function readablePages(sql: Tx, orgId: string, ids: readonly string[], levels: ReadonlyMap<string, AccessLevel>): Promise<IncomingSource[]> {
  // Un filtre de liste compare `nodeLevels` à 1 seulement (`security-patterns.md § Droits dans le service`).
  const readable = ids.filter((id) => (levels.get(id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read)
  if (readable.length === 0) return []
  const nodes = await sql<{ id: string; path: string; title: string; kind: string }[]>`
    select id, path, title, kind from platform.nodes where org_id = ${orgId} and id = any(${readable})`
  return nodes.map(({ id, path, title, kind }) => ({ path, title, id, kind: kindOf(kind) })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** Les 20 premières de ces pages, déjà filtrées et triées, dont l'identifiant est dans `ids`, et leur total. */
function sideOf(pages: readonly IncomingSource[], ids: readonly string[]): Side<IncomingSource> {
  const wanted = new Set(ids)
  const kept = pages.filter((page) => wanted.has(page.id))
  return { links: kept.slice(0, LINKS_SHOWN), total: kept.length }
}

/** « ventes/b#zzz — B (no block « zzz ») », « ventes/a/x → ventes/b/x (moved) », « ventes/grille (no target) ». */
function outgoingLabel(link: LinkView): string {
  const name = link.key === undefined ? link.path : `${link.path}#${link.key}`
  if (link.status === "missing") return `${name} (no target)`
  const noBlock = link.key_found === false ? `no block « ${link.key} »` : null
  if (link.status === "moved") return `${name} → ${link.moved_to} (${noBlock ? `moved, ${noBlock}` : "moved"})`
  return `${name} — ${link.title}${noBlock ? ` (${noBlock})` : ""}`
}

function sideLine<T>(label: string, side: Side<T>, format: (link: T) => string, rest = ""): string {
  if (side.total === 0) return `${label}: none`
  const more = side.total - side.links.length
  const entries = [...side.links.map(format), ...(more > 0 ? [`… and ${formatCount(more)} more${rest}`] : [])]
  return `${label} (${formatCount(side.total)}): ${entries.join(" · ")}`
}

const pageLabel = (page: IncomingView): string => `${page.path} — ${page.title}`

/** Les deux lignes de l'en-tête, après les enfants (AC4) : `links in`, puis `links out`. */
function renderLinkLines(outgoing: Side<LinkView>, incoming: Side<IncomingView>): string[] {
  return [sideLine("links in", incoming, pageLabel), sideLine("links out", outgoing, outgoingLabel)]
}

/**
 * Les deux sens des liens d'un nœud, ses sources dans l'état donné et les pages qui le citent, dans
 * une transaction (E05-S10, partie c : chacune coûte quatre allers-retours). Les niveaux de toutes ces pages en un seul lot.
 */
function bothSides(db: PlatformDb, identity: Identity, node: { id: string; path: string }, state: "published" | "draft") {
  const org = identity.org.id
  return inTransaction(db, "links: header", async (sql) => {
    const [cited, incoming] = await Promise.all([citedByPage(sql, { id: node.id, org_id: org }, { state, links: true }), incomingPages(sql, org, node)])
    const leading = [...new Set([...incoming.linking, ...incoming.citing])]
    const holders = cited.sources.flatMap(({ holder }) => (holder === null ? [] : [holder]))
    const [outgoing, levels] = await Promise.all([outgoingLinks(db, identity, cited.links), nodeLevels(db, identity, [...new Set([...leading, ...holders])])])
    const pages = await readablePages(sql, org, leading, levels)
    return { outgoing, incoming: sideOf(pages, incoming.linking), citing: sideOf(pages, incoming.citing), sources: readableSources(cited, levels) }
  })
}

/** Les champs de `read` (surface MCP figée, ADR-002) : chemin et titre d'une page, sans identifiant ni genre. */
const withoutId = ({ links, total }: Side<IncomingSource>): Side<IncomingView> => ({ links: links.map(({ path, title }) => ({ path, title })), total })

/** Les champs des pages qui citent le nœud comme source, pour `read` et pour l'écran ; rien sans elles. */
const citingFields = <T>({ links, total }: Side<T>): { cited_as_source_by?: T[]; cited_as_source_by_total?: number } => (total === 0 ? {} : { cited_as_source_by: links, cited_as_source_by_total: total })

/** Les mêmes, en ligne et en champs. */
function citingHeader(citing: Side<IncomingView>): { lines: string[]; data: Record<string, unknown> } {
  return { lines: citing.total === 0 ? [] : [sideLine("cited as source by", citing, pageLabel, ": citation.cited_by lists them all")], data: citingFields(citing) }
}

/**
 * Lignes et champs des liens d'un nœud pour `read` (AC4) : `links_out`, `links_in` et leurs totaux, puis ses sources dans
 * l'état lu et les pages qui le citent (`cited`, `sources-d-une-page.md` § Lire), absentes quand il n'y en a pas ;
 * `targets`, les cibles sortantes relues pour le lecteur, que les blocs `reference` du même `read`
 * reprennent sans les relire (N24).
 */
export async function linkHeader(
  db: PlatformDb,
  identity: Identity,
  node: { id: string; path: string },
  state: "published" | "draft",
): Promise<{ lines: string[]; cited: string[]; data: Record<string, unknown>; targets: TargetResolution[] }> {
  const { outgoing, incoming, citing, sources } = await bothSides(db, identity, node, state)
  const out: Side<LinkView> = { links: outgoing.resolved.map(linkView), total: outgoing.total }
  const linking = withoutId(incoming)
  const [cited, citedBy] = [sourcesHeader(sources), citingHeader(withoutId(citing))]
  return {
    lines: renderLinkLines(out, linking),
    cited: [...cited.lines, ...citedBy.lines],
    data: { links_out: out.links, links_in: linking.links, links_out_total: out.total, links_in_total: linking.total, ...cited.data, ...citedBy.data },
    targets: outgoing.resolved,
  }
}

/**
 * Les liens d'un nœud pour l'écran (`GET nodes/links`, E05-S10 AC-b6) : les champs de `read`, et l'identifiant et le genre
 * du nœud lié, `null` pour une cible absente ou invisible. Sans eux, un hôte qui ouvre ses pages par identifiant
 * relirait chaque lien par son chemin. Les sources sont celles de la version publiée, comme les liens.
 */
export async function screenLinks(db: PlatformDb, identity: Identity, node: { id: string; path: string }): Promise<NodeLinksView> {
  const { outgoing, incoming, citing, sources } = await bothSides(db, identity, node, "published")
  const linked = (target: TargetResolution) => (target.node ? { id: target.node.id, kind: kindOf(target.node.kind) } : { id: null, kind: null })
  return {
    links_out: outgoing.resolved.map((target) => ({ ...linkView(target), ...linked(target) })),
    links_in: incoming.links,
    links_out_total: outgoing.total,
    links_in_total: incoming.total,
    ...sourcesFields(sources),
    ...citingFields(citing),
  }
}
