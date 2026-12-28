// L'issue inconnue d'une écriture (`connecteurs-et-comptes.md` § Moteur des connecteurs décrits) : la requête d'une
// fonction qui écrit est partie, et la réponse du tiers s'est perdue, ne se lit pas ou ne dit pas l'action faite. Sans ce module, l'assistant
// lirait « Retry later. » et écrirait deux fois ; ici, le refus dit que l'action a pu aboutir et de vérifier avant de
// rappeler, et le dit aussi à une machine (`details.may_be_done`).
import { PlatformError } from "../errors"

const CHECK_FIRST = "action MAY have been carried out. Do not call again before checking (read what this function writes); if it is there, it is done."

/** Le refus d'une écriture dont l'issue est inconnue ; `cause` : ce qui s'est passé, sans point final. */
export function inDoubt(cause: string, details?: Record<string, unknown>): PlatformError {
  return new PlatformError("upstream_error", `${cause}: the ${CHECK_FIRST}`, { ...details, may_be_done: true })
}

/** Un refus déjà écrit, son code et son message gardés, quand l'écriture a pu aboutir. */
export function withDoubt(error: PlatformError): PlatformError {
  return new PlatformError(error.code, `${error.message} The ${CHECK_FIRST}`, { ...error.details, may_be_done: true })
}

/** Un statut qui ne dit pas l'écriture refusée : ni 4xx, sauf 408 (un délai dépassé chez le tiers), ni 2xx (lu à part). */
export const doubtfulStatus = (status: number): boolean => status < 400 || status >= 500 || status === 408

/** Les codes d'une connexion qui ne s'est pas ouverte : rien n'est parti. Tout autre code laisse le doute. */
const NEVER_SENT: ReadonlySet<unknown> = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"])

/** Vrai si la panne dit que la requête n'est pas partie : le code de l'erreur (transport gardé) ou de sa cause (`fetch`). */
export function neverSent(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } | null }
  return NEVER_SENT.has(code) || NEVER_SENT.has(cause?.code)
}
