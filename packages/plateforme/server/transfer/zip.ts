// Les `.md` et `.csv` d'un ZIP à importer. Tout ce que l'archive annonce se contrôle avant de décompresser : le nombre
// d'entrées de son répertoire, celui des textes, la longueur et la profondeur de leurs noms, la place de leurs octets, leur
// taille en tout. Chaque texte se décompresse ensuite, quand on le lit, dans la taille qu'il déclare : l'archive ne coûte
// jamais plus que ce qu'elle dit, et un texte n'est jamais coupé. Sans base. Sans lui, une archive se
// décompresserait avant d'être contrôlée.
import { createInflateRaw } from "node:zlib"
import { strFromU8 } from "fflate"
import { fileExtension } from "../../schemas/csv"
import { TREE_NODES_MAX } from "../../schemas/tree-transfer"
import { PlatformError } from "../errors"
import { piecesOf, type Content } from "./read-texts"

/** Entrées au plus, dossiers, images et fichiers cachés compris : celles d'un ZIP sans extension ZIP64. */
export const ZIP_ENTRIES_MAX = 65_535

/** Fichiers `.md` et `.csv` au plus : deux par nœud, un dossier pouvant porter `<dossier>.md` et `<dossier>/index.md`. */
export const ZIP_TEXTS_MAX = 2 * TREE_NODES_MAX

/** Dossiers l'un dans l'autre au plus : bien au-delà d'un chemin d'arrivée (`NODE_PATH_MAX`), qui en tient moins. */
export const ZIP_DEPTH_MAX = 100

/** Caractères d'un nom au plus, dossiers compris. */
export const ZIP_NAME_MAX = 2_048

/** Octets au plus des `.md` et `.csv` d'un ZIP une fois décompressés. */
const TREE_UNZIPPED_BYTES_MAX = 100 * 1024 * 1024

/** Le tampon d'une décompression : celui du fichier entier quand il est petit. */
const CHUNK_MIN = 64
const CHUNK_MAX = 256 * 1024

const SIGNATURE = { central: 0x02014b50, end: 0x06054b50, end64: 0x06064b50, locator64: 0x07064b50 } as const
const END_RECORD = 22
const COMMENT_MAX = 65_535

/** Une valeur trop grande pour son champ de 32 bits : la vraie est dans l'extension ZIP64. */
const IN_ZIP64 = 0xffffffff

/** Les drapeaux d'une entrée : chiffrée, nom en UTF-8. */
const ENCRYPTED = 0x1
const UTF8_NAME = 0x800

/** Une entrée du répertoire. */
type Entry = { name: string; flags: number; method: number; size: number; declaredSize: number; offset: number }

const unreadable = (why = "") => new PlatformError("invalid_arguments", `The source is not a readable zip file${why === "" ? "" : `: ${why}`}. Nothing was imported: make the zip again from the files.`)
const tooLarge = (what: string, todo = "split it") => new PlatformError("too_large", `${what}: ${todo}. Nothing was imported.`)

/** Le nom d'une entrée de ZIP, barres obliques normalisées ; `null` pour un dossier ou un fichier caché (`.git/…`, `__MACOSX/…`). */
function entryName(name: string): string | null {
  const clean = name.replace(/\\/g, "/").replace(/^\.?\//, "")
  if (clean.endsWith("/") || clean.startsWith("__MACOSX/") || clean.startsWith(".") || clean.includes("/.")) return null
  return clean
}

const isText = (name: string) => ["md", "markdown", "csv"].includes(fileExtension(name))

/** La fin du répertoire, cherchée depuis la fin du fichier, derrière un commentaire éventuel. */
function endOf(view: DataView): number {
  const last = view.byteLength - END_RECORD
  for (let at = last; at >= 0 && at >= last - COMMENT_MAX; at--) {
    if (view.getUint32(at, true) === SIGNATURE.end) return at
  }
  throw unreadable()
}

/** Le compte des entrées et la place du répertoire, ceux de l'extension ZIP64 quand l'archive en a une. */
function directoryOf(view: DataView): { count: number; offset: number } {
  const end = endOf(view)
  if (end >= 20 && view.getUint32(end - 20, true) === SIGNATURE.locator64) {
    const at = Number(view.getBigUint64(end - 12, true))
    if (at + 56 <= end && view.getUint32(at, true) === SIGNATURE.end64) return { count: Number(view.getBigUint64(at + 32, true)), offset: Number(view.getBigUint64(at + 48, true)) }
  }
  return { count: view.getUint16(end + 8, true), offset: view.getUint32(end + 16, true) }
}

/** Les tailles et la place qu'une entrée range dans son champ ZIP64, `from..to` : chacune seulement si son champ y renvoie. */
function readZip64(view: DataView, entry: Entry, from: number, to: number): void {
  for (let at = from; at + 4 <= to; at += 4 + view.getUint16(at + 2, true)) {
    if (view.getUint16(at, true) !== 1) continue
    let value = at + 4
    for (const field of ["declaredSize", "size", "offset"] as const) {
      if (entry[field] !== IN_ZIP64) continue
      if (value + 8 > to) throw unreadable()
      entry[field] = Number(view.getBigUint64(value, true))
      value += 8
    }
    return
  }
}

/** Les entrées du répertoire, toutes comptées : plus que `ZIP_ENTRIES_MAX`, ou un autre nombre que l'archive ne le dit, refusé. */
function entriesOf(bytes: Uint8Array): Entry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const { count, offset } = directoryOf(view)
  const isEntry = (at: number) => at + 46 <= bytes.length && view.getUint32(at, true) === SIGNATURE.central
  const entries: Entry[] = []
  let at = offset
  while (isEntry(at)) {
    if (entries.length === ZIP_ENTRIES_MAX) throw tooLarge(`The zip holds more than ${ZIP_ENTRIES_MAX.toLocaleString("en-US")} files and folders`)
    const flags = view.getUint16(at + 8, true)
    const nameEnd = at + 46 + view.getUint16(at + 28, true)
    const extraEnd = nameEnd + view.getUint16(at + 30, true)
    const next = extraEnd + view.getUint16(at + 32, true)
    if (next > bytes.length) throw unreadable()
    const entry: Entry = {
      name: strFromU8(bytes.subarray(at + 46, nameEnd), (flags & UTF8_NAME) === 0),
      flags,
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      declaredSize: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    }
    readZip64(view, entry, nameEnd, extraEnd)
    entries.push(entry)
    at = next
  }
  if (entries.length !== count) throw unreadable("its list of files is damaged")
  return entries
}

