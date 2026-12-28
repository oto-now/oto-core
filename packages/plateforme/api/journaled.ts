// Ce que la ligne de journal d'un geste de l'API garde de sa requête : arguments, erreur et cible, servie ou refusée. Sans ce
// module, chaque route déciderait de son côté, et un refus garderait un texte que nul service n'a admis.
import type { Json } from "../server/database"
import { isPlatformError, type PlatformError } from "../server/errors"
import { loggedArgs, refusedGesture, wellFormed, withheldValues, withoutWithheld } from "../server/journal"
import type { Route } from "./handler"

/**
 * Arguments, erreur et cible de la ligne : le corps masqué (`loggedArgs`), sinon la liste blanche de la route ; refusé, le
 * filtre commun (`refusedGesture`) dans les deux cas, l'erreur en code et message, ou en code seul sous la liste. Sous la
 * liste blanche, une valeur du corps qu'elle ne garde pas (une donnée personnelle, un nom de fichier) ne revient ni par
 * l'erreur, réduite à son code, ni par la cible, d'où elle est retirée (`pseudonymisation.md` § Les quatre primitives).
 */
export function journaled(
  route: Route,
  request: { params: string[]; body: Json | undefined; data?: unknown },
  failure: PlatformError | null,
  target: string | null,
): { args: Json | null; error: string | null; target: string | null } {
  if (route.journalArgs) {
    // Un refus passe par le filtre commun : la liste blanche nomme les champs, rien n'a dit que leurs valeurs en sont.
    if (failure) return { ...refusedGesture(request.body, failure, target), error: failure.code }
    const args = wellFormed(route.journalArgs(request))
    return { args, error: null, target: withoutWithheld(target, withheldValues(request.body, args)) }
  }
  return failure ? refusedGesture(request.body, failure, target) : { args: request.body === undefined ? null : loggedArgs(request.body), error: null, target }
}

/** La cible d'un geste que son service n'a pas dite ; sa lecture en panne ne change ni la réponse ni le refus. */
export async function targetOf(route: Route, request: Parameters<NonNullable<Route["target"]>>[0]): Promise<string | null> {
  try {
    return (await route.target?.(request)) ?? null
  } catch (error) {
    console.error("[platform] api: journal target not read", isPlatformError(error) ? error.code : error)
    return null
  }
}
