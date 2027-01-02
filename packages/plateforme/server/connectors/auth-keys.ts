// Les sortes d'authentification d'un connecteur décrit (`auth.ts`) et les clés que chacune connaît : une clé de trop est refusée à
// la déclaration. À part d'`auth.ts`, qui les prépare et les pose, pour le garder à sa taille.
import { HOST_SESSION } from "./host-runner"
import { SESSION_LOGIN } from "./session-login"

/** Les sortes d'authentification que le moteur exécute. */
export const RUN_AUTH_KINDS: readonly string[] = ["api_key", "bearer", "basic", "oauth2_client_credentials", "oauth2_refresh_token", "oauth2_user", "oauth2_jwt_bearer", SESSION_LOGIN, HOST_SESSION, "none"]

/** Les clés d'un échange au point de jeton, `oauth2_client_credentials` ou `oauth2_refresh_token`. */
const EXCHANGE_KEYS = ["tokenUrl", "tokenUrls", "tokenRequest", "clientAuth", "clientId", "clientSecret", "expiresInDefault", "prefix"]

/**
 * Les clés que chaque sorte d'authentification connaît, `kind` compris : une autre est refusée à la déclaration, jamais
 * ignorée (une clé ignorée change en silence ce qui part, un `prefix` par exemple).
 */
const AUTH_KEYS: Readonly<Record<string, readonly string[]>> = {
  api_key: ["in", "name", "prefix", "key"],
  bearer: ["token"],
  basic: ["username", "password"],
  oauth2_client_credentials: [...EXCHANGE_KEYS, "scope"],
  oauth2_refresh_token: [...EXCHANGE_KEYS, "refreshToken"],
  oauth2_user: [
    "authorizeUrl",
    "authorizeUrls",
    "tokenUrl",
    "tokenUrls",
    "clientAuth",
    "authorizeParams",
    "pkce",
    "resource",
    "expiresInDefault",
    "identity", "revoke",
    "fromToken",
    "refresh",
    "rotates",
    "exchange",
    "scopes",
    "scopeSeparator",
    "accessLevels",
    "scopeImplies",
    "organizationHeader",
    "prefix",
  ],
  oauth2_jwt_bearer: ["tokenUrl", "key", "scopes", "accessLevels", "scopeImplies", "defaultLevel", "prefix"],
  [SESSION_LOGIN]: ["loginPath", "login", "password", "session", "expiresIn", "closed", "closedPage", "in"],
  [HOST_SESSION]: ["login", "password"],
  none: [],
}

/** Le problème d'une clé de `auth` que sa sorte ne connaît pas ; `null` : aucune. Une clé posée à `undefined` est absente. */
export function unknownAuthKey(head: string, auth: Record<string, unknown>): string | null {
  const known = AUTH_KEYS[String(auth.kind)] ?? []
  const unknown = Object.keys(auth).find((key) => key !== "kind" && auth[key] !== undefined && !known.includes(key))
  return unknown === undefined ? null : `${head} does not take ${unknown}; the package would ignore it.`
}
