// Le moteur des connecteurs décrits (`connecteurs-et-comptes.md` § Moteur des connecteurs décrits) : il exécute une
// fonction déclarée par l'hôte à partir de sa seule définition. Contrôles des arguments (`checks`) avant tout envoi ;
// requête composée (en-têtes du connecteur, résolus sur les réglages du compte, puis constantes et arguments de la fonction, authentification en dernier ;
// chemin aux `{param}` contrôlés et encodés (`path-argument.ts`) ; query, listes selon `queryArrays` ; corps JSON quelle que soit la méthode, en table
// emboîtée ou non ; `encode: json`) ; pagination suivie quand l'agent passe `all_pages` ; contrôles de la réponse
// (`expect`) ; sortie taillée (`output`, chemins de `strip` et de `keep` compris, `output.ts`) et texte du résultat composé ici ;
// table d'erreurs de la fonction (`error-table.ts`) ; adresse résolue sur les réglages du compte et sur son identité
// chez le tiers (`linkedId`, compte rattaché) ; corps multipart d'une fonction qui envoie un fichier en transit de l'appelant
// (`multipart.ts`), consommé après un appel réussi ; fichier rendu par la fonction (`output.file`, `file-output.ts`), rangé
// en transit de l'appelant. Sans lui, chaque connecteur s'écrirait à la main. Le secret ne va que dans
// l'authentification de la requête (`auth.ts`) : jamais dans un argument, un texte, une erreur ni un log.
import type { AccountMarkReason } from "../../schemas"
import type { FunctionOutput, FunctionSummary } from "../catalog/define"
import { servedName } from "../catalog/registry"
import { PlatformError, type PlatformErrorCode } from "../errors"
import { asText, isJsonObject } from "../json"
import { guardedFetch } from "./address-guard"
import { renewsOnUnauthorized, resign as resignature, sign, type AccountCredential, type AccountMarker, type PreparedAuth, type Signature, type Signer } from "./auth"
import { bodyArgument, bodyTable } from "./body-argument"
import { listedBody } from "./body-list"
import { bodyEntries, tableBody } from "./body-table"
import type { ConnectorView, ConnectorFunctionDefinition, ConnectorPagination } from "./definition"
import { sameId } from "./expectations"
import { runFileOutput } from "./file-output"
import { lostAnswer, requestJson, type ApiRequest, type ConnectorApi, type Fetch, type Resign } from "./http"
import { declaredLevels, refuseUnserved } from "./levels"
import { metered, type RequestMeter } from "./request-meter"
import { inlineFilesFor, type InlineSent } from "./inline-files"
import type { ForwardReads } from "./forward-read"
import { messageFor, withMessage, type SentMessage } from "./message-call"
import { pathArgument } from "./path-argument"
import { consumeSent, uploadOf, type TransitFiles, type Upload } from "./multipart"
import { shaped } from "./output"
import { serviceAccountLevel } from "./service-account"
import { watchSession } from "./session-transport"
import { connectorHeaders, querySettingPairs, resolveAddress, type AddressSpec } from "./settings"
import { valueAt } from "./value-at"
import { withDoubt } from "./write-doubt"

export { valueAt }

/** Une fonction décrite prête à courir, préparée une fois à la déclaration (`declaration.ts`). */
export type PreparedFunction = {
  connector: ConnectorView
  fn: ConnectorFunctionDefinition
  /** Le tiers, avec la table d'erreurs de la fonction : ses refus à statut HTTP, puis ceux du connecteur ; l'adresse se résout à l'appel. */
  api: Omit<ConnectorApi, "baseUrl">
  /** L'adresse déclarée, résolue sur les réglages du compte à chaque appel. */
  address: AddressSpec
  /** L'authentification déclarée : les champs du compte qu'elle lit, et où elle les pose. */
  auth: PreparedAuth
  /** L'argument qui porte le curseur de la page suivante (`pagination.requestParam`), s'il y a pagination. */
  cursorArgument: string | null
  /**
   * Toute requête de l'appel part par le transport gardé (`guardedFetch`) : la fonction, ses pages, le jeton d'un échange,
   * un fichier rendu ; jamais par le transport d'un appelant (`DescribedCall.fetcher`). Un connecteur privé, dont les
   * adresses sont une saisie.
   */
  guarded?: true
}

