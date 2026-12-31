// « Dupliquer » (E05-S10, AC-b10 ; HN-E05S10e-6) : un nœud et son sous-arbre copiés sous le même parent,
// juste après l'original (sauf le contenu d'une autre personne, ci-dessous), sous « <titre> (copie) » et un chemin neuf tiré de ce titre ; blocs publiés et
// lignes d'un tableau compris ; aucune règle qui ouvre, mais les règles « Aucun accès » de chaque page copiée, que
// `duplicate_subtree` reprend, plus une règle au nom de qui copie là où elles lui cacheraient la copie (la copie garde
// les masquages, JB, 27/11). Chaque copie garde l'espace de sa source (son propriétaire, écrit sur elle, migration
// 20261210074618), sauf la copie du contenu d'une autre personne, qui appartient à qui la copie : une page d'une autre
// personne se copie dans le Privé de qui la copie (`private/<handle>`, rangée par son chemin comme une création), pas
// sous le parent ni juste après l'original (décidé par Alexis le 26/11) ; sans cela, la copie restait au Privé de
// l'autre, sans règle, invisible de qui l'avait faite. Les descendants que la personne ne lit pas restent (et ce qui
// est sous eux). Décidé par le
// service seul (ADR-012 § 3) : lire le nœud et chaque descendant copié, écrire sous son parent ; puis
// `duplicate_subtree`, une transaction, qui ne calcule aucun niveau et borne sous le verrou de l'arbre
// l'organisation et la forme de la copie (HN-E05S10e-18). Sans lui, un contenu ne se copie pas.
// E10-S02 (AC-e3, fiche D118) : les fichiers que cite un bloc publié copié le sont aussi, sous des identifiants neufs,
// sous le quota de l'organisation ; leurs objets se copient côté bucket après le commit.
import { nodePathBodySchema } from "../../schemas"
import { ACCESS_LEVELS, describeOwner, nodeLevel, nodeLevels, reservedTo } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, isDeadlockConflict, PlatformError } from "../errors"
import { requireQuota } from "../files/rows"
import { copyFileObjects } from "../files/service"
import type { Identity } from "../identity"
import { orgStorageQuota } from "../limits"
import type { Mutation } from "../members"
import { findNode, notAvailable, parentPath, ROOT_PATH, unknownNode, type NodeRow } from "./lookup"
import { structureOf } from "./move"
import { positionAfter } from "./order"
import { freePath, lastSegment, titleSegment } from "./segments"
import { hiddenSources } from "./sources"
import { ownerOf, teamOf } from "./view"

const TITLE_MAX = 200
const COPY_SUFFIX = " (copie)"

/** « Tarifs (copie) », coupé pour tenir en 200 caractères. */
export function copyTitle(title: string): string {
  return `${title.slice(0, TITLE_MAX - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}`
}

/** Ce que l'arbre garde en place ne se duplique pas : la racine, `private`, un espace personnel, un Contexte, le dossier d'une équipe. */
async function refuseStructure(db: PlatformDb, identity: Identity, node: NodeRow): Promise<void> {
  const structure = await structureOf(db, identity, node)
  if (!structure) return
  const what: Record<typeof structure.kind, string> = {
    root: "the root of the tree",
    private: "the folder of the personal spaces",
    space: "a personal space",
    context: "a Contexte",
    team: "the folder of a team",
    holder: "a folder that holds the folder of a team",
  }
  throw new PlatformError("invalid_arguments", `${node.path} cannot be duplicated: it is ${what[structure.kind]}. Duplicate the pages inside it instead.`)
}

/**
 * Les descendants vivants du nœud que la personne lit, chacun sous un parent copié (le nœud ou un
 * descendant gardé), dans l'ordre des chemins (un parent avant ses enfants).
 */
