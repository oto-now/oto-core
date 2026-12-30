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
import { tableWrite } from "../tables/write"
import type { PlanNode } from "./formats"
import { refusalOf, type ImportReport } from "./import-report"

export type PlanRows = NonNullable<PlanNode["table"]>["rows"]

/** Lignes par écriture d'un tableau : celles de `table.write`. */
const ROWS_PER_WRITE = 50
/** Clés par requête quand on compte celles qui sont déjà là. */
const KEYS_PER_READ = 5_000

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
    const args = tableWriteArgsSchema.parse({ table: destination, rows: batch.map(write.asWritten) })
    // `run` d'une fonction du registre est typé sur l'union de ses schémas (`never` ici) : `args` sort de son propre schéma.
    const output = await tableWrite.run(context, args as never)
    // `data` d'une fonction est un objet libre : la forme des lignes est celle que `table.write` rend.
    const outcomes = Array.isArray(output.data?.rows) ? (output.data.rows as { key?: unknown; status?: unknown; problems?: string[] }[]) : []
    for (const outcome of outcomes) {
      if (outcome.status === "refused") report.refused.push({ path: `${destination} (row ${String(outcome.key)})`, reason: outcome.problems?.join(" ") ?? "refused" })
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

/** Combien de lignes de la source, par leur clé, sont dans le tableau `nodeId`, et combien elle en a. */
export async function rowsPresent(context: FunctionContext, nodeId: string, rows: PlanRows): Promise<{ present: number; wanted: number }> {
  const keys = [...new Set(rows.map((row) => row.key))]
  let present = 0
  for (let from = 0; from < keys.length; from += KEYS_PER_READ) {
    const [counted] = await inTransaction(context.db, "import: rows present", (sql) => sql<{ count: number }[]>`
      select count(*)::int as count from platform.blocks
       where node_id = ${nodeId} and state = ${"published"} and type = ${"row"} and key in ${sql(keys.slice(from, from + KEYS_PER_READ))}`)
    present += counted?.count ?? 0
  }
  return { present, wanted: keys.length }
}
