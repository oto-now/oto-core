// La marque d'un compte après la réponse du tiers (`connecteurs-et-comptes.md` § État d'un compte) : posée par un refus qui la dit,
// levée par un succès, sans jamais changer l'issue de l'appel. Partagée par le moteur, la sonde et le code de l'hôte.
import type { AccountMarkReason } from "../../schemas"
import { PlatformError, type PlatformErrorCode } from "../errors"
import type { AccountMarker } from "./auth"

/**
 * Pose (une raison) ou lève (`null`) la marque d'un compte après une réponse du tiers : une écriture qui échoue ne change
 * jamais l'issue que le tiers a rendue (`markWriteFailed`).
 */
export async function settleMark(mark: AccountMarker, reason: AccountMarkReason | null, where: string): Promise<void> {
  await mark.set(reason).catch((error: unknown) => markWriteFailed(mark, reason === null ? "lift_failed" : "mark_failed", where, error))
}

const isMarkReason = (code: PlatformErrorCode): code is AccountMarkReason => code === "credential_rejected" || code === "quota_exhausted"

/**
 * Un refus du tiers qui marque le compte (`marksAccount` : `credential_rejected`, `quota_exhausted`) pose la marque,
 * puis devient le refus que la marque dit (`AccountMarker.refusal`) ; tout autre refus passe tel quel. Sans marque ouverte (l'identité
 * lue au consentement, avant le compte), le refus passe tel quel. Une pose qui échoue rend le refus du tiers tel quel,
 * sans la phrase de la marque, qui n'est pas posée.
 */
export async function markedRefusal(mark: AccountMarker | undefined, error: unknown, where: string): Promise<unknown> {
  if (!mark || !(error instanceof PlatformError) || !isMarkReason(error.code)) return error
  try {
    await mark.set(error.code)
  } catch (failure) {
    markWriteFailed(mark, "mark_failed", where, failure)
    return error
  }
  return mark.refusal(error)
}

/**
 * L'écriture de la marque a échoué après la réponse du tiers : l'appel garde l'issue que le tiers a rendue (un succès
 * reste un succès : rejoué, un envoi partirait deux fois). L'échec se voit au log serveur (nom de l'erreur et compte,
 * sans secret) et à la ligne de journal de l'appel (`effect`, lu par `runCall`).
 */
function markWriteFailed(mark: AccountMarker, effect: "mark_failed" | "lift_failed", where: string, failure: unknown): void {
  const name = failure instanceof PlatformError ? failure.code : failure instanceof Error ? failure.name : typeof failure
  console.error(`[platform] ${where}: mark ${effect === "lift_failed" ? "not lifted" : "not set"} (${name})`)
  mark.effect = effect
}
