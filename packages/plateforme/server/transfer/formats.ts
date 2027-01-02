// Les formats d'un transfert d'arborescence, ramenés à un seul plan d'import : le pivot JSON (fidèle : blocs, en-têtes,
// lignes et preuves), un ZIP ou un dossier (`.md` en pages, `.csv` en tableaux, la page d'un dossier dans `<dossier>.md`
// à côté de lui ou dans `<dossier>/index.md`), un `.md` seul, un CSV seul. Et l'inverse pour l'export d'une personne :
// le pivot rendu en ZIP. Sans base, un texte lu par morceaux (`read-texts.ts`) : `import.ts` exécute le plan sous les droits de l'appelant. Sans lui,
// chaque format aurait son import, et un lien ne se recollerait pas de la même façon.
import { strFromU8, strToU8, zipSync } from "fflate"
import { readPageMarkdown, renderBlocks } from "../../schemas/blocks-render"
import { fileBaseName, fileExtension, toCsv } from "../../schemas/csv"
import { splitFrontmatter } from "../../schemas/frontmatter"
import { slugOf } from "../../schemas/nodes"
import { readTarget, sourceLines, type FileSources } from "../../schemas/sources"
import {
  type ContentOrigin,
  TREE_NODES_MAX,
  treePivotSchema,
  type PivotFile,
  type PivotNode,
  type PivotRow,
  type TreeImportFormat,
  type TreePivot,
} from "../../schemas/tree-transfer"
import type { TableHeader } from "../../schemas/tables"
import { PlatformError } from "../errors"
import { formatCount } from "../nodes/document"
import { SEGMENT_MAX, UNTITLED_SEGMENT } from "../nodes/segments"
import type { Pace } from "../pace"
import { fileResolver, rewriteFileLinks } from "./file-links"
import { attachedFileId } from "./files"
import { IMPORT_CELLS_MAX, IMPORT_PAGE_LINES_MAX, linesOf, piecesOf, readCsvText, readingPace, readPageText, type Content } from "./read-texts"
import { zipEntries } from "./zip"

/** Un nœud à importer, son chemin relatif à la destination : `sav`, `sav/fiches/garantie`. */
export type PlanNode = {
  path: string
  kind: "page" | "procedure" | "table"
  title: string
  summary: string
  /** Le corps d'une page ou d'une procédure, en markdown, sans son titre ; vide pour une page sans contenu. */
  markdown: string
  /** Un tableau du pivot : son en-tête et ses lignes, preuves comprises. */
  table?: { header: TableHeader; rows: PivotRow[] }
  /** Un tableau d'un CSV : la ligne d'en-tête et les lignes, lues comme `table.import` les lit. */
  csv?: { headers: string[]; rows: string[][] }
  /** Pourquoi le contenu ne s'écrira pas, et quoi faire : un `.md` ou un CSV trop grand pour une page ou un tableau. */
  refusal?: string
  /** Les fichiers joints que cite le corps d'une page du pivot, à relire à leur URL et joindre à la page d'arrivée. */
  files?: PivotFile[]
  /** Les sources de la page, aux chemins des nœuds du plan (tels qu'écrits dans un `.md`), et le nombre d'entrées déjà laissées à la lecture. */
  sources?: FileSources
  /** Les dates et les noms d'origine que la source en donne ; ceux d'une ligne voyagent avec elle. */
  origin?: ContentOrigin
}

/**
 * Le plan d'un import : ses nœuds, un parent avant ses enfants ; ses racines (le premier segment des chemins) ; et la
 * correspondance d'un lien `[[…]]` de la source vers un chemin relatif, `null` hors du périmètre.
 */
export type ImportPlan = {
  nodes: PlanNode[]
  roots: string[]
  relink: (sourcePath: string) => string | null
  /** Le préfixe des outils de l'organisation source, quand la source le dit (le pivot) : l'import le remplace dans les textes. */
  sourcePrefix?: string
  /** Ce que la lecture a laissé, dit au rapport. */
  notes: string[]
}

