// `node.export_tree` et `node.import_tree`, derrière `call`, sans outil ajouté (ADR-002) : une arborescence passe d'un
// MCP Oto à un autre par une URL signée que la plateforme destinataire télécharge elle-même. L'assistant ne fait que
// relayer l'adresse : aucun contenu ne passe par la conversation, aucune borne de volume ne lui revient. Adaptateurs fins
// : la lecture est dans `collect.ts`, les formats dans `formats.ts`, l'écriture dans `import.ts`, les fichiers joints et la
// purge des exports expirés dans `files.ts`.
import { strToU8 } from "fflate"
import { fileExtension } from "../../schemas/csv"
import {
  TREE_EXPORT_URL_SECONDS,
  TREE_FORMAT_VERSION_SOURCES,
  TREE_IMPORT_BYTES_MAX,
  treeExportArgsSchema,
  treeImportArgsSchema,
  type TreeImportArgs,
  type TreePivot,
} from "../../schemas/tree-transfer"
import { defineFunction, type FunctionContext, type FunctionOutput } from "../catalog/define"
import { fetchesCallerUrls } from "../catalog/surface-source"
import { PlatformError } from "../errors"
import { boundedBytes, onStorage, readableFile, requireStore } from "../files/service"
import { fileStore, objectKey, storageCause } from "../files/store"
import { fileIdOfUrl } from "../nodes/markdown-files"
import { fetchSource } from "../uploads-fetch"
import { collectTree, type ExportReport } from "./collect"
import { exportKey, purgeExpiredExports, treeFetchDeps } from "./files"
import { detectFormat, importPlan, pivotZip } from "./formats"
import { idsAt } from "./arrival"
import { fittedData, incompleteLine } from "./import-report"
import { CHECK_BUDGET_MS, checkTree, findingLine } from "./inspect"
import { reportLines, runImport, type ImportReport } from "./import"
import { tableLine, tallyLine, tallyOfPlan, type Tally } from "./tally"

/** Les lignes d'une liste nommée du rapport, ou rien quand elle est vide. */
function section(title: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : [`${title} (${items.length}):`, ...reportLines(items).map((item) => `- ${item}`)]
}

/** Les listes que les données coupent aussi, avec leur longueur entière ; rien quand elles tiennent. */
function cutLists(data: Record<string, unknown>): string[] {
  const cut = Object.entries((data.cut as Record<string, number> | undefined) ?? {})
  return cut.length === 0 ? [] : [`Lists cut in the data of this answer too (whole length): ${cut.map(([name, length]) => `${name} ${length}`).join(", ")}.`]
}

/** Dite à chaque export, sans nombre : elle ne montre pas si une page exportée en cite une. */
const SOURCES_LEFT = "Sources you cannot read do not travel."

/**
 * Dite à chaque export, et dans la description de `node.export_tree` : ce que `collectTree` ne lit pas. « comment threads »,
 * pas « comments » : le commentaire qui prouve la valeur d'une cellule voyage.
 */
const NOT_IN_FILE = "Unpublished drafts, comment threads, share links, access rules and history are not in the file."

/** Dite quand le fichier porte des sources : une plateforme qui ne lit pas cette version refuse le fichier. */
const CARRIES_SOURCES = `This file carries sources (version ${TREE_FORMAT_VERSION_SOURCES} of the format): the platform that imports it must read that version.`

function exportText(url: string, pivot: TreePivot, format: string, report: ExportReport): string {
  return [
    `Exported ${pivot.nodes.length} node(s) as ${format}. Give this address to node.import_tree on the other platform (it downloads it itself; valid 1 hour, readable several times): ${url}`,
    NOT_IN_FILE,
    SOURCES_LEFT,
    ...(format === "json" && pivot.version === TREE_FORMAT_VERSION_SOURCES ? [CARRIES_SOURCES] : []),
    ...(report.unreadable > 0 ? [`Incomplete: ${report.unreadable} content(s) under these roots were left out, because you cannot read them. Tell the user; someone who reads them can export them.`] : []),
    ...section("Links outside the export, left as they are", report.orphans.map((orphan) => `${orphan.from} → ${orphan.to}`)),
    ...section("Left out", report.skipped.map((skipped) => `${skipped.path}: ${skipped.reason}`)),
    ...section("Attached files not carried (only their mention travels; a zip carries none)", report.files.map((file) => `${file.from}: ${file.name}`)),
    ...section("Sources not carried: a file, or a page outside the export", report.sources.map(({ from, source }) => `${from}: ${source}`)),
  ].join("\n")
}

