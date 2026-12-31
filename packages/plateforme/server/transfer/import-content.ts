// Le contenu d'un nœud importé recollé à l'arrivée (`node.import_tree`) : le chemin d'arrivée d'un chemin de la source, les
// morceaux d'une page et les cellules d'un tableau avec leurs liens, leurs chemins et leurs outils pris par ceux de la
// destination. Un texte que ses chemins d'arrivée rendent trop long est refusé à mesure, et la main rendue aux autres
// requêtes. Fichier à part d'`import.ts`, pour la borne de 300 lignes. Sans lui, un arbre importé citerait sa source.
import { readPageMarkdown } from "../../schemas/blocks-render"
import type { FileSources } from "../../schemas/sources"
import type { TreeImportArgs } from "../../schemas/tree-transfer"
import type { FunctionContext } from "../catalog/define"
import { PlatformError } from "../errors"
import { formatCount } from "../nodes/document"
import { childPath, lastSegment } from "../nodes/segments"
import type { WriteOrigin } from "../nodes/write-result"
import type { SpaceAsked } from "../nodes/write-space"
import { Pace } from "../pace"
import { checkBounds } from "../tables/import"
import type { ImportPlan, PlanNode } from "./formats"
import type { Cursor, ImportReport } from "./import-report"
import { relinkedCell, rewriteLinks, rewritePrefixes } from "./links"
import { pageRefusal, readingPace } from "./read-texts"

export type Run = {
  context: FunctionContext
  plan: ImportPlan
  args: Required<Pick<TreeImportArgs, "parent" | "root_folder" | "collision">> & { space: SpaceAsked }
  /** Une validation à blanc : les chemins qu'elle aurait créés, jamais écrits ; `null` pour un import. */
  planned: Set<string> | null
  origin: WriteOrigin
  source: string
  /** Les chemins relatifs des nœuds du plan : une cellule n'est un chemin à recoller que si elle en vaut un. */
  paths: ReadonlySet<string>
  /** Le préfixe des outils de la source et celui de l'arrivée, quand la source le dit (le pivot) et qu'ils diffèrent. */
  prefixes: { from: string; to: string } | null
  cursor: Cursor
  report: ImportReport
  outOfTime: () => boolean
}

/** Liens hors du périmètre gardés au rapport : bien plus qu'une réponse n'en transmet. */
const ORPHANS_MAX = 10_000
const MORE_ORPHANS = `More than ${formatCount(ORPHANS_MAX)} links point outside the imported tree: only the first ones are listed.`

/** Le préfixe du haut d'un chemin relatif : sa racine, ou, quand on déverse, sa racine et l'enfant de celle-ci. */
export function topOf(run: Run, path: string): string | null {
  const parts = path.split("/")
  const depth = run.args.root_folder ? 1 : 2
  return parts.length < depth ? null : parts.slice(0, depth).join("/")
}

/**
 * Le chemin d'arrivée d'un chemin relatif ; `null` pour une racine qu'on déverse (elle n'est pas créée). Une place retenue
 * (le curseur) pour lui ou un ancêtre l'emporte, la plus profonde d'abord ; elle ne vaut que sous le parent : un
 * `continue_from` récrit à la main ne place rien ailleurs.
 */
export function destinationOf(run: Run, path: string): string | null {
  const top = topOf(run, path)
  if (top === null) return null
  // Du chemin lui-même à son premier segment : la recherche ne dépend pas du nombre de places retenues.
  for (let end = path.length; end > 0; end = path.lastIndexOf("/", end - 1)) {
    const source = path.slice(0, end)
    const place = Object.hasOwn(run.cursor.placed, source) ? run.cursor.placed[source] : null
    if (place?.startsWith(`${run.args.parent}/`)) return `${place}${path.slice(end)}`
  }
  return `${childPath(run.args.parent, lastSegment(top))}${path.slice(top.length)}`
}

/** Un lien de la source vers un chemin d'arrivée, `null` hors du périmètre (laissé tel quel, dit au rapport). */
function relinked(run: Run, sourcePath: string): string | null {
  const relative = run.plan.relink(sourcePath)
  if (relative === null) return null
  return destinationOf(run, relative) ?? run.args.parent
}

/**
 * Le chemin d'arrivée d'une valeur qui vaut exactement le chemin d'un nœud importé, avec au moins un « / » (un argument
 * d'appel, une cellule) ; `null` pour toute autre valeur : un mot seul (« open », « sav », « lyon ») n'est jamais un chemin
 * à recoller, même quand il nomme une racine ou qu'un dossier importé pourrait le contenir.
 */
