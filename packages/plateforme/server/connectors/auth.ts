// L'authentification d'un connecteur décrit (`connecteurs-et-comptes.md` § Comptes à plusieurs champs et réglages,
// § Consentement d'une personne) : contrôlée à la déclaration, puis posée sur chaque requête depuis le compte. `api_key`
// en en-tête ou en query, `bearer`, `basic`, `oauth2_client_credentials` : le jeton échangé contre l'identifiant et le
// secret du client, rangé en base (chiffré, `token_ciphertext`) et non dans la mémoire du processus, renouvelé à son
// échéance, et une fois de plus après un 401 s'il a été obtenu depuis plus d'une minute, un seul échange à la fois par
// compte (`TokenStore.exclusive`) ; `oauth2_refresh_token` : la
// même mécanique, le jeton échangé contre le jeton de rafraîchissement que tient le compte, avec l'identifiant et le
// secret de son propre client, un jeton de rafraîchissement neuf rendu par le tiers rangé à la place de l'ancien ; `oauth2_user` :
// le jeton d'accès du consentement d'une personne, rangé de même, renouvelé par `oauth-user.ts` ; `oauth2_jwt_bearer` :
// le jeton d'un compte de service, rangé et renouvelé comme celui d'un échange, par `service-account.ts` ;
// `session_login` : un identifiant et un mot de passe échangés contre un cookie de session, rangé de même, par
// `session-login.ts`, pour un connecteur partagé seulement ;
// `host_delegated` : le jeton de la personne pour l'API d'un hôte, obtenu à l'appel (`host-api/exchange.ts`), sans
// compte ; `none` : une API ouverte (open data), rien à poser, ni compte ni secret (`keyless.ts`). Les modes OAuth posent
// leur jeton derrière `prefix`, `Bearer ` par défaut. Une clé de `auth` que la sorte ne connaît pas est refusée à la
// déclaration, jamais ignorée. Sans ce module, un compte ne porterait qu'un jeton posé à la main. Aucun
// secret ne sort d'ici ailleurs que dans la requête au tiers : ni texte, ni erreur, ni log.
import type { AccountMark, AccountMarkReason } from "../../schemas"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { ConnectorView, ConnectorSetting, OAuthApplication } from "./definition"
import { requestJson, requestToken, type ApiRequest, type ConnectorApi, type Fetch } from "./http"
import { consentAccessToken, prepareUserConsent, usableToken, type UserConsentAuth } from "./oauth-user"
import { prepareServiceAccount, serviceAccountToken, type ServiceAccountAuth } from "./service-account"
import { cookieOf, prepareSession, SESSION_LOGIN, sessionToken, type SessionAuth } from "./session-login"
import { addressProblem, resolveAddress, type AccountSettings, type AddressSpec, type ResolvedAddress } from "./settings"
import { basicOf, clientPlacement, exchangeBoundMs, expiryOf, givenAccessToken, givenRefreshToken, sayableTokenError, tokenEndpointApi, tokenPrefix } from "./token-endpoint"

const HEADER_NAME = /^[A-Za-z0-9_-]+$/
const QUERY_NAME = /^[A-Za-z0-9_.-]+$/

/** Les sortes d'authentification que le moteur exécute. */
export const RUN_AUTH_KINDS: readonly string[] = ["api_key", "bearer", "basic", "oauth2_client_credentials", "oauth2_refresh_token", "oauth2_user", "oauth2_jwt_bearer", SESSION_LOGIN, "none"]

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
    "accessLevels",
    "scopeImplies",
    "prefix",
  ],
  oauth2_jwt_bearer: ["tokenUrl", "key", "scopes", "accessLevels", "scopeImplies", "defaultLevel", "prefix"],
  [SESSION_LOGIN]: ["loginPath", "login", "password", "session", "expiresIn", "closed", "closedPage", "in"],
  none: [],
}

/** Le problème d'une clé de `auth` que sa sorte ne connaît pas ; `null` : aucune. Une clé posée à `undefined` est absente. */
function unknownAuthKey(head: string, auth: Record<string, unknown>): string | null {
  const known = AUTH_KEYS[String(auth.kind)] ?? []
  const unknown = Object.keys(auth).find((key) => key !== "kind" && auth[key] !== undefined && !known.includes(key))
  return unknown === undefined ? null : `${head} does not take ${unknown}; the package would ignore it.`
}