const EXTENSIONS: Record<string, Exclude<TreeImportFormat, "auto">> = { json: "json", zip: "zip", md: "md", markdown: "md", csv: "csv" }

/** Le format d'une source : demandé, sinon son type servi, son extension, puis ses premiers octets (`PK` d'un ZIP, `{` d'un JSON). */
export function detectFormat(declared: TreeImportFormat, bytes: Uint8Array, type: string | null, name: string): Exclude<TreeImportFormat, "auto"> {
  if (declared !== "auto") return declared
  const mime = (type ?? "").split(";")[0].trim().toLowerCase()
  if (mime === "application/zip" || mime === "application/x-zip-compressed") return "zip"
  if (mime === "application/json") return "json"
  if (mime === "text/csv") return "csv"
  if (mime === "text/markdown") return "md"
  const byName = EXTENSIONS[fileExtension(name)]
  if (byName) return byName
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "zip"
  const start = strFromU8(bytes.subarray(0, 64)).replace(/^﻿/, "").trimStart()
  if (start.startsWith("{")) return "json"
  throw new PlatformError("invalid_arguments", "The format of the source cannot be told from its address nor its content: pass format (json, zip, md or csv).")
}

/** Un segment de chemin tiré d'un nom de fichier ou de dossier : `Fiches SAV` → `fiches_sav`. */
function segment(name: string): string {
  return slugOf(name, SEGMENT_MAX) || UNTITLED_SEGMENT
}

/** Le texte UTF-8 d'un fichier, BOM retiré. */
function text(bytes: Uint8Array): string {
  return strFromU8(bytes).replace(/^﻿/, "")
}

/** Une lecture de la source : son pas, les cellules lues de ses CSV et les lignes lues de ses `.md`. */
type Reading = { pace: Pace; cells: number; lines: number }

const newReading = (): Reading => ({ pace: readingPace(), cells: 0, lines: 0 })

/** Une page tirée d'un `.md` : titre et résumé du fichier (frontmatter, premier titre, sinon le nom), son corps. */
async function markdownNode(path: string, content: Content, fileName: string, reading: Reading): Promise<PlanNode> {
  const { text: source, refusal } = await readPageText(content, reading.pace)
  reading.lines += linesOf(source)
  if (reading.lines > IMPORT_PAGE_LINES_MAX) throw new PlatformError("too_large", `The .md files of the source hold more than ${formatCount(IMPORT_PAGE_LINES_MAX)} lines: split it. Nothing was imported.`)
  const read = readPageMarkdown(source, fileName)
  const front = splitFrontmatter(source.replace(/\r\n?/g, "\n").split("\n"))
  const kind = front?.fields.get("kind") === "procedure" ? "procedure" : "page"
  await reading.pace.step()
  const head = { path, kind, title: read.title, summary: read.summary, ...(read.sources ? { sources: read.sources } : {}) } as const
  return refusal === undefined ? { ...head, markdown: read.chunks.join("\n\n").trim() } : { ...head, markdown: "", refusal }
}

/** Un tableau tiré d'un CSV ; un CSV illisible refuse l'import entier, nommant le fichier. */
async function csvNode(path: string, content: Content, fileName: string, reading: Reading): Promise<PlanNode> {
  const read = await readCsvText(content, reading.pace)
  if ("unclosedQuote" in read) throw new PlatformError("invalid_arguments", `${fileName}: line ${read.unclosedQuote}: a quote is never closed. Nothing was imported.`)
  const title = fileBaseName(fileName).slice(0, 200) || path
  const node = { path, kind: "table", title, summary: `Importé de ${fileName}`.slice(0, 200), markdown: "" } as const
  if ("refusal" in read) return { ...node, refusal: read.refusal }
  const [headers = [], ...rows] = read.rows
  reading.cells += read.rows.reduce((total, row) => total + row.length, 0)
  if (reading.cells > IMPORT_CELLS_MAX) throw new PlatformError("too_large", `The .csv files of the source hold more than ${formatCount(IMPORT_CELLS_MAX)} cells: split it. Nothing was imported.`)
  return { ...node, csv: { headers, rows } }
}

