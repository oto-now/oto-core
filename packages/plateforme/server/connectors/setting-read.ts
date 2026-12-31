// Un réglage lu auprès du service avec la clé (`readFrom`, `connecteurs-et-comptes.md` § Réglage lu avec la clé) : sa
// déclaration contrôlée comme la règle 43 de la fabrique, et sa lecture quand la clé est saisie ; la comparaison à la valeur
// du compte est à `account-setting-read.ts`. Sans ce module, un identifiant que le service n'affiche nulle part se ferait
// chercher à la main. Ni la clé ni la réponse ne vont dans un refus ou un log.
import type { DeclaredAccess } from "../catalog/connector-source"
import { readBounded } from "../bounded-read"
import { isPlatformError, PlatformError } from "../errors"
import { isJsonObject } from "../json"
import { guardedFetch } from "./address-guard"
import { sign } from "./auth"
import type { ConnectorSetting, ConnectorSettingRead, ConnectorView } from "./definition"
import { hostFieldsOf } from "./host-fields"
import { httpsAddressProblem, settingValueProblem } from "./settings"
import { valueAt } from "./value-at"

/** Délai de la lecture, corps compris, et taille de la réponse au plus. */
const TIMEOUT_MS = 10_000
const MAX_BYTES = 64 * 1024

const READ_KEYS = ["method", "url", "body", "require", "path"]
const PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/

type TextSetting = Extract<ConnectorSetting, { type: "text" }>
type ReadSetting = TextSetting & { readonly readFrom: ConnectorSettingRead }

const isRead = (setting: ConnectorSetting): setting is ReadSetting => setting.type === "text" && setting.readFrom !== undefined

/** Le réglage que l'hôte lit avec la clé, ou `null` : la déclaration n'en admet qu'un. */
export const readSettingOf = (definition: Pick<ConnectorView, "settings">): ReadSetting | null => (definition.settings ?? []).find(isRead) ?? null

/** Le problème de la forme d'une lecture ; `null` : aucun. */
function readFormProblem(read: unknown, fields: readonly string[]): string | null {
  if (!isJsonObject(read)) return "must be {method, url, body?, require?, path}"
  const unknown = Object.keys(read).find((key) => !READ_KEYS.includes(key))
  if (unknown !== undefined) return `does not take ${unknown}`
  const { method, url, body, require, path } = read
  if (method !== "GET" && method !== "POST") return "method must be GET or POST"
  if (typeof url !== "string" || /[{}]/.test(url) || httpsAddressProblem(url) !== null) return "url must be a fixed https:// address"
  if (typeof path !== "string" || !PATH.test(path)) return "path must be a dotted path"
  if (body !== undefined && (method !== "POST" || !isJsonObject(body) || Object.keys(body).length === 0 || !Object.values(body).every((field) => typeof field === "string" && fields.includes(field)))) {
    return "body must map names to credential fields, in a POST only (setting_read_body)"
  }
  if (require !== undefined && (!isJsonObject(require) || !Object.entries(require).every(([at, value]) => PATH.test(at) && (typeof value === "string" || typeof value === "boolean")))) {
    return "require must map paths to a text or a boolean"
  }
  return null
}

/**
 * Le problème des réglages lus d'un accès (`readFrom`) ; `null` : aucun. Une clé saisie avec le compte, qui part en en-tête ;
 * une adresse fixe ; un corps fait des seuls champs du compte ; un seul réglage lu. La liste des hôtes admis par connecteur
 * est tenue par la fabrique de `connectors`, qui la fait relire : une déclaration n'en change pas.
 */
export function settingReadProblem(definition: ConnectorView): string | null {
  const read = (definition.settings ?? []).filter((setting) => "readFrom" in setting && setting.readFrom !== undefined)
  if (read.length === 0) return null
  const where = `${definition.name}: setting ${read[0].name}: readFrom`
  if (read[0].type !== "text") return `${where} goes with a text setting only.`
  const { auth } = definition
  const typed = auth.kind === "bearer" || auth.kind === "basic" || (auth.kind === "api_key" && "in" in auth && auth.in === "header")
  if (!typed || definition.accountIdentity !== undefined || hostFieldsOf(definition).length > 0) {
    return `${where} needs a key entered with the account and sent in a header: bearer, basic or api_key in a header, without accountIdentity (setting_read_auth).`
  }
  const problem = readFormProblem((read[0] as TextSetting).readFrom, definition.credential.map((field) => field.name))
  if (problem) return `${where}: ${problem}.`
  return read.length > 1 ? `${where}: one setting at most is read with the key (setting_read_twice).` : null
}