async function runExport(context: FunctionContext, args: { paths: string[]; format?: "json" | "zip" }): Promise<FunctionOutput> {
  const store = requireStore()
  await purgeExpiredExports(store, context.identity.org.id)
  const format = args.format ?? "json"
  const { pivot, report } = await collectTree(context.db, context.identity, args.paths, { origin: context.origin, store: format === "json" ? store : null })
  const bytes = format === "zip" ? pivotZip(pivot) : strToU8(JSON.stringify(pivot))
  const name = `${pivot.roots.map((root) => root.name).join("_").slice(0, 80)}.${format}`
  const key = exportKey(context.identity.org.id, format)
  const mime = format === "zip" ? "application/zip" : "application/json"
  try {
    await store.put(key, bytes, mime)
  } catch (error) {
    console.error("[platform] node.export_tree: storage put failed", storageCause(error))
    throw new PlatformError("conflict", "The file storage did not keep the export: try again in a moment.")
  }
  const url = await store.readUrl(key, { contentType: mime, disposition: `attachment; filename="${name}"`, seconds: TREE_EXPORT_URL_SECONDS })
  const fixed = {
    url,
    format,
    nodes: pivot.nodes.length,
    bytes: bytes.byteLength,
    expires_in_seconds: TREE_EXPORT_URL_SECONDS,
    roots: pivot.roots,
    unreadable: report.unreadable,
    files: pivot.files?.length ?? 0,
  }
  // Au-delà du plafond, la porte omettrait toutes les données, l'adresse comprise.
  const data = fittedData(fixed, [
    ["skipped", report.skipped],
    ["files_left", report.files],
    ["sources_not_carried", report.sources],
    ["orphans", report.orphans],
  ])
  return { text: [exportText(url, pivot, format, report), ...cutLists(data)].join("\n"), data, next: ["node.import_tree"] }
}

export const nodeExportTree = defineFunction({
  name: "node.export_tree",
  connector: "node",
  class: "read",
  origin: "paquet",
  description:
    `Exports one or several roots, each with everything under it that you can read, to a signed address valid one hour: json is the faithful pivot (pages and procedures with their typed blocks, tables with their header, rows and the proof of each value), meant for node.import_tree on another Oto platform; zip gives one .md per page and one .csv per table, for a person. Use it to copy a knowledge base, a team folder or a set of procedures to another organisation: give the address to node.import_tree there; the content never goes through this conversation. Links to pages outside the export are kept as they are and listed; json carries the attached files, zip only their mention. The sources of a page travel when they are https addresses or pages of the export. ${NOT_IN_FILE} In French: exporter les pages d'une équipe ou d'un dossier, sauvegarder, transférer une arborescence.`,
  schema: treeExportArgsSchema,
  examples: [{ paths: ["sav"] }, { paths: ["sav/fiches", "sav/procedures"], format: "zip" }],
  refusals: [
    "An unknown root, or one you cannot read; a root under another root of the same call; two roots with the same last segment (export their common parent).",
    "More than 2,000 nodes (export the folders one by one); a platform without file storage (not_enabled).",
  ],
  next: ["node.import_tree"],
  run: runExport,
  checkArgs: async () => ["node.export_tree is called by an assistant, not by a procedure"],
})

/** Le nom de fichier d'une adresse : son dernier segment, sans requête. */
function fileNameOf(address: string): string {
  try {
    const path = new URL(address).pathname
    return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1))
  } catch {
    return ""
  }
}

/** Les sources laissées, page par page, en nombre seulement. */
const sourcesLeftLines = (report: ImportReport): string[] => section("Entries of sources: left out, number per page (not in the form of a source, or not available here)", report.sourcesLeft.map(({ path, count }) => `${path}: ${count}`))