/** Le nœud d'un `.md` ou d'un CSV, selon l'extension de son nom ou le format demandé. */
const textNode = (format: "md" | "csv") => (format === "csv" ? csvNode : markdownNode)

/** Un lien vers un chemin du plan (lui ou sous lui), tel qu'écrit dans un ZIP ou un `.md` : depuis la racine du ZIP, ou depuis
 * son dossier de tête (`[[fiches/garantie]]` dans `Base/` vise `base/fiches/garantie`). */
function relinkWithin(paths: ReadonlySet<string>, roots: readonly string[]): (sourcePath: string) => string | null {
  const known = (candidate: string): boolean => {
    for (let at = candidate; at !== ""; at = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "") {
      if (paths.has(at)) return true
    }
    return false
  }
  // Chaque racine est un nœud du plan : la première reçoit tout lien qu'aucun chemin ne reconnaît.
  const head = roots.find((root) => paths.has(root))
  return (sourcePath) => {
    if (known(sourcePath)) return sourcePath
    return head === undefined ? null : `${head}/${sourcePath}`
  }
}

/**
 * Les sources d'un nœud du pivot. Laissées : une page qui n'est pas dans l'arbre, son chemin désignerait un autre contenu ; une
 * adresse ou un chemin qui ne se relit pas comme tel.
 */
function pivotSources({ sources = [] }: PivotNode, paths: ReadonlySet<string>): FileSources {
  const entries = sources.flatMap((source): FileSources["entries"] => {
    const said = { label: source.label ?? null, date: source.date ?? null, remove: false }
    if ("path" in source && !paths.has(source.path)) return []
    const target = readTarget("url" in source ? { kind: "url", url: source.url } : { kind: "page", path: source.path, key: source.key ?? null })
    return target ? [{ target, ...said }] : []
  })
  return { entries, left: sources.length - entries.length }
}

const pathsOf = (pivot: TreePivot): Set<string> => new Set(pivot.nodes.map((node) => node.path))

/** Le pivot (`node.export_tree`) : validé, puis ses nœuds tels quels, leurs blocs rendus en markdown. */
function pivotPlan(bytes: Uint8Array): ImportPlan {
  let parsed: unknown
  try {
    parsed = JSON.parse(text(bytes))
  } catch {
    throw new PlatformError("invalid_arguments", "The source is not valid JSON. Pass format if it is a zip, a markdown file or a CSV.")
  }
  const checked = treePivotSchema.safeParse(parsed)
  if (!checked.success) {
    const first = checked.error.issues[0]
    throw new PlatformError("invalid_arguments", `The source is not an Oto tree (format oto-tree, version 1, 2 or 3): ${first ? `${first.path.join(".")}: ${first.message}` : "unreadable"}.`)
  }
  const pivot = checked.data
  const paths = pathsOf(pivot)
  const nodes = pivot.nodes.map((node): PlanNode => {
    const base = { path: node.path, kind: node.kind, title: node.title, summary: node.summary, ...(node.origin ? { origin: node.origin } : {}), ...(node.sources ? { sources: pivotSources(node, paths) } : {}) }
    if (node.table) return { ...base, markdown: "", table: node.table }
    const cited = new Set((node.blocks ?? []).map(attachedFileId))
    const files = (pivot.files ?? []).filter((file) => cited.has(file.id))
    return { ...base, markdown: renderBlocks(node.blocks ?? [], { storedAddresses: true }), ...(files.length > 0 ? { files } : {}) }
  })
  // Un lien vers une racine exportée ou sous elle : le nom de la racine, puis le reste du chemin.
  const relink = (sourcePath: string): string | null => {
    const root = pivot.roots.find((candidate) => sourcePath === candidate.path || sourcePath.startsWith(`${candidate.path}/`))
    return root ? `${root.name}${sourcePath.slice(root.path.length)}` : null
  }
  return { nodes, roots: pivot.roots.map((root) => root.name), relink, notes: [], ...(pivot.source.prefix ? { sourcePrefix: pivot.source.prefix } : {}) }
}

