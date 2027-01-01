// Une seule grammaire de filtre (E07-S01, AC8, AC10 ; H95, N3, N4) : validée contre l'en-tête, typée
// par la colonne, évaluée sur les cellules d'une ligne ; partagée par `table.rows`, `table.aggregate`,
// `table.claim` (E07-S02) et la grille (E07-S03). Sans elle, pas de filtre typé : `True` pour `true`
// rendait 0 ligne au lieu de 29, `in: []` rendait tout le tableau (#353).
//
// Repris d'Oto (`db/query.py` l. 34-387) : `{col: val}` ou `{col: {op: val}}`, 30 clauses, opérateurs,
// refus de `in: []` et de `null`, `ne` qui garde les cellules vides (`IS DISTINCT FROM`). Retiré : les
// filtres sur colonnes liste (`contacts[].attr`), les colonnes libres hors schéma, un seul opérateur
// par colonne (ici, plusieurs : ET).
import {
  FILTER_OPERATORS,
  MAX_FILTER_CLAUSES,
  MAX_IN_VALUES,
  normalizeTitle,
  nullInFilterMessage,
  tooManyInValuesMessage,
  unknownOperatorMessage,
  type CellValue,
  type ColumnType,
  type FilterOperator,
  type TableColumn,
  type TableHeader,
} from "../../schemas"
import { boundRefusal, isDateType, spanOf, type DateSpan } from "../../schemas/table-dates"
import type { LeftOutRows } from "../../schemas/table-screen"
import { isRecord } from "../../schemas/tables"
import { boundedList } from "../errors"
import { hasToken } from "../pseudonym/arguments"
import { columnOf } from "./header"
import { shown, valueProblem } from "./meta"

/** Une valeur comparable : texte sans casse ni accent, nombre, booléen (N3), ou ce qu'une date désigne (`spanOf`), avec son texte. */
type Compared =
  | { kind: "text"; value: string }
  | { kind: "number"; value: number }
  | { kind: "span"; value: DateSpan; text: string }
  | { kind: "bool"; value: boolean }

/**
 * `masked` : quand une valeur de la clause porte un jeton (pseudonymisation), la cellule se compare pseudonymisée, dans
 * l'espace où l'assistant l'a lue (« client#… » égale « Camille Dupré »).
 */
export type FilterClause = { column: TableColumn; op: FilterOperator; values: Compared[]; masked?: (text: string) => string }

const TEXT_TYPES: readonly ColumnType[] = ["text", "email", "url", "enum"]
const ORDERED_TYPES: readonly ColumnType[] = ["number", "date", "datetime"]

/** Types qui prennent un opérateur ; absent : tous (`eq`, `ne`, `empty`, `not_empty`). */
const APPLIES: Partial<Record<FilterOperator, readonly ColumnType[]>> = {
  contains: TEXT_TYPES,
  in: [...TEXT_TYPES, ...ORDERED_TYPES],
  gt: ORDERED_TYPES,
  gte: ORDERED_TYPES,
  lt: ORDERED_TYPES,
  lte: ORDERED_TYPES,
}

/** « number, date and datetime ». */
function listText(items: readonly string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items.join("")
}

function article(type: ColumnType): string {
  return type === "enum" || type === "email" ? "an" : "a"
}

/**
 * « Unknown column(s): couleur. Columns: entreprise, contact, … » (AC8) : les noms inconnus bornés à
 * 20 (`boundedList`), leur nombre n'étant borné nulle part avant ; les colonnes, 100 au plus (en-tête).
 */
export function unknownColumnsMessage(header: TableHeader, unknown: readonly string[]): string {
  return `Unknown column(s): ${boundedList([...new Set(unknown)])}. Columns: ${header.columns.map((column) => column.name).join(", ")}.`
}

/** Les noms qui ne sont pas des colonnes déclarées, dans l'ordre, sans doublon. */
export function unknownColumns(header: TableHeader, names: readonly string[]): string[] {
  return [...new Set(names.filter((name) => !columnOf(header, name)))]
}

