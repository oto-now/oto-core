// La lecture des `.md` et des CSV d'un import : le texte arrive par morceaux, chaque morceau lu rend
// la main aux autres requêtes (`pace.ts`), et un fichier qui passe ce qu'une page ou un tableau peut porter se refuse sans être
// gardé en mémoire. Les bornes d'un fichier sont celles que son écriture appliquerait. Sans lui, une longue
// lecture ne se partagerait pas avec les autres requêtes.
import { CsvReader, detectSeparator, type CsvExcess, type CsvTable } from "../../schemas/csv"
import { BLOCKS_MAX, OP_TEXT_MAX, PAGE_MAX } from "../../schemas/nodes"
import { IMPORT_CELL_MAX, IMPORT_COLUMNS_MAX, IMPORT_ROWS_MAX } from "../../schemas/table-write"
import { PlatformError } from "../errors"
import { formatCount } from "../nodes/document"
import { Pace } from "../pace"

/** Le contenu d'un fichier de la source, morceau par morceau ; il ne se relit pas. */
export type Content = AsyncIterable<Uint8Array> | Iterable<Uint8Array>

/** Le temps de lire toute la source ; l'écriture a le sien (`import.ts`), et la route les borne ensemble. */
const READ_MS_MAX = 15_000

/** Cellules de tous les CSV d'un import au plus : dix tableaux de la plus grande taille. */
export const IMPORT_CELLS_MAX = 10 * IMPORT_ROWS_MAX * IMPORT_COLUMNS_MAX

/** Lignes de tous les `.md` d'un import au plus : mille par page d'un import de la plus grande taille. */
export const IMPORT_PAGE_LINES_MAX = 2_000_000

/** Caractères d'un `.md` au plus : une page en garde `PAGE_MAX`, le reste ne peut être que des blancs et des commentaires. */
export const PAGE_SOURCE_MAX = 1_000_000

/** Lignes d'un `.md` au plus : cent par bloc d'une page pleine. */
export const PAGE_LINES_MAX = 100 * BLOCKS_MAX

/** Caractères lus pour trouver le séparateur : une ligne d'en-tête de la plus grande taille. */
const HEADER_MAX = 2 * IMPORT_COLUMNS_MAX * IMPORT_CELL_MAX

/** Caractères lus d'un fichier trop grand pour son titre et son résumé. */
const HEAD_READ = OP_TEXT_MAX

/** Le pas de la lecture d'une source, arrêtée à `READ_MS_MAX`. */
export const readingPace = () =>
  new Pace(READ_MS_MAX, () => new PlatformError("too_large", "The source takes too long to read in one import. Nothing was imported in this call: split it, or call again if the platform is busy."))

/** Le texte UTF-8 d'un contenu, BOM retiré, par morceaux. */
async function* textOf(content: Content, pace: Pace): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  for await (const bytes of content) {
    yield decoder.decode(bytes, { stream: true })
    await pace.step()
  }
  yield decoder.decode()
}

/** Les lignes d'un texte, comptées jusqu'à une de plus que `PAGE_LINES_MAX`. */
export function linesOf(text: string): number {
  let lines = 1
  for (let at = 0; at < text.length && lines <= PAGE_LINES_MAX; at++) {
    if (text[at] === "\n" || (text[at] === "\r" && text[at + 1] !== "\n")) lines++
  }
  return lines
}

/** Un texte de plus de `PAGE_LINES_MAX` lignes. */
export const tooManyLines = (text: string): boolean => linesOf(text) > PAGE_LINES_MAX

const SPLIT_PAGE = `a page holds at most ${formatCount(PAGE_MAX)} characters: split it into several files`

/**
 * Pourquoi un texte markdown ne tiendra pas dans une page, et quoi faire ; `null` s'il peut y tenir. `length` : sa longueur à venir, quand elle
 * est déjà connue.
 */
export function pageRefusal(text: string, length = text.length): string | null {
  if (length > PAGE_SOURCE_MAX) return `more than ${formatCount(PAGE_SOURCE_MAX)} characters; ${SPLIT_PAGE}`
  if (tooManyLines(text)) return `too many lines; ${SPLIT_PAGE}`
  return null
}

/** Un `.md` lu : son texte, ou, trop grand pour une page, son début et le refus qui dit quoi faire. */
export async function readPageText(content: Content, pace: Pace): Promise<{ text: string; refusal?: string }> {
  let text = ""
  for await (const piece of textOf(content, pace)) {
    text += piece
    if (text.length > PAGE_SOURCE_MAX) break
  }
  const refusal = pageRefusal(text)
  return refusal === null ? { text } : { text: text.slice(0, HEAD_READ), refusal }
}

/** Le refus d'un CSV qui passe une borne d'un tableau importé, avec quoi faire. */
function excessText({ bound, value }: CsvExcess): string {
  if (bound === "rows") return `${formatCount(value)} lines; ${formatCount(IMPORT_ROWS_MAX)} at most per import: split it into several files, each starting with the header line`
  if (bound === "columns") return `${formatCount(value)} columns; ${formatCount(IMPORT_COLUMNS_MAX)} at most: keep only the columns the table needs, or split it into several files`
  return `line ${formatCount(value)}: a cell of more than ${formatCount(IMPORT_CELL_MAX)} characters; ${formatCount(IMPORT_CELL_MAX)} at most: shorten it, a long text belongs in a page`
}

/** Un CSV lu : ses lignes et leur place, le refus d'un tableau trop grand, ou la ligne d'un guillemet jamais fermé. */
export type CsvText = CsvTable | { refusal: string } | { unclosedQuote: number }

/** Un CSV, lu comme `parseCsv` le lit, sous les bornes d'un tableau importé (`checkImport`). */
export async function readCsvText(content: Content, pace: Pace): Promise<CsvText> {
  const texts = textOf(content, pace)
  let head = ""
  let next = await texts.next()
  for (; !next.done && head.length < HEADER_MAX; next = await texts.next()) head += next.value
  const reader = new CsvReader(detectSeparator(head), { rows: IMPORT_ROWS_MAX, columns: IMPORT_COLUMNS_MAX, cell: IMPORT_CELL_MAX })
  for (let at = 0; at < head.length; at += HEAD_READ) {
    reader.push(head.slice(at, at + HEAD_READ))
    await pace.step()
  }
  for (; !next.done; next = await texts.next()) reader.push(next.value)
  const read = reader.end()
  if ("unclosedQuote" in read) return read
  return reader.excess ? { refusal: excessText(reader.excess) } : read
}

/** Taille d'un morceau d'un contenu déjà en mémoire. */
const PIECE_BYTES = 256 * 1024

/** Un contenu déjà en mémoire, par morceaux. */
export function* piecesOf(bytes: Uint8Array): Generator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += PIECE_BYTES) yield bytes.subarray(at, at + PIECE_BYTES)
}
