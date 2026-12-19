// Ce qu'on sait d'un nœud autour de ses blocs (E03-S03, AC4, AC5, AC35) : son propriétaire effectif et
// qui le décrit, son parent et ses enfants visibles, les noms des membres. Partagé par `read`, `write`
// et `loadNode` (écran) ; chaque liste est filtrée par le service avant d'être servie (H123). Sans lui,
// `read.ts` et `write.ts` liraient chacun le propriétaire et les enfants.
import type { NodeKind, NodeView } from "../../schemas"
import { ACCESS_LEVELS, describeOwner, nodeDecisions, nodeLevels, nodeOwner, type Owner } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import { leadNames, memberDirectory, teamsWithLeads } from "../directory"
import type { Identity } from "../identity"
import { CHILDREN_SHOWN } from "./limits"
import { parentPath, ROOT_PATH, type NodeRow } from "./lookup"

/** Le propriétaire effectif d'un nœud (H52), lu par `node_owner` (`access.ts`) ; `null` s'il est introuvable. */
export async function ownerOf(db: PlatformDb, nodeId: string): Promise<Owner | null> {
  const owner = await nodeOwner(db, nodeId)
  return owner ? { kind: owner.kind, teamId: owner.teamId, userId: owner.userId } : null
}

/** L'équipe du journal (H07) : celle qui possède le nœud, sinon aucune. */
export function teamOf(owner: Owner | null): string | null {
  return owner?.kind === "team" ? owner.teamId : null
}

/** Les noms des membres de l'organisation, par personne (`memberDirectory`, `directory.ts`). */
export async function memberNames(db: PlatformDb, orgId: string): Promise<Map<string, string>> {
  return new Map((await memberDirectory(db, orgId)).map((member) => [member.userId, member.name]))
}

/**
 * Le changement d'espace d'un nœud d'un espace personnel, réservé à sa personne, qui le gère avant toute règle (décidé
 * par Alexis le 18/12/2026) : une règle de gestion n'y suffit pas. Refusé avant toute écriture (`forbidden`) ;
 * `nodes_gesture_guard` (`20261218100938`) juge la même règle en base. Le nœud tel que `findNode` le lit.
 */
export async function refuseOthersPrivateSpace(db: PlatformDb, identity: Identity, node: Pick<NodeRow, "path" | "owner_kind" | "owner_user_id">): Promise<void> {
  if (node.owner_kind !== "user" || node.owner_user_id === identity.user.id) return
  const name = (await memberNames(db, identity.org.id)).get(node.owner_user_id ?? "") ?? "a former member"
  throw new PlatformError("forbidden", `${node.path} is in the private space of ${name}: only that person changes its space.`)
}

/** L'espace d'une personne : `private/<handle>`, le haut de l'espace d'un nœud rangé dans le Privé de sa personne. */
const PERSONAL_SPACE = /^private\/[^/]+$/

/**
 * Les nœuds de `nodeIds` rangés dans le Privé de leur personne : un nœud d'un espace personnel dont le haut de l'espace
 * (`node_owner`, le moins profond des ancêtres contigus qui portent la même personne) est `private/<handle>`. Un contenu
 * Privé rangé hors de ce Privé (sous le dossier d'une équipe, de Tout le monde, ou sous un contenu d'une autre personne)
 * a pour haut de son espace le contenu lui-même : il n'y est pas. Une lecture, la même que `nodes_gesture_guard`.
 */
export async function inOwnPrivateSpace(db: PlatformDb, nodeIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(nodeIds)]
  if (ids.length === 0) return new Set()
  const rows = await inTransaction(db, "nodes: in own private space", (sql) => sql<{ id: string; top: string }[]>`
    select n.id, t.path as top
      from unnest(${ids}::uuid[]) as n(id)
      cross join lateral platform.node_owner(n.id) as o
      join platform.nodes t on t.id = o.owner_node_id
     where o.owner_kind = 'user'`)
  return new Set(rows.filter((row) => PERSONAL_SPACE.test(row.top)).map((row) => row.id))
}

