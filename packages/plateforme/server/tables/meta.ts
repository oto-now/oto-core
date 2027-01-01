// Valeurs typées et chargement d'un tableau (E07-S01, AC3, AC4 ; H68, H90, H123). `valueProblem` est
// la règle d'une valeur par type, partagée avec l'écriture (E07-S02) et les filtres ; `loadTable`
// décide avant toute lecture de lignes : niveau calculé par `access.ts` (E01-S07, par `findNode`
// d'E03-S03), niveau 0 = tableau inconnu. Sans lui, chaque fonction relirait l'en-tête et déciderait
// seule du droit de lire.
//
// Repris de la maquette (`mcp-test/src/proto/functions/table.ts` l. 26-61) : `loadTable`, « Tables you
// can read », `valueProblem`. Retiré : l'équipe portée par le nœud (→ niveau d'`access.ts`), `null`
// servi, le refus « reserved » d'un tableau invisible (→ inconnu, H68). Repris d'Oto
// (`datastore/validation.py` l. 43-155) : une règle par type, un nombre refuse un booléen ; retiré :
// `"42"` accepté pour un nombre (refusé ici, AC3), la valeur hors options écartée en silence.
import { keyValue, rowCells, type CellValue, type TableColumn, type TableHeader } from "../../schemas"
import { ACCESS_LEVELS, nodeLevels, type AccessLevel } from "../access"
import type { PlatformDb } from "../db"
import { boundedList, inTransaction, PlatformError, READ_PAGE_ROWS } from "../errors"
import type { Identity } from "../identity"
import { cut } from "../journal"
import { charCount, formatCount } from "../nodes/document"
import { findNode, type NodeRow } from "../nodes/lookup"
import { readDate, type Zone } from "../../schemas/table-dates"
import { COLUMN_TEXT_MAX, instantOf, isEmail, isRecord, isValidDate, maxLengthOf } from "../../schemas/tables"
import { parseTableHeader } from "./header"

// La règle d'une date, d'une date et heure et de la longueur d'une colonne vivent dans `schemas/tables.ts`, que
// l'adresse de l'écran (E07-S03) et la lecture d'un CSV (E10-S01) lisent aussi ; les services la lisent toujours ici.
export { instantOf, isValidDate, maxLengthOf }

/** Une valeur citée dans un refus : son JSON, coupé à 50 caractères (`cut`, N30). */
export function shown(value: unknown): string {
  return cut(JSON.stringify(value) ?? String(value), 50)
}

function textProblem(value: unknown, max: number, expected: string): string | null {
  if (typeof value !== "string") return `expected ${expected} (not ${shown(value)})`
  const length = charCount(value)
  return length > max ? `expected ${expected} of ${formatCount(max)} characters at most (not ${formatCount(length)} characters)` : null
}

/** Une colonne email ou url : un texte sous sa longueur, puis sa forme. */
function addressProblem(column: TableColumn, value: unknown): string | null {
  const email = column.type === "email"
  const tooLong = textProblem(value, maxLengthOf(column) ?? COLUMN_TEXT_MAX, email ? "an email address" : "a URL")
  if (tooLong !== null || typeof value !== "string") return tooLong
  if (email) return isEmail(value) ? null : `expected an email address, e.g. contact@example.test (not ${shown(value)})`
  return /^https?:\/\/\S+$/i.test(value) ? null : `expected a URL starting with http:// or https:// (not ${shown(value)})`
}

/**
 * Pourquoi une valeur ne convient pas à la colonne, ou `null` (AC3). `null` n'est jamais une valeur ;
 * un nombre est un nombre JSON (`"12000"` refusé), un booléen un booléen JSON (`"true"` refusé). `zone` : celui de
 * `readDate`, que seule une écriture donne.
 */
export function valueProblem(column: TableColumn, value: unknown, zone?: Zone | null): string | null {
  if (value === null || value === undefined) return "expected a value (not null)"
  switch (column.type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : `expected a number, e.g. 12000 (not ${shown(value)})`
    case "bool":
      return typeof value === "boolean" ? null : `expected true or false (not ${shown(value)})`
    case "enum":
      return typeof value === "string" && (column.options ?? []).includes(value) ? null : `expected one of: ${(column.options ?? []).join(", ")}`
    case "date":
    case "datetime": {
      const read = readDate(column.type, value, { zone })
      if ("value" in read) return null
      return read.clock ? read.refusal : `${read.refusal} (not ${shown(value)})`
    }
    case "email":
    case "url":
      return addressProblem(column, value)
    case "text":
      return textProblem(value, maxLengthOf(column) ?? COLUMN_TEXT_MAX, "a text")
  }
}

/**
 * Une date et heure ISO 8601 avec fuseau, en UTC `…Z` (`datetime-patterns.md § Dates`) ; tout autre
 * texte tel quel : une valeur rangée (AC3) comme une date de provenance servie (AC13).
 */
export function utcText(value: string): string {
  const instant = instantOf(value)
  return instant === null ? value : new Date(instant).toISOString()
}

/** La forme rangée d'une valeur conforme : une date et heure passe en UTC `…Z` (AC3), lue dans `zone` sans son fuseau ; le reste tel quel. */
export function normalizeValue(column: TableColumn, value: CellValue, zone?: Zone | null): CellValue {
  if (column.type !== "datetime") return value
  const read = readDate("datetime", value, { zone })
  return "value" in read ? read.value : value
}

