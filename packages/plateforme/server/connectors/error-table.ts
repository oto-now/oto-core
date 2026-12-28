// La table d'erreurs d'une fonction décrite (`connecteurs-et-comptes.md` § Moteur des connecteurs décrits) : ses refus
// à statut HTTP, puis la table du connecteur, chaque ligne traduite pour le client HTTP (`http.ts`) : son code du
// paquet, son refus nommé, et sa condition sur le corps (`equals`, `contains`) devenue le prédicat qui la fait
// s'appliquer. Tenue à part du moteur (`engine.ts`), qui lit les réponses ; préparée une fois à la déclaration.
import type { PlatformErrorCode } from "../errors"
import type { ConnectorBodyCondition, ConnectorDefinition, ConnectorFunctionDefinition } from "./definition"
import type { ApiError } from "./http"
import { valueAt } from "./value-at"

/** Le code du paquet d'un statut du tiers (H04, liste fermée) ; le refus nommé par la description reste dans le message. */
export function platformCode(status: number): PlatformErrorCode {
  if (status === 400 || status === 422) return "invalid_arguments"
  if (status === 404) return "not_found"
  if (status === 409) return "conflict"
  if (status === 429) return "rate_limited"
  return "upstream_error"
}

/**
 * Vrai si la valeur au chemin `path` du corps est égale (stricte) à l'une de `equals`, ou, pour `contains`, un texte qui
 * contient l'un des textes listés, les deux en minuscules (`toLowerCase()`, sans locale) ; une valeur qui n'est pas un
 * texte ne contient rien, ni un corps illisible (`null`).
 */
export function bodyMatches(condition: ConnectorBodyCondition): (answer: unknown) => boolean {
  if (condition.contains !== undefined) {
    const texts = condition.contains.map((text) => text.toLowerCase())
    return (answer) => {
      const value = valueAt(answer, condition.path)
      return typeof value === "string" && texts.some((text) => value.toLowerCase().includes(text))
    }
  }
  const { equals } = condition
  return (answer) => {
    const value = valueAt(answer, condition.path)
    return equals.some((expected) => expected === value)
  }
}

/** Le code convenu des descriptions pour une requête refusée comme invalide (`connectors`, `signal-de-refus.md`). */
const INVALID_REQUEST = "invalid_request"

/**
 * La table d'erreurs d'une fonction : ses refus dont `when` est un statut passent avant la table du connecteur. Une
 * ligne qui marque le compte rend le code de sa marque (`credential_rejected`, `quota_exhausted`), les autres le code
 * de leur statut ; une condition sur le corps devient le prédicat que lit le client HTTP. Les refus de la fonction,
 * les lignes qui marquent le compte et la requête invalide disent l'appel refusé (`refuses`), même sous un 2xx ou un 5xx.
 */
export function errorTable(connector: ConnectorDefinition, fn: ConnectorFunctionDefinition): ApiError[] {
  const own = fn.refusals.flatMap((refusal) => (typeof refusal.when === "number" ? [{ ...refusal, status: refusal.when }] : []))
  return [...own, ...connector.errors].map((error, index) => {
    const statuses = typeof error.status === "number" ? [error.status] : error.status
    return {
      status: error.status,
      code: error.marksAccount ?? platformCode(statuses[0]),
      message: `${error.message} (${error.code})`,
      refusal: error.code,
      ...(index < own.length || error.marksAccount || error.code === INVALID_REQUEST ? { refuses: true as const } : {}),
      ...("retryable" in error && error.retryable ? { retryable: true as const } : {}),
      ...(error.body ? { body: bodyMatches(error.body) } : {}),
    }
  })
}
