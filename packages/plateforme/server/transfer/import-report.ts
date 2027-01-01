// Le rapport d'un import (`node.import_tree`) et le curseur d'une reprise : ce qui est dit de chaque nœud, chaque liste
// bornée à 30 lignes dans le texte (et dans les données à ce qu'une réponse transmet), le refus d'un nœud avec son détail entier, et
// l'étape d'où repartir avec les places déjà choisies. Fichier à part d'`import.ts`, pour la borne de 300 lignes.
import { NODE_PATH_MAX } from "../../schemas/nodes"
import { FILTERED_ROWS_MAX } from "../../schemas/tables"
import { isPlatformError, PlatformError } from "../errors"
import { MAX_DATA_CHARS } from "../tool-output"
import type { Arrival } from "./arrival"
import type { ImportPlan, PlanNode } from "./formats"

/** Lignes au plus du texte par liste du rapport : le reste se compte, la liste entière est dans les données. */
const REPORT_LINES_MAX = 30

export type ImportReport = {
  created: string[]
  updated: string[]
  skipped: { path: string; reason: string }[]
  refused: { path: string; reason: string }[]
  /** Une procédure que la publication refuse (une fonction absente du catalogue, un appel invalide) : son texte gardé en brouillon. */
  drafts: { path: string; reason: string }[]
  /** Un tableau déjà là, laissé tel quel, à qui il manque des lignes de la source. */
  incomplete: { path: string; present: number; wanted: number }[]
  /** Déjà là avant l'import, sans origine : ils n'en reçoivent pas, et la source en donnait une. */
  withoutOrigin: string[]
  orphans: { from: string; to: string }[]
  /** Les entrées de sources laissées, page par page : un nombre, qui ne dit ni laquelle ni pourquoi. */
  sourcesLeft: { path: string; count: number }[]
  /** Ce que l'import a réécrit : chemins (cellules, appels) et mentions d'outils préfixés par l'organisation source. */
  rewritten: { paths: number; prefixes: number }
  notes: string[]
}

/** Les étapes d'un plan, dans l'ordre : réserver chaque nœud, remplir chaque nœud, finir chaque tableau. */
export function steps(plan: ImportPlan): { pass: "reserve" | "fill" | "finish"; node: PlanNode }[] {
  return [
    ...plan.nodes.map((node) => ({ pass: "reserve" as const, node })),
    ...plan.nodes.map((node) => ({ pass: "fill" as const, node })),
    ...plan.nodes.filter((node) => node.table).map((node) => ({ pass: "finish" as const, node })),
  ]
}

/**
 * `nodes` : les nœuds de la source ; `total` et `done` : les étapes (trois passes), pour la reprise ; `roots` : où l'arbre
 * est arrivé ; `spaces` : qui le voit, une fois fini ; `checkOnly` : une validation à blanc, rien n'est écrit.
 */
export type ImportRun = {
  report: ImportReport
  total: number
  done: number
  next: string | null
  nodes: number
  roots: string[]
  spaces: Arrival[]
  checkOnly: boolean
  elapsedMs: number
}

export function emptyReport(notes: readonly string[]): ImportReport {
  return { created: [], updated: [], skipped: [], refused: [], drafts: [], incomplete: [], withoutOrigin: [], orphans: [], sourcesLeft: [], rewritten: { paths: 0, prefixes: 0 }, notes: [...notes] }
}

/**
 * Le refus d'un nœud, entier sur une ligne : son code, puis chaque ligne du message (une publication refusée en donne une
 * par problème) ; une panne hors refus reste « internal error ».
 */
export function refusalOf(error: unknown): string {
  if (!isPlatformError(error)) return "internal error"
  const lines = error.message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  return `${error.code}: ${lines.join(" ")}`
}

/** Un chemin d'arrivée que l'écriture refuserait par sa longueur, le parent compris : la raison, avec de combien il dépasse. */
export function tooLong(path: string): string | null {
  return path.length > NODE_PATH_MAX ? `path of ${path.length} characters once under its parent, ${NODE_PATH_MAX} at most: shorten its names in the source, or import higher in the tree` : null
}

const rowCount = (node: PlanNode): number => node.table?.rows.length ?? node.csv?.rows.length ?? 0

