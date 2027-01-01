// Les dates d'un lot d'import face aux lignes rangées (`docs/conception/tableaux.md § Dates et instants`) : le texte rangé
// l'emporte, la lecture ne vient qu'ensuite. Une cellule ou une clé envoyée identique au texte rangé désigne ce qui est
// rangé, même hors type. Fonction pure, à part d'`import.ts` pour la borne de 300 lignes d'ESLint. Sans elle, un export
// réimporté dans son tableau changerait ses dates hors type et doublerait les lignes dont c'est la clé.
import type { ImportProblem, ImportRow } from "../../schemas"
import type { DateCell } from "../../schemas/csv-cells"
import { isRecord } from "../../schemas/tables"
import type { StoredRow } from "./row-store"

/** Une ligne du lot, sa clé normalisée (`rowKey`) et ses dates à comparer au texte rangé (`checkImport`). */
export type LotRow = ImportRow & { rowKey: string; dates: readonly DateCell[] }

/** Un texte écrit, avec puis sans ses blancs de bord. */
const textsOf = (cell: DateCell): string[] => [cell.text, cell.text.trim()]

/** Les clés sous lesquelles une ligne peut être rangée, sans blancs de bord comme toute clé : le texte écrit, puis la clé lue. */
export function keysOf(row: LotRow, key: string): string[] {
  return [...row.dates.filter(({ column }) => column === key).map(({ text }) => text.trim()), row.rowKey]
}

/**
 * Les lignes du lot, chacune avec la ligne rangée qu'elle désigne (`null` : à créer), sans les cellules déjà rangées
 * telles quelles ; les dates réellement lues ; les problèmes de celles qui ne sont ni rangées ni lisibles.
 */
export function settleDates(rows: readonly LotRow[], stored: ReadonlyMap<string, StoredRow>, key: string) {
  const problems: ImportProblem[] = []
  const read: DateCell[][] = []
  const settled = rows.map((row) => {
    const current = keysOf(row, key).flatMap((text) => stored.get(text) ?? [])[0] ?? null
    const data = current && isRecord(current.data) ? current.data : {}
    const values = { ...row.values }
    const left = row.dates.filter((cell) => {
      const kept = cell.column === key ? current?.key : Object.hasOwn(data, cell.column) ? data[cell.column] : undefined
      if (!textsOf(cell).some((text) => text === kept)) return true
      delete values[cell.column]
      return false
    })
    problems.push(...left.flatMap(({ problem }) => problem ?? []))
    read.push(left)
    return { ...row, values, rowKey: current?.key ?? row.rowKey, current }
  })
  return { rows: settled, read, problems }
}