/** Les octets compressés de chaque entrée, après son en-tête ; deux entrées sur les mêmes octets : refusé. */
function dataOf(bytes: Uint8Array, entries: readonly Entry[]): Uint8Array[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const places = entries.map((entry) => {
    if (entry.offset + 30 > bytes.length) throw unreadable()
    const from = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true)
    if (from + entry.size > bytes.length) throw unreadable("one of its files is cut")
    return { start: entry.offset, from, to: from + entry.size }
  })
  const sorted = [...places].sort((a, b) => a.start - b.start)
  if (sorted.some((place, index) => index > 0 && place.start < sorted[index - 1].to)) throw unreadable("some of its files overlap")
  return places.map(({ from, to }) => bytes.subarray(from, to))
}

/** Les octets d'une entrée compressée, décompressés hors du fil principal ; des données abîmées : refusé. */
async function* inflated(entry: Entry, data: Uint8Array): AsyncGenerator<Uint8Array> {
  const inflate = createInflateRaw({ chunkSize: Math.min(CHUNK_MAX, Math.max(CHUNK_MIN, entry.declaredSize + 1)) })
  inflate.end(data)
  try {
    yield* inflate as AsyncIterable<Uint8Array>
  } catch (error) {
    throw inflate.errored === error ? unreadable("one of its files is damaged") : error
  }
}

/**
 * Les octets d'une entrée, par morceaux, dans la taille qu'elle déclare ; une autre taille : refusé, jamais coupé.
 */
async function* contentOf(entry: Entry, data: Uint8Array): AsyncGenerator<Uint8Array> {
  let size = 0
  const pieces = entry.method === 0 || data.length === 0 ? piecesOf(data) : inflated(entry, data)
  for await (const piece of pieces) {
    size += piece.length
    if (size > entry.declaredSize) break
    yield piece
  }
  if (size !== entry.declaredSize) throw unreadable("one of its files does not have the size it declares")
}

/** Une entrée chiffrée, ou d'une compression que rien ne lit ici : refusée avant de rien décompresser. */
function checkReadable(entry: Entry): void {
  if (entry.flags & ENCRYPTED) throw unreadable("it is protected by a password")
  if (entry.method !== 0 && entry.method !== 8) throw unreadable("one of its files uses a compression that is not read")
}

/**
 * Les fichiers d'un ZIP, par chemin ; les dossiers et ce qui n'est ni `.md` ni `.csv` sont ignorés, et dits. Seuls les
 * `.md` et `.csv` sont décompressés, sous `TREE_UNZIPPED_BYTES_MAX` en tout, chacun à sa lecture.
 */
export function zipEntries(bytes: Uint8Array): { files: Map<string, Content>; ignored: string[] } {
  const ignored: string[] = []
  const texts: { name: string; entry: Entry }[] = []
  let unzipped = 0
  for (const entry of entriesOf(bytes)) {
    const name = entryName(entry.name)
    if (name === null) continue
    if (!isText(name)) {
      ignored.push(name)
      continue
    }
    if (texts.length === ZIP_TEXTS_MAX) throw tooLarge(`The zip holds more than ${ZIP_TEXTS_MAX} .md and .csv files`)
    if (name.length > ZIP_NAME_MAX) throw tooLarge(`The zip holds a file whose path is over ${ZIP_NAME_MAX} characters`, "shorten its names, or split it")
    if (name.split("/").length - 1 > ZIP_DEPTH_MAX) throw tooLarge(`The zip holds more than ${ZIP_DEPTH_MAX} folders one inside the other`, "move the inner ones up, or split it")
    checkReadable(entry)
    texts.push({ name, entry })
    unzipped += entry.declaredSize
  }
  if (unzipped > TREE_UNZIPPED_BYTES_MAX) throw tooLarge(`The .md and .csv files of the zip make more than ${TREE_UNZIPPED_BYTES_MAX / (1024 * 1024)} MB once unzipped`)
  // Deux entrées du même nom : la dernière l'emporte.
  const kept = [...new Map(texts.map((one) => [one.entry.name, one])).values()]
  const data = dataOf(bytes, kept.map((one) => one.entry))
  return { files: new Map(kept.map(({ name, entry }, index) => [name, contentOf(entry, data[index])])), ignored }
}
