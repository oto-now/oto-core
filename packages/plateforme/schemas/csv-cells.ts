// Les cellules d'un import (E10-S01, AC-b2, AC-b4) : la lecture d'une cellule selon le type de sa colonne, la
// déduction des types et de la clé d'un tableau, le contrôle de tout un import (`checkImport`) et ses refus servis
// au modèle. Fonctions pures, partagées par le dialogue de l'écran, `table.import`, la conversion d'un tableau
// simple et le service `importRows`, qui rejoue le contrôle sur chaque lot. Fichier à part de `csv.ts` pour la
// borne de 300 lignes d'ESLint.
//
// Chaque cellule se lit en temps linéaire : des expressions ancrées dont chaque caractère n'a qu'une lecture
// (`security-patterns.md § Validation des inputs`).
import { chars } from "./blocks"
import { finished } from "./steps"
import { isDateType, readDate, spanOf, zoneOf, type ClockChange, type DateType, type ReadIn, type Zone } from "./table-dates"
import { IMPORT_CELL_MAX, IMPORT_COLUMNS_MAX, IMPORT_ROWS_MAX, LINK_PATTERN } from "./table-write"
import { COLUMN_TEXT_MAX, isEmail, KEY_COLUMN_TYPES, maxLengthOf, ROW_KEY_MAX, tableColumnSchema, type CellValue, type ColumnType } from "./tables"

const count = (value: number) => value.toLocaleString("en-US")

/** Une valeur citée : coupée à 50 caractères (par point de code), entre guillemets. */
function quote(value: string): string {
  const points = Array.from(value.slice(0, 200))
  return JSON.stringify(points.length > 50 ? `${points.slice(0, 49).join("")}…` : points.join(""))
}

/** Une colonne lue ou écrite par un import : celle d'un en-tête de tableau, ou déduite (`inferTable`). */
export type ImportColumn = { name: string; label?: string; type: ColumnType; options?: string[]; max_length?: number }

/** `dayFirst`, `inZone`, `clock` : ceux de `readDate`. `expected` d'une colonne `date` ou `datetime` est une phrase (`readDate`), pas un nom. */
export type CellRead = { value: CellValue; dayFirst?: true; inZone?: true } | { empty: true } | { expected: string; clock?: ClockChange }

const BOOLEANS = new Map<string, boolean>([
  ["true", true],
  ["false", false],
  ["vrai", true],
  ["faux", false],
  ["oui", true],
  ["non", false],
  ["yes", true],
  ["no", false],
])

/** `1234`, `-12.5`, `12,5` ; jamais un zéro suivi d'un chiffre en tête (`01000` reste un code, HN-E10S01-28). */
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:([.,])\d+)?$/
/** `1 234,5` : groupes de trois séparés par une espace, une espace insécable ou une fine insécable, virgule décimale. */
const GROUPED_NUMBER = /^-?[1-9]\d{0,2}(?:[ \u00A0\u202F]\d{3})+(?:,\d+)?$/

/** Un nombre écrit, et son séparateur décimal (`null` : entier). */
function numberOf(text: string): { value: number; decimal: "." | "," | null } | null {
  const plain = PLAIN_NUMBER.exec(text)
  if (!plain && !GROUPED_NUMBER.test(text)) return null
  const value = Number(text.replace(/[ \u00A0\u202F]/g, "").replace(",", "."))
  if (!Number.isFinite(value)) return null
  const separator = plain ? plain[1] : text.includes(",") ? "," : undefined
  return { value, decimal: separator === "." || separator === "," ? separator : null }
}

/** Une colonne hors des dates, que `readDate` lit et refuse. */
type PlainColumn = ImportColumn & { type: Exclude<ColumnType, DateType> }

/** Ce qu'attend une colonne, dans les refus servis au modèle. */
function expectedOf(column: PlainColumn): string {
  switch (column.type) {
    case "bool":
      return "true or false"
    case "number":
      return "a number"
    case "email":
      return "an email address"
    case "url":
      return "a URL starting with http:// or https://"
    case "enum": {
      const options = column.options ?? []
      return `one of: ${options.slice(0, 20).join(", ")}${options.length > 20 ? ", …" : ""}`
    }
    case "text":
      return `a text of ${count(maxLengthOf(column) ?? COLUMN_TEXT_MAX)} characters at most`
  }
}

