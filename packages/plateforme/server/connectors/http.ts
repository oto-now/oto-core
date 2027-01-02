// Client HTTP des connecteurs réels (`connecteurs-et-comptes.md`, H85 ; moteur des connecteurs décrits) : une requête
// vers l'API d'un tiers, au rythme que le tiers admet par compte, un délai, un nouvel essai borné après un 429, et la
// table d'erreurs du connecteur traduite en `PlatformError`. Sans lui, le moteur recopierait l'appel, le délai et la
// traduction des statuts. Le secret arrive dans les en-têtes que le moteur pose et ne sort jamais d'ici : ni dans un
// message, ni dans un log, ni comme cause d'une erreur ; aucun en-tête ni aucune adresse n'est journalisé. Un fichier
// rendu par un tiers (`file-output.ts`) s'y lit en octets, corps de la réponse (`requestFile`) ou adresse téléchargée
// (`requestDownload`), sous le même délai, lecture du corps comprise, et sous sa borne.
import { readBounded } from "../bounded-read"
import { sendableBytes } from "../bytes"
import { PlatformError, type PlatformErrorCode } from "../errors"
import { isJsonObject } from "../json"
import { rfcTokenError } from "./token-error-codes"
import { doubtfulStatus, inDoubt, neverSent, withDoubt } from "./write-doubt"

/** Une réponse plus grosse ne se lit pas : le résultat d'un outil tient de toute façon en 45 000 caractères. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024

/** Après un 429 : deux nouveaux essais au plus, chacun après le `Retry-After` du tiers s'il ne dépasse pas 10 s. */
const MAX_RETRIES = 2
const MAX_RETRY_WAIT_MS = 10_000
/** Sans `Retry-After` lisible, l'attente avant un nouvel essai. */
const DEFAULT_RETRY_WAIT_MS = 1_000

/**
 * Ce que dure au plus une requête d'`answered` (et de `requestJson`) sous le délai `timeoutMs` : ses envois (le premier,
 * celui d'après un 401, les deux d'après un 429), chacun sous le délai, lecture du corps comprise, et les attentes d'un
 * 429. Le rythme du compte (`pace`) n'y est pas : il dépend des autres appels. Lu par le grand livre (`ledger.ts`).
 */
export function longestAnswerMs(timeoutMs: number): number {
  return (2 + MAX_RETRIES) * timeoutMs + MAX_RETRIES * MAX_RETRY_WAIT_MS
}

/**
 * Une ligne de la table d'erreurs d'un connecteur : le statut du tiers, le code et le message servis, et le refus nommé
 * par la description (`details.refusal`) ; `body`, la condition sur le corps JSON de la réponse sans laquelle la ligne
 * ne s'applique pas (seule une ligne à condition s'applique à un 2xx) ; `refuses` : la ligne dit que le tiers a refusé
 * l'appel, quel que soit son statut (un refus de la fonction, une ligne qui marque le compte, une requête invalide) ;
 * `retryable` : son message invite à rejouer, ce qu'une écriture en doute ne dit pas.
 */
export type ApiError = { status: number | readonly number[]; code: PlatformErrorCode; message: string; refusal?: string; refuses?: true; retryable?: true; body?: (answer: unknown) => boolean }

