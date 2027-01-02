// Un lecteur couru sous les bornes communes (`lecture-des-fichiers.md` § Bornes) : l'échéance de 10 secondes, le
// document contrôlé (un lecteur de l'hôte qui rend une forme fausse est un échec, pas un texte servi), le caractère NUL
// retiré, le texte coupé à 2 millions de caractères. L'échéance n'est pas préemptive ici : un lecteur asynchrone est
// abandonné à l'échéance, et le signal qu'il reçoit lui dit de s'arrêter ; une étape synchrone qui la dépasse rend
// `timeout` à son retour, sans être interrompue. Le lecteur qui court dans un worker (le tableur, `worker/run.ts`) le
// termine sur ce signal : pour lui, l'échéance interrompt. Un statut levé (`ReaderStatusError`) se sert comme un statut
// rendu. Sans lui, un lecteur lent, bavard ou mal écrit tiendrait la requête ou servirait ce que la base refuse.
import { fileExtension } from "../../../schemas/csv"
import { PlatformError, type PlatformErrorCode } from "../../errors"
import { READER_LIMITS, READER_STATUSES, ReaderFailure, ReaderStatusError, type Reader, type ReaderDocument, type ReaderFailureCode, type ReaderPart, type ReaderStatus, type ReaderStatusCode } from "./types"

/** Le caractère NUL, que Postgres refuse dans `text` et `jsonb` : retiré de tout ce qu'un lecteur rend. */
const NUL = String.fromCharCode(0)

/** Longueurs de ce qu'un lecteur rend : un nom se passe à `section` (200 caractères), un titre et un résumé s'affichent. */
const NAME_MAX = 200
const TITLE_MAX = 200
const SUMMARY_MAX = 300

/** L'échéance d'une lecture : son signal, levé à l'échéance, et l'heure dépassée, lue même quand la boucle a été tenue. */
export type Deadline = { signal: AbortSignal; expired: () => boolean; clear: () => void }

/** Une échéance dans `ms` millisecondes, 10 secondes à défaut ; `clear` la retire en fin de lecture. */
export function startDeadline(ms: number = READER_LIMITS.readMs): Deadline {
  const at = Date.now() + ms
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException("The file was not read in time.", "TimeoutError")), ms)
  return { signal: controller.signal, expired: () => controller.signal.aborted || Date.now() >= at, clear: () => clearTimeout(timer) }
}

/** Ce que dit un statut, sans détail du lecteur. */
const STATUS_TEXT: Record<ReaderStatusCode, string> = {
  unsupported: "this variant of the format is not read",
  encrypted: "it is encrypted",
  empty: "it holds no text",
  too_large: "its text is over the reading bounds",
  rejected_dtd: "its XML declares entities, which are refused",
  failed: "its reader failed; retry later",
  busy: "another read is in progress, retry",
  timeout: `it was not read within ${READER_LIMITS.readMs / 1000} seconds; retry later`,
}

/** Le code d'erreur d'un statut : un fichier illisible, trop gros, ou une lecture à retenter. */
const STATUS_CODE: Record<ReaderStatusCode, PlatformErrorCode> = {
  unsupported: "invalid_arguments",
  encrypted: "invalid_arguments",
  empty: "invalid_arguments",
  too_large: "too_large",
  rejected_dtd: "invalid_arguments",
  failed: "conflict",
  busy: "conflict",
  timeout: "conflict",
}

/** Le refus d'une lecture qui finit sur un statut terminal ; la raison porte le statut. */
export function statusError(name: string, status: ReaderStatus): PlatformError {
  return new PlatformError(STATUS_CODE[status.status], `${name} cannot be read: ${status.detail ?? STATUS_TEXT[status.status]} (${status.status}).`, { reason: status.status })
}

/** Le fichier lu : son identifiant va au log serveur ; son nom n'est dit qu'à l'assistant. */
type ReadFile = { id: string; name: string }

/**
 * L'échec d'un lecteur : l'identifiant du fichier, son format et un code de `READER_FAILURES` au log serveur, rien
 * d'autre. Le nom du fichier, celui d'une partie et le message d'une erreur portent des données de personnes.
 */
function failed(file: ReadFile, failure: ReaderFailureCode): PlatformError {
  console.error(`[platform] files: reader failed: file ${file.id}, format ${fileExtension(file.name)}, cause ${failure}`)
  return statusError(file.name, { status: "failed" })
}

/**
 * `run` sous l'échéance : abandonné à l'échéance, `timeout` s'il la dépasse, son statut s'il en lève un, `failed` s'il lève
 * autre chose. Un lecteur qui répond au signal passe devant (`setImmediate`) : lui sait s'il attendait encore sa place.
 */
async function bounded<T>(deadline: Deadline, file: ReadFile, run: () => T | Promise<T>): Promise<T> {
  const timedOut = () => statusError(file.name, { status: "timeout" })
  if (deadline.expired()) throw timedOut()
  let onAbort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => void setImmediate(() => reject(timedOut()))
    deadline.signal.addEventListener("abort", onAbort, { once: true })
  })
  try {
    const result = await Promise.race([
      Promise.resolve()
        .then(run)
        .catch((error: unknown) => {
          if (error instanceof ReaderStatusError) throw statusError(file.name, statusOf({ ...error.reader }, file) ?? { status: "failed" })
          throw failed(file, error instanceof ReaderFailure ? error.failure : "reader_threw")
        }),
      aborted,
    ])
    if (deadline.expired() && !(isRecord(result) && result.status === "busy")) throw timedOut()
    return result
  } finally {
    deadline.signal.removeEventListener("abort", onAbort)
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** Un caractère de contrôle ou un séparateur de ligne ou de paragraphe d'Unicode. */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]+/gu

/**
 * Une ligne bornée, sans NUL, tout autre caractère de contrôle lu comme une espace : un titre venu du fichier ne peut ni
 * passer à la ligne ni fermer la clôture où il se sert ; `null` si ce n'est pas une chaîne ou qu'elle passe la borne.
 */
function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null
  const clean = value.split(NUL).join("").replace(CONTROL, " ")
  return clean.length <= max ? clean : null
}