/**
 * Qui déplace un nœud du Privé d'une autre personne (décidé par JB le 18/12/2026, issue #415 ; remplace la règle
 * provisoire d'Alexis du 18/12/2026, « seule la personne d'un Privé déplace ses nœuds ») :
 * - **le lieu décide** : un nœud Privé rangé hors du Privé de sa personne (sous le dossier d'une équipe, par exemple) se
 *   déplace et se range selon les droits du dossier où il est rangé, comme tout contenu ; cette règle n'y ajoute rien ;
 * - **à l'intérieur du Privé**, une autre personne qui gère par une règle la source et la destination (l'ancien et le
 *   nouveau parent, un seul pour un rangement parmi les frères) y déplace et y range le nœud, à condition que la
 *   destination soit un nœud du même Privé, de la même personne ;
 * - seule sa personne **sort** un nœud de son Privé, et seule elle en change l'espace (`refuseOthersPrivateSpace`).
 * `destination` : le nouveau parent ; `null` pour un rangement parmi les frères, qui garde son parent. Refusé avant
 * toute écriture (`forbidden`). Le seul point de décision du service, appelé par le déplacement (`move.ts`, parent
 * changé), le rangement parmi les frères (`order.ts`) et la restauration qui change de parent (`trash.ts`) ;
 * `nodes_gesture_guard` juge de même le changement de parent en base (migration 20261219002133). La gestion de la source
 * et de la destination se décide sur les nœuds tels qu'ils seraient vivants (une source à la corbeille, pour une
 * restauration), comme `node_level_for` en base.
 */
