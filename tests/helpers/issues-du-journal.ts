// Les lignes d'issue du journal, telles qu'une suite les attend : sans la ligne « commencé » d'un geste, ni le repère que
// porte celle qui l'achève (`server/journal-marks.ts`). Sans ce module, chaque suite relirait ces deux conventions.
import { STARTED_METHODS, withoutMark } from "../../packages/plateforme/server/journal-marks"

/** `args` à `null` quand il ne portait que le repère. */
export function outcomes<Line extends { method?: unknown; args?: unknown }>(lines: readonly Line[]): Line[] {
  return lines
    .filter((line) => !STARTED_METHODS.includes(String(line.method)))
    .map((line) => {
      if (!line.args || typeof line.args !== "object" || !("_started" in line.args)) return line
      const args = withoutMark(line.args) as Record<string, unknown>
      return { ...line, args: Object.keys(args).length === 0 ? null : args }
    })
}
