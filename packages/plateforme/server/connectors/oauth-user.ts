// Le consentement d'une personne, `oauth2_user` (`connecteurs-et-comptes.md` § Consentement d'une personne) : ce que le
// moteur en exécute à partir de la seule description. Contrôle de la description à la déclaration ; adresse
// d'autorisation (scopes joints par des espaces, ceux du niveau choisi pour un connecteur à niveaux d'accès,
// `authorizeParams`, `state`, PKCE S256, `resource`) ; échange du code contre les
// jetons au point de jeton, en formulaire, avec l'application OAuth que fournit l'hôte ; puis, à chaque appel, le jeton
// d'accès gardé tant qu'il n'est pas échu, renouvelé selon `refresh` (jeton de rafraîchissement, rotation comprise, ou
// échange du jeton courant). `resource` (RFC 8707), déclaré, part aux trois demandes : autorisation, échange du code,
// renouvellement. Un renouvellement refusé (`invalid_grant`) passe le compte à reconnecter ; une
// application refusée ou une panne ne change pas l'état du compte. Sans ce module, un compte ne porterait qu'un jeton
// posé à la main. Aucun jeton ni secret n'en sort ailleurs que dans la requête au tiers : ni texte, ni erreur, ni log.
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { AccountCredential, Signer, StoredToken, ConsentApplication } from "./auth"
import { flowAddress, loginOf, onApplicationHost, stillActiveAt, type ConsentLogin } from "./consent-address"
import type { ConnectorSetting, ConnectorView } from "./definition"
import { addressIn, organizationReading, type OrganizationReading } from "./login-region"
import { requestToken, type ApiRequest, type Fetch } from "./http"
import { isScopeList, readAccessLevels } from "./levels"
import { addressProblem, type AddressSpec } from "./settings"
import { rfcTokenError } from "./token-error-codes"
import { clientPlacement, exchangeBoundMs, expiryOf, givenAccessToken, givenRefreshToken, sayableTokenError, tokenEndpointApi, tokenPrefix } from "./token-endpoint"

/** Un jeton dont l'échéance tombe dans cette marge est renouvelé avant l'appel. */
export const EXPIRY_MARGIN_MS = 60_000

/**
 * Le jeton gardé d'un compte s'il sert à l'appel, sinon `null` : il n'est pas à moins d'une minute de son échéance
 * (`EXPIRY_MARGIN_MS`), et, après un 401 (`fresh`), il n'est pas celui que le tiers vient de refuser (`refused`, celui
 * qu'a posé la signature d'avant ; `null`, inconnu : aucun jeton gardé ne sert).
 */
export function usableToken(kept: StoredToken | null, fresh: boolean, refused: string | null): string | null {
  if (kept === null || (kept.expiresAt !== null && kept.expiresAt.getTime() - EXPIRY_MARGIN_MS <= Date.now())) return null
  return !fresh || (refused !== null && kept.token !== refused) ? kept.token : null
}

/**
 * Ce que l'hôte pose lui-même dans l'adresse d'autorisation : jamais une constante de la description. `request` et
 * `request_uri` (RFC 9101) en sont : l'objet signé qu'ils désignent remplacerait l'adresse de retour, le `state` et la
 * preuve PKCE.
 */
const RESERVED_AUTHORIZE_PARAMS = ["client_id", "redirect_uri", "response_type", "scope", "state", "code_challenge", "code_challenge_method", "request", "request_uri"]
/**
 * L'indicateur de ressource : une adresse `https` fixe, un hôte et un chemin seuls. Plus strict que le motif du schéma
 * de la lib, qui admet la query : ni partie userinfo (`https://user@hôte`), ni query, ni fragment (RFC 8707 § 2), ni
 * gabarit, ni espace, ni barre oblique inverse (qu'un analyseur d'URL lit comme `/`).
 */
