// Ce qu'un appel d'outil rend quand il ne se passe pas comme prévu : le refus ou la panne tels que le modèle les lit, et
// l'avis d'un Contexte changé, qui dit ce qu'est devenu l'appel. Sans ce module, la porte (`server.ts`) mêlerait ces textes à
// l'ordre de ses gardes.
import { changedCtxMessage, type CallOutcome, type CtxChange } from "../server/ctx"
import { isPlatformError, type PlatformErrorCode } from "../server/errors"
import { GestureNotRecorded } from "../server/journal-started"

export type ValidCtx = { code: string; host: string | null; changed?: CtxChange }

/** Titre posé entre l'avis d'un Contexte changé et ce que l'appel a rendu. */
const RESULT_HEADING = "## Result of this call"

/**
 * `text` précédé de l'avis d'un Contexte changé (`changedCtxMessage`) quand le code de l'appel était périmé : l'appel a
 * couru sous le nouveau code, a été refusé ou est tombé en panne (`outcome`), et le modèle lit d'abord le code à passer
 * désormais, ce qu'est devenu l'appel et ce qui a changé.
 */
export function withCtxNotice(text: string, prefix: string, ctx: ValidCtx | null, outcome: CallOutcome = "ran"): string {
  if (!ctx?.changed) return text
  return `${changedCtxMessage(prefix, { paths: ctx.changed.paths, code: ctx.code, served: ctx.changed.served }, outcome)}\n\n${RESULT_HEADING}\n\n${text}`
}

/** Le geste n'est pas parti, faute de sa ligne « commencé » : une panne du journal, mais un refus pour l'appel. */
export const notRecorded = (error: unknown): error is GestureNotRecorded => error instanceof GestureNotRecorded

/** Refus nommé tel quel, comme celui d'un geste que le journal n'a pas pu ouvrir ; toute autre panne, `internal` compris, devient la consigne de H04. */
export function failureOf(error: unknown, prefix: string): { code: PlatformErrorCode; message: string } {
  if (notRecorded(error) || (isPlatformError(error) && error.code !== "internal")) return { code: error.code, message: error.message }
  if (!isPlatformError(error)) console.error("[platform] mcp: tools/call failed", error)
  return { code: "internal", message: `Internal error. Retry once, then report it with ${prefix}_feedback (type error).` }
}
