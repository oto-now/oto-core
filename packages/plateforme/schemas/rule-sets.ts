// Le « pour qui » de plusieurs nœuds d'un seul tenant (`GET nodes/rules/impact`, `PATCH nodes/rules`) : le jeu de règles
// propres d'un nœud tel qu'un écran le pose (l'organisation, les équipes, les personnes), l'aperçu de son effet et la
// réponse d'une écriture tout ou rien, pour un hôte dont les écrans lisent et écrivent par l'API. Sans eux, « Aligner »
// N sous-pages écrit règle par règle, sans aperçu, et s'arrête à mi-chemin au premier refus.
import * as z from "zod/v4"
import { nodeIdSchema, nodePathSchema, refinePathOrId } from "./nodes"
import { ACCESS_LEVEL_NAMES, type AccessLevelName } from "./rules"
import { commaList, type TreeRules } from "./tree"

/** Nœuds au plus par écriture, et par aperçu (le nœud et ceux à aligner) : un lot de décisions et une écriture bornés. */
export const NODE_RULES_MAX = 100

/** Équipes, ou personnes, au plus dans un jeu de règles. */
const SUBJECTS_MAX = 100

const levelSchema = z.enum(ACCESS_LEVEL_NAMES)

/** Les règles d'un jeu qui visent des équipes, ou des personnes : chaque sujet une fois. */
const subjectRulesSchema = z
  .array(z.strictObject({ id: z.uuid(), level: levelSchema }))
  .max(SUBJECTS_MAX)
  .refine((rules) => new Set(rules.map((rule) => rule.id.toLowerCase())).size === rules.length, { message: "Each team or person once." })

/**
 * Le jeu des règles propres d'un nœud : `general`, la règle de toute l'organisation (`null` : aucune) ; `teams`, les
 * règles des équipes ; `people`, celles des personnes nommées, absent : celles du nœud restent telles quelles. Un jeu
 * remplace toutes les règles propres du nœud (les personnes aussi, quand `people` est donné).
 */
export const ruleSetSchema = z.strictObject({ general: levelSchema.nullable(), teams: subjectRulesSchema, people: subjectRulesSchema.optional() })

export type RuleSetInput = z.infer<typeof ruleSetSchema>

/** Le jeu complet des règles propres d'un nœud, tel qu'une écriture le rend avant et après : de quoi « Annuler ». */
export type NodeRuleSet = {
  general: AccessLevelName | null
  teams: { id: string; level: AccessLevelName }[]
  people: { id: string; level: AccessLevelName }[]
}

/**
 * `PATCH nodes/rules` : de 1 à `NODE_RULES_MAX` nœuds, chacun par son chemin ou son identifiant, exactement l'un des
 * deux, avec son jeu de règles ; `rules: null`, aucune règle propre (« Comme sa page parente »).
 */
export const nodeRulesBodySchema = z.strictObject({
  nodes: z
    .array(z.strictObject({ path: nodePathSchema.optional(), id: nodeIdSchema.optional(), rules: ruleSetSchema.nullable() }).superRefine(refinePathOrId()))
    .min(1)
    .max(NODE_RULES_MAX),
})

export type NodeRulesBody = z.infer<typeof nodeRulesBodySchema>

/** Le jeu de règles d'un aperçu, en JSON dans l'adresse : le corps d'un nœud de `PATCH nodes/rules`. */
const ruleSetParamSchema = z
  .string()
  .transform((value, context) => {
    try {
      return JSON.parse(value) as unknown
    } catch {
      context.addIssue({ code: "custom", message: "rules: a JSON rule set, or null." })
      return z.NEVER
    }
  })
  .pipe(ruleSetSchema.nullable())

/**
 * `GET nodes/rules/impact` : le nœud (`path` ou `id`, exactement l'un des deux), le jeu de règles visé (`rules`, en JSON)
 * et, en option, les identifiants des nœuds à aligner sur lui (`align`, séparés par des virgules) ; le nœud et ceux à
 * aligner : `NODE_RULES_MAX` au plus.
 */
export const nodeRulesImpactQuerySchema = z
  .object({
    path: nodePathSchema.optional(),
    id: nodeIdSchema.optional(),
    rules: ruleSetParamSchema,
    align: commaList(nodeIdSchema).pipe(z.array(z.string()).max(NODE_RULES_MAX - 1)),
  })
  .superRefine(refinePathOrId())

/**
 * Un nœud qui bloque l'écriture : `not_found` (inconnu, à la corbeille ou illisible, sans distinction, H68 : seul ce que
 * la demande en disait, son chemin ou son identifiant), `forbidden` (lu sans la gestion, ou une règle `manage` posée par
 * un autre qu'un administrateur), `invalid_arguments` (une règle refusée : sujet inconnu, accès général dans un espace
 * personnel, équipe propriétaire sous l'organisation, nœud donné deux fois).
 */
export type RuleSetRefusal = { id: string | null; path: string | null; code: "not_found" | "forbidden" | "invalid_arguments"; message: string }

/** Une équipe que nomme l'aperçu ; une équipe illisible garde son identifiant pour nom, comme `GET rules`. */
export type ImpactTeam = { id: string; name: string }

/**
 * L'aperçu d'un « pour qui » en lot, sans rien écrire. `nodes` : le nœud puis ceux à aligner, que la personne lit, avec
 * leurs règles propres actuelles (la forme de l'arbre, sans nom de personne). `organisation`, `teams`, `people` : qui
 * gagne ou perd l'accès à l'un au moins de ces nœuds (un membre que rien d'autre ne nomme, pour l'organisation et chaque
 * équipe ; les personnes comptées, chacune une fois par sens, jamais nommées). `inheriting` : leurs sous-pages lues
 * sans règle propre jusqu'à eux, qui les suivent (100 au plus, puis `inheritingTotal`). `blocked` : ce qui bloquerait
 * l'écriture ; vide, `PATCH nodes/rules` passerait.
 */
export type NodeRulesImpact = {
  nodes: { id: string; path: string; title: string; rules: TreeRules | null }[]
  changes: boolean
  organisation: { gained: boolean; lost: boolean }
  teams: { gained: ImpactTeam[]; lost: ImpactTeam[] }
  people: { gained: number; lost: number; changed: number }
  inheriting: { id: string; path: string; title: string }[]
  inheritingTotal: number
  blocked: RuleSetRefusal[]
}

/**
 * La réponse d'une écriture réussie : chaque nœud dans l'ordre demandé, ses règles d'avant (`before`, `null` sans règle
 * propre) et celles écrites (`rules`) ; `changed`, faux quand rien n'a bougé. Renvoyer `before` par le même `PATCH`
 * rétablit l'état d'avant (« Annuler »).
 */
export type NodeRulesWritten = { nodes: { id: string; path: string; before: NodeRuleSet | null; rules: NodeRuleSet | null; changed: boolean }[] }
