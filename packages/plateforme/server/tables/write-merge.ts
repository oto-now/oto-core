// Clé répétée dans un appel de `table.write` (`docs/conception/tableaux.md` § Écrire : `table.write`) : ses
// occurrences fusionnent, dans l'ordre, avant toute écriture ; deux occurrences qui se contredisent refusent
// l'appel entier. Jouée par le service, seul à savoir quelle clé désigne une ligne (`rowKey`) et quand deux écritures
// d'une valeur sont la même (`sameValue`). Sans elle, la seconde occurrence écrirait par-dessus la première, et le
// compte rendu compterait deux lignes pour une.
import type { TableHeader } from "../../schemas"
import type { TableCellInput, TableRowWrite } from "../../schemas/table-write"
import { readDate, type Zone } from "../../schemas/table-dates"
import { isRecord } from "../../schemas/tables"
import { invalidInput } from "../errors"
import { columnOf } from "./header"
import { rowKey } from "./row-rules"
import { sameValue } from "./write-values"

/** Une ligne à écrire, et la place dans l'appel (depuis 0) des occurrences dont elle vient. */
export type MergedRow = { row: TableRowWrite; indexes: number[] }

type Value = Exclude<TableCellInput, object> | null
type Said = { op: "set"; value: Value } | { op: "clear" | "verified_empty" }

/** Ce qu'une ligne dit de chaque colonne qu'elle nomme. */
function saidBy(row: TableRowWrite): Map<string, Said> {
  return new Map<string, Said>([
    ...Object.entries(row.set ?? {}).map(([name, cell]) => [name, { op: "set", value: isRecord(cell) ? cell.value : cell }] as const),
    ...(row.clear ?? []).map((name) => [name, { op: "clear" }] as const),
    ...(row.verified_empty ?? []).map(({ column }) => [column, { op: "verified_empty" }] as const),
  ])
}

/** La place dans l'appel de l'occurrence qui nomme une colonne la première ; la première de toutes quand aucune ne la nomme. */
export function placeOf(rows: readonly TableRowWrite[], indexes: readonly number[], name: string): number {
  return indexes.find((index) => saidBy(rows[index]).has(name)) ?? indexes[0]
}

/** Deux valeurs d'une colonne qui n'en font qu'une ; la colonne clé se compare comme `key`, espaces de bord et `7` ou `"7"` compris (AC16). */
function sameSaid(header: TableHeader, name: string, first: Said, next: Said): boolean {
  if (first.op !== "set" || next.op !== "set") return first.op === next.op
  const column = columnOf(header, name)
  if (first.value === next.value) return true
  if (!column || first.value === null || next.value === null) return false
  if (name !== header.key) return sameValue(column, first.value, next.value)
  const [one, other] = [first.value, next.value].map((value) => rowKey(header, typeof value === "boolean" ? String(value) : value))
  return "key" in one && "key" in other && one.key === other.key
}

type Issue = { path: (string | number)[]; message: string }

/** Ce que la ligne `index` contredit des occurrences précédentes de sa clé, avec les rangs en cause (depuis 1). */
function contradictions(header: TableHeader, rows: readonly TableRowWrite[], first: MergedRow, index: number): Issue[] {
  const known = saidBy(first.row)
  const issues = [...saidBy(rows[index])].flatMap(([name, said]): Issue[] => {
    const before = known.get(name)
    if (!before || sameSaid(header, name, before, said)) return []
    const ranks = `rows ${placeOf(rows, first.indexes, name) + 1} and ${index + 1}`
    return [{ path: ["rows", index, said.op, ...(said.op === "set" ? [name] : [])], message: `${ranks} have the same key but say different things of ${name}; give each column once per key` }]
  })
  const { revision } = rows[index]
  if (revision === undefined || (first.row.revision ?? revision) === revision) return issues
  const read = first.indexes.find((place) => rows[place].revision !== undefined) ?? index
  return [...issues, { path: ["rows", index, "revision"], message: `rows ${read + 1} and ${index + 1} have the same key but different revisions; give the revision you read` }]
}

/** Deux cellules de même valeur : une valeur nue ou un commentaire vide n'ôtent pas la preuve de l'autre ; de deux preuves, la dernière l'emporte. */
function mergedCell(first: TableCellInput | undefined, next: TableCellInput): TableCellInput {
  if (!isRecord(first)) return next
  if (!isRecord(next)) return first
  const { comment, ...rest } = next
  return { ...first, ...rest, ...(comment?.trim() ? { comment } : {}) }
}