/** Une valeur d'un type exigé par une forme, `null` sinon. */
function typedValue(column: PlainColumn, text: string): CellValue | null {
  switch (column.type) {
    case "bool":
      return BOOLEANS.get(text.toLowerCase()) ?? null
    case "number":
      return numberOf(text)?.value ?? null
    case "enum":
      return (column.options ?? []).includes(text) ? text : null
    default: {
      const shaped = column.type === "email" ? isEmail(text) : column.type !== "url" || LINK_PATTERN.test(text)
      const fits = chars(text) <= (maxLengthOf(column) ?? COLUMN_TEXT_MAX) && shaped
      return fits ? text : null
    }
  }
}

/** Une date d'un CSV (`readDate`) ; un instant ISO reste tel qu'écrit, que l'écriture range en UTC (`normalizeValue`). */
function dateCell(type: DateType, text: string, zone: Zone | null | undefined): CellRead {
  const read = readDate(type, text, { csv: true, zone })
  if ("refusal" in read) return { expected: read.refusal, ...(read.clock ? { clock: read.clock } : {}) }
  if (!text.includes("/") && !read.inZone) return { value: text }
  return { value: read.value, ...(read.dayFirst ? { dayFirst: true } : {}), ...(read.inZone ? { inZone: true } : {}) }
}

/**
 * Une cellule lue selon le type de sa colonne (AC-b2) : vide (blancs seuls), sa valeur rangée, ou ce qu'elle
 * attendait. Un texte reste tel quel ; toute autre valeur se lit sans ses blancs de bord. `zone` : celui de `readDate`.
 */
export function readCell(column: ImportColumn, raw: string, zone?: Zone | null): CellRead {
  const trimmed = raw.trim()
  if (trimmed === "") return { empty: true }
  const { type } = column
  if (isDateType(type)) return dateCell(type, trimmed, zone)
  const plain = { ...column, type }
  const value = typedValue(plain, type === "text" ? raw : trimmed)
  return value === null ? { expected: expectedOf(plain) } : { value }
}

// ------------------------------------------------------------------------------------------ Déduction

/** Les types déduits, dans l'ordre où une colonne prend le premier auquel toutes ses cellules répondent (AC-b2). */
const INFERRED: readonly ColumnType[] = ["bool", "number", "date", "datetime", "email", "url"]

/** Des nombres dont les uns portent `.` et les autres `,` décimaux : la colonne reste un texte (AC-b2). */
function mixedDecimals(values: readonly string[]): boolean {
  const seen = new Set(values.map((value) => numberOf(value.trim())?.decimal ?? null))
  return seen.has(".") && seen.has(",")
}

/** La précision qu'une colonne déduite `date` ou `datetime` porte au moins une fois : des mois ou des années seuls n'en font pas une. */
const SHOWN = { date: "day", datetime: "instant" } as const

/** Des cellules qu'une colonne de ce type lit toutes, et qui le montrent (`SHOWN`) ; une heure double ou absente compte pour un instant, que le contrôle refuse en la nommant. */
function fitsColumn(type: ColumnType, cells: readonly string[], zone: Zone | null | undefined): boolean {
  let shown = !isDateType(type)
  for (const cell of cells) {
    const read = readCell({ name: "", type }, cell, zone)
    if ("empty" in read || ("expected" in read && !read.clock)) return false
    shown ||= "expected" in read || (isDateType(type) && spanOf(type, read.value)?.precision === SHOWN[type])
  }
  return shown
}

function* inferColumn(name: string, cells: readonly string[], zone: Zone | null | undefined): Generator<void, ImportColumn> {
  const values = cells.filter((cell) => cell.trim() !== "")
  for (const type of values.length === 0 ? [] : INFERRED) {
    if (fitsColumn(type, values, zone) && (type !== "number" || !mixedDecimals(values))) return { name, type }
    yield
  }
  const longest = values.reduce((most, value) => Math.max(most, chars(value)), 0)
  return longest > COLUMN_TEXT_MAX ? { name, type: "text", max_length: longest } : { name, type: "text" }
}