/** Un tableau laissé incomplet, et le geste : ce qu'`overwrite` remplace est dit, il vaut pour tout l'arbre. */
export function incompleteLine({ path, present, wanted }: ImportReport["incomplete"][number]): string {
  return `${path}: ${present} of the ${wanted} rows of the source. If an import was cut, or refused rows, run the same one with collision "complete": it writes the missing rows, says those the table refuses, and leaves every other row and page already there. If rows were removed on purpose, leave it.`
}

/** Ce qu'un tableau de plus de 5 000 lignes ne sait plus faire à l'arrivée, dit avant l'import comme après. */
export function longTables(nodes: readonly PlanNode[], arrivalOf: (path: string) => string): string[] {
  return nodes
    .filter((node) => rowCount(node) > FILTERED_ROWS_MAX)
    .map((node) => `${arrivalOf(node.path)}: ${rowCount(node)} rows in the source; over ${FILTERED_ROWS_MAX}, a table is read page by page only. Refused: filter, q, sort, aggregates, a filtered claim, a CSV export. A tree export leaves it out.`)
}

/** Les lignes d'une liste du rapport, bornées : les 30 premières, puis le compte du reste, dans les données si elles tiennent. */
export function reportLines(items: readonly string[]): string[] {
  if (items.length <= REPORT_LINES_MAX) return [...items]
  return [...items.slice(0, REPORT_LINES_MAX), `… and ${items.length - REPORT_LINES_MAX} more`]
}

/** Marge laissée sous le plafond des données : les champs que la porte ajoute. */
const DATA_MARGIN = 1_000

/**
 * Les données d'une réponse, sous le plafond au-delà duquel la porte les omet toutes (`MAX_DATA_CHARS`) : `lists` par
 * ordre d'importance, chacune entière si elle tient dans ce qui reste, sinon coupée ; `cut` nomme les listes coupées, avec
 * leur longueur entière.
 */
export function fittedData(fixed: Record<string, unknown>, lists: readonly (readonly [string, readonly unknown[]])[]): Record<string, unknown> {
  const empty = Object.fromEntries(lists.map(([name]) => [name, []]))
  let left = MAX_DATA_CHARS - DATA_MARGIN - JSON.stringify({ ...fixed, ...empty }).length
  const kept: Record<string, unknown[]> = {}
  const cut: Record<string, number> = {}
  for (const [name, items] of lists) {
    kept[name] = []
    for (const item of items) {
      const size = JSON.stringify(item).length + 1
      if (size > left) break
      left -= size
      kept[name].push(item)
    }
    if (kept[name].length < items.length) cut[name] = items.length
  }
  return { ...fixed, ...kept, ...(Object.keys(cut).length > 0 ? { cut } : {}) }
}

/**
 * Où repartir : l'étape, la ligne d'un tableau commencé (`row`), les tableaux laissés incomplets (`incomplete`, chemins de
 * la source), et les chemins d'arrivée déjà choisis pour un chemin de la source (un nœud du haut placé à côté
 * d'un chemin pris par `suffix`, un nœud dont le chemin était tenu), qu'un appel suivant ne recalculerait pas.
 */
export type Cursor = { step: number; row: number; placed: Record<string, string>; incomplete: string[] }

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")
}

/** La part d'un curseur qui dit où reprendre les tableaux : une ligne à partir de 0, et des chemins. */
const resumesRows = (parsed: object): boolean =>
  "row" in parsed && Number.isInteger(parsed.row) && Number(parsed.row) >= 0 && "incomplete" in parsed && Array.isArray(parsed.incomplete) && parsed.incomplete.every((path) => typeof path === "string")

export function decodeCursor(token: string | undefined): Cursor {
  if (token === undefined) return { step: 0, row: 0, placed: {}, incomplete: [] }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, "base64url").toString("utf8"))
    const placed = typeof parsed === "object" && parsed !== null && "placed" in parsed ? parsed.placed : null
    const strings = typeof placed === "object" && placed !== null && !Array.isArray(placed) && Object.values(placed).every((value) => typeof value === "string")
    if (typeof parsed === "object" && parsed !== null && "step" in parsed && Number.isInteger(parsed.step) && strings && resumesRows(parsed)) {
      // Forme contrôlée juste au-dessus ; une place forgée n'est reprise que sous le parent (`destinationOf`).
      return parsed as Cursor
    }
  } catch {
    // Illisible : le refus ci-dessous.
  }
  throw new PlatformError("invalid_arguments", "continue_from is not a step given by a previous answer: call again without it.")
}