/** Le compte de ce que l'appel a fait des nœuds de la source, et de ce qu'il a réécrit. */
function countsLine(run: Awaited<ReturnType<typeof runImport>>): string {
  const { report } = run
  const counts = `${report.created.length} created, ${report.updated.length} updated, ${report.skipped.length} kept or left out, ${report.refused.length} refused, ${report.drafts.length} kept as drafts`
  const rewritten = report.rewritten.paths + report.rewritten.prefixes > 0 ? `; rewritten: ${report.rewritten.paths} path(s) in table cells, ${report.rewritten.prefixes} tool name(s) of the source organisation` : ""
  return `The source holds ${run.nodes} node(s). This call: ${counts}${rewritten}.`
}

/** Le temps d'un appel d'import au-delà duquel le contrôle ne se lance pas : la route MCP a 60 s, le contrôle lit chaque nœud. */
const CHECK_AFTER_MS_MAX = 20_000

/**
 * Le contrôle de ce qui est arrivé, une fois l'import fini (`node.check`) : ses problèmes, et ce qui l'a empêché (une racine
 * que rien n'a créée, un arbre trop grand) ; toutes les racines tiennent dans le temps d'un contrôle ; quand l'import a pris trop de temps, la consigne de le lancer, sans le lancer.
 */
async function checkImported(context: FunctionContext, run: { roots: readonly string[]; elapsedMs: number }): Promise<{ problems: string[]; notes: string[] }> {
  if (run.elapsedMs > CHECK_AFTER_MS_MAX) return { problems: [], notes: [`Not checked in this call (time): call node.check on ${run.roots.join(", ")}.`] }
  const problems: string[] = []
  const notes: string[] = []
  const started = Date.now()
  for (const root of run.roots) {
    const budgetMs = CHECK_BUDGET_MS - (Date.now() - started)
    if (budgetMs <= 0) {
      notes.push(`Not checked in this call (time): call node.check on ${root}.`)
      continue
    }
    await checkTree(context.db, context.identity, root, { budgetMs }).then(
      ({ findings, total, next, partial }) => {
        notes.push(...partial)
        problems.push(...findings.map(findingLine))
        if (next !== null) notes.push(`${root}: ${next} of ${total} nodes checked in this call (time): call node.check on it with continue_from ${next} for the others.`)
      },
      (error: unknown) => notes.push(`node.check could not run on ${root}: ${error instanceof Error ? error.message : String(error)}`),
    )
  }
  return { problems, notes }
}

/** Une validation à blanc : ce que l'import ferait, sans rien d'écrit ; l'espace et les chemins trop longs d'abord. */
function checkText(run: Awaited<ReturnType<typeof runImport>>, args: TreeImportArgs, source: Tally): string {
  const { report } = run
  return [
    `Check only: nothing was written under ${args.parent}. The source holds ${run.nodes} node(s): ${report.created.length} would be created, ${report.updated.length} updated, ${report.skipped.length} kept or left out, ${report.refused.length} refused.`,
    `In the source, to compare with node.count after the import: ${tallyLine(source)}.`,
    ...section("Tables of the source", source.tables.map(tableLine)),
    ...report.notes,
    ...section("Already there, incomplete", report.incomplete.map(incompleteLine)),
    ...section("Would be refused", report.refused.map((item) => `${item.path}: ${item.reason}`)),
    ...section("Would be updated", report.updated),
    ...section("Would stay as they are", report.skipped.map((item) => `${item.path}: ${item.reason}`)),
    ...section("Would be created", report.created),
    "Not checked: what only the write can tell (a path held by a content you cannot see, a row or a procedure refused, a source left out, a file that does not download).",
  ].join("\n")
}

/** Où relire la suite des listes que la réponse a coupées ; les identifiants par `node.tree`, page par page. */
function cutLines(data: Record<string, unknown>, roots: readonly string[]): string[] {
  return cutLists(data).map((line) => `${line} node.tree on ${roots.join(", ")} lists every node with its id, page by page.`)
}