/** L'authentification déclarée, prête pour l'appel : les noms des champs du compte qu'elle lit. */
export type PreparedAuth =
  | { kind: "header"; header: string; prefix: string; field: string }
  | { kind: "query"; param: string; field: string }
  | { kind: "basic"; username: string | null; password: string }
  | ({ kind: "client_credentials"; scope: string | null } & TokenExchange)
  | ({ kind: "refresh_token"; refreshToken: string } & TokenExchange)
  | UserConsentAuth
  | ServiceAccountAuth
  | SessionAuth
  | HostDelegatedAuth
  /** Une API ouverte : aucune authentification, aucun compte (`keyless.ts`). */
  | { kind: "none" }

/**
 * Ce que partagent les échanges d'un compte au point de jeton (`oauth2_client_credentials`, `oauth2_refresh_token`) :
 * l'adresse, la forme du corps, la place du client, les champs du compte qui le portent, l'échéance par défaut, le préfixe
 * du jeton dans `Authorization`.
 */
export type TokenExchange = {
  token: AddressSpec
  tokenRequest: "json" | "form"
  clientAuth: "body" | "basic"
  clientId: string
  clientSecret: string
  expiresInDefault: number | null
  prefix: string
}

/**
 * Le jeton de la personne pour l'API d'un hôte (`host_delegated`, `host-api/`) : jamais celui d'un compte. `token` le rend
 * pour l'appel, obtenu de l'émetteur pour l'audience de l'API (`host-api/exchange.ts`) ; préparée à chaque appel, sous la
 * personne qui appelle.
 */
export type HostDelegatedAuth = { kind: "host_delegated"; token: () => Promise<string> }

/**
 * Le jeton d'un échange tel que le garde un compte ; `ageMs` : depuis quand il a été obtenu, à sa lecture, compté par
 * l'horloge de la base (`now() - token_obtained_at`), absent pour un jeton sans date ; `scopes` : les droits qu'il porte,
 * rangés avec lui par un compte de service à niveaux d'accès (`granted_scopes`), absents sinon.
 */
export type StoredToken = { token: string; expiresAt: Date | null; ageMs?: number; scopes?: string[] }

/**
 * Le jeton et le secret d'un compte relus sous le verrou de ses échanges (`TokenStore.exclusive`) : ce qu'un échange
 * concurrent vient peut-être de ranger. `fields` : les champs du secret du compte quand il a changé depuis son
 * ouverture (un jeton de rafraîchissement neuf rangé par cet autre échange), `null` sinon. Le reste ne sert qu'à une
 * connexion par session : `changed`, le secret a changé ou le compte a disparu depuis l'ouverture ; `version`, celle du secret ; `mark`, la marque du
 * compte ; `reject`, qui marque le compte (`credential_rejected`) et efface son jeton dans la transaction du verrou, seulement si
 * son secret est encore celui qui vient d'être refusé : la marque posée, sinon `null`.
 */
export type LockedAccount = { token: StoredToken | null; fields: Readonly<Record<string, string>> | null; changed: boolean; version: string | null; mark: AccountMark | null; reject: () => Promise<AccountMark | null> }

/**
 * Où le jeton d'un échange se lit et s'écrit : la ligne du compte, chiffré (`token_ciphertext`), son âge (`ageMs`, lu
 * seulement) et ses droits. `write` range le jeton, et `secret`, s'il est donné, les champs du compte rendus par le
 * tiers avec lui (un jeton de rafraîchissement neuf), fusionnés dans le secret ouvert ; seulement si le secret du compte
 * n'a pas changé depuis son ouverture (`secret_updated_at`), sinon rien n'est écrit et `write` rend `false` ; toute
 * autre écriture sans ligne (le compte supprimé, ou dont l'appelant ne se sert plus) lève un refus nommé.
 * `exclusive` court `run` sous le verrou des échanges du compte, un seul à la fois par compte, avec le jeton et le secret
 * relus une fois le verrou obtenu ; `write` y écrit sous ce verrou. `boundMs` : ce que dure au plus l'échange, attente
 * du verrou comprise ; au-delà, l'attente est refusée (`upstream_error`, à rejouer) et le verrou d'un échange qui ne
 * finit pas est rendu. Un jeton gardé en mémoire le temps d'un appel n'a rien à verrouiller (`unlockedExclusive`).
 */
