// L'ordre des frères (E05-S10, AC-b9) : un nœud se range entre deux frères, pour tout le monde, par sa
// `position` (double, comme celle d'un bloc : `positionBetween`, E01-S06 N7). Toute page en a une dès sa création : la
// base pose la fin de la liste de son dossier à une page ajoutée sans position et à une page qui change de parent
// (`nodes_position_at_end`, migration 20261222080758, refonte demandée par Alexis le 18/12/2026). Ranger n'écrit que la
// position du nœud rangé, le milieu de ses deux nouveaux voisins ; seul un écart devenu trop petit (`POSITION_EPSILON`)
// renumérote les frères de ce dossier, et eux seuls. Ranger n'est pas modifier : la base garde `updated_at` quand seule
// `position` change (déclencheur `set_updated_at_position`, HN-E05S10e-1).
// Décidé par le service : l'écriture du dossier parent, comme y ajouter une page (décision d'Alexis du 18/12/2026 : gérer
// la page ne suffit pas, l'ordre appartient à son dossier) ; le frère visé doit être visible et du même parent. Le Privé
// d'une autre personne (décidé par JB le 18/12/2026, issue #415) : un nœud rangé dans ce Privé ne s'y range que par qui
// gère son dossier, en plus de l'écrire (`refuseOthersPrivateMove`) ; rangé hors de ce Privé, le lieu décide : l'écriture
// du dossier suffit. La renumérotation des frères qu'un rangement entraîne n'en est pas un. La base juge la position par l'écriture du parent seule (`nodes_gesture_guard`, migration
// 20261219033238, gardée par 20261222080758) : elle ne distingue pas le nœud rangé des frères renumérotés.
import { placeNodeSchema } from "../../schemas"
import { ACCESS_LEVELS, describeOwner, nodeLevel } from "../access"
import type { PlatformDb } from "../db"
import { changedMeanwhile, inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Mutation } from "../members"
import type { Tx } from "../sql"
import { positionBetween } from "./document"
import { POSITION_STEP } from "./limits"
import { findNode, parentPath, ROOT_PATH, unknownNode } from "./lookup"
import { compareSiblings, ownerOf, refuseOthersPrivateMove, teamOf } from "./view"

type Sibling = { id: string; path: string; position: number }

/** Les frères vivants sous `parentId`, dans leur ordre (`compareSiblings`) ; une lecture dans la transaction. */
async function siblingsOf(sql: Tx, orgId: string, parentId: string): Promise<Sibling[]> {
  const rows = await sql<Sibling[]>`
    select id, path, position from platform.nodes where org_id = ${orgId} and parent_id = ${parentId} and deleted_at is null`
  return [...rows].sort(compareSiblings)
}

/** Les frères renumérotés dans leur ordre, `POSITION_STEP` × rang, en une écriture ; rend la liste à jour. */
async function renumber(sql: Tx, orgId: string, siblings: readonly Sibling[]): Promise<Sibling[]> {
  const numbered = siblings.map((sibling, index) => ({ ...sibling, position: POSITION_STEP * (index + 1) }))
  if (numbered.length === 0) return numbered
  await sql`
    update platform.nodes as n set position = u.position
      from (select unnest(${numbered.map((sibling) => sibling.id)}::uuid[]) as id,
                   unnest(${numbered.map((sibling) => sibling.position)}::float8[]) as position) u
     where n.org_id = ${orgId} and n.id = u.id`
  return numbered
}

/**
 * La position d'un nœud juste après le frère `afterId` (en tête avec `null`), parmi les frères vivants de `parentId`
 * hors de `movingId` (le nœud qu'on range, ou aucun pour une copie) : le milieu de ses deux voisins, sans rien écrire.
 * Sous un écart de `POSITION_EPSILON`, les frères de ce dossier seul sont d'abord renumérotés. Dans la transaction de
 * l'appelant.
 */
export async function positionAfter(
  sql: Tx,
  orgId: string,
  place: { parentId: string; afterId: string | null; movingId: string | null },
): Promise<number> {
  const siblings = (await siblingsOf(sql, orgId, place.parentId)).filter((sibling) => sibling.id !== place.movingId)
  const at = place.afterId === null ? -1 : siblings.findIndex((sibling) => sibling.id === place.afterId)
  if (place.afterId !== null && at === -1) throw new PlatformError("invalid_arguments", "The sibling to place it after is not under the same parent.")
  const between = (list: readonly Sibling[]) => positionBetween(list[at]?.position ?? null, list[at + 1]?.position ?? null)
  const position = between(siblings)
  if (position !== null) return position
  const spaced = between(await renumber(sql, orgId, siblings))
  // Renumérotés de `POSITION_STEP` en `POSITION_STEP`, deux voisins ont toujours un milieu.
  if (spaced === null) throw new PlatformError("internal", "Internal error.")
  return spaced
}

/**
 * Range un nœud juste après son frère `after`, en tête avec `null` (AC-b9) : `input` validé par
 * `placeNodeSchema` ; le nœud et le frère lus par `findNode` (inconnus ou invisibles : `not_found`) ; l'écriture
 * du dossier parent exigée avant toute écriture ; le frère doit être du même parent. Une écriture de la
 * position du nœud, gardée par son parent : un nœud déplacé entre-temps rend `conflict`.
 */
export async function placeNode(db: PlatformDb, identity: Identity, input: unknown): Promise<Mutation<{ path: string; after: string | null }>> {
  const parsed = placeNodeSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { path, after } = parsed.data
  const found = await findNode(db, identity, path)
  if (!found) throw unknownNode(path, identity.org.prefix)
  const { node } = found
  if (node.parent_id === null) throw new PlatformError("invalid_arguments", `${node.path} is the root of the tree: it has no siblings.`)
  const parentLevel = await nodeLevel(db, identity, node.parent_id)
  if (parentLevel < ACCESS_LEVELS.write) {
    const folder = parentPath(node.path) ?? ROOT_PATH
    const owner = parentLevel >= ACCESS_LEVELS.read ? await ownerOf(db, node.parent_id) : null
    const who = owner ? await describeOwner(db, identity, owner) : "those who can write in it"
    throw new PlatformError("forbidden", `Changing the order of the pages in ${folder} needs the right to write in that folder, reserved to ${who}. Ask them for access.`)
  }
  // Le Privé d'une autre personne (#415) : y ranger un nœud demande aussi de gérer son dossier.
  await refuseOthersPrivateMove(db, identity, node, null)
  const sibling = after === null ? null : await findNode(db, identity, after)
  if (after !== null && !sibling) throw unknownNode(after, identity.org.prefix)
  if (sibling && (sibling.node.id === node.id || sibling.node.parent_id !== node.parent_id)) {
    throw new PlatformError("invalid_arguments", `${sibling.node.path} is not a sibling of ${node.path}: move ${node.path} under the same parent first.`)
  }
  const parentId = node.parent_id
  await inTransaction(db, "nodes: position", async (sql) => {
    const position = await positionAfter(sql, identity.org.id, { parentId, afterId: sibling?.node.id ?? null, movingId: node.id })
    const written = await sql`
      update platform.nodes set position = ${position}
       where org_id = ${identity.org.id} and id = ${node.id} and parent_id = ${parentId} and deleted_at is null
      returning id`
    if (written.length === 0) throw changedMeanwhile("placeNode", node.id, `${node.path} moved meanwhile: reload the tree and try again.`)
  })
  return { data: { path: node.path, after: sibling?.node.path ?? null }, target: node.path, teamId: teamOf(await ownerOf(db, node.id)) }
}