const RESOURCE = /^https:\/\/[^\s{}#/?@\\]+(\/[^\s{}#?\\]*)?$/
const PARAM_NAME = /^[A-Za-z0-9_.-]+$/
const HEADER_NAME = /^[A-Za-z0-9_-]+$/
const GRANT_TYPE = /^[A-Za-z0-9_.:-]+$/
/** Ce que dit le refus d'un indicateur de ressource, à la déclaration d'un connecteur comme à l'import d'une API d'hôte. */
export const RESOURCE_RULE = "resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."

/** Un indicateur de ressource que le paquet pose tel quel à l'autorisation et aux demandes de jeton (`RESOURCE`). */
export function isResource(value: unknown): value is string {
  if (typeof value !== "string" || !RESOURCE.test(value)) return false
  try {
    const url = new URL(value)
    return url.hostname !== "" && url.username === "" && url.password === "" && url.search === "" && url.hash === ""
  } catch {
    return false
  }
}
/**
 * Qui a consenti : une fonction du connecteur, ou une adresse lue avec le jeton, et ses droits. `organization` : le chemin de
 * l'organisation du tiers dans la même réponse, ou sa propre lecture ; exigé avec une adresse de connexion (`login`).
 */
export type ConsentIdentity = { subject: string | null; organization?: string | OrganizationReading } & ({ function: string; path: string } | { address: AddressSpec; path: string; scopes: string[]; query?: { [param: string]: string } })

/** La révocation déclarée, prête pour l'envoi (`revocation.ts`) ; `manageUrl` : la page du tiers où la personne retire l'autorisation. */
export type ConsentRevocation = { address: AddressSpec; token: "refresh_token" | "access_token"; clientAuth: "body" | "basic" | "none"; manageUrl: string | null; login?: ConsentLogin }

/**
 * Le parcours d'un consentement, prêt pour l'appel : ses adresses, ses scopes, ses paramètres, son renouvellement. Celui
 * d'un connecteur déclaré (`UserConsentAuth`), ou celui que construit l'API d'un hôte (`host-api/consent-access.ts`).
 */
export type ConsentFlow = {
  kind: "user_consent"
  /** D'où viennent les adresses du parcours quand c'est de l'application de l'organisation ; absent : elles sont fixes. */
  login?: ConsentLogin
  authorize: AddressSpec
  token: AddressSpec
  clientAuth: "body" | "basic"
  /**
   * Les droits que le consentement demande : `scopes` sans niveaux, ceux du niveau avec niveaux (`full` à la déclaration,
   * celui que la personne choisit au départ, `consentAt`), puis ceux de l'identité lue à une adresse qui n'y sont pas déjà.
   */
  scopes: string[]
  /** Ce qui joint les droits à l'autorisation, une espace par défaut ; déclaré, il sépare aussi ceux que le tiers rend. */
  scopeSeparator?: ","
  /** L'en-tête où chaque appel porte l'organisation du tiers ; absent : aucun. */
  organizationHeader?: string
  /** Les niveaux d'accès déclarés, par nom, `full` compris ; `null` : sans niveaux. */
  accessLevels: Record<string, string[]> | null
  /** Un droit et ceux qu'il couvre, tels que le fournisseur le définit ; vide sans niveaux. */
  scopeImplies: Record<string, string[]>
  authorizeParams: Record<string, string>
  /**
   * L'indicateur de ressource (RFC 8707), posé tel quel en paramètre `resource` à l'adresse d'autorisation et dans le
   * corps de chaque demande de jeton (code, renouvellement) ; `null` : aucun. Posé à l'autorisation seule, un émetteur
   * rend un jeton sans l'audience de l'API (un jeton opaque).
   */
  resource: string | null
  refresh: "refresh_token" | "exchange" | "none"
  exchange: { grantType: string; tokenParam: string } | null
  expiresInDefault: number | null
  /** Comment révoquer l'autorisation chez le tiers ; `null` : la description ne le dit pas. */
  revoke: ConsentRevocation | null
}

/** Le consentement déclaré, prêt pour l'appel : son parcours, et l'identité à lire. */
/** Le consentement d'un connecteur déclaré : son parcours, qui a consenti, et le texte posé avant le jeton dans `Authorization` (`Bearer ` par défaut). */
export type UserConsentAuth = ConsentFlow & { identity: ConsentIdentity; prefix: string }

/** Les jetons qu'un point de jeton rend : le jeton d'accès, celui de rafraîchissement, l'échéance, les droits accordés, et le jeton d'identité (OpenID Connect), jamais rangé. */
export type ConsentTokens = { accessToken: string; refreshToken: string | null; expiresAt: Date | null; scopes: string[] | null; idToken: string | null }

const isPositiveInteger = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0

/** Le problème du renouvellement déclaré, ou ce qu'il prépare. */
function refreshOf(head: string, auth: Record<string, unknown>): Pick<UserConsentAuth, "refresh" | "exchange"> | string {
  if (auth.refresh === "none") return { refresh: "none", exchange: null }
  if (auth.refresh === "refresh_token") return typeof auth.rotates === "boolean" ? { refresh: "refresh_token", exchange: null } : `${head}: refresh refresh_token needs rotates true or false.`
  if (auth.refresh !== "exchange") return `${head} needs refresh refresh_token, exchange or none.`
  const exchange = auth.exchange
  if (!isJsonObject(exchange) || typeof exchange.grantType !== "string" || !GRANT_TYPE.test(exchange.grantType) || typeof exchange.tokenParam !== "string" || !PARAM_NAME.test(exchange.tokenParam)) {
    return `${head}: refresh exchange needs exchange {grantType, tokenParam}.`
  }
  return { refresh: "exchange", exchange: { grantType: exchange.grantType, tokenParam: exchange.tokenParam } }
}

/** Les droits déclarés : `scopes` sans niveaux, ou `accessLevels` (`full` exigé) et `scopeImplies` ; ou le problème. */
function scopesOf(head: string, auth: Record<string, unknown>): Pick<UserConsentAuth, "scopes" | "accessLevels" | "scopeImplies"> | string {
  const { scopes, accessLevels, scopeImplies } = auth
  if (accessLevels === undefined) {
    if (scopeImplies !== undefined) return `${head}: scopeImplies needs accessLevels.`
    if (scopes !== undefined && !isScopeList(scopes, false)) return `${head}: scopes must list texts without spaces.`
    return { scopes: [...((scopes as string[] | undefined) ?? [])], accessLevels: null, scopeImplies: {} }
  }
  const declared = readAccessLevels(head, auth)
  if (typeof declared === "string") return declared
  return { scopes: declared.levels.full, accessLevels: declared.levels, scopeImplies: declared.implies }
}

/** Les droits d'un niveau, et ceux de l'identité lue à une adresse, chacun une fois. */
const withIdentity = (scopes: string[], identity: ConsentIdentity): string[] => ("address" in identity ? [...new Set([...scopes, ...identity.scopes])] : scopes)

/** Le consentement au niveau `level`, déclaré (`offeredLevels`) : le même parcours, aux droits de ce niveau. */
export const consentAt = (auth: UserConsentAuth, level: string): UserConsentAuth => ({ ...auth, scopes: withIdentity(auth.accessLevels?.[level] ?? [], auth.identity) })

/** Les clés que connaît une identité : une autre se refuse, car l'ignorer ferait lire une autre personne. */
const IDENTITY_KEYS = ["function", "url", "urls", "query", "path", "subject", "scopes", "organization"]

/** Des paramètres fixes, des textes non vides : `{ type: "CurrentUser" }`. */
const isConstantQuery = (given: unknown): given is { [param: string]: string } =>
  isJsonObject(given) && Object.keys(given).length > 0 && Object.entries(given).every(([name, value]) => PARAM_NAME.test(name) && typeof value === "string" && value !== "")

/** L'identité déclarée : `{ function, path }`, ou `{ url, path, scopes }`, une adresse `https` fixe ou par région (`urls`) ; ou le problème. */
function identityOf(definition: ConnectorView, head: string, identity: unknown, settings: readonly ConnectorSetting[]): ConsentIdentity | string {
  const missing = `${head} needs identity {function, path} or {url, path, scopes}: what names who consented.`
  if (!isJsonObject(identity) || typeof identity.path !== "string" || !identity.path) return missing
  if (identity.subject !== undefined && (typeof identity.subject !== "string" || !identity.subject)) return `${head}: identity subject must be the path of a stable identifier.`
  const unknown = Object.keys(identity).find((key) => identity[key] !== undefined && !IDENTITY_KEYS.includes(key))
  if (unknown !== undefined) return `${head}: identity does not take ${unknown}.`
  const { query } = identity
  if (query !== undefined && (identity.function !== undefined || !isConstantQuery(query))) return `${head}: identity query takes constant texts, with url or urls.`
  const subject = identity.subject ?? null
  const given = identity.organization
  const organization = isJsonObject(given) && settings[0]?.type === "choice" ? organizationReading(head, given, settings) : given
  if (isJsonObject(given) && typeof organization === "string") return organization
  if (organization !== undefined && (settings.length === 0 || (typeof organization !== "string" && organization === given))) return `${head}: identity organization is a path, declared with a login address that comes from a url setting.`
  if (identity.url === undefined && identity.urls === undefined) return typeof identity.function === "string" && identity.scopes === undefined ? { function: identity.function, path: identity.path, subject } : missing
  const address = addressIn(identity.url, identity.urls)
  if (identity.function !== undefined || !address) return `${head}: identity takes a function or a url, not both.`
  const badAddress = addressProblem(`${definition.name}: identity url`, address, settings)
  if (badAddress) return badAddress
  if (!isScopeList(identity.scopes, true)) return `${head}: identity url needs the scopes it requires, a non-empty list without spaces.`
  return { address, path: identity.path, scopes: [...identity.scopes], subject, ...(query === undefined ? {} : { query }), ...(organization === undefined ? {} : { organization: organization as string | OrganizationReading }) }
}

const REVOKE_KEYS = ["url", "urls", "token", "clientAuth", "manageUrl"]

/**
 * La révocation déclarée (`revoke`), ou le problème : des adresses `https` fixes, contrôlées comme celle du jeton, et
 * l'identifiant stable de l'identité (`identity.subject`), sans lequel rien ne dirait qu'un autre compte tient à la même
 * autorisation.
 */
function revocationOf(definition: ConnectorView, head: string, auth: Record<string, unknown>, { identity, login }: { identity: ConsentIdentity; login: ConsentLogin | null }): Pick<ConsentFlow, "revoke"> | string {
  const { revoke } = auth
  if (revoke === undefined) return { revoke: null }
  const address = isJsonObject(revoke) ? addressIn(revoke.url, revoke.urls) : null
  if (!isJsonObject(revoke) || !address) return `${head}: revoke needs a url.`
  const unknown = Object.keys(revoke).find((key) => !REVOKE_KEYS.includes(key))
  if (unknown !== undefined) return `${head}: revoke does not take ${unknown}.`
  const { token, clientAuth, manageUrl } = revoke
  if (token !== "refresh_token" && token !== "access_token") return `${head}: revoke needs token refresh_token or access_token.`
  if (clientAuth !== "body" && clientAuth !== "basic" && clientAuth !== "none") return `${head}: revoke needs clientAuth body, basic or none.`
  if (manageUrl !== undefined && typeof manageUrl !== "string") return `${head}: revoke manageUrl must be an address.`
  const badAddress =
    addressProblem(`${definition.name}: revoke url`, address, login ? [login.setting] : []) ??
    (manageUrl === undefined ? null : addressProblem(`${definition.name}: revoke manageUrl`, { template: manageUrl }, []))
  if (badAddress) return badAddress
  if (identity.subject === null) return `${head}: revoke needs identity subject, the stable identifier of the account at the provider.`
  return { revoke: { address, token, clientAuth, manageUrl: manageUrl ?? null, ...(login ? { login } : {}) } }
}

/**
 * Le consentement `oauth2_user` déclaré, prêt pour l'appel, ou le problème qui le refuse. Un seul réglage, celui d'où vient
 * l'adresse de connexion (`loginOf`), et `fromToken` avec lui seulement ; des adresses par réglage (`authorizeUrls`, `tokenUrls`) avec une région seulement. L'identité par une
 * fonction se contrôle avec les fonctions (`declaration.ts`) ; celle à une adresse, ici.
 */
export function prepareUserConsent(definition: ConnectorView, auth: Record<string, unknown>): UserConsentAuth | string {
  const head = `${definition.name}: auth oauth2_user`
  const login = loginOf(definition, head, auth)
  if (typeof login === "string") return login
  const settings = login ? [login.setting] : []
  const [authorize, token] = [addressIn(auth.authorizeUrl, auth.authorizeUrls), addressIn(auth.tokenUrl, auth.tokenUrls)]
  if (!authorize) return `${head} needs authorizeUrl.`
  if (!token) return `${head} needs tokenUrl, or tokenUrls with a region setting.`
  const badAddress = addressProblem(`${definition.name}: authorizeUrl`, authorize, settings) ?? addressProblem(`${definition.name}: tokenUrl`, token, settings)
  if (badAddress) return badAddress
  const { clientAuth, authorizeParams, pkce } = auth
  if (clientAuth !== "body" && clientAuth !== "basic") return `${head} needs clientAuth body or basic.`
  const declared = scopesOf(head, auth)
  if (typeof declared === "string") return declared
  const params = authorizeParams ?? {}
  if (!isJsonObject(params) || Object.entries(params).some(([name, value]) => !PARAM_NAME.test(name) || typeof value !== "string")) {
    return `${head}: authorizeParams must map parameter names to texts.`
  }
  const reserved = Object.keys(params).find((name) => RESERVED_AUTHORIZE_PARAMS.includes(name))
  if (reserved !== undefined) return `${head}: authorizeParams must not set ${reserved}, which the package sets itself.`
  // Règle 2 de la lib de connecteurs : dans `authorizeParams`, `resource` ne partirait qu'à l'autorisation.
  if ("resource" in params) return `${head}: authorizeParams must not set resource: declare it as resource, which the package sets at the authorization, the code exchange and each renewal.`
  if (pkce !== undefined && pkce !== "S256") return `${head}: pkce must be S256.`
  const resource = auth.resource
  if (resource !== undefined && !isResource(resource)) return `${head}: ${RESOURCE_RULE}`
  const expires = auth.expiresInDefault
  if (expires !== undefined && !isPositiveInteger(expires)) return `${head}: expiresInDefault must be a positive integer.`
  const identity = identityOf(definition, head, auth.identity, settings)
  if (typeof identity === "string") return identity
  const refresh = refreshOf(head, auth)
  if (typeof refresh === "string") return refresh
  const scopes = withIdentity(declared.scopes, identity)
  const everyLevel = Object.values(declared.accessLevels ?? {}).flat()
  const { scopeSeparator, organizationHeader } = auth
  if (scopeSeparator !== undefined && (scopeSeparator !== "," || [...scopes, ...everyLevel].some((scope) => scope.includes(",")))) return `${head}: scopeSeparator must be a comma, which no scope holds.`
  if (organizationHeader !== undefined && (!login || typeof organizationHeader !== "string" || !HEADER_NAME.test(organizationHeader) || organizationHeader.toLowerCase() === "authorization")) {
    return `${head}: organizationHeader must be a header name other than authorization, with a login address that comes from a setting.`
  }
  const revocation = revocationOf(definition, head, auth, { identity, login })
  if (typeof revocation === "string") return revocation
  const prefix = tokenPrefix(head, auth)
  if (typeof prefix === "string") return prefix
  return {
    kind: "user_consent",
    ...(login ? { login } : {}),
    authorize,
    token,
    clientAuth,
    scopes,
    ...(scopeSeparator === undefined ? {} : { scopeSeparator }),
    ...(organizationHeader === undefined ? {} : { organizationHeader: organizationHeader as string }),
    accessLevels: declared.accessLevels,
    scopeImplies: declared.scopeImplies,
    authorizeParams: { ...(params as Record<string, string>) },
    resource: (resource as string | undefined) ?? null,
    ...refresh,
    expiresInDefault: expires ?? null,
    ...revocation,
    identity,
    prefix: prefix.prefix,
  }
}

/**
 * L'adresse d'autorisation où la personne consent : `response_type=code`, l'identifiant du client de l'hôte, l'adresse
 * de retour, les scopes joints par des espaces (ou `scopeSeparator`), le `state`, la preuve PKCE (S256, toujours : un serveur ignore un
 * paramètre qu'il ne connaît pas, RFC 6749 § 3.1), `resource` s'il est déclaré, puis les constantes de la description.
 */
export function authorizationAddress(auth: ConsentFlow, request: { clientId: string; address?: string; redirectUri: string; state: string; codeChallenge: string }): string {
  const { url } = flowAddress(auth.authorize, auth, request)
  const query = new URLSearchParams([
    ["response_type", "code"],
    ["client_id", request.clientId],
    ["redirect_uri", request.redirectUri],
    ...(auth.scopes.length > 0 ? ([["scope", auth.scopes.join(auth.scopeSeparator ?? " ")]] as [string, string][]) : []),
    ["state", request.state],
    ["code_challenge", request.codeChallenge],
    ["code_challenge_method", "S256"],
    ...resourcePair(auth),
    ...Object.entries(auth.authorizeParams),
  ])
  return `${url}?${query.toString()}`
}

/** Le paramètre `resource` d'une demande, s'il est déclaré : le même à l'autorisation et à chaque demande de jeton. */
const resourcePair = (auth: ConsentFlow): [string, string][] => (auth.resource === null ? [] : [["resource", auth.resource]])

/** Ce qu'il faut pour joindre le point de jeton d'un connecteur. */
export type TokenEndpointCall = { definition: ConnectorView; auth: ConsentFlow; application: ConsentApplication; pacingKey: string; fetcher: Fetch }

/** Ce que comptent au plus les droits accordés d'une réponse de jeton. */
export const GRANTED_SCOPES_MAX = 10_000

/** Un caractère de contrôle, hors des blancs qui séparent les droits : aucun n'est admis dans un droit (RFC 6749 § 3.3). */
const CONTROL_IN_SCOPE = /[^\P{Cc}\s]/u

/**
 * Les droits accordés d'une réponse de jeton (`scope`, joints par des espaces, ou aussi par `separator`) ; absents : `null`. Trop longs
 * (`GRANTED_SCOPES_MAX`) ou illisibles, ils passent pour absents, dits au journal : les jetons rendus avec eux se rangent.
 */
function grantedScopes(answer: Record<string, unknown>, label: string, separator: string | undefined): string[] | null {
  const { scope } = answer
  if (typeof scope !== "string") return null
  if (scope.length > GRANTED_SCOPES_MAX || CONTROL_IN_SCOPE.test(scope)) {
    console.error(`[platform] connector ${label}: token answer with unreadable scopes, left out`)
    return null
  }
  return scope.split(separator === "," ? /[\s,]+/ : /\s+/).filter(Boolean)
}

/**
 * Le refus d'une application OAuth que le tiers ne reconnaît pas : l'état du compte n'y est pour rien. `remedy` : à qui
 * la corriger, pour celle que l'organisation a saisie (`ConsentApplication`).
 */
const applicationRefused = (label: string, remedy: string | undefined) =>
  new PlatformError(
    "upstream_error",
    remedy ? `${label} refused its OAuth application: ${remedy}.` : `${label} refused the OAuth application of this application: ask whoever runs this application to check its client id and secret.`,
  )

/**
 * Les codes d'une panne passagère qu'un tiers rend en HTTP 200 à son point de jeton (Slack : `{ "ok": false, "error":
 * "internal_error" }`) : ce n'est pas un refus, la demande se refait plus tard.
 */
const PASSING_IN_SUCCESS: ReadonlySet<string> = new Set(["internal_error", "service_unavailable", "request_timeout"])

/**
 * Envoie une demande au point de jeton (`grant_type` et ses paires, `resource` s'il est déclaré, le client posé selon
 * `clientAuth`) et rend les
 * jetons, ou la raison d'un refus : `invalid_grant` du tiers (code ou autorisation refusés), ou des jetons rendus pour un
 * autre hôte que celui de l'application (`host`), qui n'en sortent pas ; l'application refusée se lève.
 */
async function tokenRequest(call: TokenEndpointCall, pairs: [string, string][]): Promise<ConsentTokens | { refused: "grant" | "host" }> {
  const { definition, auth, application } = call
  const client = clientPlacement(auth.clientAuth, application.clientId, application.clientSecret)
  const { url } = flowAddress(auth.token, auth, application)
  const form: [string, string][] = [...pairs, ...resourcePair(auth), ...client.pairs]
  const request: ApiRequest = { method: "POST", path: "", headers: client.headers, form, pacingKey: call.pacingKey }
  const api = tokenEndpointApi(definition.label, url, definition.timeoutMs)
  const answer = await requestToken(api, request, call.fetcher)
  if (!answer.ok) {
    const error = answer.error === null ? null : rfcTokenError(answer.error)
    if (error === "invalid_grant") return { refused: "grant" }
    if (error === "invalid_client" || error === "unauthorized_client" || answer.status === 401) throw applicationRefused(definition.label, application.remedy)
    const said = sayableTokenError(answer.error)
    if (answer.status < 300 && !PASSING_IN_SUCCESS.has(answer.error ?? "")) {
      throw new PlatformError("upstream_error", `${definition.label} refused the token request (${said ?? "no reason given"}).`)
    }
    const passing = answer.status < 300 && said !== null ? `, ${said}` : ""
    throw new PlatformError("upstream_error", `${definition.label} refused the token request (status ${answer.status}${passing}). Retry later.`)
  }
  const { token: accessToken, answer: body } = givenAccessToken(answer.answer, definition.label)
  if (!onApplicationHost(auth, application, body)) {
    console.error(`[platform] connector ${definition.name}: tokens given for another host than the one of the application, or for none, left out`)
    return { refused: "host" }
  }
  const refreshToken = givenRefreshToken(body, definition.label)
  return { accessToken, refreshToken, expiresAt: expiryOf(body, auth.expiresInDefault, Date.now()), scopes: grantedScopes(body, definition.label, auth.scopeSeparator), idToken: typeof body.id_token === "string" ? body.id_token : null }
}

/**
 * Échange le code d'autorisation contre les jetons (`authorization_code`, adresse de retour et preuve PKCE). Refus :
 * code expiré, déjà servi ou refusé (`invalid_arguments`, qui dit de recommencer) ; jetons d'un autre hôte que celui de
 * l'application (`forbidden`, `provider_host`) ; application refusée ou panne (`upstream_error`).
 */
export async function exchangeCode(call: TokenEndpointCall, request: { code: string; redirectUri: string; verifier: string }): Promise<ConsentTokens> {
  const tokens = await tokenRequest(call, [
    ["grant_type", "authorization_code"],
    ["code", request.code],
    ["redirect_uri", request.redirectUri],
    ["code_verifier", request.verifier],
  ])
  if ("refused" in tokens && tokens.refused === "host") {
    const { label } = call.definition
    throw new PlatformError("forbidden", `${label} did not answer for the address of the organisation's application: nothing was kept here. ${stillActiveAt(label, call.auth.revoke?.manageUrl ?? null)} Then ask an administrator to check that address, and connect again.`, { reason: "provider_host" })
  }
  if ("refused" in tokens) throw new PlatformError("invalid_arguments", `${call.definition.label} refused the authorization code (expired or already used). Connect the account again.`)
  return tokens
}

/**
 * Le jeton d'accès d'un compte `oauth2_user` pour un appel. `fresh` : après un 401, un jeton autre que celui que le tiers
 * vient de refuser (`refused`), rangé entre-temps, ou un jeton renouvelé même s'il n'est pas échu. Un jeton gardé sert tant
 * qu'il n'est pas à moins d'une minute de son échéance ; sinon il se renouvelle selon `refresh`, un seul renouvellement à
 * la fois par compte : sous le verrou de ses échanges (`TokenStore.exclusive`), le jeton et le jeton de rafraîchissement
 * relus, un jeton qu'un renouvellement concurrent vient de ranger sert tel quel, et le jeton de rafraîchissement rendu
 * remplace celui qu'on a lu (`renewed`). Un renouvellement impossible ou refusé (`invalid_grant`, `refresh: none` échu,
 * aucun jeton de rafraîchissement) passe le compte à reconnecter et lève son refus nommé (`revoked`), hors du verrou.
 */
export async function consentAccessToken(signer: Omit<Signer, "auth"> & { auth: ConsentFlow }, fresh: boolean, refused: string | null = null): Promise<string> {
  const { auth, credential, definition } = signer
  const consent = consentOf(credential, definition)
  const usable = usableToken(await credential.tokens.read(), fresh, refused)
  if (usable !== null) return usable
  const label = definition.label
  if (auth.refresh === "none") throw await consent.revoked(`its ${label} authorization expired`)
  const renewal = await credential.tokens.exclusive(exchangeBoundMs(definition.timeoutMs), async (locked): Promise<{ token: string } | { revoked: string }> => {
    const renewed = usableToken(locked.token, fresh, refused)
    if (renewed !== null) return { token: renewed }
    const pairs: [string, string][] | null =
      auth.refresh === "refresh_token"
        ? consent.refreshToken
          ? [["grant_type", "refresh_token"], ["refresh_token", consent.refreshToken]]
          : null
        : locked.token && auth.exchange
          ? [["grant_type", auth.exchange.grantType], [auth.exchange.tokenParam, locked.token.token]]
          : null
    if (!pairs) return { revoked: `${label} gave no token to renew its authorization` }
    const call: TokenEndpointCall = { definition, auth, application: consent.application, pacingKey: `token:${signer.accountId}`, fetcher: signer.fetcherFor(auth.login !== undefined) }
    const tokens = await tokenRequest(call, pairs)
    if ("refused" in tokens && tokens.refused === "host") return { revoked: `${label} renewed its authorization for another address than the one of the organisation's application, or for none` }
    if ("refused" in tokens) return { revoked: `${label} no longer accepts its authorization (expired or revoked)` }
    const rotated = tokens.refreshToken !== null && tokens.refreshToken !== consent.refreshToken ? tokens.refreshToken : null
    await consent.renewed({ token: tokens.accessToken, expiresAt: tokens.expiresAt }, rotated, tokens.scopes)
    return { token: tokens.accessToken }
  })
  if ("revoked" in renewal) throw await consent.revoked(renewal.revoked)
  return renewal.token
}

/**
 * L'en-tête où un appel porte l'organisation du tiers (`organizationHeader`), lue sur l'application du compte ; aucune retenue :
 * l'appel est refusé avant tout envoi. Sans en-tête déclaré, ou pour lire qui vient de consentir (`identifying`), rien.
 */
export function organizationHeaders({ organizationHeader }: ConsentFlow, credential: AccountCredential, definition: ConnectorView): Record<string, string> {
  const { application, identifying } = consentOf(credential, definition)
  if (organizationHeader === undefined || identifying) return {}
  if (application.organization) return { [organizationHeader.toLowerCase()]: application.organization }
  throw new PlatformError("not_enabled", `The ${definition.label} organization of this organisation is not known yet: nothing was sent. Connect the account again.`, { reason: "provider_organization" })
}

/** Le consentement d'un compte ouvert ; absent pour un connecteur `oauth2_user`, une erreur de câblage. */
function consentOf(credential: AccountCredential, definition: ConnectorView) {
  if (credential.consent) return credential.consent
  console.error(`[platform] connector ${definition.name}: oauth2_user account opened without its consent`)
  throw new PlatformError("internal", "Internal error.")
}