/** La valeur comparable d'une cellule, pseudonymisée par `masked` s'il est donné ; `null` pour une valeur hors type (semée par la clé service). */
export function comparedCell(column: TableColumn, cell: CellValue, masked?: (text: string) => string): Compared | null {
  if (TEXT_TYPES.includes(column.type)) return typeof cell === "string" ? { kind: "text", value: normalizeTitle(masked ? masked(cell) : cell) } : null
  if (column.type === "number") return typeof cell === "number" ? { kind: "number", value: cell } : null
  if (column.type === "bool") return typeof cell === "boolean" ? { kind: "bool", value: cell } : null
  const span = isDateType(column.type) ? spanOf(column.type, cell) : null
  return span && { kind: "span", value: span, text: String(cell) }
}

/** La valeur d'un filtre, typée par la colonne (N4), ou le problème à dire. */
function filterValue(column: TableColumn, value: unknown): { compared: Compared } | { problem: string } {
  const typeProblem = (problem: string) => ({ problem: `${column.name} is ${article(column.type)} ${column.type} column: ${problem}.` })
  if (column.type === "enum") {
    const option = typeof value === "string" ? (column.options ?? []).find((candidate) => normalizeTitle(candidate) === normalizeTitle(value)) : undefined
    return option === undefined ? typeProblem(`expected one of: ${(column.options ?? []).join(", ")}`) : { compared: { kind: "text", value: normalizeTitle(option) } }
  }
  if (TEXT_TYPES.includes(column.type)) {
    return typeof value === "string" ? { compared: { kind: "text", value: normalizeTitle(value) } } : typeProblem(`expected a text (not ${JSON.stringify(value)})`)
  }
  // Une borne de date prend plus de formes qu'une écriture : `valueProblem` ne la juge pas.
  const problem = isDateType(column.type) ? null : valueProblem(column, value)
  if (problem !== null) return typeProblem(problem)
  const compared = comparedCell(column, value as CellValue)
  if (compared) return { compared }
  return typeProblem(isDateType(column.type) ? `${boundRefusal(column.type, value)} (not ${shown(value)})` : `expected ${column.type}`)
}

type RawClause = { column: TableColumn; op: string; value: unknown }

/** Les clauses brutes d'une colonne : `{col: valeur}` vaut `eq` ; `{col: {op: valeur}}`, une par opérateur. */
function rawClauses(column: TableColumn, spec: unknown, problems: string[]): RawClause[] {
  if (spec === null) {
    problems.push(nullInFilterMessage(column.name))
    return []
  }
  if (Array.isArray(spec)) {
    problems.push(`${column.name}: a list is not a value; use {"${column.name}": {"in": [...]}}.`)
    return []
  }
  if (!isRecord(spec)) return [{ column, op: "eq", value: spec }]
  const entries = Object.entries(spec)
  if (entries.length === 0) problems.push(`No operator given for ${column.name}. Operators: ${FILTER_OPERATORS.join(", ")}.`)
  return entries.map(([op, value]) => ({ column, op, value }))
}

function isOperator(op: string): op is FilterOperator {
  const known: readonly string[] = FILTER_OPERATORS
  return known.includes(op)
}

/** Une clause brute contrôlée : opérateur connu et permis par le type, valeurs typées (AC8). */
function checkClause(raw: RawClause): FilterClause | string[] {
  const { column, op, value } = raw
  if (!isOperator(op)) return [unknownOperatorMessage([op], column.name)]
  if (value === null) return [nullInFilterMessage(column.name)]
  const types = APPLIES[op]
  if (types && !types.includes(column.type)) return [`${op} applies to ${listText(types)} columns; ${column.name} is ${column.type}.`]
  if (op === "empty" || op === "not_empty") {
    return value === true ? { column, op, values: [] } : [`${op} takes true: {"${column.name}": {"${op}": true}}.`]
  }
  if (op === "contains") {
    return typeof value === "string" && value.trim() !== ""
      ? { column, op, values: [{ kind: "text", value: normalizeTitle(value) }] }
      : [`contains takes a text of one character at least: ${column.name}.`]
  }
  const values = op === "in" ? value : [value]
  if (!Array.isArray(values)) return [`in takes a list of values, e.g. {"${column.name}": {"in": [...]}}.`]
  if (values.length === 0) return [`in needs at least one value (an empty list would match nothing): ${column.name}.`]
  if (values.length > MAX_IN_VALUES) return [tooManyInValuesMessage(values.length, column.name)]
  if (values.includes(null)) return [nullInFilterMessage(column.name)]
  const typed = values.map((item) => filterValue(column, item))
  const problems = typed.flatMap((item) => ("problem" in item ? [item.problem] : []))
  return problems.length > 0 ? [...new Set(problems)] : { column, op, values: typed.flatMap((item) => ("compared" in item ? [item.compared] : [])) }
}

