// Le déplacement d'un nœud : sa route, son formulaire et `node.move`. Module à part de `nodes.ts`, qui tient à sa borne
// de lignes (`coding-standards.md § Complexité`).
import * as z from "zod/v4"
import { NODE_ID_EXAMPLE, nodeIdSchema, nodePathSchema, refinePathOrId } from "./nodes"

/** L'espace d'un nœud déplacé : le sien (`keep`), ou celui de son nouveau parent (`destination`). */
export const MOVE_SPACES = ["keep", "destination"] as const

export type MoveSpace = (typeof MOVE_SPACES)[number]

/**
 * Le déplacement d'un nœud (E03-S07, AC14, P12) : un seul schéma pour la route
 * `POST /api/platform/nodes/move`, le formulaire « Déplacer… » d'E05-S02 et `moveNode`. Sans lui,
 * la route et le formulaire valideraient chacun leur chemin.
 */
export const moveNodeSchema = z.strictObject({
  // E11-S18 (AC-5) : aussi les arguments de `node.move`, décrits pour le contrat que `read` sert (`mcp-patterns.md § 3`).
  path: nodePathSchema.describe("Current path of the page, procedure, table or folder to move, e.g. ventes/relance_devis."),
  new_path: nodePathSchema.describe(
    "Path it moves to, e.g. ventes/procedures/relance_devis; its parent must exist. The pages under it follow, and the old paths still lead to it.",
  ),
  // Passer dans l'espace de la destination (décidé par JB le 17/12/2026) : un choix explicite, jamais un défaut.
  space: z
    .enum(MOVE_SPACES)
    .optional()
    .describe(
      "keep (default): the content keeps its space, a private content stays private under a team's or everyone's folder. destination: it joins the space of its new parent (a team, everyone, or your private space), with the contents under it of the same space; new_path may then be its current path.",
    ),
})

export type MoveNodeInput = z.infer<typeof moveNodeSchema>

/**
 * Les arguments de `node.move` : ceux de `moveNodeSchema`, le nœud désigné par son chemin ou par son identifiant stable
 * (`refinePathOrId`). La route et le formulaire « Déplacer… » gardent `moveNodeSchema`, par chemin.
 */
export const moveNodeArgsSchema = moveNodeSchema
  .extend({
    path: nodePathSchema
      .optional()
      .describe("Current path of the page, procedure, table or folder to move, e.g. ventes/relance_devis; required unless id is given."),
    id: nodeIdSchema
      .optional()
      .describe(`Stable id of the node to move, as read, find and write return it, e.g. ${NODE_ID_EXAMPLE}, instead of path (default: none).`),
  })
  .superRefine(refinePathOrId())