const NOTHING_KEPT = "Nothing was kept."

const keyRefused = (label: string) => new PlatformError("credential_rejected", `${label} refused this key: check it, or create another one in ${label}. ${NOTHING_KEPT}`, { reason: "setting_key_refused" })
const unavailable = (label: string, reason: "timeout" | "unreachable" | "setting_unavailable") => new PlatformError("upstream_error", `${label} could not be asked about this key. ${NOTHING_KEPT} Retry later.`, { reason })
const unreadable = (declared: DeclaredAccess, setting: ReadSetting) =>
  new PlatformError("upstream_error", `${declared.definition.label} answered without a ${setting.label} this connector can use. ${NOTHING_KEPT}`, { reason: "setting_unreadable" })

/** La réponse sous un 2xx, en JSON ; `undefined` : trop grosse ou illisible. */
async function jsonOf(answer: Response): Promise<unknown> {
  const bytes = answer.body ? await readBounded(answer.body, MAX_BYTES, () => null) : null
  if (bytes === null) return undefined
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

/** La seule requête : la clé en en-tête et dans les champs déclarés du corps, aucune redirection suivie, aucun nouvel essai. */
async function ask(declared: DeclaredAccess, read: ConnectorSettingRead, fields: Readonly<Record<string, string>>): Promise<{ status: number; answer: unknown }> {
  const { definition, auth } = declared
  const tokens = { read: async () => null, write: async () => false, exclusive: () => Promise.reject(new Error("[platform] connectors: a typed key exchanges no token")) }
  const signature = await sign({ auth, definition, credential: { fields, settings: {}, tokens }, accountId: "setting-read", fetcherFor: () => guardedFetch() })
  const body = read.body && Object.fromEntries(Object.entries(read.body).map(([name, field]) => [name, fields[field]]))
  try {
    const answer = await guardedFetch()(read.url, {
      method: read.method,
      headers: { accept: "application/json", ...signature.headers, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (answer.ok) return { status: answer.status, answer: await jsonOf(answer) }
    await answer.body?.cancel().catch(() => undefined)
    return { status: answer.status, answer: undefined }
  } catch (error) {
    // Le nom seul : le message d'une panne peut citer l'adresse, jamais la clé, mais rien n'en a besoin.
    const name = error instanceof Error ? error.name : "unknown"
    console.error(`[platform] connector ${definition.name}: setting read failed (${isPlatformError(error) ? error.code : name})`)
    throw unavailable(definition.label, name === "TimeoutError" ? "timeout" : "unreachable")
  }
}

/** La valeur lue : un texte, ou un entier sûr écrit en texte ; tout autre type, `null`. */
function textOf(value: unknown): string | null {
  if (typeof value === "string") return value
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null
}

/**
 * Lit le réglage `setting` avec les champs saisis (`fields`, complets), et rend sa valeur, contrôlée comme une saisie. Refus,
 * rien n'étant gardé : la clé refusée par le service, ou une condition de `require` non tenue (`credential_rejected`,
 * `setting_key_refused`) ; le service injoignable, trop lent, limité ou en panne (`upstream_error`) ; une réponse sans valeur
 * admise, une redirection comprise (`upstream_error`, `setting_unreadable`). L'appelant compte l'essai (`countProbe`).
 */
export async function readSetting(declared: DeclaredAccess, setting: ReadSetting, fields: Readonly<Record<string, string>>): Promise<string> {
  const { label } = declared.definition
  const { status, answer } = await ask(declared, setting.readFrom, fields)
  if (status === 401 || status === 403) throw keyRefused(label)
  if (status === 429 || status >= 500) throw unavailable(label, "setting_unavailable")
  if (status < 200 || status >= 300 || !isJsonObject(answer)) throw unreadable(declared, setting)
  for (const [path, expected] of Object.entries(setting.readFrom.require ?? {})) {
    if (valueAt(answer, path) !== expected) throw keyRefused(label)
  }
  const value = textOf(valueAt(answer, setting.readFrom.path))
  if (value === null || settingValueProblem(setting, value) !== null) throw unreadable(declared, setting)
  return value
}
