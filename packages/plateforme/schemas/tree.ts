// L'arbre des écrans enrichi (`GET nodes/tree`) : ses paramètres (`root`, `include`) et les parties qu'on lui demande,
// pour un hôte dont les écrans lisent par l'API. Sans eux, un tel écran relit nœud par nœud ses règles (`GET rules`),
// son support et ses liens. Fichier à part de `nodes.ts` (borne de 300 lignes).
import * as z from "zod/v4"
import { nodePathSchema } from "./nodes"
import type { AccessLevelName } from "./rules"

/** Les parties de l'arbre servies à la demande (`include=rules,file,links`) ; sans elles, l'arbre est celui du rail. */
export const TREE_PARTS = ["rules", "file", "links"] as const

export type TreePart = (typeof TREE_PARTS)[number]

/**
 * Les paramètres de `GET nodes/tree` : `root`, le chemin du sous-arbre servi ; `include`, les parties demandées,
 * séparées par des virgules. Une partie inconnue : `invalid_arguments`.
 */
export const treeQuerySchema = z.object({
  root: nodePathSchema.optional(),
  include: z
    .string()
    .optional()
    .transform((value) => [...new Set((value ?? "").split(",").map((part) => part.trim()).filter((part) => part !== ""))])
    .pipe(z.array(z.enum(TREE_PARTS))),
})

/**
 * Les règles posées sur le nœud même (`include=rules`) : celle de toute l'organisation (`general`, `null` sans elle),
 * celles des équipes, et le nombre de règles qui nomment une personne, sans son nom. `null` : aucune règle propre, le
 * nœud suit son parent.
 */
export type TreeRules = {
  general: AccessLevelName | null
  teams: { id: string; name: string; level: AccessLevelName }[]
  people: number
}

/** Le fichier d'une page réduite à lui (`include=file`) : son seul bloc publié est un bloc `file`. */
export type TreeFile = { id: string; name: string; mime: string; size: number }

/** Un lien sortant publié d'une procédure vers un nœud que la personne lit (`include=links`). */
export type TreeLink = { id: string; path: string }