function importText(run: Awaited<ReturnType<typeof runImport>>, args: TreeImportArgs, checked: { problems: readonly string[]; notes: readonly string[] }, source: Tally): string {
  const report: ImportReport = run.report
  if (run.checkOnly) return checkText(run, args, source)
  const head = run.next
    ? `Import under ${args.parent} stopped at step ${run.done} of ${run.total} (time limit): call node.import_tree again with the same arguments and continue_from "${run.next}".`
    : `Import under ${args.parent} done.`
  return [
    head,
    ...section("Who sees it", run.spaces.map((one) => `${one.path}: ${one.text}`)),
    countsLine(run),
    ...section("Created", report.created),
    ...section("Updated", report.updated),
    ...section("Kept as they were", report.skipped.map((item) => `${item.path}: ${item.reason}`)),
    ...section("Already there, incomplete", report.incomplete.map(incompleteLine)),
    ...section("Already there before the import: they keep no original date or name", report.withoutOrigin),
    ...section("Refused", report.refused.map((item) => `${item.path}: ${item.reason}`)),
    ...section("Kept as drafts, their publication refused (fix them, then publish)", report.drafts.map((item) => `${item.path}: ${item.reason}`)),
    ...section("Links outside the imported tree, left as they are", report.orphans.map((orphan) => `${orphan.from} → ${orphan.to}`)),
    ...sourcesLeftLines(report),
    ...report.notes,
    ...checked.notes,
    ...(checked.problems.length > 0 ? section("node.check on what arrived, to fix", checked.problems) : []),
    ...(run.next || checked.notes.length > 0 || checked.problems.length > 0 ? [] : ["node.check on what arrived: nothing to fix."]),
  ].join("\n")
}

export { setTreeFetchDeps, type TreeFetchDeps } from "./files"

/**
 * Les octets de la source : un fichier joint à une page de cette plateforme (l'adresse que `read` donne d'un fichier) est
 * lu dans son stockage, sous le droit de lecture de sa page ; toute autre adresse est téléchargée, avec les gardes de
 * `fetchSource`. Le fichier joint est la voie d'un arbre posé sur le disque de la personne : joint à l'écran ou par
 * `upload.link`, puis importé, et relu à chaque `continue_from`.
 */
async function sourceOf(context: FunctionContext, address: string): Promise<{ bytes: Uint8Array; type: string | null; name: string }> {
  const fileId = fileIdOfUrl(address)
  if (fileId !== null) {
    const store = requireStore()
    const file = await readableFile(context.db, context.identity, fileId)
    const url = await onStorage("read url", () => store.readUrl(objectKey(context.identity.org.id, file.id), { contentType: "application/octet-stream", disposition: "attachment" }))
    return { bytes: await boundedBytes(url, file.name, TREE_IMPORT_BYTES_MAX), type: null, name: file.name }
  }
  // Fermé par l'hôte (`registerHostSurface`) : le refus dit la voie qui reste, le fichier joint à une page.
  if (!fetchesCallerUrls()) {
    throw new PlatformError("invalid_arguments", "This platform does not download from an address. Attach the file to a page, then give the address of that attached file as source_url.")
  }
  const fetched = await fetchSource(address, { ...treeFetchDeps(), maxBytes: TREE_IMPORT_BYTES_MAX, timeoutMs: 30_000 })
  if ("failure" in fetched) throw new PlatformError("invalid_arguments", `Could not download the source: ${fetched.failure}. Export it again (an export address lasts one hour), or give another address.`)
  return { bytes: fetched.bytes, type: fetched.type, name: fileNameOf(address) }
}

