// Ce que partagent les échanges au point de jeton d'un tiers (`connecteurs-et-comptes.md` § Consentement d'une
// personne) : l'identifiant et le secret du client posés selon `clientAuth`, l'échéance lue dans la réponse, le préfixe
// du jeton dans `Authorization`. Lu par les échanges `oauth2_client_credentials` et `oauth2_refresh_token` (`auth.ts`),
// par le consentement `oauth2_user` (`oauth-user.ts`) et par le compte de service (`service-account.ts`) ; sans ce
// module, chacun recopierait la pose du client, le calcul de l'échéance et la lecture du préfixe ; et ceux de l'échange
// d'un compte : la borne du jeton de rafraîchissement rendu et celle du verrou de ses échanges. Aucun secret n'en sort
// ailleurs que dans la requête au point de jeton.
import { SECRET_FIELD_MAX } from "../../schemas/connectors"
import { PlatformError } from "../errors"
import { longestAnswerMs } from "./http"

/** L'en-tête HTTP Basic d'un identifiant et d'un secret. */
export const basicOf = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`

/**
 * Où vont l'identifiant et le secret du client : dans le corps (`body`, deux paires) ou en HTTP Basic (`basic`, un
 * en-tête) ; rend les paires du corps et les en-têtes de la requête.
 */
export function clientPlacement(clientAuth: "body" | "basic", id: string, secret: string): { pairs: [string, string][]; headers: Record<string, string> } {
  return clientAuth === "body"
    ? { pairs: [["client_id", id], ["client_secret", secret]], headers: {} }
    : { pairs: [], headers: { authorization: basicOf(id, secret) } }
}

/** L'échéance d'un jeton : `expires_in` de la réponse (secondes), sinon `expiresInDefault`, sinon aucune. */
export function expiryOf(answer: Record<string, unknown>, fallback: number | null, now: number): Date | null {
  const given = typeof answer.expires_in === "string" ? Number(answer.expires_in) : answer.expires_in
  const seconds = typeof given === "number" && Number.isFinite(given) && given > 0 ? given : fallback
  return seconds === null ? null : new Date(now + seconds * 1000)
}

/** Le préfixe par défaut du jeton d'un mode OAuth dans `Authorization`. */
const BEARER_PREFIX = "Bearer "

/**
 * Le préfixe déclaré d'un jeton OAuth (`token_prefix` du schéma de la lib) : un nom de schéma, les caractères d'un jeton
 * HTTP, suivi d'une espace (`Vendor-oauthtoken `).
 */
const TOKEN_PREFIX = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+ $/

/** Le préfixe du jeton d'un mode OAuth : celui déclaré, sinon `Bearer ` ; un préfixe mal formé est un problème. */
export function tokenPrefix(head: string, auth: Record<string, unknown>): { prefix: string } | string {
  if (auth.prefix === undefined) return { prefix: BEARER_PREFIX }
  return typeof auth.prefix === "string" && TOKEN_PREFIX.test(auth.prefix) ? { prefix: auth.prefix } : `${head}: prefix must be a scheme name followed by one space (Bearer ).`
}

/** Les codes d'erreur d'un point de jeton que définit la RFC 6749 (§ 5.2). */
const TOKEN_ERRORS: ReadonlySet<string> = new Set(["invalid_request", "invalid_client", "invalid_grant", "unauthorized_client", "unsupported_grant_type", "invalid_scope"])

/**
 * Le code d'erreur d'un point de jeton tel qu'il se dit dans un refus rendu à l'assistant : un code de la RFC 6749
 * (§ 5.2), un code ramené à l'un d'eux compris (`REFUSAL_ALIASES`, `http.ts`), tel quel ; un autre code, `other error` ;
 * aucun code, `null`.
 */
export function sayableTokenError(code: string | null): string | null {
  if (code === null) return null
  return TOKEN_ERRORS.has(code) ? code : "other error"
}

/**
 * Le jeton de rafraîchissement d'une réponse de jeton (RFC 6749 § 6) ; absent ou vide : `null`. Plus long que ce qu'admet
 * un champ du secret d'un compte à la saisie (`SECRET_FIELD_MAX`), la réponse est illisible (`upstream_error`) : rien ne
 * se range.
 */
export function givenRefreshToken(answer: Record<string, unknown>, label: string): string | null {
  const given = answer.refresh_token
  if (typeof given !== "string" || !given) return null
  if (given.length > SECRET_FIELD_MAX) {
    console.error(`[platform] connector ${label}: token answer with a refresh token longer than ${SECRET_FIELD_MAX} characters`)
    throw new PlatformError("upstream_error", `${label} sent an unreadable token answer. Retry later.`)
  }
  return given
}

/** Ce qu'un échange tient au plus le verrou de son compte en plus de la réponse du tiers : ses lectures et son écriture. */
const EXCHANGE_LOCK_MARGIN_MS = 5_000

/**
 * Ce que dure au plus un échange au point de jeton sous le délai `timeoutMs` du connecteur (`longestAnswerMs` : ses
 * envois et les attentes d'un 429), lectures et écriture comprises : la borne du verrou des échanges d'un compte
 * (`TokenStore.exclusive`), pour celui qui le tient comme pour celui qui l'attend.
 */
export const exchangeBoundMs = (timeoutMs: number): number => longestAnswerMs(timeoutMs) + EXCHANGE_LOCK_MARGIN_MS