/** Deux listes de colonnes en une, la dernière entrée d'une colonne l'emportant ; une colonne nommée deux fois par une même ligne le reste, et la refuse (AC3). */
function mergedEntries<T>(first: readonly T[] = [], next: readonly T[] = [], nameOf: (entry: T) => string): T[] {
  const again = new Set(next.map(nameOf))
  const kept = first.filter((entry, place) => !again.has(nameOf(entry)) || first.findIndex((other) => nameOf(other) === nameOf(entry)) < place)
  return [...kept, ...next]
}

/** Deux occurrences sans contradiction en une : l'union de ce qu'elles disent. */
function mergedRow(first: TableRowWrite, next: TableRowWrite): TableRowWrite {
  const added = Object.entries(next.set ?? {}).map(([name, cell]) => [name, mergedCell(first.set && Object.hasOwn(first.set, name) ? first.set[name] : undefined, cell)])
  return {
    key: first.key,
    revision: first.revision ?? next.revision,
    set: { ...first.set, ...Object.fromEntries(added) },
    clear: mergedEntries(first.clear, next.clear, (name) => name),
    verified_empty: mergedEntries(first.verified_empty, next.verified_empty, ({ column }) => column),
  }
}

/**
 * Les lignes d'un appel, une par clé, à la place de sa première occurrence ; des occurrences qui se contredisent
 * refusent l'appel entier. Une clé qui ne désigne aucune ligne (N19) ne se fusionne pas : chacune ne refuse que la sienne.
 * `stored` : les lignes lues, qui disent seules qu'une clé hors type en désigne une ; sans elles, aucune.
 */
export function mergeRepeatedRows(header: TableHeader, rows: readonly TableRowWrite[], stored: ReadonlyMap<string, unknown> = new Map()): MergedRow[] {
  const merged: MergedRow[] = []
  const byKey = new Map<string, MergedRow>()
  const issues: Issue[] = []
  for (const [index, row] of rows.entries()) {
    const keyed = rowKey(header, row.key)
    const key = "key" in keyed && (keyed.unlessStored === undefined || stored.has(keyed.key)) ? keyed.key : undefined
    const first = key === undefined ? undefined : byKey.get(key)
    if (!first) {
      const alone = { row, indexes: [index] }
      merged.push(alone)
      if (key !== undefined) byKey.set(key, alone)
      continue
    }
    const found = contradictions(header, rows, first, index)
    issues.push(...found)
    // Une occurrence contredite reste dehors : les suivantes se comparent à la première, dont le refus dit le rang.
    if (found.length > 0) continue
    first.row = mergedRow(first.row, row)
    first.indexes.push(index)
  }
  if (issues.length > 0) throw invalidInput({ issues })
  return merged
}

/**
 * Les lignes d'un appel, leurs heures écrites sans fuseau lues dans `zone`, avant que les clés répétées fusionnent ; `read` :
 * les colonnes ainsi lues de chaque ligne. Une heure double ou absente reste telle quelle, que sa ligne refuse ; un texte
 * identique au texte rangé aussi, qui désigne ce qui est rangé (`stored` : les lignes lues).
 */
export function readInZone(header: TableHeader, rows: readonly TableRowWrite[], zone: Zone | null | undefined, stored?: ReadonlyMap<string, { data: unknown }>): { rows: readonly TableRowWrite[]; read: string[][] } {
  const read = rows.map((): string[] => [])
  if (!zone) return { rows, read }
  const zoned = rows.map((row, index) => {
    const keyed = rowKey(header, row.key)
    const data = "key" in keyed ? stored?.get(keyed.key)?.data : undefined
    const set = Object.entries(row.set ?? {}).map(([name, cell]): [string, TableCellInput] => {
      const value = isRecord(cell) ? cell.value : cell
      if (columnOf(header, name)?.type !== "datetime" || (isRecord(data) && data[name] === value)) return [name, cell]
      const found = readDate("datetime", value, { zone })
      if (!("value" in found) || !found.inZone) return [name, cell]
      read[index].push(name)
      return [name, isRecord(cell) ? { ...cell, value: found.value } : found.value]
    })
    return row.set ? { ...row, set: Object.fromEntries(set) } : row
  })
  return { rows: zoned, read }
}