/**
 * Ce qu'il faut pour un appel : le compte résolu (champs, réglages, jeton), son identifiant (clé du rythme), et `fetch`.
 * `settlesMark` : l'appelant lève ou pose la marque du compte lui-même après un succès (la sonde à solde, qui juge le
 * solde lu) ; un refus qui marque la pose toujours ici. `files` : les fichiers en transit de l'appelant, pour une
 * fonction qui en envoie (`request.files`) ou qui en rend un (`output.file`, `keep`). `answered` : reçoit les réponses JSON
 * d'un appel réussi, telles que le tiers les a envoyées (un travail en tâche de fond y lit sa quantité réglée). `meter` :
 * le compteur du grand livre, page par page (`RequestMeter`). `forward` : les deux lectures d'une fonction qui transfère un
 * message (`request.message.forward`).
 */
export type DescribedCall = {
  credential: AccountCredential | undefined
  accountId: string
  fetcher?: Fetch
  settlesMark?: true
  files?: TransitFiles
  answered?: (answers: readonly unknown[]) => void
  meter?: RequestMeter
  forward?: ForwardReads
}

/** Ni absente, ni nulle, ni chaîne, liste ou objet vides (`expect` et sonde). */
export function nonEmpty(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false
  if (Array.isArray(value)) return value.length > 0
  return !isJsonObject(value) || Object.keys(value).length > 0
}