function exactly(run: Run, value: string): string | null {
  if (!value.includes("/")) return null
  const relative = run.plan.relink(value)
  return relative !== null && run.paths.has(relative) ? (destinationOf(run, relative) ?? run.args.parent) : null
}

/**
 * Les sources d'une page importée : une page de l'arbre à son chemin d'arrivée ; toute autre telle qu'écrite, jugée par
 * l'écriture. Celle d'une racine qu'on déverse est laissée : elle n'est pas créée.
 */
export function sourcesAt(run: Run, sources: FileSources): FileSources {
  const entries = sources.entries.flatMap((entry) => {
    if (entry.target.kind !== "page") return [entry]
    const { path: written } = entry.target
    const relative = run.paths.has(written) ? written : run.plan.relink(written)
    if (relative === null || !run.paths.has(relative)) return [entry]
    const path = destinationOf(run, relative)
    return path === null ? [] : [{ ...entry, target: { ...entry.target, path } }]
  })
  return { entries, left: sources.left + sources.entries.length - entries.length }
}

/** Un lien laissé tel quel, au rapport ; au-delà de `ORPHANS_MAX`, le rapport le dit une fois et n'en garde plus. */
function orphaned(run: Run, from: string, to: string): void {
  const { orphans, notes } = run.report
  if (orphans.length < ORPHANS_MAX) orphans.push({ from, to })
  else if (!notes.includes(MORE_ORPHANS)) notes.push(MORE_ORPHANS)
}

/** Les morceaux du corps d'une page, ses liens recollés ; le titre ajouté puis retiré, pour qu'un `#` du corps reste. */
export async function chunksOf(run: Run, node: PlanNode, destination: string): Promise<string[]> {
  if (node.markdown.trim() === "") return []
  const pace = new Pace()
  const checked = (text: string, length = text.length): string => {
    const refusal = pageRefusal(text, length)
    if (refusal !== null) throw new PlatformError("too_large", refusal)
    return text
  }
  // Un chemin d'arrivée est plus long que celui de la source : la longueur du texte se suit à mesure.
  let length = node.markdown.length
  const relink = (path: string): string | null => {
    const target = relinked(run, path)
    if (target !== null) checked("", (length += target.length - path.length))
    return target
  }
  const body = checked(rewriteLinks(prefixed(run, checked(node.markdown)), relink, (to) => orphaned(run, destination, to), (path) => exactly(run, path)))
  await pace.step()
  const { chunks } = readPageMarkdown(`# ${node.title}\n\n${body}`, `${lastSegment(destination)}.md`)
  await pace.step()
  return chunks
}

/** Un texte de la source, les outils nommés avec son préfixe pris par celui de l'arrivée ; les mentions comptées. */
function prefixed(run: Run, text: string): string {
  if (run.prefixes === null) return text
  const done = rewritePrefixes(text, run.prefixes.from, run.prefixes.to)
  run.report.rewritten.prefixes += done.count
  return done.text
}

/** Une cellule de la source : un chemin importé (la cellule entière, ou un `[[…]]`) prend celui d'arrivée, ses outils aussi. */
function cellOf<T>(run: Run, value: T): T | string {
  if (typeof value !== "string") return value
  const cell = relinkedCell(prefixed(run, value), (path) => exactly(run, path), (path) => relinked(run, path))
  if (cell.changed) run.report.rewritten.paths++
  return cell.value
}

/** Les lignes d'un CSV, leurs cellules recollées ; une cellule que ses chemins d'arrivée rendent trop longue : refusée ici. */
export async function csvRows(run: Run, source: readonly (readonly string[])[]): Promise<string[][]> {
  const pace = readingPace()
  const rows: string[][] = []
  for (const [index, cells] of source.entries()) {
    const row: string[] = []
    for (const cell of cells) {
      row.push(String(cellOf(run, cell)))
      await pace.step()
    }
    checkBounds([], [row], [index + 2])
    rows.push(row)
  }
  return rows
}

/** Une ligne du pivot dans la forme de `table.write` : chaque valeur recollée, avec sa preuve quand elle en a une. */
export function rowWrite(run: Run, row: NonNullable<PlanNode["table"]>["rows"][number]) {
  const set = Object.fromEntries(
    Object.entries(row.set).map(([column, raw]) => {
      const value = cellOf(run, raw)
      return [column, row.proofs?.[column] ? { value, ...row.proofs[column] } : value]
    }),
  )
  return { key: row.key, set, ...(row.verified_empty ? { verified_empty: row.verified_empty } : {}) }
}