/** L'API d'un tiers, telle que sa description la donne. */
export type ConnectorApi = {
  /** Le nom du tiers dans les messages : « Notion ». */
  label: string
  /** Adresse de base, sans barre finale : `https://api.notion.com/v1`. */
  baseUrl: string
  /**
   * Le délai de chaque requête : celui de la fonction appelée si elle en déclare un, sinon celui du connecteur, seul lu
   * par un point de jeton.
   */
  timeoutMs: number
  /**
   * Le délai de la demande entière, envois et attentes d'un 429 compris, en plus de celui de chaque envoi : un échange au
   * point de jeton, qui tient le verrou de son compte (`token-endpoint.ts`, `tokenEndpointApi`).
   */
  budget?: AbortSignal
  errors: readonly ApiError[]
  /** La fonction appelée écrit : une réponse perdue ou illisible laisse son issue inconnue (`write-doubt.ts`). */
  writes?: true
  /** Débit maximal du tiers, par compte : `requests` requêtes par fenêtre de `intervalMs`. */
  rateLimit?: { requests: number; intervalMs: number }
  /**
   * Un tiers qui écrit ses refus pour l'assistant en `application/problem+json` (RFC 9457), l'API d'un hôte
   * (`host-api/problem-json.ts`) : une réponse hors 2xx de ce type devient le refus que rend cette traduction, son corps
   * lu (borné) et jamais journalisé ; les autres réponses suivent la table d'erreurs.
   */
  problems?: (status: number, problem: unknown) => PlatformError
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

/** Un corps déjà encodé (un corps `multipart/form-data` qui porte un fichier), envoyé tel quel avec son type. */
export type RawBody = { readonly bytes: Uint8Array; readonly contentType: string }

export type ApiRequest = {
  method: HttpMethod
  /** Chemin sous `baseUrl`, barre initiale comprise, paramètres déjà encodés : `/pages/1f2e`. */
  path: string
  /** Paires de la query, dans l'ordre ; une clé peut revenir (listes en `repeat`). */
  query?: readonly (readonly [string, string])[]
  /** En-têtes complets, authentification comprise. */
  headers: Readonly<Record<string, string>>
  /** Corps JSON, quelle que soit la méthode ; absent, rien n'est envoyé. */
  body?: unknown
  /** Corps en formulaire (point de jeton d'un échange), à la place d'un corps JSON. */
  form?: readonly (readonly [string, string])[]
  /** Corps déjà encodé, à la place d'un corps JSON ou en formulaire ; jamais journalisé. */
  raw?: RawBody
  /** La clé du rythme : le compte dont le secret signe la requête. */
  pacingKey: string
}

/** Ce qu'il faut à `fetch` ici : tests et hôte passent la leur. */
export type Fetch = (input: string, init: RequestInit) => Promise<Response>

/** Attend `ms`, ou moins si `budget` échoit avant : la requête qui suit échoue alors à son tour, sur ce délai. */
const wait = (ms: number, budget?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (budget?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      budget?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    budget?.addEventListener("abort", done)
  })

/**
 * Instants des requêtes récentes, par compte : le rythme que le tiers admet par secret, tenu dans ce processus. Un
 * hôte à plusieurs instances le dépasse au pire de leur nombre ; le 429 et son nouvel essai couvrent ce reste.
 */
const sentAt = new Map<string, number[]>()

/** Attend une place dans la fenêtre du compte, puis la prend. */
async function pace(key: string, limit: ConnectorApi["rateLimit"]): Promise<void> {
  if (!limit) return
  for (;;) {
    const now = Date.now()
    const recent = (sentAt.get(key) ?? []).filter((at) => at > now - limit.intervalMs)
    if (recent.length < limit.requests) {
      sentAt.set(key, [...recent, now])
      return
    }
    sentAt.set(key, recent)
    await wait(recent[0] + limit.intervalMs - now)
  }
}

const covers = (error: ApiError, status: number) => (typeof error.status === "number" ? error.status === status : error.status.includes(status))

/** La première ligne de la table qui s'applique au statut et, si elle a une condition, au corps lu (`null` : non lu). */
function rowOf(api: ConnectorApi, status: number, answer: unknown): ApiError | undefined {
  return api.errors.find((error) => covers(error, status) && (error.body === undefined || error.body(answer)))
}

const refusalOf = (row: ApiError) => new PlatformError(row.code, row.message, row.refusal ? { refusal: row.refusal } : undefined)

/** L'échec d'une écriture dont le statut, ou la ligne sous un 2xx, laisse l'issue inconnue : le statut et le refus nommé. */
const failedInDoubt = (api: ConnectorApi, status: number, row: ApiError | undefined) =>
  inDoubt(`${api.label} failed (HTTP ${status}${row?.refusal ? `, ${row.refusal}` : ""})`, row?.refusal ? { refusal: row.refusal } : undefined)

function errorOf(api: ConnectorApi, status: number, answer: unknown): PlatformError {
  const known = rowOf(api, status, answer)
  if (api.writes && doubtfulStatus(status) && !known?.refuses) return failedInDoubt(api, status, known)
  if (known) return refusalOf(known)
  if (status === 429) return new PlatformError("rate_limited", `${api.label} request rate exceeded: retry later.`)
  return new PlatformError("upstream_error", `${api.label} answered with an unexpected status (${status}). Retry later.`)
}

/**
 * Le refus d'une ligne qui s'applique sous un 2xx. D'une écriture, seule une ligne qui dit l'appel refusé (`refuses`)
 * prouve que rien n'a été fait ; toute autre laisse le doute, son message gardé sauf s'il invite à rejouer.
 */
function refusedByBody(api: ConnectorApi, status: number, row: ApiError): PlatformError {
  if (!api.writes || row.refuses) return refusalOf(row)
  return row.retryable ? failedInDoubt(api, status, row) : withDoubt(refusalOf(row))
}

/** Une réponse perdue ou illisible (`what`) : à rejouer (`next`), sauf d'une écriture, dont l'issue est inconnue. */
export function lostAnswer(api: Pick<ConnectorApi, "label" | "writes">, what: string, details?: Record<string, unknown>, next = "Retry later."): PlatformError {
  return api.writes ? inDoubt(`${api.label} ${what}`, details) : new PlatformError("upstream_error", `${api.label} ${what}. ${next}`, details)
}

/**
 * Une panne de `fetch` (réseau, délai) : une erreur neuve, sans cause, qui n'emporte ni la requête ni le jeton ; sa
 * raison (`details.reason`, `timeout` ou `unreachable`) départage les deux pour la sonde (`ProbeFailureCode`). Une
 * écriture dont la requête a pu partir reste en doute.
 */
function unreachable(api: ConnectorApi, error: unknown): PlatformError {
  const name = error instanceof Error ? error.name : "unknown"
  console.error(`[platform] connector ${api.label}: request failed (${name})`)
  if (name === "TimeoutError") {
    return lostAnswer(api, `did not answer within ${Math.round(api.timeoutMs / 1000)} s`, { reason: "timeout" })
  }
  if (api.writes && !neverSent(error)) return inDoubt(`${api.label} did not answer (connection lost)`, { reason: "unreachable" })
  return new PlatformError("upstream_error", `${api.label} could not be reached. Retry later.`, { reason: "unreachable" })
}

/** L'attente que demande `Retry-After` (secondes ou date HTTP), `null` au-delà de la borne. */
function retryWait(answer: Response): number | null {
  const header = answer.headers.get("retry-after")
  if (header === null) return DEFAULT_RETRY_WAIT_MS
  const seconds = Number(header)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
  if (Number.isNaN(ms)) return DEFAULT_RETRY_WAIT_MS
  return ms <= MAX_RETRY_WAIT_MS ? Math.max(ms, 0) : null
}

/**
 * Le délai de chaque réponse reçue : il court jusqu'à la fin de la lecture de son corps, et une lecture coupée par lui se
 * dit comme le délai, quel que soit le transport (le transport gardé ne lève pas `TimeoutError` sur un corps coupé).
 */
const deadlines = new WeakMap<Response, AbortSignal>()

/** L'erreur d'une lecture de corps : la raison du délai s'il est échu, sinon l'erreur telle quelle. */
function readFailure(answer: Response, error: unknown): unknown {
  const deadline = deadlines.get(answer)
  return deadline?.aborted ? deadline.reason : error
}

/** Le transport d'une requête, et le refus d'un transfert coupé hors délai (un téléchargement), au lieu de la panne. */
type Transport = { fetcher: Fetch; interrupted?: () => PlatformError }

/**
 * Une requête sous le délai du tiers, sans redirection ; une panne de `fetch` se dit sans la requête, ou par
 * `interrupted` si le transport en donne un et que le délai n'est pas échu (une redirection refusée, une coupure).
 */
async function deliver(api: ConnectorApi, url: string, init: Pick<RequestInit, "method" | "headers" | "body">, transport: Transport): Promise<Response> {
  const signal = api.budget ? AbortSignal.any([AbortSignal.timeout(api.timeoutMs), api.budget]) : AbortSignal.timeout(api.timeoutMs)
  try {
    const answer = await transport.fetcher(url, { ...init, redirect: "error", signal })
    deadlines.set(answer, signal)
    return answer
  } catch (error) {
    // Un refus du transport (adresse saisie gardée, `address-guard.ts`) se dit tel quel.
    if (error instanceof PlatformError) throw error
    if (transport.interrupted && !signal.aborted) throw transport.interrupted()
    throw unreachable(api, error)
  }
}

async function send(api: ConnectorApi, request: ApiRequest, fetcher: Fetch): Promise<Response> {
  const query = request.query?.length ? `?${new URLSearchParams(request.query.map(([key, value]) => [key, value])).toString()}` : ""
  const headers: Record<string, string> = { accept: "application/json", ...request.headers }
  if (request.body !== undefined) headers["content-type"] = "application/json"
  if (request.form !== undefined) headers["content-type"] = "application/x-www-form-urlencoded"
  if (request.raw !== undefined) headers["content-type"] = request.raw.contentType
  const body = request.form !== undefined ? new URLSearchParams(request.form.map(([key, value]) => [key, value])).toString() : request.body
  const sent = request.raw !== undefined ? sendableBytes(request.raw.bytes) : body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  await pace(request.pacingKey, api.rateLimit)
  return deliver(api, `${api.baseUrl}${request.path}${query}`, { method: request.method, headers, body: sent }, { fetcher })
}

/**
 * Le corps d'une réponse hors 2xx, lu seulement si une ligne à condition couvre son statut ; sinon, ou illisible,
 * `null` : un corps d'erreur illisible ne dit rien de plus que son statut. Jamais journalisé.
 */
async function errorBody(api: ConnectorApi, answer: Response): Promise<unknown> {
  if (!api.errors.some((error) => error.body !== undefined && covers(error, answer.status))) {
    await answer.body?.cancel()
    return null
  }
  try {
    return await readAnswer(api, answer)
  } catch {
    return null
  }
}

/** La requête signée de neuf après un 401 ; `null` : aucune signature neuve, le 401 se rend tel quel. */
export type Resign = () => Promise<ApiRequest | null>

/**
 * La réponse 2xx du tiers à la requête : un 401 rejoué une fois sur une requête signée de neuf (`resign`), s'il en rend
 * une, un 429 deux fois au plus ; hors 2xx, le refus de la table d'erreurs (`errorOf`).
 */
async function answered(api: ConnectorApi, request: ApiRequest, fetcher: Fetch, resign?: Resign): Promise<Response> {
  let current = request
  let answer = await send(api, current, fetcher)
  const again = answer.status === 401 && resign ? await resign() : null
  if (again !== null) {
    await answer.body?.cancel()
    current = again
    answer = await send(api, current, fetcher)
  }
  for (let retry = 0; answer.status === 429 && retry < MAX_RETRIES; retry++) {
    const ms = retryWait(answer)
    if (ms === null) break
    await answer.body?.cancel()
    await wait(ms, api.budget)
    answer = await send(api, current, fetcher)
  }
  if (!answer.ok) {
    if (api.problems && isProblem(answer)) throw await problemOf(api, answer, api.problems)
    const body = await errorBody(api, answer)
    console.error(`[platform] connector ${api.label}: status ${answer.status}`)
    throw errorOf(api, answer.status, body)
  }
  return answer
}

/** Une réponse `application/problem+json` (RFC 9457), paramètres du type ignorés. */
const isProblem = (answer: Response) => (answer.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() === "application/problem+json"

/**
 * Le refus d'un `problem+json` : son corps lu sous la borne d'une réponse (illisible : `null`), traduit par le tiers qui
 * les écrit ; au log, le statut seul, jamais le corps.
 */
async function problemOf(api: ConnectorApi, answer: Response, translate: (status: number, problem: unknown) => PlatformError): Promise<PlatformError> {
  let problem: unknown = null
  try {
    problem = await readAnswer(api, answer)
  } catch {
    // Un corps illisible ne dit rien de plus que son statut.
  }
  console.error(`[platform] connector ${api.label}: status ${answer.status} (problem)`)
  const refused = translate(answer.status, problem)
  return api.writes && doubtfulStatus(answer.status) ? withDoubt(refused) : refused
}

/** La borne d'une réponse JSON, et le refus au-delà ; les 4 Mo d'une réponse ordinaire à défaut. */
export type AnswerBound = { maxBytes: number; tooLarge: () => PlatformError }

/**
 * Ce qui s'ajoute à une requête : sa signature de neuf après un 401 (`resign`), une autre borne que 4 Mo (`bound`), et
 * un autre refus d'une réponse qui n'est pas du JSON (`unreadable`).
 */
export type RequestOptions = { resign?: Resign; bound?: AnswerBound; unreadable?: () => PlatformError }

/**
 * Envoie la requête au tiers et rend le JSON de sa réponse, `null` pour une réponse vide. Un 429 se rejoue deux fois au
 * plus, après le `Retry-After` du tiers s'il tient en 10 s. Refus : statut hors 2xx, la première ligne de la table
 * d'erreurs du connecteur qui s'applique (une ligne à condition, si son corps la satisfait), sinon `rate_limited` (429)
 * ou `upstream_error` ; un 2xx dont le corps satisfait une ligne à condition de son statut (un refus sous un 200) ;
 * panne, délai dépassé, réponse trop grosse ou illisible : `upstream_error`, qui dit d'une écriture (`api.writes`)
 * qu'elle a pu aboutir. `resign` : après un 401, la requête signée
 * de neuf (un jeton renouvelé), envoyée une fois de plus ; aucune (`null`), le 401 se rend. `bound` : une autre borne que 4 Mo (un fichier en base64).
 * `unreadable` : le refus d'une réponse illisible (un fichier JSON, `file_unreadable`).
 */
export async function requestJson(api: ConnectorApi, request: ApiRequest, fetcher: Fetch = fetch, options: RequestOptions = {}): Promise<unknown> {
  return (await requestAnswer(api, request, fetcher, options)).value
}

/**
 * `requestJson`, et le statut 2xx de la réponse : le premier temps d'une fonction sensible de l'API d'un hôte se lit à son
 * `202` (`host-api/functions.ts`).
 */
export async function requestAnswer(api: ConnectorApi, request: ApiRequest, fetcher: Fetch = fetch, options: RequestOptions = {}): Promise<{ status: number; value: unknown }> {
  const answer = await answered(api, request, fetcher, options.resign)
  const value = await readAnswer(api, answer, options)
  const refused = rowOf(api, answer.status, value)
  if (refused) {
    console.error(`[platform] connector ${api.label}: status ${answer.status} refused by its body`)
    throw refusedByBody(api, answer.status, refused)
  }
  return { status: answer.status, value }
}

/**
 * Le JSON d'une réponse, borné à 4 Mo (ou à `bound`), `null` pour une réponse vide ; trop grosse (le refus de `bound`) ou
 * illisible (le refus d'`unreadable`) : `upstream_error` à défaut.
 */
async function readAnswer(api: ConnectorApi, answer: Response, { bound, unreadable }: RequestOptions = {}): Promise<unknown> {
  let bytes: Uint8Array | null
  try {
    bytes = answer.body ? await readBounded(answer.body, bound?.maxBytes ?? MAX_ANSWER_BYTES, () => null) : new Uint8Array()
  } catch (error) {
    // Le délai court jusqu'à la fin de la lecture du corps.
    throw unreachable(api, readFailure(answer, error))
  }
  if (bytes === null) throw bound ? bound.tooLarge() : lostAnswer(api, "sent an answer too large to read", undefined, "Narrow the request.")
  if (bytes.length === 0) return null
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    console.error(`[platform] connector ${api.label}: answer is not JSON`)
    throw unreadable ? unreadable() : lostAnswer(api, "sent an unreadable answer")
  }
}

/**
 * Un fichier lu dans une réponse : le statut 2xx de celle-ci, ses octets (`null` au-delà de la borne, annoncée par `content-length` ou comptée à la
 * lecture), le type annoncé (`content-type`, tel quel) et les en-têtes, où se lit son nom.
 */
export type FileAnswer = { status: number; bytes: Uint8Array | null; type: string | null; headers: Headers }

/**
 * La lecture d'un fichier : sa borne ; `before`, le contrôle de la tête de la réponse (son type annoncé, son nom) avant
 * toute lecture du corps ; `interrupted`, le refus d'un transfert coupé hors délai, au lieu de la panne.
 */
export type FileReading = { maxBytes: number; before: (head: Omit<FileAnswer, "bytes">) => void; interrupted?: () => PlatformError }

/**
 * Les octets d'une réponse 2xx, `maxBytes` au plus, après `before` : un `content-length` au-delà refuse sans rien lire,
 * sinon la lecture s'arrête au premier octet de trop. Sous le délai de la requête, lecture comprise ; une panne :
 * `upstream_error`, ou `interrupted`.
 */
async function readFileAnswer(api: ConnectorApi, answer: Response, reading: FileReading): Promise<FileAnswer> {
  const found = { status: answer.status, type: answer.headers.get("content-type"), headers: answer.headers }
  const announced = Number(answer.headers.get("content-length") ?? Number.NaN)
  const cancel = async () => answer.body?.cancel().catch(() => undefined)
  try {
    reading.before(found)
  } catch (refused) {
    await cancel()
    throw refused
  }
  if (Number.isFinite(announced) && announced > reading.maxBytes) {
    await cancel()
    return { ...found, bytes: null }
  }
  try {
    return { ...found, bytes: answer.body ? await readBounded(answer.body, reading.maxBytes, () => null) : new Uint8Array() }
  } catch (error) {
    if (reading.interrupted && !deadlines.get(answer)?.aborted) throw reading.interrupted()
    throw unreachable(api, readFailure(answer, error))
  }
}

/**
 * Un fichier pour corps de la réponse du tiers (`output.file`, `from: body`) : la requête de `requestJson` (rythme, 429,
 * 401 renouvelé, table d'erreurs), et sur un 2xx ses octets bornés à `maxBytes`, son type annoncé et ses en-têtes.
 */
export async function requestFile(api: ConnectorApi, request: ApiRequest, fetcher: Fetch, reading: FileReading & { resign?: Resign }): Promise<FileAnswer> {
  return readFileAnswer(api, await answered(api, request, fetcher, reading.resign), reading)
}

/**
 * Le téléchargement d'une adresse rendue par le tiers (`output.file`, `from: url`), par `fetcher` (le transport gardé),
 * en `GET`, sous le délai du tiers, sans redirection ni rythme : hors 2xx, son statut seul, le corps jamais lu ; sinon le
 * fichier borné à `maxBytes`. Ni l'adresse ni les en-têtes ne sont journalisés.
 */
export async function requestDownload(api: ConnectorApi, target: { url: string; headers: Readonly<Record<string, string>> }, fetcher: Fetch, reading: FileReading): Promise<{ status: number; file: FileAnswer | null }> {
  const answer = await deliver(api, target.url, { method: "GET", headers: target.headers }, { fetcher, interrupted: reading.interrupted })
  if (!answer.ok) {
    await answer.body?.cancel().catch(() => undefined)
    return { status: answer.status, file: null }
  }
  return { status: answer.status, file: await readFileAnswer(api, answer, reading) }
}

/**
 * La réponse d'une connexion par session (`session-login.ts`), en un seul envoi : ni nouvel essai après un 429, ni
 * redirection suivie. Son statut, et sous un 2xx son JSON ; trop gros (`maxBytes`) ou illisible, `upstream_error`. Rien du corps
 * n'est gardé ni journalisé.
 */
export async function requestSignIn(api: ConnectorApi, request: ApiRequest, fetcher: Fetch, maxBytes: number): Promise<{ status: number; value: unknown }> {
  const answer = await send(api, request, fetcher)
  if (answer.ok) {
    const unusable = () => lostAnswer(api, "answered the sign-in with a page that opens no session: the password is not in question")
    return { status: answer.status, value: await readAnswer(api, answer, { bound: { maxBytes, tooLarge: unusable }, unreadable: unusable }) }
  }
  // Un corps coupé ne change rien au statut déjà lu.
  answer.body?.cancel().catch(() => undefined)
  return { status: answer.status, value: null }
}

/** Ce qui se lit au plus de la réponse d'une révocation. */
const REVOCATION_ANSWER_MAX = 16_384

/**
 * Une révocation au point de révocation d'un tiers (RFC 7009, `revocation.ts`) : un seul envoi, dont se lit le statut ;
 * et sous un 2xx, si le corps porte un code `error` (un tiers qui refuse en 200) : rien n'est alors révoqué (`refused`). Rien du
 * corps n'est rendu ni journalisé ; illisible, il ne dit rien de plus que son statut.
 */
export async function requestRevocation(api: ConnectorApi, request: ApiRequest, fetcher: Fetch): Promise<{ status: number; refused: boolean }> {
  const answer = await send(api, request, fetcher)
  if (!answer.ok) {
    await answer.body?.cancel().catch(() => undefined)
    return { status: answer.status, refused: true }
  }
  const body = await readAnswer(api, answer, { bound: { maxBytes: REVOCATION_ANSWER_MAX, tooLarge: () => lostAnswer(api, "answered the revocation at length") } }).catch(() => null)
  return { status: answer.status, refused: isJsonObject(body) && typeof body.error === "string" && body.error !== "" }
}

/**
 * La réponse d'un point de jeton : son JSON, ou son statut, le code d'erreur OAuth qu'elle porte (`invalid_grant`) et sa
 * description (`error_description`), lue pour distinguer deux refus d'un même code (`host-api/exchange.ts`).
 */
export type TokenAnswer = { ok: true; answer: unknown } | { ok: false; status: number; error: string | null; description: string | null }

/** Un code d'erreur OAuth (RFC 6749 § 5.2) n'a que ces caractères ; autre chose ne se lit pas. */
const OAUTH_ERROR = /^[\x20-\x21\x23-\x5B\x5D-\x7E]{1,64}$/
/** Une description d'erreur OAuth (RFC 6749 § 5.2), les mêmes caractères, bornée ; autre chose ne se lit pas. */
const OAUTH_DESCRIPTION = /^[\x20-\x21\x23-\x5B\x5D-\x7E]{1,300}$/

/** Le refus que porte une réponse 2xx sans `access_token` mais avec un code `error` lisible ; sinon `null`. */
function refusalInSuccess(status: number, body: unknown): TokenAnswer | null {
  if (!isJsonObject(body) || (typeof body.access_token === "string" && body.access_token)) return null
  const code = body.error
  if (typeof code !== "string" || !OAUTH_ERROR.test(code)) return null
  return { ok: false, status, error: rfcTokenError(code), description: null }
}

/**
 * Une requête au point de jeton d'un consentement (`consent.ts`) : comme `requestJson` (délai, rythme, 429), mais une
 * réponse hors 2xx rend son statut, le code `error` de son corps et sa description (RFC 6749 § 5.2), pour distinguer un
 * consentement révoqué (`invalid_grant`) d'une application refusée ou d'une panne. Une réponse 2xx sans `access_token`
 * qui porte un code `error` (un tiers qui refuse en 200) est un refus aussi, son code ramené à celui de la RFC
 * (`rfcTokenError`). Rien d'autre du corps n'est lu, et rien du corps n'est journalisé.
 */
export async function requestToken(api: ConnectorApi, request: ApiRequest, fetcher: Fetch): Promise<TokenAnswer> {
  let answer = await send(api, request, fetcher)
  for (let retry = 0; answer.status === 429 && retry < MAX_RETRIES; retry++) {
    const ms = retryWait(answer)
    if (ms === null) break
    await answer.body?.cancel()
    await wait(ms, api.budget)
    answer = await send(api, request, fetcher)
  }
  if (answer.ok) {
    const body = await readAnswer(api, answer)
    const refused = refusalInSuccess(answer.status, body)
    if (refused === null) return { ok: true, answer: body }
    console.error(`[platform] connector ${api.label}: token endpoint refused with status ${answer.status}`)
    return refused
  }
  console.error(`[platform] connector ${api.label}: token endpoint status ${answer.status}`)
  let error: string | null = null
  let description: string | null = null
  try {
    const body: unknown = await readAnswer(api, answer)
    const code = typeof body === "object" && body !== null && "error" in body ? body.error : undefined
    error = typeof code === "string" && OAUTH_ERROR.test(code) ? code : null
    const said = typeof body === "object" && body !== null && "error_description" in body ? body.error_description : undefined
    description = typeof said === "string" && OAUTH_DESCRIPTION.test(said) ? said : null
  } catch {
    // Un corps d'erreur illisible ne dit rien de plus que son statut.
  }
  return { ok: false, status: answer.status, error, description }
}