async function copiedDescendants(db: PlatformDb, identity: Identity, node: NodeRow): Promise<string[]> {
  const rows = await inTransaction(db, "duplicate: descendants", (sql) => sql<{ id: string; parent_id: string; path: string }[]>`
    select id, parent_id, path from platform.nodes
     where org_id = ${identity.org.id} and deleted_at is null and starts_with(path, ${`${node.path}/`})`)
  const levels = await nodeLevels(db, identity, rows.map((row) => row.id))
  const kept = new Set([node.id])
  for (const row of [...rows].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (kept.has(row.parent_id) && (levels.get(row.id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read) kept.add(row.id)
  }
  kept.delete(node.id)
  return [...kept]
}

/**
 * Où va la copie : sous le parent de l'original, ou, pour la page d'une autre personne, dans le Privé de qui la copie
 * (`duplicate_subtree` en décide de même). Sans Privé, refusé comme une écriture qui y tomberait (`write-space.ts`).
 */
async function copyPlace(db: PlatformDb, identity: Identity, node: NodeRow & { parent_id: string }): Promise<{ parentId: string; parentAt: string; foreign: boolean }> {
  const foreign = node.owner_kind === "user" && node.owner_user_id !== identity.user.id
  if (!foreign) return { parentId: node.parent_id, parentAt: parentPath(node.path) ?? ROOT_PATH, foreign }
  const handle = identity.member.profile.handle
  const space = handle ? await findNode(db, identity, `private/${handle}`) : null
  if (!space) {
    throw new PlatformError(
      "invalid_arguments",
      `${node.path} belongs to another person: its copy goes to your private space, and you have no private space in ${identity.org.name}.`,
    )
  }
  return { parentId: space.node.id, parentAt: space.node.path, foreign }
}

/**
 * Duplique un nœud et son sous-arbre (AC-b10) : le nœud lu par `findNode` (lecture) ; ce que l'arbre garde
 * en place refusé ; l'écriture exigée sous son parent ; puis, dans une transaction, sa position juste après
 * l'original (dans le Privé de qui copie, en fin de liste, comme une création) et `duplicate_subtree`. Rend l'identifiant et le chemin de la copie, le nombre de nœuds copiés et,
 * quand il y en a, celui des sources reprises que la personne ne lit pas (`sources_hidden`).
 */
export async function duplicateNode(db: PlatformDb, identity: Identity, input: unknown): Promise<Mutation<{ id: string; path: string; from: string; count: number; sources_hidden?: number }>> {
  const parsed = nodePathBodySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const found = await findNode(db, identity, parsed.data.path)
  if (!found) throw unknownNode(parsed.data.path, identity.org.prefix)
  const { node } = found
  await refuseStructure(db, identity, node)
  if (!node.parent_id) throw new PlatformError("invalid_arguments", `${node.path} cannot be duplicated: it is the root of the tree.`)
  const { parentId, parentAt, foreign } = await copyPlace(db, identity, { ...node, parent_id: node.parent_id })
  if ((await nodeLevel(db, identity, parentId)) < ACCESS_LEVELS.write) {
    const owner = await ownerOf(db, parentId)
    throw new PlatformError("forbidden", reservedTo("write", `under ${parentAt}`, owner ? await describeOwner(db, identity, owner) : "its managers"))
  }
  const descendants = await copiedDescendants(db, identity, node)
  const title = copyTitle(node.title)
  const path = await freePath(db, identity, { parent: parentAt, segment: titleSegment(title) })
  // Lu chez l'hôte avant la transaction (E12-S02) : la copie ne sait qu'après l'insertion si elle porte des fichiers.
  const quota = await orgStorageQuota(identity.org)
  const { id, count, files, hidden } = await inTransaction(db, "duplicate: copy", async (sql) => {
    // Dans le Privé de qui copie, la copie prend la fin de la liste, comme une création : la base la pose à une copie
    // sans position (`nodes_position_at_end`). Ses descendants gardent la position de leur original.
    const position = foreign ? null : await positionAfter(sql, identity.org.id, { parentId, afterId: node.id, movingId: null })
    const copies = await sql<{ source_id: string; copy_id: string; copy_path: string; copied_files: Record<string, string> }[]>`
      select source_id, copy_id, copy_path, copied_files from platform.duplicate_subtree(p_source => ${node.id}, p_nodes => ${descendants}::uuid[],
                                                       p_segment => ${lastSegment(path)}, p_title => ${title}, p_position => ${position})`
    const pairs = copies.flatMap((copy) => Object.entries(copy.copied_files))
    // E10-S02 (AC-e3) : les fichiers copiés comptent au quota de l'organisation, relu sous son verrou après l'insertion.
    if (pairs.length > 0) await requireQuota(sql, identity, { adding: 0, what: `A copy of ${node.path}`, quota })
    // L'identifiant de la copie du nœud lui-même, que la fonction rend avec celui de sa source.
    const copy = copies.find((row) => row.source_id === node.id)
    if (!copy) throw new PlatformError("internal", `The copy of ${node.path} was not returned.`)
    return { id: copy.copy_id, count: copies.length, files: pairs, hidden: await hiddenSources(db, identity, copies.map((row) => row.copy_id)) }
  }).catch((error: unknown) => {
    // Le chemin pris entre la lecture et la copie (la fonction revérifie sous le verrou de l'arbre) ; un interblocage
    // reste une course à rejouer.
    throw error instanceof PlatformError && error.code === "conflict" && !isDeadlockConflict(error) ? notAvailable(path) : error
  })
  // E10-S02 (AC-e3) : les objets des fichiers copiés, après le commit ; une copie en échec laisse sa ligne `pending`.
  await copyFileObjects(db, identity, files)
  // La copie garde l'espace de sa source : l'équipe du journal est celle de la source (aucune pour la copie du
  // contenu d'une autre personne, qui va au Privé de qui copie).
  return { data: { id, path, from: node.path, count, ...(hidden > 0 ? { sources_hidden: hidden } : {}) }, target: path, teamId: teamOf(await ownerOf(db, node.id)) }
}
