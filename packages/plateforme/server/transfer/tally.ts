// Le relevé d'une arborescence (`transfert-d-arborescence.md` § Relevé de contrôle) : nœuds par genre, lignes et cellules
// remplies de chaque tableau, fichiers joints et leur poids. Le même compte se lit des deux côtés d'un transfert : sur la
// source, par la validation à blanc de l'import (`tallyOfPlan`), et sur ce qui est en base, par `node.count`. Aucune borne
// de lignes : la base compte, rien n'est chargé. Sans lui, un import complet ne se distinguait d'un import troué qu'à la main.
import * as z from "zod/v4"
import { nodePathSchema } from "../../schemas/nodes"
import { TREE_NODES_MAX } from "../../schemas/tree-transfer"
import { defineFunction, type FunctionContext, type FunctionOutput } from "../catalog/define"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import { formatCount } from "../nodes/document"
import { findNode, type NodeRow } from "../nodes/lookup"
import { readableSubtree } from "./collect"
import type { ImportPlan } from "./formats"
import { fittedData, reportLines } from "./import-report"
import { treeFindings } from "./inspect"

/** Identifiants par requête : un arbre n'a pas de borne ici. */
const IDS_PER_READ = 1_000

type Kind = "page" | "procedure" | "table"

/** Un tableau : ses lignes, et leurs cellules remplies (ni absentes, ni vides). */
export type TableTally = { path: string; rows: number; cells: number }

export type Tally = { nodes: Record<Kind, number>; tables: TableTally[]; rows: number; cells: number; files: number; file_bytes: number }

/** Un Contexte voyage en page : il compte comme une page, des deux côtés. */
const kindOf = (kind: string): Kind => (kind === "procedure" || kind === "table" ? kind : "page")

function summed(kinds: readonly string[], tables: TableTally[], files: { count: number; bytes: number }): Tally {
  const nodes: Record<Kind, number> = { page: 0, procedure: 0, table: 0 }
  for (const kind of kinds) nodes[kindOf(kind)]++
  return {
    nodes,
    tables,
    rows: tables.reduce((total, table) => total + table.rows, 0),
    cells: tables.reduce((total, table) => total + table.cells, 0),
    files: files.count,
    file_bytes: files.bytes,
  }
}

const filled = (value: unknown): boolean => value !== null && value !== undefined && value !== ""

/** Le relevé d'une source avant son import, aux chemins relatifs de la source ; un fichier cité par deux pages y arrive deux fois. */
export function tallyOfPlan(plan: ImportPlan): Tally {
  const tables = plan.nodes
    .filter((node) => node.kind === "table")
    .map((node): TableTally => {
      const key = node.table?.header.key ?? ""
      // Une ligne qui ne donne sa clé qu'à part la reçoit dans sa colonne à l'écriture : elle compte.
      const rows = node.table?.rows.map((row) => Object.values({ [key]: row.key, ...row.set })) ?? node.csv?.rows ?? []
      return { path: node.path, rows: rows.length, cells: rows.reduce((total, cells) => total + cells.filter(filled).length, 0) }
    })
  const files = plan.nodes.flatMap((node) => node.files ?? [])
  return summed(plan.nodes.map((node) => node.kind), tables, { count: files.length, bytes: files.reduce((total, file) => total + file.size, 0) })
}

function batches(ids: readonly string[]): string[][] {
  return Array.from({ length: Math.ceil(ids.length / IDS_PER_READ) }, (_, at) => ids.slice(at * IDS_PER_READ, (at + 1) * IDS_PER_READ))
}

/** Lignes et cellules remplies de chaque tableau ; un tableau par requête, le plus grand tenant ainsi sous le délai de la base. */
async function tableTallies(db: PlatformDb, tables: readonly NodeRow[]): Promise<TableTally[]> {
  const tallies: TableTally[] = []
  for (const table of tables) {
    const [counted] = await inTransaction(db, "count: rows", (sql) => sql<{ rows: number; cells: number }[]>`
      select count(*)::int as rows,
             coalesce(sum((select count(*) from jsonb_each_text(b.data) cell where cell.value is not null and cell.value <> '')), 0)::float8 as cells
        from platform.blocks b
       where b.node_id = ${table.id} and b.state = 'published' and b.type = 'row'`)
    tallies.push({ path: table.path, rows: counted?.rows ?? 0, cells: counted?.cells ?? 0 })
  }
  return tallies
}