/** Les colonnes d'un tableau créé sans fuseau restées un texte, et qu'un fuseau aurait faites `datetime` : une heure au moins y est écrite sans le sien ; hors la clé, qui ne peut pas l'être. */
export function zonelessColumns({ columns, key }: InferredTable, rows: readonly (readonly string[])[]): string[] {
  const zone = zoneOf("UTC")
  return columns.flatMap(({ name, type }, index) => {
    const cells = type === "text" && name !== key ? rows.map((row) => row[index] ?? "").filter((cell) => cell.trim() !== "") : []
    return fitsColumn("datetime", cells, zone) ? [name] : []
  })
}

/** « Created as text because their times have no time zone: vu. » */
export const zonelessText = (names: readonly string[]): string => `Created as text because their times have no time zone: ${names.join(", ")}.`

/**
 * La clé d'une ligne telle que l'import la compare : sans blancs de bord, un nombre en écriture canonique, une date en
 * ISO (`29/09/2026` et `2026-09-29` désignent la même ligne, FB-0014 ; `2026-09`, une autre).
 */
function keyText(column: ImportColumn, raw: string): string {
  const read = readCell(column, raw)
  return "value" in read && (typeof read.value === "number" || column.type === "date") ? String(read.value) : raw.trim()
}

/** Une clé que le service range (`rowKey`) : 200 caractères au plus, sans caractère de contrôle. */
const keyProblem = (key: string): string | null =>
  chars(key) > ROW_KEY_MAX ? `a key of ${count(ROW_KEY_MAX)} characters at most` : /\p{Cc}/u.test(key) ? "a key without control characters" : null

/** Les types d'une clé proposée : ceux d'une clé (`KEY_COLUMN_TYPES`) sauf `url`, qui ne se propose pas. */
const PROPOSED_KEY_TYPES: readonly ColumnType[] = KEY_COLUMN_TYPES.filter((type) => type !== "url")

/** Un nombre à virgule ne se propose jamais comme clé (FB-0014) : une colonne `number` n'y prétend qu'en entiers. */
const decimalsIn = (column: ImportColumn, cells: readonly string[]) => column.type === "number" && cells.some((cell) => (numberOf(cell.trim())?.decimal ?? null) !== null)

/**
 * La colonne clé proposée (AC-b2) : la première, dans l'ordre, de type `text`, `number` entier, `email` ou `date`
 * (FB-0014), dont toutes les valeurs sont présentes, distinctes une fois lues et rangeables comme clé ; `null` sinon.
 */
function* proposedKey(columns: readonly ImportColumn[], rows: readonly (readonly string[])[]): Generator<void, string | null> {
  for (const [index, column] of columns.entries()) {
    yield
    if (rows.length === 0 || !PROPOSED_KEY_TYPES.includes(column.type) || decimalsIn(column, rows.map((row) => row[index] ?? ""))) continue
    const keys = rows.map((row) => keyText(column, row[index] ?? ""))
    if (keys.every((key) => key !== "" && keyProblem(key) === null) && new Set(keys).size === keys.length) return column.name
  }
  return null
}

export type InferredTable = { columns: ImportColumn[]; key: string | null }

/**
 * Une colonne et son libellé : l'en-tête sans ses blancs de bord (« Montant estimé » pour `montant_estime`), quand il
 * diffère du nom et que `tableColumnSchema` l'admet (1 à 100 caractères) ; sinon aucun, l'écran montre le nom.
 */
function withLabel(column: ImportColumn, header: string | undefined): ImportColumn {
  const label = tableColumnSchema.shape.label.safeParse(header)
  return label.success && label.data !== undefined && label.data !== column.name ? { ...column, label: label.data } : column
}

/**
 * Les types, les libellés et la clé d'un tableau tirés de ses lignes et de son en-tête (AC-b2) ; `enum` n'est jamais
 * déduit (HN-E10S01-3). `names` vient de `columnNames(headers)` ; l'écran, `table.import`, le dépôt par lien et la
 * conversion d'un tableau simple tirent ainsi les mêmes colonnes d'un même fichier. `headers` est facultatif parce
 * que `./schemas` l'exporte et que le paquet ne fait qu'ajouter (ADR-006) : sans lui, aucun libellé. `zone` : celui de
 * `readDate` ; sans fuseau, une colonne d'heures qui n'ont pas le leur reste un texte.
 */
