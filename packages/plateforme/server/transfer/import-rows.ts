// Les lignes d'un tableau du pivot (`transfert-d-arborescence.md` § Grand tableau) : écrites par lots, reprises à la ligne
// où un appel s'est arrêté, et comptées quand un tableau déjà là n'a pas toutes celles de la source.
import type { z } from "zod"
import type { TableHeader } from "../../schemas/tables"
import type { FunctionContext } from "../catalog/define"
import { tableWriteArgsSchema } from "../../schemas/table-write"
import { inTransaction } from "../errors"
import { takeOverRows } from "../nodes/origins"
import { loadTable } from "../tables/meta"
import { rowKey } from "../tables/row-rules"
import { writeRows } from "../tables/write"
import type { PlanNode } from "./formats"
import { refusalOf, type ImportReport } from "./import-report"

export type PlanRows = NonNullable<PlanNode["table"]>["rows"]

/** Lignes par écriture d'un tableau : celles de `table.write`. */
const ROWS_PER_WRITE = 50
/** Clés par requête quand on compte celles qui sont déjà là. */
const KEYS_PER_READ = 5_000

/** Une ligne arrivée pendant l'import, par une autre écriture : ni écrasée ni passée sous silence. */
const CREATED_MEANWHILE = "created by another write during this import; left as it is."

export type RowsWrite = {
  destination: string
  /** Le tableau, dont les lignes gardent leur origine quand la source la donne. */
  nodeId: string
  rows: PlanRows
  /** La première ligne à écrire : celle où l'appel précédent s'est arrêté. */
  from: number
  asWritten: (row: PlanRows[number]) => z.input<typeof tableWriteArgsSchema>["rows"][number]
  /** Le temps d'un appel est-il passé ? Demandé entre deux lots, jamais avant le premier. */
  outOfTime: () => boolean
  /** Ne faire que créer : une clé prise entre la lecture du tableau et l'écriture garde sa ligne (`create_only`). */
  createOnly?: boolean
}

/**
 * Les lignes d'un lot : 50 au plus, coupé avant une clé qu'il porte déjà. `table.write` refuserait l'appel entier, et le
 * reste du tableau avec lui, quand deux lignes d'une clé se contredisent ; en deux lots, la dernière l'emporte.
 */
function batchFrom(header: TableHeader, rows: PlanRows, from: number): PlanRows {
  const batch = rows.slice(from, from + ROWS_PER_WRITE)
  const seen = new Set<string>()
  for (const [index, row] of batch.entries()) {
    const keyed = rowKey(header, row.key)
    if (!("key" in keyed)) continue
    if (seen.has(keyed.key)) return batch.slice(0, index)
    seen.add(keyed.key)
  }
  return batch
}

/**
 * Les lignes d'un tableau, par lots de 50 : une ligne refusée est dite au rapport, les autres s'écrivent. Rend la ligne
 * d'où repartir quand le temps de l'appel est passé, `null` une fois toutes écrites.
 */
export async function writeTableRows(context: FunctionContext, report: ImportReport, write: RowsWrite): Promise<number | null> {
  const { destination, rows } = write
  const { header } = await loadTable(context, destination)
  let batch: PlanRows = []
  for (let from = write.from; from < rows.length; from += batch.length) {
    if (from > write.from && write.outOfTime()) return from
    batch = batchFrom(header, rows, from)
    const args = tableWriteArgsSchema.parse({ table: destination, rows: batch.map(write.asWritten), ...(write.createOnly ? { create_only: true } : {}) })
    const output = await writeRows(context, args)
    // `data` d'une fonction est un objet libre : la forme des lignes est celle que `table.write` rend.
    const outcomes = Array.isArray(output.data?.rows) ? (output.data.rows as { key?: unknown; status?: unknown; code?: unknown; problems?: string[] }[]) : []
    for (const outcome of outcomes) {
      // Le refus de `create_only` cite la ligne en place : le rapport ne la recopie pas.
      if (outcome.status === "refused" && write.createOnly && outcome.code === "conflict") report.notes.push(`${destination} (row ${String(outcome.key)}): ${CREATED_MEANWHILE}`)
      else if (outcome.status === "refused") report.refused.push({ path: `${destination} (row ${String(outcome.key)})`, reason: outcome.problems?.join(" ") ?? "refused" })
    }
    const statuses = new Map(outcomes.map((outcome) => [String(outcome.key), outcome.status]))
    const taken = batch.flatMap(({ key, origin }) => {
      const status = statuses.get(String(key))
      return origin && status !== undefined && status !== "refused" ? [{ ...origin, key: String(key), new: status === "created" }] : []
    })
    try {
      const without = await takeOverRows(context.db, write.nodeId, taken)
      report.withoutOrigin.push(...without.map((key) => `${destination} (row ${key})`))
    } catch (error) {
      report.refused.push({ path: `${destination} (origin of rows ${from + 1} to ${from + batch.length})`, reason: refusalOf(error) })
    }
  }
  return null
}

type TableRows = Pick<RowsWrite, "destination" | "nodeId" | "rows">

/** La clé de chaque ligne de la source telle que le tableau la range (`7` pour `7.0`), et celles qu'il porte déjà. */
async function rowsPresent(context: FunctionContext, { destination, nodeId, rows }: TableRows): Promise<{ keyOf: string[]; present: Set<string> }> {
  const { header } = await loadTable(context, destination)
  const keyOf = rows.map(({ key }) => {
    const stored = rowKey(header, key)
    return "key" in stored ? stored.key : String(key)
  })
  const keys = [...new Set(keyOf)]
  const present = new Set<string>()
  for (let from = 0; from < keys.length; from += KEYS_PER_READ) {
    const found = await inTransaction(context.db, "import: rows present", (sql) => sql<{ key: string }[]>`
      select key from platform.blocks
       where node_id = ${nodeId} and state = ${"published"} and type = ${"row"} and key in ${sql(keys.slice(from, from + KEYS_PER_READ))}`)
    for (const { key } of found) present.add(key)
  }
  return { keyOf, present }
}

/** Le compte d'un tableau à qui il manque des lignes de la source ; `null` s'il les a toutes. */
export async function missingRows(context: FunctionContext, table: TableRows): Promise<{ present: number; wanted: number } | null> {
  const { keyOf, present } = await rowsPresent(context, table)
  const wanted = new Set(keyOf).size
  return present.size === wanted ? null : { present: present.size, wanted }
}

/**
 * `writeTableRows` réduit aux lignes que le tableau n'a pas (`collision: "complete"`) : aucune ligne déjà là n'est touchée,
 * même arrivée pendant l'import. Une clé que la source répète ne s'écrit qu'une fois, à sa dernière ligne, qui l'emporte
 * comme dans `writeTableRows` : en création seule, la seconde serait refusée par la première.
 * Rend aussi un rang de la source, où l'appel suivant reprend : les lignes écrites entre-temps ne décalent rien.
 */
export async function writeMissingRows(context: FunctionContext, report: ImportReport, write: RowsWrite): Promise<number | null> {
  const { keyOf, present } = await rowsPresent(context, write)
  const last = new Map(keyOf.map((key, rank) => [key, rank]))
  const ranks = keyOf.flatMap((key, rank) => (rank >= write.from && !present.has(key) && last.get(key) === rank ? [rank] : []))
  const next = await writeTableRows(context, report, { ...write, rows: ranks.map((rank) => write.rows[rank]), from: 0, createOnly: true })
  return next === null ? null : ranks[next]
}