export type TokenStore = {
  read: () => Promise<StoredToken | null>
  write: (token: StoredToken, secret?: Readonly<Record<string, string>>) => Promise<boolean>
  exclusive: <T>(boundMs: number, run: (locked: LockedAccount) => Promise<T>) => Promise<T>
}

/** `exclusive` d'un jeton gardé en mémoire le temps d'un appel : aucun autre échange ne le partage, rien à attendre. */
export const unlockedExclusive =
  (read: TokenStore["read"]): TokenStore["exclusive"] =>
  async (_boundMs, run) =>
    run({ token: await read(), fields: null, changed: false, version: null, mark: null, reject: async () => null })

/**
 * L'application OAuth d'un consentement, telle que le moteur l'envoie : celle de l'hôte, ou celle que l'organisation a
 * saisie pour un connecteur privé, avec ce qu'il faut faire quand le tiers la refuse (`remedy` ; absent : l'hôte la
 * corrige). `address` : l'adresse de connexion saisie avec elle, d'où viennent alors toutes les adresses du parcours
 * (`consent-address.ts`) ; absente, elles sont fixes.
 */
export type ConsentApplication = OAuthApplication & { readonly remedy?: string; readonly address?: string }

/**
 * Le consentement d'un compte `oauth2_user`, ouvert pour un appel : l'application OAuth, relue sous le verrou des échanges
 * pour un connecteur privé (`consentOpener`), le jeton de rafraîchissement lu, et les deux écritures d'un renouvellement.
 */
export type ConsentCredential = {
  application: ConsentApplication
  refreshToken: string | null
  /**
   * Range un renouvellement : le jeton d'accès et son échéance, les droits accordés s'ils sont dits, et le jeton de
   * rafraîchissement rendu (`rotated`) à la place de celui qu'on a lu, seulement s'il est encore en place.
   */
  renewed: (token: StoredToken, rotated: string | null, scopes: string[] | null) => Promise<void>
  /** Le consentement ne vaut plus : le compte passe à reconnecter, avec la raison ; rend le refus nommé à lever. */
  revoked: (reason: string) => Promise<PlatformError>
}

/**
 * La marque du compte d'un appel (`accounts.health.mark`), ouverte avec lui : celle qu'il porte (`current`) ; `set`, qui
 * la pose (une raison) ou la lève (`null`) par `platform.mark_account`, sans rien écrire si rien ne change ; `effect`, ce
 * que l'appel en a fait, pour sa ligne de journal, une écriture qui a échoué comprise (`mark_failed`, `lift_failed`,
 * posé par le moteur) ; `refusal`, le refus que devient un refus du tiers qui vient de marquer le compte (`error`) : il dit
 * la marque, sa date, et à qui demander ou l'adresse où poser une clé neuve (`account-secret.ts`) ; `noted`, qui retient sans
 * rien écrire une marque déjà en base, posée sous le verrou des échanges, par cet appel (`now`) ou par un autre.
 */
export type AccountMarker = {
  current: AccountMark | null
  effect: "marked" | "lifted" | "mark_failed" | "lift_failed" | null
  set: (reason: AccountMarkReason | null) => Promise<void>
  noted: (mark: AccountMark, now: boolean) => void
  refusal: (error: PlatformError) => Promise<PlatformError>
}

/**
 * Le compte d'un appel : ses champs déchiffrés, ceux de l'hôte (`holder: host`) compris, ses réglages, son jeton ; son
 * consentement pour `oauth2_user` ; l'identifiant du compte chez le tiers (`linkedId`, `accounts.linked_id`) pour un
 * connecteur à `accountIdentity` ; sa marque (`mark`), absente seulement pour l'identité lue au consentement, avant
 * que le compte existe ; son niveau d'accès (`accessLevel`), pour un compte de service à niveaux, absent tant que l'hôte
 * n'en garde pas par compte : le niveau par défaut de la description s'applique (`levels.ts`).
 */
