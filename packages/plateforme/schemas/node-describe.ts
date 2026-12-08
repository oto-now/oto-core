// La lecture en lot par identifiants de l'API de l'écran (`GET nodes/describe?ids=`) : son paramètre et ce qu'elle rend
// de chaque identifiant, pour un hôte dont les écrans lisent par l'API et gardent chez eux les identifiants des pages
// qu'ils montrent. Sans elle, un tel écran relit chaque page (`GET nodes/view`) pour l'afficher en carte.
import * as z from "zod/v4"
import { nodeIdSchema, type NodeKind } from "./nodes"
import type { TreeFile, TreeRules } from "./tree"

/** Identifiants au plus par lecture : une lecture des lignes et un lot de décisions bornés. */
export const NODES_DESCRIBE_MAX = 100

/**
 * Le paramètre de `GET nodes/describe` : `ids`, les identifiants séparés par des virgules, de 1 à `NODES_DESCRIBE_MAX`,
 * chacun un uuid. Au-delà, sans identifiant ou avec un identifiant mal formé : `invalid_arguments`.
 */
export const nodesDescribeQuerySchema = z.object({
  ids: z
    .string()
    .transform((value) => value.split(",").map((id) => id.trim()).filter((id) => id !== ""))
    .pipe(z.array(nodeIdSchema).min(1).max(NODES_DESCRIBE_MAX)),
})

/**
 * Un identifiant décrit, dans l'ordre demandé, chacun une fois (en minuscules). `state` et `can_read` sont ceux de
 * `node.describe` : `trashed` (à la corbeille, et l'appelant le lisait) et `missing` (inconnu, purgé, d'une autre
 * organisation ou illisible, sans distinction, H68) ne disent rien d'autre. Un nœud `present` porte ce que l'écran en
 * montre en carte : `updatedByName`, le nom de l'auteur de la dernière modification que sa page montre déjà ;
 * `childrenCount`, ses enfants que la personne lit ; `level`, le niveau de la personne (1 lire, 2 écrire, 3 gérer) ;
 * `rules` et `file`, les parties de l'arbre (`TreeRules`, sans nom de personne, et `TreeFile`).
 */
export type NodeDescription =
  | { id: string; state: "trashed" | "missing"; can_read: false }
  | {
      id: string
      state: "present"
      can_read: true
      kind: NodeKind
      path: string
      title: string
      summary: string
      updatedAt: string
      updatedByName: string | null
      childrenCount: number
      level: 1 | 2 | 3
      rules: TreeRules | null
      file: TreeFile | null
    }
