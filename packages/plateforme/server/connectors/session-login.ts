// La connexion par session d'un connecteur décrit (`session_login`, `connecteurs-et-comptes.md` § Connexion par session) :
// l'identifiant et le mot de passe du compte s'échangent, au chemin `loginPath` de l'adresse du connecteur, contre un cookie de
// session. Le cookie se range et se renouvelle comme le jeton d'un échange (`TokenStore` : chiffré, un seul échange à la fois par
// compte) ; ce module n'ajoute que ce qui est propre à un mot de passe : un refus (401, et lui seul) marque le compte sous le
// verrou, et plus rien ne part tant que la personne n'a pas ressaisi. Sans lui, un service sans clé ne se brancherait pas. Ni
// l'identifiant (souvent une adresse mail), ni le mot de passe, ni le cookie, ni la réponse de connexion ne vont à une adresse,
// une erreur ou un log. La lecture d'une session fermée : `session-transport.ts`.
import type { AccountMark } from "../../schemas"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { Tx } from "../sql"
import type { AccountMarker, LockedAccount, PreparedAuth, Signer, StoredToken } from "./auth"
import type { ConnectorBodyCondition, ConnectorView } from "./definition"
import { bodyMatches } from "./error-table"
import { HOST_SESSION, openedByHost, type ConnectorRunner } from "./host-runner"
import { requestSignIn } from "./http"
import { usableToken } from "./oauth-user"
import { DOTTED_PATH } from "./probe-declaration"
import { countSignIn, endPause, forgetRefusal, pauseSignIns, rememberedRefusal, rememberRefusal } from "./sign-in-pauses"
import { bodyProblem } from "./signal-declaration"
import { exchangeBoundMs, exchangeTimeoutMs, tokenEndpointApi } from "./token-endpoint"
import { valueAt } from "./value-at"

/** La sorte d'authentification, telle que la description la nomme. */
export const SESSION_LOGIN = "session_login"

/** Une session se garde de 5 minutes à une heure, quoi que dise le service : une durée courte ou fausse ne fait jamais une connexion par appel. */
export const SESSION_LIFE_MIN_S = 300
export const SESSION_LIFE_MAX_S = 3600
/** Ce que compte au plus un cookie de session, nom compris. */
export const SESSION_COOKIE_MAX = 4096
/** La réponse de connexion la plus grosse qui se lit. */
export const SIGN_IN_ANSWER_MAX_BYTES = 64 * 1024
/** L'authentification `session_login` prête pour l'appel ; `closed` et `closedPage` : les signes déclarés d'une session fermée, dans une réponse JSON et dans une page HTML. */
export type SessionAuth = {
  kind: "session"
  loginPath: string
  login: string
  password: string
  cookie: { path: string; matches: (value: string) => boolean }
  expiresIn: { path: string | null; fallback: number }
  closed: ((answer: unknown) => boolean) | null
  closedPage: string | null
  runner?: undefined
}
/** L'authentification `host_session` prête pour l'appel : les deux mêmes champs, la connexion et les lectures par le code de l'hôte (`host-runner.ts`). */
export type HostSessionAuth = { kind: "session"; login: string; password: string; runner: ConnectorRunner }

/** Un chemin fixe sous l'adresse du connecteur : des segments simples, jamais `.` ni `..`. */
const LOGIN_PATH = /^(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._-]+)+$/
/** Le texte qui dit la page d'une session fermée : ASCII visible, sans espace, pour se chercher octet par octet quel que soit l'encodage. */
const CLOSED_PAGE = /^[!-~]{3,80}$/
/**
 * La forme d'un motif de cookie : `^NOM=[classe]` suivi de `+` ou `{n,m}`, puis `$`. Rien d'autre (ni groupe, ni `.`, ni `\`) :
 * ce sous-ensemble se lit pareil en JavaScript et en Python, et ne s'emballe sur aucune valeur.
 */