export type AccountCredential = {
  /** Remplacés par un échange qui rend un jeton de rafraîchissement neuf, une fois celui-ci rangé (`exchangeToken`). */
  fields: Readonly<Record<string, string>>
  accessLevel?: string
  settings: AccountSettings
  tokens: TokenStore
  consent?: ConsentCredential
  linkedId?: string
  mark?: AccountMarker
}

/** Ce que l'authentification pose sur une requête. */
export type Signature = { headers: Record<string, string>; query: [string, string][] }

const isField = (definition: ConnectorView, name: unknown): name is string =>
  typeof name === "string" && definition.credential.some((field) => field.name === name)

/** Le problème d'un échange `oauth2_client_credentials` déclaré, ou ce qu'il prépare. */
function clientCredentials(definition: ConnectorView, auth: Record<string, unknown>): PreparedAuth | string {
  const head = `${definition.name}: auth oauth2_client_credentials`
  const { clientId, clientSecret, scope } = auth
  if (!isField(definition, clientId) || !isField(definition, clientSecret)) return `${head} must name two credential fields (clientId, clientSecret).`
  const exchange = tokenExchange(definition, head, auth)
  if (typeof exchange === "string") return exchange
  if (scope !== undefined && typeof scope !== "string") return `${head}: scope must be text.`
  return { kind: "client_credentials", ...exchange, scope: scope ?? null }
}

/**
 * Le problème d'un `oauth2_refresh_token` déclaré, ou ce qu'il prépare : trois champs du compte, l'identifiant et le
 * secret de son propre client et son jeton de rafraîchissement, secret (règle 2 de la lib de connecteurs) et tenu par le
 * compte, jamais fourni par l'hôte (`holder: host`) : un jeton neuf rendu par le tiers se range dans le secret du compte ;
 * aucun `scope`.
 */
function refreshToken(definition: ConnectorView, auth: Record<string, unknown>): PreparedAuth | string {
  const head = `${definition.name}: auth oauth2_refresh_token`
  const { clientId, clientSecret, refreshToken: refresh } = auth
  if (!isField(definition, clientId) || !isField(definition, clientSecret) || !isField(definition, refresh)) {
    return `${head} must name three credential fields (clientId, clientSecret, refreshToken).`
  }
  if (!isSecretField(definition, refresh)) return `${head}: refreshToken must name a secret credential field.`
  if (definition.credential.some((field) => field.name === refresh && field.holder === "host")) {
    return `${head}: refreshToken must name a field of the account, not one provided by the application (holder: host).`
  }
  const exchange = tokenExchange(definition, head, auth)
  return typeof exchange === "string" ? exchange : { kind: "refresh_token", ...exchange, refreshToken: refresh }
}

const isSecretField = (definition: ConnectorView, name: string): boolean => definition.credential.some((field) => field.name === name && field.secret)

/**
 * Le problème de ce que partagent les échanges d'un compte au point de jeton, ou ce qu'il prépare (`TokenExchange`) ;
 * l'appelant a contrôlé que `clientId` et `clientSecret` nomment des champs du compte. Le secret du client est un champ
 * secret (`secret: true`), comme le jeton de rafraîchissement.
 */
function tokenExchange(definition: ConnectorView, head: string, auth: Record<string, unknown>): TokenExchange | string {
  const { tokenRequest, clientAuth } = auth
  const [clientId, clientSecret] = [String(auth.clientId), String(auth.clientSecret)]
  if (!isSecretField(definition, clientSecret)) return `${head}: clientSecret must name a secret credential field.`
  if (tokenRequest !== "json" && tokenRequest !== "form") return `${head} needs tokenRequest json or form.`
  if (clientAuth !== "body" && clientAuth !== "basic") return `${head} needs clientAuth body or basic.`
  const expires = auth.expiresInDefault
  if (expires !== undefined && !(typeof expires === "number" && Number.isInteger(expires) && expires > 0)) return `${head}: expiresInDefault must be a positive integer.`
  const token: AddressSpec | null =
    typeof auth.tokenUrl === "string" && auth.tokenUrls === undefined
      ? { template: auth.tokenUrl }
      : isJsonObject(auth.tokenUrls) && auth.tokenUrl === undefined
        ? { bySetting: auth.tokenUrls as { setting: string; values: Record<string, string> } }
        : null
  if (!token) return `${head} needs tokenUrl or tokenUrls, not both.`
  const problem = addressProblem(`${definition.name}: tokenUrl`, token, definition.settings ?? [])
  if (problem) return problem
  const prefix = tokenPrefix(head, auth)
  if (typeof prefix === "string") return prefix
  return { token, tokenRequest, clientAuth, clientId, clientSecret, expiresInDefault: expires ?? null, prefix: prefix.prefix }
}

