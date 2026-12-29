// L'arbre des écrans (E03-S03, AC36, N32) : les nœuds de l'organisation que la personne lit, brouillons
// compris, chacun rattaché à son ancêtre visible le plus proche, les frères dans leur ordre (par position,
// puis par chemin, E05-S10 AC-b9). Visible = niveau ≥ 1 calculé par `access.ts` en un lot (un nœud à la
// corbeille vaut 0, E05-S10) ; la base rend tous les nœuds de l'organisation sous la RLS d'isolation
// d'E01-S08 : le filtre est ici (H123). Sans lui, l'arbre d'E05-S02 n'a pas de données.
//
// E11-S10 (lot b, HN-E11S10-5) : l'arbre des écrans se calcule sur l'identité de membre de la personne,
// sans le pouvoir d'administrateur ni l'accès plateforme ; un administrateur n'y voit que ce qu'un membre
// verrait (ses équipes, ce qui lui est partagé), ses droits réels ne changeant pas ailleurs.
//
// Pour un hôte dont les écrans lisent par l'API : chaque nœud porte le niveau de l'identité réelle (`level`), calculé sur
// les chaînes lues pour le filtre (`treeAccess`) ; `root` sert un sous-arbre, `include` les parties à la demande
// (`tree-parts.ts`). Sans paramètre, l'arbre du rail, `level` en plus.
import { treeQuerySchema, type TreeNode, type TreePart, type TreeTeams } from "../../schemas"
import { ACCESS_LEVELS, treeAccess, type AccessLevel } from "../access"
import type { PlatformDb } from "../db"
import { teamRoster } from "../directory"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { TREE_MAX } from "./limits"
import { parentPath, unknownScreenPath } from "./lookup"
import { subtreeOf } from "./subtree"
import { treeParts, type TreeParts } from "./tree-parts"
import { comparePaths, compareSiblings, kindOf, statusOf } from "./view"

/**
 * Les frères de chaque liste de l'arbre rangés dans leur ordre, à toute profondeur ; `positions`, celle de chaque nœud
 * de l'arbre, lu avec lui.
 */
function orderSiblings(nodes: TreeNode[], positions: ReadonlyMap<string, number>): void {
  const placed = (node: TreeNode) => {
    const position = positions.get(node.path)
    if (position === undefined) throw new PlatformError("internal", `The position of ${node.path} was not read with the tree.`)
    return { path: node.path, position }
  }
  nodes.sort((a, b) => compareSiblings(placed(a), placed(b)))
  for (const node of nodes) orderSiblings(node.children, positions)
}

/**
 * L'identité de membre (HN-E11S10-5) : ni rôle d'administrateur, ni équipe plateforme, ni accès en cours ;
 * ses niveaux ne dépassent jamais ceux de l'identité réelle (`security-patterns.md § Droits dans le service`).
 */
export function asMember(identity: Identity): Identity {
  return { ...identity, member: { ...identity.member, role: "member" }, isStaff: false, hasOpenGrant: false }
}

type TreeRow = { id: string; path: string; title: string; kind: string; status: string; position: number; favorite_at: number | null }

/** Les favoris parmi les nœuds servis, dans l'ordre de leur ajout. */
function favoritePaths(rows: TreeRow[]): string[] {
  const kept = rows.flatMap((row) => (row.favorite_at === null ? [] : [{ path: row.path, at: row.favorite_at }]))
  return kept.sort((a, b) => a.at - b.at).map((row) => row.path)
}

/** Le niveau servi d'un nœud visible : 1, 2 ou 3. */
function servedLevel(level: AccessLevel): TreeNode["level"] {
  return level === ACCESS_LEVELS.none ? ACCESS_LEVELS.read : level
}

/** Un nœud gardé, avec les parties demandées : `links` vaut `null` hors d'une procédure. */
function treeNode(row: TreeRow, level: AccessLevel, parts: TreeParts): TreeNode {
  const node: TreeNode = { id: row.id, path: row.path, title: row.title, kind: kindOf(row.kind), status: statusOf(row.status), level: servedLevel(level), children: [] }
  if (parts.rules) node.rules = parts.rules.get(row.id) ?? null
  if (parts.file) node.file = parts.file.get(row.id) ?? null
  if (parts.links) node.links = parts.links.get(row.id) ?? null
  return node
}

/** `root` et les parties demandées, validés (`treeQuerySchema`) ; un paramètre mal formé : `invalid_arguments`. */
function treeQuery(input: unknown): { root: string | undefined; parts: Set<TreePart> } {
  const parsed = treeQuerySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  return { root: parsed.data.root, parts: new Set(parsed.data.include) }
}