/** Les fichiers joints `ready` des nœuds, et leur poids. */
async function fileTally(db: PlatformDb, orgId: string, nodeIds: readonly string[]): Promise<{ count: number; bytes: number }> {
  const total = { count: 0, bytes: 0 }
  for (const ids of batches(nodeIds)) {
    const [counted] = await inTransaction(db, "count: files", (sql) => sql<{ count: number; bytes: number }[]>`
      select count(*)::int as count, coalesce(sum(size), 0)::float8 as bytes
        from platform.files where org_id = ${orgId} and status = 'ready' and node_id in ${sql(ids)}`)
    total.count += counted?.count ?? 0
    total.bytes += counted?.bytes ?? 0
  }
  return total
}

/** « 12 pages, 1 procedure, 2 tables (9,004 rows, 18,008 cells filled), 3 attached files (120,000 bytes) ». */
export function tallyLine(tally: Tally): string {
  const some = (count: number, one: string) => `${formatCount(count)} ${one}${count === 1 ? "" : "s"}`
  return [
    some(tally.nodes.page, "page"),
    some(tally.nodes.procedure, "procedure"),
    `${some(tally.nodes.table, "table")} (${some(tally.rows, "row")}, ${some(tally.cells, "cell")} filled)`,
    `${some(tally.files, "attached file")} (${some(tally.file_bytes, "byte")})`,
  ].join(", ")
}

export const tableLine = (table: TableTally): string => `${table.path}: ${formatCount(table.rows)} rows, ${formatCount(table.cells)} cells filled`

const countArgsSchema = z.strictObject({
  path: nodePathSchema.describe("The root to count, with everything under it that you can read, e.g. csm_sav/sav."),
})

/** Les liens cassés, comptés par le contrôle ; au-delà de sa borne de nœuds, la réponse dit de le lancer dossier par dossier. */
async function brokenLinks(context: FunctionContext, path: string, nodes: number): Promise<{ count: number | null; line: string }> {
  if (nodes > TREE_NODES_MAX) return { count: null, line: `Broken links not counted over ${formatCount(TREE_NODES_MAX)} nodes: call node.check on its folders one by one.` }
  const count = (await treeFindings(context.db, context.identity, [path])).filter((finding) => finding.link).length
  return { count, line: count === 0 ? "No broken link." : `${formatCount(count)} broken link(s): node.check names them.` }
}

async function runCount(context: FunctionContext, args: z.infer<typeof countArgsSchema>): Promise<FunctionOutput> {
  const { db, identity } = context
  const found = await findNode(db, identity, args.path)
  if (!found) throw new PlatformError("not_found", `Unknown path ${args.path}. Use ${identity.org.prefix}_find to locate it.`)
  const nodes = await readableSubtree(db, identity, found.node)
  const tables = await tableTallies(db, nodes.filter((node) => node.kind === "table"))
  const files = await fileTally(db, identity.org.id, nodes.map((node) => node.id))
  const tally = summed(nodes.map((node) => node.kind), tables, files)
  const links = await brokenLinks(context, args.path, nodes.length)
  const { tables: list, ...totals } = tally
  const data = fittedData({ path: args.path, ...totals, broken_links: links.count }, [["tables", list]])
  const text = [`Under ${args.path}, that you can read, itself included: ${tallyLine(tally)}.`, links.line, ...reportLines(list.map(tableLine)).map((line) => `- ${line}`)].join("\n")
  return { text, data, next: links.count === 0 ? [] : ["node.check"] }
}

export const nodeCount = defineFunction({
  name: "node.count",
  connector: "node",
  class: "read",
  origin: "paquet",
  description:
    "Counts a root and everything under it that you can read, whatever its size: pages, procedures and tables, the rows and filled cells of each table (over 5,000 rows too), attached files and their bytes, broken links. Use it after node.import_tree, to compare with what check_only counted in the source, or to know the size of a folder; node.tree lists the nodes, node.check names what is broken. In French: compter, relevé, taille d'un dossier, comparer avant et après.",
  schema: countArgsSchema,
  examples: [{ path: "csm_sav/sav" }],
  refusals: ["An unknown root, or one you cannot read."],
  next: ["node.check"],
  run: runCount,
})