/**
 * Le problème d'un connecteur sans clé (`none`) : il s'appelle sans compte, donc sans rien qu'un compte porterait,
 * ni champ du secret, ni réglage, ni identité de compte rattaché. `null` : aucun problème.
 */
function keylessProblem(definition: ConnectorView): string | null {
  const head = `${definition.name}: auth none`
  if (!Array.isArray(definition.credential) || definition.credential.length > 0) return `${head} takes no credential: it is called without an account.`
  if ((definition.settings ?? []).length > 0) return `${head} takes no settings: it is called without an account to hold them.`
  if (definition.accountIdentity !== undefined) return `${head} takes no accountIdentity: it is called without an account.`
  return null
}

/**
 * L'authentification déclarée prête pour l'appel, ou le problème qui la refuse : chaque valeur qui désigne un secret
 * nomme un champ de `credential` ; `basic` sans `username` signe d'un identifiant vide ; `oauth2_user` (consentement
 * d'une personne) n'en nomme aucun ; `oauth2_jwt_bearer` nomme le seul, secret ; `oauth2_refresh_token` en nomme trois,
 * le jeton de rafraîchissement secret ; `none` (open data) ne pose rien et n'a ni champ, ni réglage, ni identité de
 * compte : il s'appelle sans compte. Toute autre sorte est refusée, et toute clé que la sorte ne connaît pas.
 */
export function prepareAuth(definition: ConnectorView): PreparedAuth | string {
  const prepared = preparedKind(definition)
  if (typeof prepared === "string") return prepared
  return unknownAuthKey(`${definition.name}: auth ${String(definition.auth.kind)}`, { ...definition.auth }) ?? prepared
}

/** L'authentification déclarée, sorte par sorte, ou le problème qui la refuse (`prepareAuth`). */
function preparedKind(definition: ConnectorView): PreparedAuth | string {
  const auth: Record<string, unknown> = { ...definition.auth }
  const head = `${definition.name}: auth ${String(auth.kind)}`
  if (auth.kind === "bearer") return isField(definition, auth.token) ? { kind: "header", header: "authorization", prefix: "Bearer ", field: auth.token } : `${head} must name a credential field (token).`
  if (auth.kind === "basic") {
    const username = auth.username === undefined ? null : isField(definition, auth.username) ? auth.username : undefined
    if (!isField(definition, auth.password) || username === undefined) return `${head} must name credential fields: password, and username when it declares one.`
    return { kind: "basic", username, password: auth.password }
  }
  if (auth.kind === "api_key") {
    if (!isField(definition, auth.key)) return `${head} must name a credential field (key).`
    if (auth.in === "query") {
      if (auth.prefix !== undefined) return `${head}: a key in the query takes no prefix.`
      return typeof auth.name === "string" && QUERY_NAME.test(auth.name) ? { kind: "query", param: auth.name, field: auth.key } : `${head} needs the name of its query parameter.`
    }
    if (auth.in !== "header" || typeof auth.name !== "string" || !HEADER_NAME.test(auth.name)) return `${head} needs in: header or query, and a name.`
    if (auth.prefix !== undefined && typeof auth.prefix !== "string") return `${head}: prefix must be text.`
    return { kind: "header", header: auth.name.toLowerCase(), prefix: auth.prefix ?? "", field: auth.key }
  }
  if (auth.kind === "oauth2_client_credentials") return clientCredentials(definition, auth)
  if (auth.kind === "oauth2_refresh_token") return refreshToken(definition, auth)
  if (auth.kind === "oauth2_user") return prepareUserConsent(definition, auth)
  if (auth.kind === "oauth2_jwt_bearer") return prepareServiceAccount(definition, auth)
  if (auth.kind === SESSION_LOGIN) return prepareSession(definition, auth)
  if (auth.kind === "none") return keylessProblem(definition) ?? { kind: "none" }
  return `${head} is not supported; the package runs api_key, bearer, basic, oauth2_client_credentials, oauth2_refresh_token, oauth2_user, oauth2_jwt_bearer, session_login and none.`
}