export async function refuseOthersPrivateMove(
  db: PlatformDb,
  identity: Identity,
  node: Pick<NodeRow, "id" | "parent_id" | "path" | "owner_kind" | "owner_user_id">,
  destination: Pick<NodeRow, "id" | "path" | "owner_kind" | "owner_user_id"> | null,
): Promise<void> {
  if (node.owner_kind !== "user" || node.owner_user_id === identity.user.id || node.parent_id === null) return
  const target = destination ?? { id: node.parent_id, path: "", owner_kind: node.owner_kind, owner_user_id: node.owner_user_id }
  const inside = await inOwnPrivateSpace(db, [node.id, target.id])
  if (!inside.has(node.id)) return
  const name = (await memberNames(db, identity.org.id)).get(node.owner_user_id ?? "") ?? "a former member"
  const stays = target.owner_kind === "user" && target.owner_user_id === node.owner_user_id && inside.has(target.id)
  if (!stays) throw new PlatformError("forbidden", `${node.path} is in the private space of ${name}: only that person moves it out of it.`)
  const levels = await nodeDecisions(db, identity, [node.parent_id, target.id], { trashed: true })
  const manages = (id: string) => (levels.get(id)?.level ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.manage
  if (manages(node.parent_id) && manages(target.id)) return
  const from = parentPath(node.path) ?? ROOT_PATH
  const message =
    destination === null || target.id === node.parent_id
      ? `${node.path} is in the private space of ${name}: changing its place in ${from} needs to manage that folder; otherwise only that person does it.`
      : `${node.path} is in the private space of ${name}: moving it inside needs to manage both ${from} and ${target.path}; otherwise only that person does it.`
  throw new PlatformError("forbidden", message)
}

/**
 * La ligne `owner:` de `read` (AC4) et, quand `withPublisher`, à qui demander de publier (la partie
 * « à qui » d'`access.ts`, H68) : « organisation Acme Test », « team Ventes (lead: Claire Morel) »,
 * « you (personal) », « Claire Morel (personal) ».
 */
export async function ownerTexts(
  db: PlatformDb,
  identity: Identity,
  owner: Owner | null,
  withPublisher: boolean,
): Promise<{ line: string; publisher: string | null }> {
  if (!owner) return { line: "unknown", publisher: null }
  const publisher = withPublisher || owner.kind === "team" ? await describeOwner(db, identity, owner) : null
  if (owner.kind === "team") return { line: publisher ?? "", publisher }
  if (owner.kind === "org") return { line: `organisation ${identity.org.name}`, publisher }
  if (owner.userId === identity.user.id) return { line: "you (personal)", publisher }
  const name = (await memberNames(db, identity.org.id)).get(owner.userId ?? "") ?? "its owner"
  return { line: `${name} (personal)`, publisher }
}

/** Le propriétaire d'un nœud tel que l'écran le lit (AC35) : noms en champs. */
export async function ownerView(db: PlatformDb, identity: Identity, owner: Owner | null, names: Map<string, string>): Promise<NodeView["owner"]> {
  if (!owner || owner.kind === "org") return { kind: "org" }
  if (owner.kind === "user") return { kind: "user", userName: names.get(owner.userId ?? ""), you: owner.userId === identity.user.id }
  // Une équipe propriétaire porte son id (`nodes_owner_check`) : sans lui, rien à lire (jamais un id vide, `22P02`).
  const teamId = owner.teamId
  if (!teamId) return { kind: "team" }
  const [data] = await inTransaction(db, "nodes: owner team", (sql) => teamsWithLeads(sql, identity.org.id, teamId))
  const leadName = leadNames(data?.leads ?? [], (userId) => names.get(userId)).join(", ")
  return { kind: "team", teamName: data?.name, leadName: leadName || undefined }
}

export type ChildRow = { id: string; path: string; title: string; summary: string; kind: NodeKind; status: "draft" | "published" }

type ChildRead = Omit<ChildRow, "kind" | "status"> & { kind: string; status: string; position: number | null }

/**
 * L'ordre des chemins des enfants et de l'arbre (AC5, AC36) : par unités de code, en mémoire, après
 * la lecture ; il ne dépend pas de la collation de la base de l'hôte.
 */
export function comparePaths(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

/**
 * L'ordre des frères (E05-S10, AC-b9) : par `position`, les nœuds sans position ensuite, puis par
 * chemin. Sans position posée, l'ordre des chemins d'avant la story (HN-E05S10e-1).
 */
export function compareSiblings(a: { path: string; position: number | null }, b: { path: string; position: number | null }): number {
  if (a.position !== b.position) {
    if (a.position === null) return 1
    if (b.position === null) return -1
    return a.position - b.position
  }
  return comparePaths(a, b)
}

/** Le parent et les enfants visibles d'un nœud (`familyOf`). */
export type Family = { parent: { path: string; title: string } | null; children: ChildRow[]; total: number }

/**
 * Le parent d'un nœud s'il est visible (niveau ≥ 1 ; `null` pour la racine ou un parent invisible, H68) et
 * ses enfants visibles (AC5, N5), dans l'ordre des frères (`compareSiblings`, E05-S10 : par position, puis par
 * chemin) : parent et enfants lus en une lecture (la face SQL n'a pas la coupe de `max_rows`, N48), niveaux en
 * un lot, dans une transaction (E05-S10, partie c : deux lectures et deux lots de niveaux de moins) ; niveau ≥ 1
 * gardé (un enfant à la corbeille vaut 0) ; la borne de 50 s'applique après ce filtre (HN-E01S07-8) ; `total`
 * compte les enfants visibles.
 */
export async function familyOf(db: PlatformDb, identity: Identity, node: NodeRow): Promise<Family> {
  // Lus par id, comme les pages de PostgREST l'étaient : un ordre sans rapport avec le chemin, que seul le tri
  // en mémoire range. Sans `order by`, la base rend souvent l'ordre d'écriture, qui peut être celui des
  // chemins : le test d'AC5 (E03-S03) ne prouvait plus ce tri (HN-E01S10-b1-7).
  const { rows, levels } = await inTransaction(db, "nodes: family", async (sql) => {
    const read = await sql<(ChildRead & { is_parent: boolean })[]>`
      select id, path, title, summary, kind, status, position, id = ${node.parent_id} is true as is_parent from platform.nodes
       where org_id = ${identity.org.id} and (parent_id = ${node.id} or id = ${node.parent_id}) order by id`
    // Un filtre de liste compare `nodeLevels` à 1 seulement (`security-patterns.md § Droits dans le service`).
    return { rows: read, levels: await nodeLevels(db, identity, read.map((row) => row.id)) }
  })
  const readable = rows.filter((row) => (levels.get(row.id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read)
  const parent = readable.find((row) => row.is_parent)
  const visible = readable.filter((row) => !row.is_parent).sort(compareSiblings)
  const children = visible.slice(0, CHILDREN_SHOWN).map((row) => ({ id: row.id, path: row.path, title: row.title, summary: row.summary, kind: kindOf(row.kind), status: statusOf(row.status) }))
  return { parent: parent ? { path: parent.path, title: parent.title } : null, children, total: visible.length }
}

/** Le genre d'un nœud (colonne texte sous contrainte `check`, ADR-011 § 1). */
export function kindOf(value: string): NodeKind {
  return value === "procedure" || value === "context" || value === "table" ? value : "page"
}

/** Le statut d'un nœud (colonne texte sous contrainte `check`). */
export function statusOf(value: string): "draft" | "published" {
  return value === "published" ? "published" : "draft"
}
