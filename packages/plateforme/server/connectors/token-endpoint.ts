// Ce que partagent les échanges au point de jeton d'un tiers (`connecteurs-et-comptes.md` § Consentement d'une
// personne) : l'identifiant et le secret du client posés selon `clientAuth`, l'échéance lue dans la réponse, le préfixe
// du jeton dans `Authorization`. Lu par les échanges `oauth2_client_credentials` et `oauth2_refresh_token` (`auth.ts`),
// par le consentement `oauth2_user` (`oauth-user.ts`) et par le compte de service (`service-account.ts`) ; sans ce
// module, chacun recopierait la pose du client, le calcul de l'échéance et la lecture du préfixe ; et ceux de l'échange
// d'un compte : les bornes de ce que rend le tiers (jetons, durée), le délai court de la demande et la borne du verrou. Aucun
// secret n'en sort ailleurs que dans la requête au point de jeton.
import { SECRET_FIELD_MAX } from "../../schemas/connectors"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { ConnectorApi } from "./http"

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

/** La plus longue vie d'un jeton qui se range : un an. Au-delà, il se renouvelle à un an, comme s'il échoyait là. */
export const TOKEN_LIFE_MAX_S = 365 * 24 * 60 * 60

/**
 * L'échéance d'un jeton : `expires_in` de la réponse (secondes), sinon `expiresInDefault`, sinon aucune ; au plus
 * `TOKEN_LIFE_MAX_S`, pour que toute durée rendue tienne dans une date de la base.
 */
export function expiryOf(answer: Record<string, unknown>, fallback: number | null, now: number): Date | null {
  const given = typeof answer.expires_in === "string" ? Number(answer.expires_in) : answer.expires_in
  const seconds = typeof given === "number" && Number.isFinite(given) && given > 0 ? given : fallback
  return seconds === null ? null : new Date(now + Math.min(seconds, TOKEN_LIFE_MAX_S) * 1000)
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

/** Ce que compte au plus un jeton d'accès rendu par un tiers : au-delà, les serveurs refusent l'en-tête qui le porte. */
export const ACCESS_TOKEN_MAX = 16_384

/** Une réponse de jeton qui ne se lit pas (`why`, au journal, jamais un jeton) : rien ne se range, l'appel se rejoue. */
function unreadableAnswer(label: string, why: string): PlatformError {
  console.error(`[platform] connector ${label}: token answer ${why}`)
  return new PlatformError("upstream_error", `${label} sent an unreadable token answer. Retry later.`)
}

/** La réponse d'un point de jeton et son jeton d'accès ; absent, vide ou plus long que `ACCESS_TOKEN_MAX`, elle est illisible. */
export function givenAccessToken(answer: unknown, label: string): { token: string; answer: Record<string, unknown> } {
  const token = isJsonObject(answer) ? answer.access_token : undefined
  if (!isJsonObject(answer) || typeof token !== "string" || !token) throw unreadableAnswer(label, "without access_token")
  if (token.length > ACCESS_TOKEN_MAX) throw unreadableAnswer(label, `with an access token longer than ${ACCESS_TOKEN_MAX} characters`)
  return { token, answer }
}

/**
 * Le jeton de rafraîchissement d'une réponse de jeton (RFC 6749 § 6) ; absent ou vide : `null`. Plus long que ce qu'admet
 * un champ du secret d'un compte à la saisie (`SECRET_FIELD_MAX`), la réponse est illisible (`upstream_error`) : rien ne
 * se range.
 */
export function givenRefreshToken(answer: Record<string, unknown>, label: string): string | null {
  const given = answer.refresh_token
  if (typeof given !== "string" || !given) return null
  if (given.length > SECRET_FIELD_MAX) throw unreadableAnswer(label, `with a refresh token longer than ${SECRET_FIELD_MAX} characters`)
  return given
}

/**
 * Le délai d'un échange au point de jeton, envois et attentes d'un 429 compris, quel que soit le délai des fonctions du
 * connecteur (pris s'il est plus court) : un point de jeton répond d'ordinaire en moins d'une seconde ; 12 s laissent
 * passer un fournisseur d'identité lent, une poignée de main TLS et un 429 bref, et bornent ce que l'échange tient le
 * verrou de son compte et une connexion du pool (`TokenStore.exclusive`). Au-delà, `upstream_error`, à rejouer.
 */
export const TOKEN_EXCHANGE_TIMEOUT_MS = 12_000

/** Ce qu'un échange tient au plus le verrou de son compte en plus de sa demande au tiers : ses lectures et son écriture. */
const EXCHANGE_LOCK_MARGIN_MS = 5_000

/** Le délai d'un échange au point de jeton d'un connecteur dont les fonctions ont `timeoutMs` (`TOKEN_EXCHANGE_TIMEOUT_MS`). */
export const exchangeTimeoutMs = (timeoutMs: number): number => Math.min(timeoutMs, TOKEN_EXCHANGE_TIMEOUT_MS)

/**
 * Ce que dure au plus un échange au point de jeton, lectures et écriture comprises : la borne du verrou des échanges
 * d'un compte (`TokenStore.exclusive`), pour celui qui le tient comme pour celui qui l'attend, et de l'attente d'une
 * place parmi les échanges du processus (`exchange-slots.ts`).
 */
export const exchangeBoundMs = (timeoutMs: number): number => exchangeTimeoutMs(timeoutMs) + EXCHANGE_LOCK_MARGIN_MS

/**
 * L'API d'un point de jeton pour un échange qui commence : chaque envoi et la demande entière (`budget`, 429 compris)
 * sous le délai d'un échange (`exchangeTimeoutMs`) ; à construire au moment de la demande, son délai courant dès là.
 */
export function tokenEndpointApi(label: string, baseUrl: string, timeoutMs: number): ConnectorApi {
  const ms = exchangeTimeoutMs(timeoutMs)
  return { label, baseUrl, timeoutMs: ms, budget: AbortSignal.timeout(ms), errors: [] }
}