/** Les champs du compte que l'authentification lit : chacun est exigé à l'appel. */
export function requiredFields(auth: PreparedAuth): string[] {
  if (auth.kind === "basic") return auth.username === null ? [auth.password] : [auth.username, auth.password]
  if (auth.kind === "client_credentials") return [auth.clientId, auth.clientSecret]
  if (auth.kind === "refresh_token") return [auth.clientId, auth.clientSecret, auth.refreshToken]
  if (auth.kind === "user_consent") return []
  if (auth.kind === "service_account") return [auth.key]
  if (auth.kind === "session") return [auth.login, auth.password]
  if (auth.kind === "host_delegated" || auth.kind === "none") return []
  return [auth.field]
}

/** L'en-tête qu'occupe l'authentification, qu'aucun autre en-tête ne remplace ; `null` : elle va en query. */
export function authHeader(auth: PreparedAuth): string | null {
  if (auth.kind === "query" || auth.kind === "none") return null
  return auth.kind === "header" ? auth.header : auth.kind === "session" ? "cookie" : "authorization"
}

type Exchange = { auth: Extract<PreparedAuth, { kind: "client_credentials" | "refresh_token" }>; label: string; timeoutMs: number; accountId: string; fetcherFor: (guarded: boolean) => Fetch }

/**
 * Les codes d'un échange `oauth2_refresh_token` qui disent que les valeurs du compte n'authentifient plus : ceux de la
 * RFC 6749, et `invalid_code`, qu'un fournisseur rend pour un jeton de rafraîchissement qui ne vaut plus.
 */
const REFRESH_REJECTED = ["invalid_grant", "invalid_client", "invalid_code"]

/**
 * Le dernier jeton d'échange ou de consentement que la signature a posé pour un compte ouvert le temps d'un appel :
 * celui qu'un 401 vient de refuser quand la requête se signe de neuf (`resign`).
 */
const signedWith = new WeakMap<AccountCredential, string>()

/**
 * Échange les valeurs du compte contre un jeton, puis le range. Un seul échange à la fois par compte : sous le verrou de
 * ses échanges (`TokenStore.exclusive`), le jeton et le secret relus ; un jeton qu'un échange concurrent vient de ranger
 * sert sans échanger (`usableToken`, après un 401 s'il n'est pas celui que le tiers a refusé), et un jeton de
 * rafraîchissement qu'il a fait tourner remplace celui qu'on avait lu : le même jeton de rafraîchissement n'est jamais
 * présenté deux fois. `client_credentials` : l'identifiant et le secret du client, un refus nomme les deux champs
 * (`upstream_error`). `refresh_token` : le jeton de rafraîchissement du compte (`grant_type=refresh_token`, aucun
 * `scope`) ; `invalid_grant`, `invalid_client` ou `invalid_code`, sous tout statut (un 2xx sans `access_token` compris),
 * marquent le compte (`credential_rejected`), tout autre refus, une redirection comprise, est une erreur du tiers
 * (`upstream_error`), comme le moteur de la lib de connecteurs. Un jeton de rafraîchissement neuf rendu avec le jeton
 * d'accès (RFC 6749 § 6), borné comme la saisie (`givenRefreshToken`), est rangé avec lui, chiffré dans le secret du
 * compte, par la même écriture que le consentement d'une personne (`TokenStore.write`), puis sert aux échanges suivants.
 * Rien n'est écrit si le secret du compte a changé pendant l'échange : le jeton obtenu sert à cet appel seul.
 */
