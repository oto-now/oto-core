// Le sous-arbre d'une liste de l'écran (`?root=<chemin>`) : l'arbre (`GET nodes/tree`), l'accueil (`GET home`) et la
// recherche (`GET search`), pour un hôte dont les écrans lisent par l'API. Un seul endroit dit ce qu'est « sous un
// nœud » (lui compris, la racine `guide` valant tout l'arbre) et quand une racine se refuse ; sans lui, chaque liste le
// dirait à sa façon.
import { ACCESS_LEVELS } from "../access"
import type { PlatformDb } from "../db"
import type { Identity } from "../identity"
import { lookupNode, ROOT_PATH, unknownScreenPath } from "./lookup"

/** Un sous-arbre : son nœud (`root`) et le début du chemin de ses descendants (`prefix`) ; `null`, tout l'arbre. */
export type Subtree = { root: string; prefix: string } | null

/** Le sous-arbre d'un chemin ; sans chemin, ou la racine `guide`, tout l'arbre. */
export function subtreeOf(root: string | undefined): Subtree {
  return root === undefined || root === ROOT_PATH ? null : { root, prefix: `${root}/` }
}

/** Un chemin du sous-arbre : son nœud ou l'un de ses descendants ; sans sous-arbre, tout chemin. */
export function inSubtree(subtree: Subtree, path: string): boolean {
  return subtree === null || path === subtree.root || path.startsWith(subtree.prefix)
}

/**
 * Le sous-arbre d'une liste filtrée par les droits de la personne (`GET home`, `GET search`) : sa racine est un nœud
 * vivant qu'elle lit (niveau ≥ 1 de son identité réelle, celui du filtre de ces listes) ; inconnue, à la corbeille ou
 * illisible, elle est refusée comme un chemin inconnu (H68), comme celle de l'arbre. Sans racine, tout l'arbre.
 */
export async function readableSubtree(db: PlatformDb, identity: Identity, root: string | undefined): Promise<Subtree> {
  if (root === undefined) return null
  const found = await lookupNode(db, identity, root)
  if (found === null || found.level < ACCESS_LEVELS.read) throw unknownScreenPath(root)
  return subtreeOf(root)
}