export function inferTable(rows: readonly (readonly string[])[], names: readonly string[], headers: readonly string[] = [], zone?: Zone | null): InferredTable {
  return finished(inferTableSteps(rows, names, headers, zone))
}

/** `inferTable` par étapes, pour un serveur qui répond à d'autres entre deux. */
export function* inferTableSteps(rows: readonly (readonly string[])[], names: readonly string[], headers: readonly string[] = [], zone?: Zone | null): Generator<void, InferredTable> {
  const columns: ImportColumn[] = []
  for (const [index, name] of names.entries()) columns.push(withLabel(yield* inferColumn(name, rows.map((row) => row[index] ?? ""), zone), headers[index]))
  return { columns, key: yield* proposedKey(columns, rows) }
}

// ------------------------------------------------------------------------------------------- Contrôle

/**
 * Un problème d'un import (AC-b4) : `value`, une cellule hors de son type ; `key`, une clé vide, en double ou
 * que le service ne range pas ; `cells`, une ligne dont le nombre de cellules diffère de l'en-tête ;
 * `key_missing`, la colonne clé absente de l'en-tête. `expected`, en anglais, est servi au modèle ; l'écran écrit
 * sa phrase par `kind`, `type` et `first`.
 */
export type ImportProblem = {
  kind: "value" | "key" | "cells" | "key_missing"
  line: number | null
  column: string | null
  value: string
  expected: string
  /** Le type de la colonne d'une valeur refusée. */
  type?: ColumnType
  /** Pour une clé en double, la ligne qui la porte déjà. */
  first?: number
  /** Pour une heure double ou absente, ce que le changement d'heure en fait. */
  clock?: ClockChange
}

export type ImportPlan = {
  columns: readonly ImportColumn[]
  key: string
  /** La colonne de chaque cellule d'une ligne, par rang ; `null` : ignorée (inconnue, ou l'état d'une file). */
  names: readonly (string | null)[]
  rows: readonly (readonly string[])[]
  /** La ligne du texte où commence chaque ligne (`parseCsv`) ; sans elles, son rang + 2 (l'en-tête est la ligne 1). */
  lines?: readonly number[]
  /**
   * Le service, dans un tableau existant : une date illisible peut être le texte rangé. Son problème suit alors la
   * ligne (`dates`), jusqu'à la lecture des lignes ; l'écran, qui ne les connaît pas, le refuse aussitôt.
   */
  storedDates?: boolean
  /** Le fuseau des heures écrites sans le leur (`readDate`). */
  zone?: Zone | null
}

/** Une date dont le texte n'est pas la valeur lue : ce qui est écrit, sa valeur si elle est lue jour d'abord, si elle l'est dans le fuseau de l'appel, ou son problème. */
export type DateCell = { column: string; text: string; value?: string; inZone?: true; problem?: ImportProblem }

/** Une ligne contrôlée : sa clé telle que l'import la compare, et ses valeurs rangées par colonne. */
export type ImportRow = { line: number; key: string; values: Record<string, CellValue> }

/** Une borne dépassée (AC-b4) : laquelle, que la consigne du refus suit, et sa mesure. */
export type ImportBound = { bound: "lines" | "columns" | "cell"; text: string }

/** `dates` : les dates à comparer au texte rangé, par rang de `rows`. */
export type CheckedImport = { tooLarge: ImportBound | null; problems: ImportProblem[]; rows: ImportRow[]; dates: DateCell[][] }

/** Les bornes d'un import (AC-b4) : lignes, colonnes, caractères d'une cellule ; `null` en deçà. */
export function boundsProblem(plan: Pick<ImportPlan, "names" | "rows" | "lines">): ImportBound | null {
  if (plan.rows.length > IMPORT_ROWS_MAX) return { bound: "lines", text: `${count(plan.rows.length)} lines; ${count(IMPORT_ROWS_MAX)} at most per import` }
  if (plan.names.length > IMPORT_COLUMNS_MAX) return { bound: "columns", text: `${count(plan.names.length)} columns; ${count(IMPORT_COLUMNS_MAX)} at most` }
  const at = plan.rows.findIndex((row) => row.some((cell) => cell.length > IMPORT_CELL_MAX && chars(cell) > IMPORT_CELL_MAX))
  if (at === -1) return null
  return { bound: "cell", text: `line ${plan.lines?.[at] ?? at + 2}: a cell of more than ${count(IMPORT_CELL_MAX)} characters; ${count(IMPORT_CELL_MAX)} at most` }
}