/** Un statut bien formé que rend un lecteur, sinon `null` (ce n'est pas un statut). */
function statusOf(outcome: Record<string, unknown>, file: ReadFile): ReaderStatus | null {
  if (!("status" in outcome)) return null
  const status = READER_STATUSES.find((one) => one === outcome.status)
  const detail = outcome.detail === undefined ? undefined : cleanLine(outcome.detail, SUMMARY_MAX)
  if (!status || detail === null) throw failed(file, "unknown_status")
  return detail === undefined ? { status } : { status, detail }
}

/**
 * Les parties contrôlées : un nom d'une ligne, de 1 à 200 caractères, unique, et une taille entière ; `source`, le nom que
 * le lecteur a rendu, que `text` reçoit. Le nom servi est celui que `section` accepte ; deux noms que la mise en ligne
 * confond se distinguent par « (2) ».
 */
function partsOf(parts: unknown, file: ReadFile): { part: ReaderPart; source: string }[] {
  if (!Array.isArray(parts)) throw failed(file, "bad_part")
  const sources = new Set<string>()
  const seen = new Set<string>()
  const counts = new Map<string, number>()
  return parts.map((part: unknown) => {
    const source = isRecord(part) ? part.name : undefined
    const line = cleanLine(source, NAME_MAX)?.trim()
    const chars = isRecord(part) ? part.chars : undefined
    if (typeof source !== "string" || !line || sources.has(source) || typeof chars !== "number" || !Number.isSafeInteger(chars) || chars < 0) {
      throw failed(file, "bad_part")
    }
    sources.add(source)
    let count = counts.get(line) ?? 1
    let partName = line
    while (seen.has(partName)) partName = `${line.slice(0, NAME_MAX - 10)} (${++count})`
    counts.set(line, count)
    seen.add(partName)
    return { part: { name: partName, chars }, source }
  })
}

/** Le texte d'un fichier tel que `read {file}` le sert : ses parties gardées, sous la borne de 2 millions de caractères. */
export type ReadText = {
  title: string
  summary: string
  /** Les parties servies, dans l'ordre ; la dernière gardée peut être coupée. */
  parts: ReaderPart[]
  /** Caractères servis, et ceux que le lecteur annonce : différents quand le texte est coupé. */
  chars: number
  declaredChars: number
  /** Le texte d'une partie servie, sans NUL, coupé à sa part de la borne. */
  text: (part: string) => Promise<string>
  /** Tout le texte servi : les parties jointes par un saut de ligne, coupé à la borne. */
  whole: () => Promise<string>
  /** À appeler quand la lecture est finie : le lecteur rend ce qu'il garde ouvert. */
  close: () => void
}

/** Les parties sous la borne de caractères : chaque partie garde ce qui reste, les suivantes partent. */
function withinChars(parts: readonly ReaderPart[]): { kept: ReaderPart[]; limits: Map<string, number> } {
  const kept: ReaderPart[] = []
  const limits = new Map<string, number>()
  let room: number = READER_LIMITS.textChars
  for (const part of parts) {
    if (room <= 0) break
    const chars = Math.min(part.chars, room)
    kept.push({ name: part.name, chars })
    limits.set(part.name, room)
    room -= chars
  }
  return { kept, limits }
}

/**
 * Court le lecteur sur les octets d'un fichier sous l'échéance, puis contrôle ce qu'il rend. Un statut, une forme
 * fausse, une erreur levée ou l'échéance dépassée : le refus de `statusError`, sa raison le statut.
 */
export async function readText(reader: Reader, file: ReadFile & { bytes: Uint8Array; person?: string }, deadline: Deadline): Promise<ReadText> {
  const { name } = file
  const outcome: unknown = await bounded(deadline, file, () => reader.read({ name, bytes: file.bytes, signal: deadline.signal, person: file.person }))
  if (!isRecord(outcome)) throw failed(file, "not_a_document")
  const status = statusOf(outcome, file)
  if (status) throw statusError(name, status)
  const title = cleanLine(outcome.title, TITLE_MAX)
  const summary = cleanLine(outcome.summary, SUMMARY_MAX)
  if (title === null || summary === null || typeof outcome.text !== "function") {
    throw failed(file, "bad_header")
  }
  const document = outcome as ReaderDocument
  const checked = partsOf(outcome.parts, file)
  const parts = checked.map((one) => one.part)
  const sources = new Map(checked.map((one) => [one.part.name, one.source]))
  const { kept, limits } = withinChars(parts)
  const text = async (part: string): Promise<string> => {
    const limit = limits.get(part)
    const source = sources.get(part)
    if (limit === undefined || source === undefined) return ""
    const served: unknown = await bounded(deadline, file, () => document.text(source))
    if (typeof served !== "string") throw failed(file, "text_not_a_string")
    return served.split(NUL).join("").slice(0, limit)
  }
  return {
    title,
    summary,
    parts: kept,
    chars: kept.reduce((sum, part) => sum + part.chars, 0),
    declaredChars: parts.reduce((sum, part) => sum + part.chars, 0),
    text,
    whole: async () => {
      const texts: string[] = []
      for (const part of kept) texts.push(await text(part.name))
      return texts.join("\n").slice(0, READER_LIMITS.textChars)
    },
    close: () => {
      void Promise.resolve()
        .then(() => document.close?.())
        .catch(() => failed(file, "reader_threw"))
    },
  }
}