/**
 * Le filtre validé contre l'en-tête (AC8) : clauses typées, ou la liste de ses problèmes (colonne
 * inconnue, `null`, opérateur inconnu ou d'un autre type, valeur mal typée, `in` vide, plus de 30
 * clauses). Reçoit l'entrée brute : une vue rangée en base (E07-S03) n'est passée par aucun schéma.
 */
export function parseFilter(filter: unknown, header: TableHeader, masked?: (text: string) => string): { clauses: FilterClause[] } | { problems: string[] } {
  if (filter === undefined) return { clauses: [] }
  if (!isRecord(filter)) return { problems: ['filter: expected an object, e.g. {"ville": "Valbrune"}.'] }
  const unknown = unknownColumns(header, Object.keys(filter))
  const problems = unknown.length > 0 ? [unknownColumnsMessage(header, unknown)] : []
  const raw = Object.entries(filter).flatMap(([name, spec]) => {
    const column = columnOf(header, name)
    return column ? rawClauses(column, spec, problems) : []
  })
  if (raw.length > MAX_FILTER_CLAUSES) problems.push(`Too many filter clauses (${raw.length}): ${MAX_FILTER_CLAUSES} at most.`)
  const clauses: FilterClause[] = []
  for (const checked of raw.map(checkClause)) {
    if (Array.isArray(checked)) problems.push(...checked)
    else clauses.push(masked && checked.values.some((value) => value.kind === "text" && hasToken(value.value)) ? { ...checked, masked } : checked)
  }
  return problems.length > 0 ? { problems: [...new Set(problems)] } : { clauses }
}

type BoundOp = "gt" | "gte" | "lt" | "lte"

const CONTRARY: Record<BoundOp, BoundOp> = { gt: "lte", gte: "lt", lt: "gte", lte: "gt" }

/** Une valeur face à une borne : elle répond quand tout ce qu'elle peut désigner répond (`docs/conception/tableaux.md § Dates et instants`) ; un nombre ne désigne que lui. */
function within(op: BoundOp, a: Compared, b: Compared): boolean {
  const [cell, bound] = [a, b].map(({ value }) => (typeof value === "object" ? value : { start: Number(value), end: Number(value) }))
  if (op === "gt") return cell.start > bound.end
  if (op === "gte") return cell.start >= bound.start
  if (op === "lt") return cell.end < bound.start
  return cell.end <= bound.end
}

function equal(a: Compared, b: Compared): boolean {
  if (a.kind === "span" && b.kind === "span") return within("gte", a, b) && within("lte", a, b)
  return a.kind === b.kind && a.value === b.value
}

/** Ce qu'une clause dit d'une ligne ; `unsure` : une date trop peu précise pour que la borne la classe, ni d'un côté ni de l'autre. */
function clauseAnswer(cells: ReadonlyMap<string, CellValue>, clause: FilterClause): boolean | "unsure" {
  const cell = cells.get(clause.column.name)
  if (clause.op === "empty") return cell === undefined
  if (clause.op === "not_empty") return cell !== undefined
  const typed = cell === undefined ? null : comparedCell(clause.column, cell, clause.masked)
  const [first] = clause.values
  switch (clause.op) {
    case "ne":
      return typed === null || !equal(typed, first)
    case "eq":
    case "in":
      return typed !== null && clause.values.some((value) => equal(typed, value))
    case "contains":
      return typed?.kind === "text" && typed.value.includes(String(first.value))
    default:
      if (typed === null) return false
      return within(clause.op, typed, first) || (within(CONTRARY[clause.op], typed, first) ? false : "unsure")
  }
}