/**
 * Les équipes servies avec l'arbre (`include=teams`) : celles de l'organisation, lues comme `listTeams` les lit (le
 * slug, le nom et le dossier seuls, ni personne ni email), et celles de l'identité, relue à chaque requête. Sans elles, le rail
 * rangeait une équipe rejointe ou créée après l'ouverture de la page avec des équipes d'avant.
 */
async function treeTeams(db: PlatformDb, identity: Identity): Promise<TreeTeams> {
  const { teams } = await teamRoster(db, identity.org.id)
  return { teams: teams.map(({ slug, name, folder }) => ({ slug, name, folder })), memberOf: identity.teams.map((team) => team.slug) }
}

/**
 * `{ tree, truncated }` (AC36) : `tree` porte les nœuds visibles sans ancêtre visible (la racine
 * `guide` d'ordinaire), chacun avec ses enfants visibles, les frères dans leur ordre ; un nœud visible
 * sous un parent invisible est rattaché à son ancêtre visible le plus proche. 5 000 nœuds au plus,
 * comptés après le filtre et pris dans l'ordre des chemins (un parent avant ses enfants, HN-E01S07-8) ;
 * au-delà, `truncated`. Visible : au niveau de lecture de la personne comme membre (`asMember`) ; `level` : celui de
 * l'identité réelle. `query` (`GET nodes/tree`) : `root`, le sous-arbre de ce nœud, seul en tête, refusé comme un chemin
 * inconnu s'il n'est pas visible (H68) ; `include`, les parties `rules`, `file` et `links` (`treeParts`), et `teams`, à
 * côté de l'arbre (`treeTeams`). Sans `root`, `favorites` : les chemins des favoris de la personne présents dans l'arbre
 * servi, dans l'ordre de leur ajout ; un favori qu'elle ne lit plus n'y est pas ; absents
 * pour l'équipe plateforme entrée par un accès, qui n'est pas membre et n'en garde pas.
 */
export async function visibleTree(db: PlatformDb, identity: Identity, query: unknown = {}): Promise<{ tree: TreeNode[]; truncated: boolean; favorites?: string[] } & Partial<TreeTeams>> {
  const { root, parts } = treeQuery(query)
  const under = subtreeOf(root)
  // Les nœuds de l'organisation (du sous-arbre), en une lecture : la face SQL n'a pas la coupe de `max_rows` (N48) ; puis
  // leurs niveaux, dans la même transaction (E05-S10, partie c). Les favoris de la personne viennent avec les nœuds : aucune
  // lecture de plus par affichage. Le sous-arbre en paramètre, sans fragment : une instruction.
  const { rows, access } = await inTransaction(db, "nodes: tree", async (sql) => {
    const read = await sql<TreeRow[]>`
      select n.id, n.path, n.title, n.kind, n.status, n.position, extract(epoch from f.created_at)::float8 as favorite_at
        from platform.nodes n
        left join platform.node_favorites f on f.org_id = n.org_id and f.user_id = ${identity.user.id} and f.node_id = n.id
       where n.org_id = ${identity.org.id}
         and (${under?.root ?? null}::text is null or n.path = ${under?.root ?? null} or starts_with(n.path, ${under?.prefix ?? null}))`
    return { rows: read, access: await treeAccess(db, identity, read.map((row) => row.id), { member: asMember(identity) }) }
  })
  // Un filtre de liste compare le niveau de membre à 1 seulement (`security-patterns.md § Droits dans le service`).
  const visible = rows.filter((row) => (access.get(row.id)?.visible ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read).sort(comparePaths)
  if (root !== undefined && !visible.some((row) => row.path === root)) throw unknownScreenPath(root)
  const kept = visible.slice(0, TREE_MAX)
  const [added, teams] = await Promise.all([
    treeParts(db, identity, { kept, access }, parts),
    parts.has("teams") ? treeTeams(db, identity) : undefined,
  ])
  const byPath = new Map<string, TreeNode>(kept.map((row) => [row.path, treeNode(row, access.get(row.id)?.level ?? ACCESS_LEVELS.none, added)]))
  const tree: TreeNode[] = []
  for (const row of kept) {
    const node = byPath.get(row.path)
    if (!node) continue
    let ancestor = parentPath(row.path)
    while (ancestor !== null && !byPath.has(ancestor)) ancestor = parentPath(ancestor)
    const holder = ancestor === null ? undefined : byPath.get(ancestor)
    if (holder) holder.children.push(node)
    else tree.push(node)
  }
  orderSiblings(tree, new Map(kept.map((row) => [row.path, row.position])))
  const favorites = root === undefined && !identity.viaGrant ? favoritePaths(kept) : undefined
  return { tree, truncated: visible.length > TREE_MAX, ...(favorites ? { favorites } : {}), ...teams }
}