async function exchangeToken(exchange: Exchange, credential: AccountCredential, settings: readonly ConnectorSetting[], fresh: boolean): Promise<string> {
  const refused = fresh ? (signedWith.get(credential) ?? null) : null
  return credential.tokens.exclusive(exchangeBoundMs(exchange.timeoutMs), async (locked) => {
    if (locked.fields) credential.fields = { ...credential.fields, ...locked.fields }
    return usableToken(locked.token, fresh, refused) ?? exchangeNow(exchange, credential, settings)
  })
}

/** L'échange au point de jeton lui-même, sous le verrou de son compte (`exchangeToken`). */
async function exchangeNow(exchange: Exchange, credential: AccountCredential, settings: readonly ConnectorSetting[]): Promise<string> {
  const { auth, label } = exchange
  const address = resolveAddress(auth.token, credential.settings, settings)
  const id = credential.fields[auth.clientId]
  const secret = credential.fields[auth.clientSecret]
  const client = clientPlacement(auth.clientAuth, id, secret)
  const grant: [string, string][] =
    auth.kind === "refresh_token"
      ? [["grant_type", "refresh_token"], ["refresh_token", credential.fields[auth.refreshToken]]]
      : [["grant_type", "client_credentials"]]
  const scope: [string, string][] = auth.kind === "client_credentials" && auth.scope ? [["scope", auth.scope]] : []
  const pairs: [string, string][] = [...grant, ...client.pairs, ...scope]
  const request: ApiRequest = {
    method: "POST",
    path: "",
    headers: client.headers,
    ...(auth.tokenRequest === "form" ? { form: pairs } : { body: Object.fromEntries(pairs) }),
    pacingKey: `token:${exchange.accountId}`,
  }
  const api = tokenEndpointApi(label, address.url, exchange.timeoutMs)
  const fetcher = exchange.fetcherFor(address.guarded)
  const answer = auth.kind === "refresh_token" ? await refreshAnswer(api, request, fetcher) : await clientAnswer(api, request, fetcher)
  const { token, answer: given } = givenAccessToken(answer, label)
  const now = Date.now()
  const held = auth.kind === "refresh_token" ? credential.fields[auth.refreshToken] : null
  const refreshed = auth.kind === "refresh_token" ? givenRefreshToken(given, label) : null
  const rotated = auth.kind === "refresh_token" && refreshed !== null && refreshed !== held ? { [auth.refreshToken]: refreshed } : undefined
  const written = await credential.tokens.write({ token, expiresAt: expiryOf(given, auth.expiresInDefault, now) }, rotated)
  if (!written) {
    console.error(`[platform] connector ${label}: account ${exchange.accountId} changed during the token exchange, its token not kept`)
    return token
  }
  if (rotated) credential.fields = { ...credential.fields, ...rotated }
  return token
}

/** La réponse d'un échange `client_credentials` : un 400, 401 ou 403 nomme l'identifiant et le secret du client. */
function clientAnswer(api: ConnectorApi, request: ApiRequest, fetcher: Fetch): Promise<unknown> {
  const refused = { code: "upstream_error" as const, message: `${api.label} refused the client credentials of this account: check its client id and secret.` }
  return requestJson({ ...api, errors: [{ status: [400, 401, 403], ...refused }] }, request, fetcher)
}

/** La réponse d'un échange `refresh_token`, ou son refus nommé (`exchangeToken`). */
async function refreshAnswer(api: ConnectorApi, request: ApiRequest, fetcher: Fetch): Promise<unknown> {
  const { label } = api
  const answer = await requestToken(api, request, fetcher)
  if (answer.ok) return answer.answer
  const said = sayableTokenError(answer.error)
  if (answer.error !== null && REFRESH_REJECTED.includes(answer.error)) {
    throw new PlatformError(
      "credential_rejected",
      `${label} refused the refresh token or the client of this account (${said}): check its client id, client secret and refresh token, or issue a new refresh token.`,
    )
  }
  throw new PlatformError("upstream_error", `${label} refused the token request of this account (status ${answer.status}${said === null ? "" : `, ${said}`}). Retry later.`)
}