const COOKIE_PATTERN = /^\^[A-Za-z0-9_-]{1,64}=\[[A-Za-z0-9,._~%+/=-]+\](?:\+|\{\d{1,4}(?:,\d{1,4})?\})\$$/
/** Ce qu'un cookie peut porter, quel que soit le motif : ASCII visible, sans espace, guillemet, point-virgule ni barre inverse. */
const COOKIE_SAFE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+=[!#-:<-[\]-~]+$/

/**
 * Le contrôle d'un cookie rendu, ou `null` si le motif n'est pas de la forme admise : correspondance entière (jamais un retour
 * à la ligne final), `SESSION_COOKIE_MAX` caractères au plus.
 */
export function cookieMatcher(pattern: unknown): ((value: string) => boolean) | null {
  if (typeof pattern !== "string" || !COOKIE_PATTERN.test(pattern)) return null
  let whole: RegExp
  try {
    // Sans drapeau `m`, `$` est ici la fin du texte ; en Python, il admettrait un retour à la ligne final (`fullmatch`).
    whole = new RegExp(pattern)
  } catch {
    // Un intervalle à l'envers (`[z-a]`, `{3,2}`) : pas un motif.
    return null
  }
  return (value) => value.length <= SESSION_COOKIE_MAX && COOKIE_SAFE.test(value) && whole.test(value)
}

/** Vrai si `text` est un texte admis pour `closedPage`. */
export const isClosedPage = (text: unknown): text is string => typeof text === "string" && CLOSED_PAGE.test(text)

/** Vrai pour l'authentification d'une session dont `closedPage` dit la page fermée : une autre page HTML peut y être un document. */
export const namesClosedPage = (auth: unknown): boolean => isJsonObject(auth) && auth.kind === SESSION_LOGIN && isClosedPage(auth.closedPage)

/**
 * La durée d'une session, en secondes : un entier positif, ou son texte suivi ou non de `s` (`3600s`) ; toute autre valeur,
 * celle par défaut ; toujours de `SESSION_LIFE_MIN_S` à `SESSION_LIFE_MAX_S`.
 */
export function sessionLife(given: unknown, fallback: number): number {
  const read = typeof given === "string" && /^[0-9]{1,9}s?$/.test(given) ? Number.parseInt(given, 10) : given
  const seconds = typeof read === "number" && Number.isInteger(read) && read > 0 ? read : fallback
  return Math.min(Math.max(seconds, SESSION_LIFE_MIN_S), SESSION_LIFE_MAX_S)
}

const onlyKeys = (value: Record<string, unknown>, known: readonly string[]): boolean => Object.keys(value).every((key) => value[key] === undefined || known.includes(key))
const isPath = (value: unknown): value is string => typeof value === "string" && DOTTED_PATH.test(value)

/** Le champ du compte que nomme `value`, tenu par le compte (jamais par l'hôte) ; sinon `null`. */
const ownField = (definition: ConnectorView, value: unknown) => definition.credential.find((field) => field.name === value && field.holder !== "host") ?? null

/** Vrai si l'hôte de l'adresse dépend d'un réglage du compte : cité avant le premier `/`, ou choisi parmi plusieurs hôtes. */
function hostFromSetting({ baseUrl, baseUrls }: ConnectorView): boolean {
  const hosts = [...(baseUrl === undefined ? [] : [baseUrl]), ...Object.values(baseUrls?.values ?? {})].map((address) => String(address).replace(/^https:\/\//, "").split("/")[0])
  return hosts.some((host) => host.includes("{")) || new Set(hosts).size > 1
}

/** Ce qu'un connecteur à session ne peut pas déclarer à côté de son authentification ; `null` : rien. */
function besideProblem(head: string, definition: ConnectorView): string | null {
  if (definition.accountIdentity !== undefined) return `${head} takes no accountIdentity.`
  if (hostFromSetting(definition)) return `${head} needs a fixed host: a setting may only follow it.`
  const functions = Array.isArray(definition.functions) ? definition.functions : []
  const marks = [...(definition.errors ?? []), ...functions.flatMap((fn) => fn.refusals ?? [])].some((row) => row.marksAccount !== undefined)
  if (marks || definition.probe?.balance !== undefined) return `${head}: only a refused sign-in marks the account (no marksAccount, no probe balance).`
  const download = functions.find((fn) => fn.output?.file?.auth === "account")
  return download ? `${head}: ${download.name} would send the session cookie to an address read in an answer (output.file auth account).` : null
}

/**
 * Le problème d'un `session_login` déclaré, ou ce qu'il prépare : `loginPath` fixe sous l'adresse du connecteur, `login` et
 * `password` deux champs du compte (le mot de passe secret), `session` où lire le cookie et son motif, `expiresIn` où lire sa
 * durée, `in: cookie`, et deux facultatifs : `closed`, la condition sur une réponse JSON 2xx qui dit la session fermée, et
 * `closedPage`, le texte qui le dit dans une page HTML.
 */
export function prepareSession(definition: ConnectorView, auth: Record<string, unknown>): SessionAuth | string {
  const head = `${definition.name}: auth ${SESSION_LOGIN}`
  const { loginPath, session, expiresIn, closed, closedPage } = auth
  if (typeof loginPath !== "string" || !LOGIN_PATH.test(loginPath)) return `${head} needs loginPath, a fixed path under the address of the connector (/api/login).`
  const [login, password] = [ownField(definition, auth.login), ownField(definition, auth.password)]
  if (!login || !password || login === password) return `${head} must name two credential fields of the account (login, password).`
  if (!password.secret) return `${head}: password must name a secret credential field.`
  if (auth.in !== "cookie") return `${head} needs in: cookie.`
  const matches = isJsonObject(session) ? cookieMatcher(session.pattern) : null
  if (!isJsonObject(session) || !onlyKeys(session, ["path", "pattern"]) || !isPath(session.path) || !matches) {
    return `${head} needs session {path, pattern}, the pattern written ^NAME=[class]+$ or ^NAME=[class]{n,m}$.`
  }
  const life = expiresIn === undefined ? {} : expiresIn
  const fallback = isJsonObject(life) ? (life.default ?? SESSION_LIFE_MAX_S) : null
  if (!isJsonObject(life) || !onlyKeys(life, ["path", "default"]) || (life.path !== undefined && !isPath(life.path)) || !Number.isInteger(fallback) || sessionLife(fallback, 0) !== fallback) {
    return `${head}: expiresIn is {path, default}, default from ${SESSION_LIFE_MIN_S} to ${SESSION_LIFE_MAX_S} seconds.`
  }
  const sign = closed === undefined ? null : bodyProblem(closed)
  if (sign) return `${head}: closed: ${sign}.`
  if (closedPage !== undefined && !isClosedPage(closedPage)) return `${head}: closedPage is a fixed text of 3 to 80 visible ASCII characters.`
  const beside = besideProblem(head, definition)
  if (beside) return beside
  return {
    kind: "session",
    loginPath,
    login: login.name,
    password: password.name,
    cookie: { path: session.path, matches },
    expiresIn: { path: life.path ?? null, fallback: Number(fallback) },
    // `bodyProblem` vient d'en contrôler la forme, que TypeScript ne relie pas au type.
    closed: closed === undefined ? null : bodyMatches(closed as ConnectorBodyCondition),
    closedPage: closedPage ?? null,
  }
}

/**
 * Le problème d'un `host_session` déclaré, ou ce qu'il prépare : `login` et `password`, deux champs du compte (le mot de passe
 * secret), et le code de l'hôte. Ce que le paquet ne lui passerait pas (réglage, en-tête, débit) est refusé, jamais ignoré.
 */
export function prepareHostSession(definition: ConnectorView, auth: Record<string, unknown>, runner: ConnectorRunner | null): HostSessionAuth | string {
  const head = `${definition.name}: auth ${HOST_SESSION}`
  const [login, password] = [ownField(definition, auth.login), ownField(definition, auth.password)]
  if (!login || !password || login === password) return `${head} must name two credential fields of the account (login, password).`
  if (!password.secret) return `${head}: password must name a secret credential field.`
  const unserved = (["settings", "headers", "rateLimit"] as const).find((key) => definition[key] !== undefined)
  if (unserved) return `${head} takes no ${unserved}: the code of the host would not receive it.`
  const beside = besideProblem(head, definition)
  if (beside) return beside
  return runner ? { kind: "session", login: login.name, password: password.name, runner } : `${head} needs the code of the host that signs in and reads (runners).`
}

/**
 * Le problème d'une session dans un connecteur propre à une organisation (`own`) : cette sorte est réservée aux connecteurs
 * partagés. Jugé à l'enregistrement comme au
 * chargement de la version servie.
 */
export function ownSessionProblem(name: string, kinds: readonly PreparedAuth["kind"][], own: boolean): string | null {
  return own && kinds.includes("session") ? `${name}: auth ${SESSION_LOGIN} is only for shared connectors, never for a connector of an organisation.` : null
}

const rejected = (label: string, when: string) => new PlatformError("credential_rejected", `${label} refused the login and password of this account${when}. No sign-in is tried again until the password is entered again.`)
const changedMeanwhile = (label: string) =>
  new PlatformError("conflict", `The ${label} account was changed during this call: its session was not used. Call again.`, { reason: "account_changed" })

/**
 * Refuse un compte à session marqué (mot de passe refusé), avant tout envoi : à la différence des autres sortes, la marque
 * arrête l'appel, pour qu'un mot de passe faux ne bloque pas le compte chez le service.
 */
export async function requireUnmarkedSession(auth: PreparedAuth, mark: AccountMarker, label: string): Promise<void> {
  if (auth.kind === "session" && mark.current?.reason === "credential_rejected") throw await mark.refusal(rejected(label, " earlier: nothing was sent"))
}

/**
 * Après une saisie, dans sa transaction : le dernier test du compte s'efface ; pour une session, la marque se lève si un mot de
 * passe est saisi (`entered`). Un réglage ou un identifiant seul la garde : le mot de passe refusé repartirait sans cela.
 */
export async function forgetAfterEntry(sql: Tx, accountId: string, auth: PreparedAuth, entered: Readonly<Record<string, unknown>>): Promise<void> {
  await sql`select platform.forget_account_probe(${accountId})`
  if (auth.kind === "session" && entered[auth.password]) await sql`select platform.mark_account(${accountId}, null)`
}

/** Le cookie d'un jeton rangé : `<adresse qui l'a donné> <cookie>`, ni l'une ni l'autre n'ayant d'espace. */
export const cookieOf = (token: string): string => token.slice(token.indexOf(" ") + 1)

/** L'issue d'un passage sous le verrou, rendue et non levée : une levée annulerait la marque qui vient d'y être écrite. */
type SignInOutcome = { token: string } | { refused: AccountMark; now: boolean } | "changed"

/**
 * Le cookie de session du compte pour un appel, tel que rangé (`cookieOf`) : celui qu'il garde s'il sert encore, à moins
 * d'avoir été donné par une autre adresse ; sinon une connexion, sous le verrou des échanges du compte (`TokenStore.exclusive`).
 * Sous le verrou, rien ne part si le compte a été ressaisi ou retiré depuis son ouverture (`conflict`), ou s'il est marqué ; un
 * cookie qu'un autre appel vient de ranger sert. `fresh` et `refused` : comme un jeton après un 401 (`usableToken`).
 */
export async function sessionToken(signer: Signer & { auth: SessionAuth | HostSessionAuth }, fresh: boolean, refused: string | null): Promise<string> {
  const { accountId, credential, definition, base } = signer
  const { label } = definition
  if (!base) {
    console.error(`[platform] connector ${definition.name}: session without the address of the call`)
    throw new PlatformError("internal", "Internal error.")
  }
  const usable = (kept: LockedAccount["token"]): string | null => {
    const token = usableToken(kept, fresh, refused)
    return token?.startsWith(`${base.url} `) ? token : null
  }
  const kept = usable(await credential.tokens.read())
  if (kept !== null) return kept
  const outcome = await credential.tokens.exclusive(exchangeBoundMs(definition.timeoutMs), async (locked): Promise<SignInOutcome> => {
    if (locked.changed) return "changed"
    if (locked.mark?.reason === "credential_rejected") return { refused: locked.mark, now: false }
    // Un refus retenu en mémoire, dont la marque n'a pas pu être écrite : elle s'écrit maintenant, rien n'est envoyé.
    if (rememberedRefusal({ accountId, version: locked.version })) {
      const mark = await locked.reject()
      return mark === null ? "changed" : { refused: mark, now: false }
    }
    const stored = usable(locked.token)
    return stored !== null ? { token: stored } : signIn(signer, base, locked)
  })
  if (outcome === "changed") throw changedMeanwhile(label)
  if ("token" in outcome) return outcome.token
  // La transaction est validée : la marque est en base.
  forgetRefusal(accountId)
  credential.mark?.noted(outcome.refused, outcome.now)
  throw rejected(label, outcome.now ? "" : " earlier: nothing was sent")
}

/**
 * La connexion, sous le verrou : un seul `POST` JSON des deux champs, chacun sous son nom, sans redirection suivie ni nouvel
 * essai. 401 : le compte est marqué ici même (`locked.reject`), sauf s'il a été ressaisi pendant l'échange. Tout autre échec
 * (403, 429, 5xx, délai, page inattendue, cookie hors motif) est une erreur du service qui ne met pas le mot de passe en cause,
 * et met les connexions du compte en pause (`pauseSignIns`).
 */
async function signIn(signer: Signer & { auth: SessionAuth | HostSessionAuth }, base: NonNullable<Signer["base"]>, locked: LockedAccount): Promise<SignInOutcome> {
  const { accountId, credential, definition } = signer
  const subject = { accountId, version: locked.version }
  countSignIn(subject, definition.label)
  const { auth } = signer
  const answer = await (auth.runner ? openedByRunner({ ...signer, auth }, base) : sessionOpened({ ...signer, auth }, base)).catch((error: unknown) => {
    pauseSignIns(subject)
    throw error
  })
  if (answer === "refused") {
    rememberRefusal(subject)
    const mark = await locked.reject()
    return mark === null ? "changed" : { refused: mark, now: true }
  }
  endPause(accountId)
  return (await credential.tokens.write(answer)) ? { token: answer.token } : "changed"
}

/** La connexion par le code de l'hôte : il ne reçoit que les deux champs ; la session se range et se borne comme un cookie. */
async function openedByRunner({ auth, credential, definition }: Signer & { auth: HostSessionAuth }, base: NonNullable<Signer["base"]>): Promise<StoredToken | "refused"> {
  const fields = { [auth.login]: credential.fields[auth.login], [auth.password]: credential.fields[auth.password] }
  // Sous le verrou du compte : le délai d'un échange, pas celui des lectures, que le verrou n'attendrait pas.
  const opened = await openedByHost(auth.runner, definition.label, fields, exchangeTimeoutMs(definition.timeoutMs))
  if (opened === "refused") return opened
  return { token: `${base.url} ${opened.session}`, expiresAt: new Date(Date.now() + sessionLife(opened.expiresIn, SESSION_LIFE_MIN_S) * 1000) }
}

/** La demande de connexion et sa réponse : la session à ranger, ou `refused` pour un 401 ; tout autre échec lève. */
async function sessionOpened({ auth, credential, definition, accountId, fetcherFor }: Signer & { auth: SessionAuth }, base: NonNullable<Signer["base"]>): Promise<StoredToken | "refused"> {
  const { label } = definition
  const body = { [auth.login]: credential.fields[auth.login], [auth.password]: credential.fields[auth.password] }
  const request = { method: "POST" as const, path: auth.loginPath, headers: {}, body, pacingKey: `token:${accountId}` }
  const { status, value } = await requestSignIn(tokenEndpointApi(label, base.url, definition.timeoutMs), request, fetcherFor(base.guarded), SIGN_IN_ANSWER_MAX_BYTES)
  if (status === 401) return "refused"
  if (status === 429) throw new PlatformError("rate_limited", `${label} limits its sign-ins for now: the password is not in question. Retry later.`)
  const cookie = valueAt(value, auth.cookie.path)
  if (typeof cookie !== "string" || !auth.cookie.matches(cookie)) {
    console.error(`[platform] connector ${label}: sign-in status ${status} without a usable session cookie`)
    throw new PlatformError("upstream_error", `${label} did not open a session (status ${status}): the password is not in question. Retry later.`)
  }
  const life = sessionLife(auth.expiresIn.path === null ? undefined : valueAt(value, auth.expiresIn.path), auth.expiresIn.fallback)
  return { token: `${base.url} ${cookie}`, expiresAt: new Date(Date.now() + life * 1000) }
}
