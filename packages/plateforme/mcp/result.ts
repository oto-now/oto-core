// Le seul formateur des résultats d'outils (H26, ADR-002 § 4). Même texte dans les deux canaux :
// Claude Code ne montre au modèle que `structuredContent`, claude.ai et ChatGPT le texte
// (mcp-patterns.md § 4) ; les données vont en plus en champs (F7) ; tout résultat tient en
// 45 000 caractères, ce que Claude Code transmet entier (mesure 3).
//
// Repris de la maquette (`mcp-test/src/proto/result.ts` l. 6-23) : la frontière entre refus
// actionnable (texte lu par le modèle) et panne (cachée). Retiré : `structuredContent: { text }` seul.
import type { ServedView } from "../schemas/views"
import { PlatformError } from "../server/errors"
import { MAX_DATA_CHARS, MAX_RESULT_CHARS, serializedLength, type ToolMedia, type ToolOutput } from "../server/tool-output"

// Définis dans `server/tool-output.ts`, que `read` lit pour paginer : server/ n'importe pas mcp/
// (architecture § 3, E03-S03 N36). Réexportés, valeurs inchangées.
export { MAX_DATA_CHARS, MAX_RESULT_CHARS }

const DEFAULT_CONTINUATION = "Ask for a smaller part: one section, a filter or the next page."
const ERROR_CUT_NOTICE = "\n\n[Message cut at 45,000 characters.]"

type TextContent = { type: "text"; text: string }

export type ToolResult = {
  /** Le texte d'abord, toujours ; puis le fichier lui-même quand le résultat en porte un (`ToolOutput.media`). */
  content: [TextContent, ...ToolMedia[]]
  structuredContent?: Record<string, unknown>
  isError?: true
}

/**
 * Le début de `text` dont la sérialisation tient en `budget` caractères, coupé à la dernière fin
 * de ligne qui tient ; une première ligne trop longue à elle seule est coupée au caractère (N17).
 */
function cutText(text: string, budget: number): string {
  const lines = text.split("\n")
  let used = 0
  let kept = 0
  for (const line of lines) {
    const cost = serializedLength(line) + (kept > 0 ? 2 : 0) // `\n` sérialisé : deux caractères
    if (used + cost > budget) break
    used += cost
    kept += 1
  }
  if (kept > 0) return lines.slice(0, kept).join("\n")
  let head = ""
  for (const char of lines[0]) {
    // Par point de code : une paire de substitution n'est jamais coupée en deux.
    const cost = serializedLength(char)
    if (used + cost > budget) break
    used += cost
    head += char
  }
  return head
}

/** Les données en champs, ou `null` quand elles dépassent `MAX_DATA_CHARS` et sont omises. */
function dataFields(data: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!data) return {}
  const size = JSON.stringify(data).length
  if (size <= MAX_DATA_CHARS) return data
  console.error(`[platform] mcp: result data omitted (${size} characters, max ${MAX_DATA_CHARS})`)
  return null
}

/** Le refus d'un récapitulatif à approuver qui ne tient pas dans un résultat : jamais coupé. */
export const summaryTooLong = (): PlatformError =>
  new PlatformError("too_large", "Nothing was sent: the summary of this call is too long to be shown whole, so it cannot be approved. Shorten its content, or split it into several calls.", { reason: "summary_too_long" })

/**
 * `content` = `[{ type: "text", text }]` et `structuredContent` = `{ ...data, view, text, next_actions }`,
 * le même texte dans les deux. `next_actions` ne propose jamais une fonction sensible. Au-delà de
 * 45 000 caractères sérialisés, le texte est coupé à la ligne et dit comment lire la suite. `view` : la vue
 * du widget, posée par la porte quand les widgets sont allumés ; elle part avec les données omises, qu'elle
 * rendrait. `media` (une image, un PDF) suit le texte dans `content` seulement : ses octets ne comptent pas dans le
 * plafond, mesuré sur `structuredContent`, et n'y entrent jamais. Un récapitulatif à approuver (`whole`) ne se coupe pas :
 * trop long, ses données en champs sont omises d'abord, puis il est refusé (`too_large`), et rien ne peut être confirmé.
 */
export function formatResult(output: ToolOutput, isSensitive: (name: string) => boolean, view?: ServedView): ToolResult {
  const media = output.media ? [output.media] : []
  const fields = dataFields(output.data)
  const data = fields === null ? { data_omitted: true } : { ...fields, ...(view ? { view } : {}) }
  const nextActions = (output.nextActions ?? []).filter((name) => !isSensitive(name))
  const whole = { ...data, text: output.text, next_actions: nextActions }
  if (JSON.stringify(whole).length <= MAX_RESULT_CHARS) {
    return { content: [{ type: "text", text: output.text }, ...media], structuredContent: whole }
  }
  if (output.whole) {
    const alone = { data_omitted: true, text: output.text, next_actions: nextActions }
    if (JSON.stringify(alone).length <= MAX_RESULT_CHARS) return { content: [{ type: "text", text: output.text }], structuredContent: alone }
    throw summaryTooLong()
  }
  const notice = `\n\n[Result cut at 45,000 characters. ${output.continuation ?? DEFAULT_CONTINUATION}]`
  const frame = JSON.stringify({ ...data, text: notice, next_actions: nextActions, truncated: true }).length
  const text = cutText(output.text, MAX_RESULT_CHARS - frame) + notice
  return {
    content: [{ type: "text", text }, ...media],
    structuredContent: { ...data, text, next_actions: nextActions, truncated: true },
  }
}

/**
 * Refus ou panne : texte seul, sans `structuredContent`, sous le même plafond qu'un résultat
 * (mcp-patterns.md § 4) : un refus plus long n'atteindrait pas le modèle sur Claude Code.
 */
export function formatError(message: string): ToolResult {
  const text =
    serializedLength(message) <= MAX_RESULT_CHARS
      ? message
      : cutText(message, MAX_RESULT_CHARS - serializedLength(ERROR_CUT_NOTICE)) + ERROR_CUT_NOTICE
  return { isError: true, content: [{ type: "text", text }] }
}