/** Une ligne répond à toutes les clauses (ET), une valeur hors type seulement à `ne` et `not_empty` ; `unsure` : aucune ne l'écarte, mais celle-ci, la première, ne sait pas la classer. */
function rowAnswer(cells: ReadonlyMap<string, CellValue>, clauses: readonly FilterClause[]): boolean | { unsure: FilterClause } {
  let unsure: FilterClause | null = null
  for (const clause of clauses) {
    const answer = clauseAnswer(cells, clause)
    if (answer === false) return false
    if (answer === "unsure") unsure ??= clause
  }
  return unsure === null || { unsure }
}

/** Clés nommées au plus parmi les lignes qu'une borne ne sait pas classer. */
const LEFT_OUT_KEYS = 10

/**
 * Les lignes qui répondent aux clauses et à `others` (les autres critères de l'appel), et celles que seule une borne trop
 * précise pour leur date a laissées dehors : par colonne et borne, chacune comptée une fois, à la première qui l'écarte.
 */
export function siftRows<T extends { cells: ReadonlyMap<string, CellValue> }>(
  entries: readonly T[],
  header: TableHeader,
  clauses: readonly FilterClause[],
  others: (entry: T) => boolean = () => true,
): { kept: T[]; leftOut: LeftOutRows[] } {
  const leftOut = new Map<string, LeftOutRows>()
  const kept = entries.filter((entry) => {
    const answer = rowAnswer(entry.cells, clauses)
    if (answer === false || !others(entry)) return false
    if (answer === true) return true
    const { column, values } = answer.unsure
    const bound = values[0].kind === "span" ? values[0].text : ""
    const id = JSON.stringify([column.name, bound])
    const group = leftOut.get(id) ?? { column: column.name, bound, count: 0, keys: [] }
    group.count += 1
    const key = entry.cells.get(header.key)
    if (group.keys.length < LEFT_OUT_KEYS && key !== undefined && typeof key !== "boolean") group.keys.push(key)
    leftOut.set(id, group)
    return false
  })
  return { kept, leftOut: [...leftOut.values()] }
}

/** Séparateur des cellules cherchées : ni lettre ni chiffre, aucun mot de `queryWords` ne l'enjambe. */
const CELL_SEPARATOR = "\n"

/**
 * `q` (AC10 ; E11-S01, AC-c1) : chaque mot (`queryWords`) se trouve, sans casse ni accent, dans l'une des
 * colonnes `text`, `email`, `url` ou `enum` ou dans la clé, dans n'importe quel ordre, au besoin dans des
 * cellules différentes. Chaque cellule est normalisée une fois par ligne (coût borné, § Sécurité de la story).
 */
export function matchesQuery(cells: ReadonlyMap<string, CellValue>, header: TableHeader, words: readonly string[]): boolean {
  return queryHits(cells, header, words) === words.length
}

/**
 * Le nombre de mots de `q` qu'une ligne porte, cherchés comme pour `matchesQuery` (E11-S19, AC-f1) : `match: "any"`
 * de `table.rows` garde les lignes qui en portent au moins un et les classe par ce nombre.
 */
export function queryHits(cells: ReadonlyMap<string, CellValue>, header: TableHeader, words: readonly string[]): number {
  const searched = header.columns.flatMap((column) => {
    if (!TEXT_TYPES.includes(column.type) && column.name !== header.key) return []
    const cell = cells.get(column.name)
    return cell !== undefined && typeof cell !== "boolean" ? [normalizeTitle(String(cell))] : []
  })
  const text = searched.join(CELL_SEPARATOR)
  return words.filter((word) => text.includes(word)).length
}