type RowCheck = { byName: ReadonlyMap<string, ImportColumn>; keyIndex: number; seen: Map<string, number>; problems: ImportProblem[]; storedDates: boolean; zone: Zone | null | undefined }

/** Une ligne en cours de contrôle : sa place et ses dates. */
type RowAt = { line: number; dates: DateCell[] }

/** La valeur d'une cellule (AC-b2) ; `null` : vide, ou une date à comparer au texte rangé (`storedDates`) ; `undefined` : refusée. */
function valueOf(check: RowCheck, column: ImportColumn, raw: string, at: RowAt): CellValue | null | undefined {
  const read = readCell(column, raw, check.zone)
  if ("empty" in read) return null
  if ("expected" in read) {
    const problem: ImportProblem = { kind: "value", line: at.line, column: column.name, value: raw, expected: read.expected, type: column.type, ...(read.clock ? { clock: read.clock } : {}) }
    if (check.storedDates && isDateType(column.type)) {
      at.dates.push({ column: column.name, text: raw, problem })
      return null
    }
    check.problems.push(problem)
    return undefined
  }
  // Un texte rangé hors type se reconnaît à ce qui est écrit, blancs de bord compris, jamais à ce qui s'y lit.
  if (isDateType(column.type) && read.value !== raw) {
    at.dates.push({ column: column.name, text: raw, ...(read.dayFirst ? { value: String(read.value) } : {}), ...(read.inZone ? { inZone: true } : {}) })
  }
  return read.value
}

/** La clé d'une ligne (AC-b4) : présente, du type de sa colonne, rangeable, jamais deux fois ; `null` et son problème sinon. */
function rowKeyOf(check: RowCheck, plan: ImportPlan, raw: string, at: RowAt): { key: string; value: CellValue } | null {
  const column = check.byName.get(plan.key)
  if (!column) return null
  const refuse = (problem: Omit<ImportProblem, "line" | "column" | "value">): null => {
    check.problems.push({ line: at.line, column: plan.key, value: raw, ...problem })
    return null
  }
  if (raw.trim() === "") return refuse({ kind: "key", expected: "a key: every line needs one" })
  const value = valueOf(check, column, raw, at)
  if (value === undefined) return null
  const key = keyText(column, raw)
  const invalid = keyProblem(key)
  if (invalid !== null) return refuse({ kind: "key", expected: invalid })
  const first = check.seen.get(key)
  if (first !== undefined) return refuse({ kind: "key", expected: `a key: line ${first} has it already`, first })
  check.seen.set(key, at.line)
  return { key, value: value ?? key }
}

function checkRow(check: RowCheck, plan: ImportPlan, row: readonly string[], at: RowAt): ImportRow | null {
  if (row.length !== plan.names.length) {
    check.problems.push({ kind: "cells", line: at.line, column: null, value: String(row.length), expected: String(plan.names.length) })
    return null
  }
  const values: Record<string, CellValue> = {}
  let valid = true
  plan.names.forEach((name, index) => {
    const column = name === null || index === check.keyIndex ? undefined : check.byName.get(name)
    if (!column) return
    const value = valueOf(check, column, row[index], at)
    if (value === undefined) valid = false
    else if (value !== null) values[column.name] = value
  })
  const key = rowKeyOf(check, plan, row[check.keyIndex], at)
  if (!key || !valid) return null
  return { line: at.line, key: key.key, values: { ...values, [plan.key]: key.value } }
}

/**
 * Le contrôle de tout un import (AC-b4) : ses bornes d'abord (`tooLarge`), puis chaque ligne, dans l'ordre : le
 * nombre de ses cellules, chaque valeur lue selon le type de sa colonne (`readCell`), sa clé. L'écran le joue sur
 * tout le fichier avant d'envoyer, le service sur chaque lot avant d'en écrire une ligne ; rien ne s'écrit tant
 * qu'il rend un problème.
 */