/** Ce qu'il faut pour signer une requête : l'authentification, le compte, de quoi joindre le point de jeton ; `base` : l'adresse de l'appel, celle d'une session. */
export type Signer = { auth: PreparedAuth; definition: ConnectorView; credential: AccountCredential; accountId: string; fetcherFor: (guarded: boolean) => Fetch; base?: ResolvedAddress }

/** Un jeton d'échange obtenu depuis moins que ce délai ne se renouvelle pas après un 401. */
export const RENEWAL_PAUSE_MS = 60_000

/**
 * La signature de neuf d'une requête après un 401 (`renewsOnUnauthorized`) ; `null` : le 401 se rend tel quel. Un jeton
 * plus récent que celui que le tiers vient de refuser, rangé entre-temps par un autre appel, sert sans échanger. Sinon, le
 * jeton d'un échange (`client_credentials`, `refresh_token`) ou une session obtenu depuis moins d'une minute (`RENEWAL_PAUSE_MS`, compté
 * par l'horloge de la base) ne se renouvelle pas : un jeton neuf n'y changerait rien, et un échange de plus ne ferait que
 * solliciter le point de jeton.
 */
export async function resign(signer: Signer): Promise<Signature | null> {
  const { auth, credential } = signer
  if (auth.kind === "client_credentials" || auth.kind === "refresh_token" || auth.kind === "session") {
    const kept = await credential.tokens.read()
    const newer = usableToken(kept, true, signedWith.get(credential) ?? null)
    if (newer === null && kept?.ageMs !== undefined && kept.ageMs < RENEWAL_PAUSE_MS) return null
  }
  return sign(signer, true)
}

/**
 * La signature d'une requête. `fresh` : après un 401 (`resign`), un jeton autre que celui que le tiers vient de refuser,
 * rangé entre-temps, ou un jeton neuf, même si celui du compte n'est pas échu. Un jeton gardé sert tant qu'il n'est pas à
 * moins d'une minute de son échéance.
 */
export async function sign(signer: Signer, fresh = false): Promise<Signature> {
  const { auth, credential } = signer
  const field = (name: string) => credential.fields[name]
  if (auth.kind === "header") return { headers: { [auth.header]: `${auth.prefix}${field(auth.field)}` }, query: [] }
  if (auth.kind === "query") return { headers: {}, query: [[auth.param, field(auth.field)]] }
  if (auth.kind === "basic") return { headers: { authorization: basicOf(auth.username === null ? "" : field(auth.username), field(auth.password)) }, query: [] }
  if (auth.kind === "service_account") return { headers: { authorization: `${auth.prefix}${await serviceAccountToken({ ...signer, auth }, fresh)}` }, query: [] }
  if (auth.kind === "host_delegated") return { headers: { authorization: `Bearer ${await auth.token()}` }, query: [] }
  if (auth.kind === "none") return { headers: {}, query: [] }
  const refused = fresh ? (signedWith.get(credential) ?? null) : null
  let token: string
  if (auth.kind === "user_consent") token = await consentAccessToken({ ...signer, auth }, fresh, refused)
  else if (auth.kind === "session") token = await sessionToken({ ...signer, auth }, fresh, refused)
  else {
    const kept = await credential.tokens.read()
    const exchange = { auth, label: signer.definition.label, timeoutMs: signer.definition.timeoutMs, accountId: signer.accountId, fetcherFor: signer.fetcherFor }
    token = usableToken(kept, fresh, refused) ?? (await exchangeToken(exchange, credential, signer.definition.settings ?? [], fresh))
  }
  signedWith.set(credential, token)
  if (auth.kind === "session") return { headers: { cookie: cookieOf(token) }, query: [] }
  return { headers: { authorization: `${auth.prefix}${token}` }, query: [] }
}

/**
 * Vrai si un 401 se rejoue une fois sur un jeton neuf : un échange (`client_credentials`, `refresh_token`), un compte de service, une session, ou un consentement qui se
 * renouvelle (`refresh` autre que `none`), dont le jeton vient d'un compte.
 */
export const renewsOnUnauthorized = (auth: PreparedAuth): boolean =>
  auth.kind === "client_credentials" || auth.kind === "refresh_token" || auth.kind === "service_account" || auth.kind === "session" || (auth.kind === "user_consent" && auth.refresh !== "none")
