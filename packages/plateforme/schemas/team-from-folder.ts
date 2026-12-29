// Un dossier de Tout le monde transformé en équipe sur place (#445) : la demande, la même derrière `call`
// (`team.from_folder`) et pour un écran, et l'aperçu, qui dit qui gagne ou perd l'accès avant l'accord.
import { z } from "zod"
import { nodePathSchema } from "./nodes"
import type { AccessChange } from "./node-gestures"

export const teamFromFolderSchema = z.strictObject({
  folder: nodePathSchema.describe("Path of the folder that becomes the team, at any level, e.g. projets/support. It keeps its path."),
  name: z.string().trim().min(1).max(60).optional().describe("Name of the team, e.g. Support. Default: the title of the folder."),
  organisation_reads: z
    .boolean()
    .default(true)
    .describe("true (default): every member of the organisation keeps reading the folder. false: only the team and the people or teams its own rules name."),
})

export type TeamFromFolderInput = z.input<typeof teamFromFolderSchema>
export type TeamFromFolderArgs = z.output<typeof teamFromFolderSchema>

/**
 * L'aperçu, sans rien écrire. Une personne figure dans `lost` si elle ne lit plus le dossier ou un de ses contenus, dans
 * `gained` si elle en lit un de plus, dans `changed` si son niveau change sans cela ; `before` et `after` sont ses niveaux
 * sur le dossier. Vingt noms au plus par liste ; `totals` dit le reste.
 */
export type TeamFromFolderImpact = {
  folder: { path: string; title: string }
  team: { name: string; slug: string }
  /** Les contenus de Tout le monde rangés dessous qui passent à l'équipe, et ceux d'un autre espace, qui gardent le leur. */
  contents: number
  kept: number
  organisationReads: boolean
  /** Sans la lecture gardée : les contenus passés à l'équipe que leurs propres règles laissent ouverts à toute l'organisation. */
  stillOpen: number
  /** La personne qui mènera l'équipe : l'appelant, sauf entré par un accès plateforme. */
  lead: string | null
  gained: AccessChange[]
  lost: AccessChange[]
  changed: AccessChange[]
  totals: { gained: number; lost: number; changed: number }
}