export function checkImport(plan: ImportPlan): CheckedImport {
  return finished(checkImportSteps(plan))
}

/** Lignes contrôlées par étape. */
const ROWS_PER_STEP = 50

/** `checkImport` par étapes, pour un serveur qui répond à d'autres entre deux. */
export function* checkImportSteps(plan: ImportPlan): Generator<void, CheckedImport> {
  const tooLarge = boundsProblem(plan)
  if (tooLarge !== null) return { tooLarge, problems: [], rows: [], dates: [] }
  const keyIndex = plan.names.indexOf(plan.key)
  if (keyIndex === -1) {
    return { tooLarge: null, problems: [{ kind: "key_missing", line: null, column: plan.key, value: "", expected: "the key column" }], rows: [], dates: [] }
  }
  const check: RowCheck = { byName: new Map(plan.columns.map((column) => [column.name, column])), keyIndex, seen: new Map(), problems: [], storedDates: plan.storedDates === true, zone: plan.zone }
  const rows: ImportRow[] = []
  const dates: DateCell[][] = []
  for (const [index, row] of plan.rows.entries()) {
    if (index % ROWS_PER_STEP === 0) yield
    const at: RowAt = { line: plan.lines?.[index] ?? index + 2, dates: [] }
    const checked = checkRow(check, plan, row, at)
    if (!checked) continue
    rows.push(checked)
    dates.push(at.dates)
  }
  return { tooLarge: null, problems: check.problems, rows, dates }
}

/** Problèmes cités au plus dans un refus servi au modèle, puis « and <n> more » (AC-c1). */
const PROBLEMS_SHOWN = 10

function problemText(problem: ImportProblem): string {
  if (problem.kind === "cells") return `line ${problem.line}: ${problem.value} cells; the header line has ${problem.expected}`
  if (problem.kind === "key_missing") return `column ${problem.column}: missing from the header line; it is the key of the table`
  // Le refus d'une date est une phrase (`readDate`), qui dit déjà l'heure double ou absente ; celui d'un autre type, un nom.
  if (problem.type !== undefined && isDateType(problem.type)) return `line ${problem.line}, column ${problem.column}: ${problem.expected}${problem.clock ? "" : ` (not ${quote(problem.value)})`}`
  return `line ${problem.line}, column ${problem.column}: ${quote(problem.value)} is not ${problem.expected}`
}

/** « line 4, column montant: "12 abc" is not a number; … and 3 more » : dix problèmes au plus (AC-c1). */
export function importProblemsText(problems: readonly ImportProblem[]): string {
  const more = problems.length - PROBLEMS_SHOWN
  return `${problems.slice(0, PROBLEMS_SHOWN).map(problemText).join("; ")}${more > 0 ? ` and ${more} more` : ""}`
}

/** Les dates à barres qui ont un jour, lu d'abord : combien, et la première. */
export type DayFirst = { count: number; text: string; value: string }

/** Ce qu'un import a lu jour d'abord ; `null` sans aucune date à barres qui a un jour. */
export function dayFirstOf(dates: readonly (readonly DateCell[])[]): DayFirst | null {
  const read = dates.flat().flatMap(({ text, value }) => (value === undefined ? [] : [{ text: text.trim(), value }]))
  return read.length === 0 ? null : { count: read.length, ...read[0] }
}

/** Ce qu'un import a lu dans le fuseau de l'appel ; `null` sans aucune heure écrite sans le sien. */
export function readInOf(dates: readonly (readonly DateCell[])[], zone: Zone | null | undefined): ReadIn | null {
  const read = dates.reduce((sum, cells) => sum + cells.filter(({ inZone }) => inZone).length, 0)
  return zone && read > 0 ? { time_zone: zone.name, count: read } : null
}

/** « Read day first: 2 value(s), e.g. 04/09/2026 → 2026-09-04. » */
export function dayFirstText({ count: read, text, value }: DayFirst): string {
  return `Read day first: ${count(read)} value(s), e.g. ${text} → ${value}.`
}