/** Le refus d'un ZIP de plus de `TREE_NODES_MAX` nœuds. */
const tooManyNodes = () => new PlatformError("too_large", `The zip gives more than ${TREE_NODES_MAX} nodes: split it.`)

/** Les dossiers d'un ZIP, leur chemin et le premier nom que les fichiers leur donnent, en une passe. Chacun est un nœud. */
function foldersOf(files: Iterable<string>): Map<string, string> {
  const titles = new Map<string, string>()
  for (const file of files) {
    let path = ""
    for (const name of file.split("/").slice(0, -1)) {
      path = path === "" ? segment(name) : `${path}/${segment(name)}`
      if (titles.has(path)) continue
      if (titles.size === TREE_NODES_MAX) throw tooManyNodes()
      titles.set(path, name)
    }
  }
  return titles
}

/**
 * Un ZIP ou un dossier : un sous-dossier est un nœud parent, un `.md` une page, un `.csv` un tableau. La page d'un
 * dossier est `<dossier>.md` à côté de lui, sinon `<dossier>/index.md` ; les deux présents, le premier l'emporte et le
 * rapport le dit. Un dossier sans page devient une page vide titrée d'après lui. Les nœuds se comptent avant qu'un seul
 * texte ne se lise.
 */
async function zipPlan(bytes: Uint8Array): Promise<ImportPlan> {
  const { files, ignored } = zipEntries(bytes)
  if (files.size === 0) throw new PlatformError("invalid_arguments", "The zip holds no .md nor .csv file.")
  const notes = ignored.length > 0 ? [`Ignored files, neither .md nor .csv: ${ignored.slice(0, 20).join(", ")}${ignored.length > 20 ? ` and ${ignored.length - 20} more` : ""}.`] : []
  const folders = foldersOf(files.keys())
  const fileNodes = new Map<string, string>()
  const folderNodes = new Map<string, string>()
  const pages = new Map<string, { name: string; fileName: string }>()
  const fromIndex = new Set<string>()
  const pathOf = (parts: readonly string[]) => parts.map(segment).join("/")
  // D'abord les fichiers ordinaires, puis les `index.md`, qui ne prennent une page que si `<dossier>.md` manque.
  const ordered = [...files.keys()].sort((a, b) => Number(/(^|\/)index\.md$/i.test(a)) - Number(/(^|\/)index\.md$/i.test(b)) || a.localeCompare(b))
  for (const name of ordered) {
    const parts = name.split("/")
    for (let end = 1; end < parts.length; end++) {
      const folder = parts.slice(0, end).join("/")
      if (!folderNodes.has(folder)) folderNodes.set(folder, pathOf(parts.slice(0, end)))
    }
    const fileName = parts[parts.length - 1]
    const isIndex = /^index\.md$/i.test(fileName) && parts.length > 1
    const path = isIndex ? pathOf(parts.slice(0, -1)) : pathOf([...parts.slice(0, -1), fileBaseName(fileName)])
    fileNodes.set(name, path)
    if (pages.has(path)) {
      notes.push(isIndex ? `${name} ignored: ${parts.slice(0, -1).join("/")}.md already holds the page of that folder.` : `${name} ignored: another file gives the same path ${path}.`)
      continue
    }
    pages.set(path, { name, fileName })
    if (isIndex) fromIndex.add(path)
  }
  // Un dossier sans page : une page vide titrée d'après lui, pour que ses enfants aient un parent.
  const bare = [...folders].filter(([path]) => !pages.has(path))
  if (pages.size + bare.length > TREE_NODES_MAX) throw tooManyNodes()
  const nodes: PlanNode[] = []
  const reading = newReading()
  for (const [path, { name, fileName }] of pages) {
    nodes.push(await textNode(fileExtension(fileName) === "csv" ? "csv" : "md")(path, files.get(name) ?? [], fileName, reading))
  }
  for (const [path, name] of bare) {
    const title = name.slice(0, 200)
    nodes.push({ path, kind: "page", title, summary: `Le dossier ${title}.`.slice(0, 200), markdown: "" })
  }
  const sorted = nodes.sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path))
  if (fromIndex.size > 0 && notes.length === 0) notes.push(`${fromIndex.size} folder page(s) read from index.md.`)
  // Un lien vers un fichier du ZIP devient un `[[chemin]]` du plan, que l'écriture recolle ; les absents sont dits.
  const resolver = fileResolver(fileNodes, folderNodes)
  const missing: string[] = []
  let absent = 0
  for (const node of sorted) {
    const source = pages.get(node.path)?.name
    if (source === undefined || node.markdown === "") continue
    node.markdown = rewriteFileLinks(node.markdown, resolver(source), (target) => void (absent++ < 20 && missing.push(`${source} -> ${target.slice(0, 200)}`)))
    await reading.pace.step()
  }
  if (absent > 0) notes.push(`Links to files that are not in the zip, left as they are: ${missing.join(", ")}${absent > 20 ? ` and ${absent - 20} more` : ""}.`)
  const paths = new Set(sorted.map((node) => node.path))
  const roots = [...new Set(sorted.map((node) => node.path.split("/")[0]))]
  return { nodes: sorted, roots, relink: relinkWithin(paths, roots), notes }
}