async function runImportTree(context: FunctionContext, args: TreeImportArgs): Promise<FunctionOutput> {
  await purgeExpiredExports(fileStore(), context.identity.org.id)
  const fetched = await sourceOf(context, args.source_url)
  const name = fetched.name
  const format = detectFormat(args.format ?? "auto", fetched.bytes, fetched.type, name)
  const plan = await importPlan(format, fetched.bytes, name || `import.${fileExtension(name) || format}`)
  const run = await runImport(context, plan, { ...args, source: name || "node.import_tree" })
  const checked = run.next || run.checkOnly ? { problems: [], notes: [] } : await checkImported(context, run)
  const { report } = run
  const source = tallyOfPlan(plan)
  const { tables, ...totals } = source
  const fixed = {
    parent: args.parent,
    format,
    ...(run.checkOnly ? { check_only: true, source: totals } : { done: run.done, total: run.total }),
    ...(run.next ? { continue_from: run.next } : {}),
    rewritten: report.rewritten,
    nodes: run.nodes,
  }
  const ids = run.checkOnly ? {} : await idsAt(context, [...report.created, ...report.updated])
  // Ce qui est à corriger d'abord : `node.tree` relit le reste.
  const data = fittedData(fixed, [
    ["incomplete", report.incomplete],
    ["refused", report.refused],
    ["drafts", report.drafts],
    ...(run.next || run.checkOnly ? [] : ([["problems", checked.problems], ["spaces", run.spaces.map(({ path, space }) => ({ path, space }))]] as const)),
    ...(run.checkOnly ? ([["source_tables", tables]] as const) : []),
    ["skipped", report.skipped],
    ["without_origin", report.withoutOrigin],
    ["orphans", report.orphans],
    ["sources_left", report.sourcesLeft],
    ["updated", report.updated],
    ["created", report.created],
    ...(run.checkOnly ? [] : ([["ids", Object.entries(ids).map(([path, id]) => ({ path, id }))]] as const)),
  ])
  const text = [importText(run, args, checked, source), ...(run.checkOnly ? [] : cutLines(data, run.roots))].join("\n")
  return { text, data, next: ["node.import_tree", "node.count", "node.check"] }
}

export const nodeImportTree = defineFunction({
  name: "node.import_tree",
  connector: "node",
  class: "write",
  origin: "paquet",
  description:
    "Imports a tree under an existing page, from an https address the platform downloads itself: the address node.export_tree gave on another Oto platform (json, faithful: blocks, table headers, rows and proofs, attached files), or a .zip (folders become parent pages, .md files pages, .csv files tables; a folder's page is <folder>.md next to it or <folder>/index.md), a single .md (one page) or a single .csv (one table, columns inferred); or the address of a file attached to a page of this platform, as read gives it. Links between imported pages follow their new paths, and so do their sources (the sources: key of a .md front matter; an entry that cannot be a source here is left out and counted). A path already taken: skip (default) keeps it unless it is empty, complete does the same and adds the rows a table already there lacks, overwrite updates it (same kind), suffix puts the imported root next to it. Use it after node.export_tree, or to bring a folder of markdown files; for a file on the person's disk, attach it to a page first (on screen, or upload.link kind file), then pass the address of that file. A long import answers continue_from: call again with it; if it is lost, call again with collision complete. Under the shared space, what it creates goes to your private space unless space says everyone; the answer says who sees the tree. check_only: true first, on a large tree: it writes nothing and tells who would see it, the paths too long, the paths taken, and what the source holds, to compare with node.count afterwards. In French: importer, restaurer, greffer une arborescence.",
  schema: treeImportArgsSchema,
  examples: [
    { source_url: "https://storage.example.com/exports/sav.json?X-Amz-Signature=…", parent: "csm_sav" },
    { source_url: "https://example.com/base.zip", parent: "csm_sav/base_connaissances", root_folder: false, collision: "overwrite" },
    { source_url: "https://example.com/base.zip", parent: "annonces", space: "everyone", check_only: true },
  ],
  refusals: [
    "source_url that cannot be downloaded (not https, private address, more than 25 MB, expired export): export it again; the address of an attached file you cannot read (not_found).",
    "A source that is not an Oto tree, a readable zip, a markdown file or a CSV; a CSV whose quote is never closed.",
    "A source that carries original dates and names without take_over: true, or take_over by someone who is not an administrator (forbidden): nothing is written.",
    "space everyone under a parent that is not in the shared space: nothing is written.",
    "An unknown parent, or one you cannot read. Each node: the refusals of write and table.write (rights under the parent, kind of an existing node, an arrival path over 200 characters, a row the table refuses), listed in the report while the others are imported.",
  ],
  next: [],
  run: runImportTree,
  checkArgs: async () => ["node.import_tree is called by an assistant, not by a procedure"],
})