/** Le refus nommé d'une fonction (`checks`, `expect`) : son message et son code ; la déclaration a vérifié qu'il existe. */
function namedRefusal(fn: ConnectorFunctionDefinition, code: string, as: PlatformErrorCode, suffix = ""): PlatformError {
  const refusal = fn.refusals.find((candidate) => candidate.code === code)
  return new PlatformError(as, `${refusal?.message ?? code}${suffix} (${code})`, { refusal: code })
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

/** Un montant décimal exact : `"700.10"` → 70010 unités à l'échelle 2 ; absent : zéro ; illisible : `null`. */
function decimal(value: unknown): { units: bigint; scale: number } | null {
  if (value === undefined || value === null) return { units: BigInt(0), scale: 0 }
  const text = typeof value === "number" ? String(value) : value
  if (typeof text !== "string") return null
  const match = DECIMAL.exec(text.trim())
  if (!match) return null
  const fraction = match[3] ?? ""
  return { units: BigInt(`${match[1]}${match[2]}${fraction}`), scale: fraction.length }
}

/** La somme exacte d'un champ sur les éléments, à l'échelle commune ; `null` dès qu'une valeur est illisible. */
function exactSum(items: readonly unknown[], field: string): { units: bigint; scale: number } | null {
  const values = items.map((item) => decimal(isJsonObject(item) ? item[field] : undefined))
  if (values.some((value) => value === null)) return null
  const read = values.filter((value) => value !== null)
  const scale = Math.max(0, ...read.map((value) => value.scale))
  const units = read.reduce((total, value) => total + value.units * BigInt(10) ** BigInt(scale - value.scale), BigInt(0))
  return { units, scale }
}

/** Les contrôles des arguments (`checks`), joués avant tout envoi : le premier qui échoue rend son refus nommé. */
function runChecks(fn: ConnectorFunctionDefinition, args: Record<string, unknown>): void {
  for (const check of fn.checks ?? []) {
    const items = valueAt(args, check.items)
    const list = Array.isArray(items) ? items : []
    const [left, right] = check.fields.map((field) => exactSum(list, field))
    const scale = Math.max(left?.scale ?? 0, right?.scale ?? 0)
    const balanced =
      left !== null &&
      right !== null &&
      left.units * BigInt(10) ** BigInt(scale - left.scale) === right.units * BigInt(10) ** BigInt(scale - right.scale)
    if (!balanced) throw namedRefusal(fn, check.refusal, "invalid_arguments", " Nothing was sent.")
  }
}

/**
 * Une requête de l'appel, telle que le moteur la passe à la lecture de sa réponse : le tiers, la requête signée, son
 * transport, sa signature de neuf après un 401 ; `signature`, celle de la dernière requête signée ; `download`, le
 * transport gardé d'une adresse rendue par le tiers ; `expect`, les contrôles de la réponse JSON.
 */
export type Exchange = {
  api: ConnectorApi
  request: ApiRequest
  fetcher: Fetch
  resign?: Resign
  signature: () => Signature
  download: Fetch
  expect: (answer: unknown) => void
}

/** La lecture de la réponse d'une page : le JSON contrôlé (`readJson`), ou le fichier d'une sortie `output.file`. */
export type AnswerReader = (exchange: Exchange) => Promise<unknown>

/** La lecture d'une réponse JSON : `requestJson`, puis les contrôles de la réponse. */
const readJson: AnswerReader = async (exchange) => {
  const answer = await requestJson(exchange.api, exchange.request, exchange.fetcher, { resign: exchange.resign })
  exchange.expect(answer)
  return answer
}

/**
 * Les contrôles de la réponse (`expect`) : le premier qui échoue rend son refus nommé au lieu de la réponse. Le tiers a
 * répondu 2xx : d'une fonction qui écrit (`writes`), l'action a pu aboutir, et le refus le dit au lieu de `not_found`.
 */
function runExpectations(fn: ConnectorFunctionDefinition, args: Record<string, unknown>, answer: unknown, writes: boolean): void {
  for (const expectation of fn.expect ?? []) {
    const holds = expectation.kind === "same_id" ? sameId(expectation, args[expectation.argument], (path) => valueAt(answer, path)) : nonEmpty(valueAt(answer, expectation.path))
    if (!holds) throw writes ? withDoubt(namedRefusal(fn, expectation.refusal, "upstream_error")) : namedRefusal(fn, expectation.refusal, "not_found")
  }
}

/** Un argument tel qu'il part : sérialisé en JSON si `encode` le dit. */
function placedValue(fn: ConnectorFunctionDefinition, args: Record<string, unknown>, argument: string): unknown {
  return fn.request.encode?.[argument] === "json" ? JSON.stringify(args[argument]) : args[argument]
}

/**
 * Les valeurs du corps d'une fonction qui envoie des fichiers : constantes du corps, puis arguments donnés, `encode`
 * appliqué, chacun à sa clé. La table y est plate (`body_nested_multipart`) : chaque chemin n'a qu'une clé.
 */
function fileBodyValues(fn: ConnectorFunctionDefinition, args: Record<string, unknown>): [string, unknown][] {
  const given = bodyEntries(bodyTable(fn.request)).filter(([, argument]) => args[argument] !== undefined)
  return [...Object.entries(fn.request.constants?.body ?? {}), ...given.map(([path, argument]): [string, unknown] => [path.join("."), placedValue(fn, args, argument)])]
}

/**
 * Le corps multipart d'une fonction qui envoie des fichiers (`request.files`), lus avant tout envoi ; `null` pour une
 * autre. Sans les fichiers de l'appelant, câblage fautif.
 */
async function uploadFor(fn: ConnectorFunctionDefinition, call: DescribedCall, args: Record<string, unknown>): Promise<Upload | null> {
  if (fn.request.files === undefined) return null
  if (!call.files) {
    console.error(`[platform] connector ${fn.connector}: ${fn.name} called without the transit files of the caller`)
    throw new PlatformError("internal", "Internal error.")
  }
  return uploadOf(fn, args, call.files, fileBodyValues(fn, args))
}

/**
 * La requête d'une page, composée des seuls arguments donnés ; l'authentification en dernier, rien ne la remplace ;
 * `sending` : le compte (clé du rythme), les en-têtes et les paires de query pris de ses réglages, pour une fonction qui compose un message, ce message, posé au corps à `at`
 * (`message-call.ts`), et, pour une fonction qui envoie des fichiers, le corps multipart déjà encodé,
 * à la place du corps JSON.
 */
function buildRequest(
  prepared: PreparedFunction,
  args: Record<string, unknown>,
  signature: Signature,
  sending: { accountId: string; headers: Record<string, string>; querySettings: [string, string][]; upload: Upload | null; message: SentMessage | null; inline: InlineSent | null },
): ApiRequest {
  const { accountId, upload, message, inline } = sending
  const { connector, fn } = prepared
  const spec = fn.request
  const placed = (argument: string): unknown => placedValue(fn, args, argument)
  const path = spec.path.replace(/\{([^{}]+)\}/g, (_whole, name: string) => pathArgument(fn, name, args[name], prepared.guarded === true))
  const headers: Record<string, string> = {}
  const setHeader = (name: string, value: string) => {
    headers[name.toLowerCase()] = value
  }
  for (const [name, value] of Object.entries(sending.headers)) setHeader(name, value)
  for (const [name, value] of Object.entries(spec.constants?.headers ?? {})) setHeader(name, value)
  for (const [name, argument] of Object.entries(spec.headers)) if (args[argument] !== undefined) setHeader(name, asText(placed(argument)))
  for (const [name, value] of Object.entries(signature.headers)) setHeader(name, value)
  const query: [string, string][] = [...Object.entries(spec.constants?.query ?? {}).map(([name, value]): [string, string] => [name, String(value)]), ...sending.querySettings]
  for (const [name, argument] of Object.entries(spec.query)) {
    if (args[argument] === undefined) continue
    const value = placed(argument)
    if (!Array.isArray(value)) query.push([name, asText(value)])
    else if (connector.queryArrays === "comma") query.push([name, value.map(asText).join(",")])
    else if (connector.queryArrays === "brackets") query.push(...value.map((item): [string, string] => [`${name}[]`, asText(item)]))
    else if (connector.queryArrays === "repeat") query.push(...value.map((item): [string, string] => [name, asText(item)]))
    else {
      // La déclaration refuse une liste en query sans `queryArrays` : une liste ici vient d'un schéma qui ne la dit pas.
      console.error(`[platform] connector ${connector.name}: list argument ${argument} of ${fn.name} without queryArrays`)
      throw new PlatformError("internal", "Internal error.")
    }
  }
  query.push(...signature.query)
  if (upload) return { method: spec.method, path, query, headers, raw: upload.body, pacingKey: accountId }
  const body = builtBody(fn, inline ? { ...args, ...inline.values } : args)
  return { method: spec.method, path, query, headers, body: message && spec.message ? withMessage(body, spec.message.at, message.raw) : listedBody(fn, body), pacingKey: accountId }
}

/**
 * Le corps JSON construit : l'argument entier (`body-argument.ts`), l'objet validé tel quel, que la déclaration exige
 * requis et objet strict ; sinon la table (`body-table.ts`), la constante puis chaque argument donné à son chemin,
 * emboîté ou non ; `undefined` sans corps. Un fichier encodé dans le corps (`inline-files.ts`) y a déjà pris la place de son argument.
 */
function builtBody(fn: ConnectorFunctionDefinition, args: Record<string, unknown>): unknown {
  const spec = fn.request
  const whole = bodyArgument(spec)
  if (whole !== null) {
    if (!isJsonObject(args[whole]) && spec.inlineFiles === undefined) throw new PlatformError("invalid_arguments", `${servedName(fn)}: argument ${whole} is required.`)
    return args[whole]
  }
  const withBody = Object.keys(bodyTable(spec)).length > 0 || spec.constants?.body !== undefined
  return withBody ? tableBody(spec, args, (argument) => placedValue(fn, args, argument)) : undefined
}

/** Le curseur de la page suivante, `null` à la dernière page (`more` faux, ou `next` absent ou vide). */
function nextCursor(answer: unknown, pagination: ConnectorPagination | undefined): string | null {
  if (!pagination) return null
  if (pagination.more !== undefined && valueAt(answer, pagination.more) === false) return null
  const next = valueAt(answer, pagination.next)
  if (typeof next === "number") return String(next)
  return typeof next === "string" && next !== "" ? next : null
}

/**
 * Les pages qu'un appel lit au plus : une ; avec `all_pages`, `max_pages` de l'appel borné par `maxPages` (celui-ci quand
 * l'appel n'en donne pas). Partagé par l'exécution et le pire cas d'un coût (`cost.ts`).
 */
export function pageCount(fn: ConnectorFunctionDefinition, args: Record<string, unknown>): number {
  const pagination = fn.pagination
  const wanted = typeof args.max_pages === "number" ? args.max_pages : (pagination?.maxPages ?? 1)
  return pagination && args.all_pages === true ? Math.max(1, Math.min(wanted, pagination.maxPages)) : 1
}

/**
 * Exécute la fonction et rend ses réponses, une par page, et le curseur de la suite. Sans `all_pages`, une page ; avec,
 * jusqu'à `max_pages` (borné par `maxPages`). Refus : une fonction que le niveau d'un compte de service n'accorde pas
 * (`access_level_denied`, `levels.ts`), puis un contrôle des arguments, rien d'envoyé ; une erreur du tiers
 * traduite par la table ; un contrôle de la réponse ; une adresse saisie qui mène à un hôte interne. Sans secret :
 * `internal` (le compte réel en a un, `runCall` l'a vérifié). Une adresse issue d'une saisie part par le transport gardé
 * (`address-guard.ts`) ; un échange (`oauth2_client_credentials`, `oauth2_refresh_token`, `oauth2_jwt_bearer`) rejoue une fois un 401 sur un jeton neuf, sauf un jeton d'échange obtenu depuis moins d'une minute (`resign`). État du
 * compte : un refus de la table qui marque le compte pose sa marque, un appel réussi la lève (`credential.mark`), sauf
 * quand l'appelant la décide (`settlesMark`). Fichiers (`request.files`, et les pièces jointes d'un message construit,
 * `request.message.attachments`, et ceux encodés dans un corps JSON, `request.inlineFiles`) : lus avant tout envoi, consommés après un
 * appel réussi seulement, jamais après un refus ni un envoi ambigu (délai, panne, 5xx). `read` : la lecture de chaque
 * réponse, JSON à défaut (le fichier d'une sortie `output.file`, `file-output.ts`, lu dans le même appel).
 */
export async function executeDescribed(
  prepared: PreparedFunction,
  call: DescribedCall,
  args: Record<string, unknown>,
  read: AnswerReader = readJson,
): Promise<{ answers: unknown[]; next: string | null; forwarded?: string[] }> {
  const { connector, fn } = prepared
  const { credential } = call
  if (!credential) {
    console.error(`[platform] connector ${connector.name}: ${fn.name} called without the secret of a live account`)
    throw new PlatformError("internal", "Internal error.")
  }
  if (prepared.auth.kind === "service_account") {
    refuseUnserved(connector.label, fn, declaredLevels(prepared.auth), serviceAccountLevel(connector, prepared.auth, credential.accessLevel))
  }
  runChecks(fn, args)
  const upload = await uploadFor(fn, call, args)
  const message = await messageFor(fn, call.files, args, call.forward)
  const inline = await inlineFilesFor(fn, call.files, args)
  // `fetch` lu à l'appel, jamais au chargement : l'hôte (et un test) peut le remplacer, sauf pour une fonction gardée.
  const fetcherFor = (guarded: boolean): Fetch => (prepared.guarded ? guardedFetch() : (call.fetcher ?? (guarded ? guardedFetch() : (input, init) => fetch(input, init))))
  const identity = connector.accountIdentity && credential.linkedId !== undefined ? { name: connector.accountIdentity.name, value: credential.linkedId } : undefined
  const address = resolveAddress(prepared.address, credential.settings, connector.settings ?? [], identity)
  const fromSettings = { headers: connectorHeaders(connector, credential.settings), querySettings: querySettingPairs(connector, fn, credential.settings) }
  const api: ConnectorApi = { ...prepared.api, baseUrl: address.url }
  const signer: Signer = { auth: prepared.auth, definition: connector, credential, accountId: call.accountId, fetcherFor, base: address }
  const pagination = fn.pagination
  const pages = pageCount(fn, args)
  const answers: unknown[] = []
  let current = args
  let next: string | null = null
  try {
    for (let page = 0; page < pages; page++) {
      const pageArgs = current
      let signature: Signature = { headers: {}, query: [] }
      const built = (signed: Signature) => {
        signature = signed
        return buildRequest(prepared, pageArgs, signature, { accountId: call.accountId, ...fromSettings, upload, message, inline })
      }
      // Après un 401, une signature neuve, ou aucune (`null`) : le 401 se rend tel quel.
      const resign: Resign | undefined = renewsOnUnauthorized(prepared.auth) ? async () => resignature(signer).then((signed) => signed && built(signed)) : undefined
      const request = await built(await sign(signer))
      const expect = (json: unknown) => runExpectations(fn, args, json, api.writes === true)
      const sending = { fetcher: metered(fetcherFor(address.guarded), call.meter, page), resign }
      const { auth } = prepared
      const watched = auth.kind === "session" && resign ? watchSession({ api, auth, document: fn.output?.file?.from === "body", ...sending, resign }) : sending
      const answer = await read({ api, request, ...watched, signature: () => signature, download: fetcherFor(true), expect })
      answers.push(answer)
      call.meter?.read(page, answer)
      next = nextCursor(answer, pagination)
      if (next === null || prepared.cursorArgument === null) break
      current = { ...current, [prepared.cursorArgument]: next }
    }
  } catch (error) {
    throw await markedRefusal(credential.mark, error, `connector ${connector.name}: account ${call.accountId}`)
  }
  if (call.files) await consumeSent(call.files, [...(upload?.sent ?? []), ...(message?.sent ?? []), ...(inline?.sent ?? [])], `connector ${connector.name}: ${fn.name}`)
  // Le premier appel réussi lève la marque du compte ; une levée qui échoue ne rend jamais l'appel en échec.
  const mark = credential.mark
  if (mark && !call.settlesMark) await settleMark(mark, null, `connector ${connector.name}: account ${call.accountId}`)
  call.answered?.(answers)
  return { answers, next, ...(message?.forwarded ? { forwarded: message.forwarded } : {}) }
}

/**
 * Pose (une raison) ou lève (`null`) la marque d'un compte après une réponse du tiers : une écriture qui échoue ne change
 * jamais l'issue que le tiers a rendue (`markWriteFailed`).
 */
export async function settleMark(mark: AccountMarker, reason: AccountMarkReason | null, where: string): Promise<void> {
  await mark.set(reason).catch((error: unknown) => markWriteFailed(mark, reason === null ? "lift_failed" : "mark_failed", where, error))
}

const isMarkReason = (code: PlatformErrorCode): code is AccountMarkReason => code === "credential_rejected" || code === "quota_exhausted"

/**
 * Un refus du tiers qui marque le compte (`marksAccount` : `credential_rejected`, `quota_exhausted`) pose la marque,
 * puis devient le refus que la marque dit (`AccountMarker.refusal`) ; tout autre refus passe tel quel. Sans marque ouverte (l'identité
 * lue au consentement, avant le compte), le refus passe tel quel. Une pose qui échoue rend le refus du tiers tel quel,
 * sans la phrase de la marque, qui n'est pas posée.
 */
async function markedRefusal(mark: AccountMarker | undefined, error: unknown, where: string): Promise<unknown> {
  if (!mark || !(error instanceof PlatformError) || !isMarkReason(error.code)) return error
  try {
    await mark.set(error.code)
  } catch (failure) {
    markWriteFailed(mark, "mark_failed", where, failure)
    return error
  }
  return mark.refusal(error)
}

/**
 * L'écriture de la marque a échoué après la réponse du tiers : l'appel garde l'issue que le tiers a rendue (un succès
 * reste un succès : rejoué, un envoi partirait deux fois). L'échec se voit au log serveur (nom de l'erreur et compte,
 * sans secret) et à la ligne de journal de l'appel (`effect`, lu par `runCall`).
 */
function markWriteFailed(mark: AccountMarker, effect: "mark_failed" | "lift_failed", where: string, failure: unknown): void {
  const name = failure instanceof PlatformError ? failure.code : failure instanceof Error ? failure.name : typeof failure
  console.error(`[platform] ${where}: mark ${effect === "lift_failed" ? "not lifted" : "not set"} (${name})`)
  mark.effect = effect
}

/** Les éléments de la liste de chaque page (`output.items`) ; une page sans liste est une réponse inattendue. */
function itemsOf(prepared: PreparedFunction, answers: readonly unknown[], path: string): unknown[] {
  return answers.flatMap((answer) => {
    const list = valueAt(answer, path)
    if (Array.isArray(list)) return list.map((item) => shaped(item, prepared))
    console.error(`[platform] connector ${prepared.connector.name}: ${prepared.fn.name} answer without its list ${path}`)
    throw lostAnswer(prepared.api, "sent an unexpected answer")
  })
}

/**
 * Le résultat d'une fonction décrite, composé par le moteur : une ligne de tête, une ligne JSON par élément d'une liste
 * (le formateur coupe à la ligne au-delà de 45 000 caractères), puis la suite de la pagination ; les mêmes données en
 * champs.
 */
export async function runDescribed(prepared: PreparedFunction, call: DescribedCall, args: Record<string, unknown>): Promise<FunctionOutput> {
  const { fn, connector } = prepared
  if (fn.output?.file) return runFileOutput(prepared, call, args, fn.output.file)
  const { answers, next, forwarded = [] } = await executeDescribed(prepared, call, args)
  const more =
    forwarded.length > 0 ? forwarded : next !== null && prepared.cursorArgument !== null
      ? [`More results: call again with ${prepared.cursorArgument}: ${JSON.stringify(next)}${args.all_pages === true ? "" : `, or with all_pages: true (${fn.pagination?.maxPages} pages at most)`}.`]
      : []
  const path = fn.output?.items
  if (path !== undefined) {
    const items = itemsOf(prepared, answers, path)
    const pages = answers.length > 1 ? ` from ${answers.length} pages` : ""
    const head = `${servedName(fn)}: ${items.length} ${items.length === 1 ? "item" : "items"}${pages}${items.length > 0 ? ":" : "."}`
    return {
      text: [head, ...items.map((item) => `- ${JSON.stringify(item)}`), ...more].join("\n"),
      data: { items, next_cursor: next, pages: answers.length },
    }
  }
  const value = shaped(answers[0], prepared)
  if (value === null) return { text: `${servedName(fn)}: done; ${connector.label} returned no content.${more.map((line) => `\n${line}`).join("")}`, data: {} }
  return { text: [`${servedName(fn)}:`, JSON.stringify(value), ...more].join("\n"), data: { ...(isJsonObject(value) ? value : { value }), ...(forwarded.length > 0 ? { forwarded } : {}) } }
}

/**
 * Le récapitulatif d'une fonction sensible (son `confirm.summary`), ses `{argument}` remplacés par les valeurs données,
 * entières : ce que la personne approuve est ce qui part. Un argument donné que le gabarit ne cite pas suit, à la ligne :
 * certains clients ne montrent que le texte.
 */
export function describedSummary(template: string, args: Record<string, unknown>): FunctionSummary {
  const cited = new Set<string>()
  const text = template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_whole, name: string) => {
    cited.add(name)
    return args[name] === undefined ? "(not given)" : asText(args[name])
  })
  const others = Object.entries(args).filter(([name, value]) => value !== undefined && !cited.has(name))
  return { text: [text, ...others.map(([name, value]) => `${name}: ${asText(value)}`)].join("\n"), data: { arguments: args } }
}