// ------------------------------------------------------------------------------ Cellules d'une ligne

/** Un bloc `row` lu (E01-S06 § Contrat, 1) : clé en texte, `data` et `provenance` non contrôlés en base. */
export type RowBlock = {
  key: string
  data: unknown
  provenance: unknown
  revision: number
  claimed_by: string | null
  claimed_by_user: string | null
  lease_until: string | null
  /** Réservations depuis la dernière écriture, celle en cours comprise. */
  unwritten_claims: number
}

// Les cellules d'une ligne et sa clé typée vivent dans `schemas/csv.ts`, que la page publique lit aussi (E11-S05,
// portage-ecrans.md § 6) ; les services les lisent toujours ici.
export { keyValue, rowCells }

// ------------------------------------------------------------------------------- Chargement (AC4)

export type LoadedTable = { node: NodeRow; header: TableHeader; level: AccessLevel; movedFrom: string | null; movedAt: string | null }

/** Tableaux nommés au plus dans le refus d'un tableau inconnu, après le filtre des niveaux (HN-E01S07-8). */
const TABLES_LISTED = 20

const KIND_NAMES: Record<string, string> = { page: "a page", procedure: "a procedure", context: "a Contexte" }

/** Refus d'un tableau jamais publié (AC4) ; `read` le sert en corps (AC18). */
export function noHeaderMessage(path: string, prefix: string): string {
  return `Table ${path} has no published header yet: its owner publishes it with ${prefix}_write.`
}

/**
 * L'en-tête publié d'un tableau (`nodes.meta`) ; `missing` pour un tableau jamais publié (révision 0 ou
 * en-tête vide, E07-S04). Un en-tête publié invalide (semé par la clé service) → `internal`, le
 * problème au log du serveur (N13).
 */
export function publishedHeader(node: NodeRow): { header: TableHeader } | { missing: true } {
  if (node.revision === 0 || node.meta === null || (isRecord(node.meta) && Object.keys(node.meta).length === 0)) return { missing: true }
  const parsed = parseTableHeader(node.meta)
  if ("header" in parsed) return parsed
  console.error(`[platform] tables: invalid published header of ${node.path}:`, boundedList(parsed.problems, "; "))
  throw new PlatformError("internal", "Internal error.")
}

/** Une page des tableaux de l'organisation, par chemin, après `after` (face SQL, E01-S10). */
async function tablesPage(db: PlatformDb, orgId: string, after: string | null): Promise<{ id: string; path: string }[]> {
  return inTransaction(db, "tables: readable tables", (sql) => sql<{ id: string; path: string }[]>`
      select id, path from platform.nodes
       where org_id = ${orgId} and kind = ${"table"} and (${after}::text is null or path > ${after})
       order by path
       limit ${READ_PAGE_ROWS}`)
}

/**
 * Les 20 premiers tableaux lisibles, par chemin : pages de `READ_PAGE_ROWS` ordonnées par chemin,
 * niveaux par lot (`nodeLevels`, au seuil de la lecture), jusqu'à 20 gardés ou une page courte.
 */
async function readableTables(db: PlatformDb, identity: Identity): Promise<string[]> {
  const readable: string[] = []
  let after: string | null = null
  for (;;) {
    const data = await tablesPage(db, identity.org.id, after)
    // Un filtre de liste compare `nodeLevels` à 1 seulement (`security-patterns.md § Droits dans le service`).
    const levels = await nodeLevels(db, identity, data.map((row) => row.id))
    readable.push(...data.filter((row) => (levels.get(row.id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read).map((row) => row.path))
    if (readable.length >= TABLES_LISTED || data.length < READ_PAGE_ROWS) return readable.slice(0, TABLES_LISTED)
    after = data[data.length - 1].path
  }
}

async function unknownTable(db: PlatformDb, identity: Identity, path: string): Promise<PlatformError> {
  const tables = await readableTables(db, identity)
  const listed = tables.length > 0 ? `Tables you can read: ${tables.join(", ")}. Use ${identity.org.prefix}_find with type table for more.` : "You cannot read any table here."
  return new PlatformError("not_found", `Unknown table ${path}. ${listed}`)
}

/**
 * Le tableau d'un chemin, son en-tête publié et le niveau de l'appelant (AC4), décidés avant toute
 * lecture de lignes : `findNode` (organisation de l'identité, niveau d'`access.ts`, alias dès
 * E03-S07) ; niveau 0 comme chemin inconnu → `not_found` qui liste les tableaux lisibles ; autre
 * genre → `invalid_arguments` ; jamais publié → `conflict`.
 */
export async function loadTable(context: { db: PlatformDb; identity: Identity }, path: string): Promise<LoadedTable> {
  const { db, identity } = context
  const wanted = path.trim()
  const found = await findNode(db, identity, wanted)
  if (!found) throw await unknownTable(db, identity, wanted)
  const { node } = found
  const prefix = identity.org.prefix
  if (node.kind !== "table") {
    throw new PlatformError("invalid_arguments", `${node.path} is ${KIND_NAMES[node.kind] ?? `a ${node.kind}`}, not a table. Read it with ${prefix}_read.`)
  }
  const published = publishedHeader(node)
  if ("missing" in published) throw new PlatformError("conflict", noHeaderMessage(node.path, prefix))
  return { node, header: published.header, level: found.level, movedFrom: found.movedFrom, movedAt: found.movedAt }
}
