// La table d'erreurs d'une fonction décrite (`connecteurs-et-comptes.md` § Moteur des connecteurs décrits) : ses refus
// à statut HTTP, puis la table du connecteur, chaque ligne traduite pour le client HTTP (`http.ts`) : son code du
// paquet, son refus nommé, et sa condition sur le corps (`equals`, `contains`) devenue le prédicat qui la fait
// s'appliquer. Aussi le refus d'un document dont le corps entier est un texte fixe (`body: { text }`), que lit la sortie en
// fichier (`file-output.ts`) avant de rien ranger. Tenue à part du moteur (`engine.ts`), qui lit les réponses ; préparée une fois à la déclaration.
import { PlatformError, type PlatformErrorCode } from "../errors"
import type { ConnectorBodyCondition, ConnectorDefinition, ConnectorFunctionDefinition, ConnectorRefusal, ConnectorWholeBody } from "./definition"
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

/** Les blancs de bord d'un corps : espace, tabulations, sauts de ligne et de page. */
const isBlank = (byte: number): boolean => byte === 0x20 || (byte >= 0x09 && byte <= 0x0d)

/** Vrai si le corps entier, ses blancs de bord retirés, est `text` (ASCII, casse comprise). */
export function isWholeText(text: string, body: Uint8Array): boolean {
  let [start, end] = [0, body.byteLength]
  while (start < end && isBlank(body[start])) start++
  while (end > start && isBlank(body[end - 1])) end--
  return end - start === text.length && Buffer.from(body.subarray(start, end)).toString("latin1") === text
}

/** Vrai pour un refus qui porte sur le corps entier d'un document. */
const onWholeBody = (refusal: ConnectorRefusal): refusal is ConnectorRefusal & { readonly body: ConnectorWholeBody } => refusal.body !== undefined && "text" in refusal.body

/**
 * Le refus d'un document lu sous le statut `status`, si son corps entier est le texte d'un refus de la fonction ; `null` : le
 * document est à garder. Ni l'erreur ni le log ne recopient le corps.
 */
export function wholeBodyRefusal(connector: ConnectorDefinition, fn: ConnectorFunctionDefinition, status: number, body: Uint8Array): PlatformError | null {
  const refused = fn.refusals.find((refusal) => onWholeBody(refusal) && refusal.when === status && isWholeText(refusal.body.text, body))
  if (!refused) return null
  console.error(`[platform] connector ${connector.name}: status ${status} refused by its body`)
  return new PlatformError(platformCode(status), `${refused.message} (${refused.code})`, { refusal: refused.code })
}

/**
 * La table d'erreurs d'une fonction : ses refus dont `when` est un statut passent avant la table du connecteur. Une
 * ligne qui marque le compte rend le code de sa marque (`credential_rejected`, `quota_exhausted`), les autres le code
 * de leur statut ; une condition sur le corps devient le prédicat que lit le client HTTP. Les refus de la fonction,
 * les lignes qui marquent le compte et la requête invalide disent l'appel refusé (`refuses`), même sous un 2xx ou un 5xx.
 * Un refus sur le corps entier d'un document n'y est pas : il se juge sur des octets (`wholeBodyRefusal`).
 */
export function errorTable(connector: ConnectorDefinition, fn: ConnectorFunctionDefinition): ApiError[] {
  const own = fn.refusals.flatMap((refusal) => {
    const { when, body } = refusal
    return typeof when !== "number" || (body !== undefined && "text" in body) ? [] : [{ ...refusal, body, status: when }]
  })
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