/** Le plan d'une source déjà téléchargée, selon son format ; `name` : le nom de fichier de son adresse. */
export async function importPlan(format: Exclude<TreeImportFormat, "auto">, bytes: Uint8Array, name: string): Promise<ImportPlan> {
  if (format === "json") return pivotPlan(bytes)
  if (format === "zip") return zipPlan(bytes)
  const fileName = name || (format === "csv" ? "import.csv" : "import.md")
  const path = segment(fileBaseName(fileName))
  const node = await textNode(format)(path, piecesOf(bytes), fileName, newReading())
  return { nodes: [node], roots: [path], relink: relinkWithin(new Set([path]), [path]), notes: [] }
}

// ------------------------------------------------------------------------------------- Export ZIP

/** Le frontmatter d'une page exportée : titre, résumé, son genre quand c'est une procédure, ses sources ; relu par `readPageMarkdown`. */
function frontmatter(node: PivotNode, paths: ReadonlySet<string>): string {
  // Le lecteur de frontmatter prend ce qu'entourent les guillemets, sans échappement : celui que la valeur ne porte pas.
  const quote = (value: string) => (value.includes('"') ? (value.includes("'") ? value.replace(/["']/g, "") : `'${value}'`) : `"${value}"`)
  const sources = node.sources ? ["sources:", ...sourceLines(pivotSources(node, paths).entries)] : []
  return ["---", `title: ${quote(node.title)}`, `summary: ${quote(node.summary)}`, ...(node.kind === "procedure" ? ["kind: procedure"] : []), ...sources, "---", ""].join("\n")
}

/**
 * Le pivot rendu pour une personne : un `.md` par page ou procédure (frontmatter, puis le corps), un `.csv` par tableau ;
 * la page d'un dossier est `<dossier>.md` à côté de `<dossier>/`. Les liens restent ceux de la source : un import de ce
 * ZIP les recolle quand ils visent un fichier du ZIP.
 */
export function pivotZip(pivot: TreePivot): Uint8Array {
  const entries: Record<string, Uint8Array> = {}
  const paths = pathsOf(pivot)
  for (const node of pivot.nodes) {
    if (node.table) {
      const rows = node.table.rows.map((row) => new Map(Object.entries(row.set)))
      entries[`${node.path}.csv`] = strToU8(toCsv(node.table.header.columns, rows, "fr"))
      continue
    }
    entries[`${node.path}.md`] = strToU8(`${frontmatter(node, paths)}\n${renderBlocks(node.blocks ?? [], { storedAddresses: true })}\n`)
  }
  return zipSync(entries, { level: 6 })
}
