// L'import d'une arborescence (`node.import_tree`) : le plan d'une source (`formats.ts`) greffé sous un parent de la
// destination, en deux passes, sous les droits de l'appelant. Passe 1 : chaque nœud créé vide, un parent avant ses
// enfants, pour réserver les chemins ; passe 2 : chaque contenu écrit, ses liens recollés au nouveau préfixe ; puis
// l'en-tête complet d'un tableau du pivot (file de travail, tableau fermé, preuve exigée), posé après ses lignes pour
// qu'aucune ne soit refusée par une règle qui ne valait pas à leur écriture. Chaque écriture passe par le service de
// `write` ou de `table.write` : droits, bornes et refus sont les leurs (ADR-012 § 3). Rien n'est gardé entre deux
// appels : un import se reprend par son chemin (une page vide se remplit, une page écrite se garde ou s'écrase), et une
// réponse arrêtée par le temps donne l'étape d'où repartir. Un nœud que l'import crée puis ne peut remplir ne reste pas
// vide : une page ou un tableau partent à la corbeille, une procédure garde son texte en brouillon. Un chemin tenu à
// l'arrivée (un Contexte, un chemin pris ou réservé) fait placer le nœud au premier chemin libre, ses enfants le suivant.
// Sans lui, une base de connaissances se recopierait page par page par l'assistant, et un tableau y perdrait son schéma et
// ses preuves.
import { dayFirstText, zonelessColumns, zonelessText } from "../../schemas/csv-cells"
import { sourcesOp, UNREAD_IN_TEXT } from "../../schemas/sources"
import type { TableHeader } from "../../schemas/tables"
import type { TreeCollision, TreeImportArgs } from "../../schemas/tree-transfer"
import type { FunctionContext } from "../catalog/define"
import { inTransaction, isDeadlockConflict, isPlatformError, PlatformError } from "../errors"
import { findNode, parentPath, type NodeRow } from "../nodes/lookup"
import { freePath, lastSegment } from "../nodes/segments"
import { citedByPage, prepareSources } from "../nodes/sources"
import { loadBlocks } from "../nodes/store"
import { trashNode } from "../nodes/trash"
import { writeNodeLazily } from "../nodes/write-lazy"
import type { WriteOrigin } from "../nodes/write-result"
import { ownerAtCreation } from "../nodes/write-space"
import { importRows, inferredHeader } from "../tables/import"
import { publishedHeader } from "../tables/meta"
import { countRows } from "../tables/rows"
import { arrivals, plannedArrival, type Arrival } from "./arrival"
import { carryFiles, stillMissing } from "./files"
import type { ImportPlan, PlanNode } from "./formats"
import { chunksOf, csvRows, destinationOf, rowWrite, sourcesAt, topOf, type Run } from "./import-content"
import { decodeCursor, emptyReport, encodeCursor, longTables, refusalOf, steps, tooLong, type ImportRun } from "./import-report"
import { keepOrigin, originsNote } from "./import-origins"
import { missingRows, writeMissingRows, writeTableRows, type PlanRows } from "./import-rows"

export { reportLines, type ImportReport } from "./import-report"

/** Le temps d'un appel avant de rendre la main : la route MCP a 60 s, la réponse et le journal en prennent une part. */
const TIME_BUDGET_MS = 40_000

export { encodeCursor } from "./import-report"

/** Ce qu'un nœud déjà là contient : rien (une page sans bloc publié ni source, un tableau sans ligne), ou du contenu. */
async function isEmpty(run: Run, node: NodeRow): Promise<boolean> {
  if (node.kind === "table") return (await countRows(run.context.db, node.id)) === 0
  if ((await loadBlocks(run.context.db, node.id, "published")).length > 0) return false
  const cited = await inTransaction(run.context.db, "import: sources", (sql) => citedByPage(sql, node, { state: "published", links: false }))
  return cited.sources.length + cited.hidden === 0
}

/** Le genre d'un nœud de la destination, comparé à celui du plan (un Contexte compte comme une page). */
function kindOf(node: NodeRow): string {
  return node.kind === "context" ? "page" : node.kind
}

/** L'en-tête de création d'un tableau : colonnes et clé seulement ; file de travail, fermeture et preuve après les lignes. */
async function creationHeader(node: PlanNode): Promise<{ columns: TableHeader["columns"]; key: string }> {
  if (node.table) return { columns: node.table.header.columns, key: node.table.header.key }
  const csv = node.csv ?? { headers: [], rows: [] }
  return inferredHeader(csv.headers, csv.rows, undefined)
}

/** Le nœud placé au premier chemin libre à côté de `destination`, retenu pour ses enfants et pour un appel suivant. */
async function placeBeside(run: Run, node: PlanNode, destination: string): Promise<string> {
  const placed = await freePath(run.context.db, run.context.identity, { parent: parentPath(destination) ?? run.args.parent, segment: lastSegment(destination) })
  run.cursor.placed[node.path] = placed
  return placed
}

/** La création vide d'un nœud au chemin `target`, dans l'espace demandé ; à blanc, le chemin est seulement retenu. Les colonnes d'heures sans fuseau d'un CSV, créées en texte, se disent au rapport. */
async function createEmpty(run: Run, node: PlanNode, target: string): Promise<void> {
  const long = tooLong(target)
  if (long !== null) throw new PlatformError("invalid_arguments", long)
  if (run.planned) run.planned.add(target)
  else {
    const header = node.kind === "table" ? await creationHeader(node) : undefined
    const body = header ? { header } : {}
    const space = run.args.space ? { space: run.args.space } : {}
    await writeNodeLazily(run.context.db, run.context.identity, { path: target, kind: node.kind, title: node.title, summary: node.summary, ...space, ...body }, run.origin)
    const zoneless = header && node.csv ? zonelessColumns(header, node.csv.rows) : []
    if (zoneless.length > 0) run.report.notes.push(`${target}: ${zonelessText(zoneless)}`)
  }
  run.report.created.push(target)
  if (!run.planned) await keepOrigin(run.context, run.report, { node, destination: target, isNew: true })
}

/** Une page du plan qui en porte d'autres : créée même quand son propre contenu est refusé. */
const holdsOthers = (run: Run, node: PlanNode): boolean => node.kind !== "table" && run.plan.nodes.some((other) => other.path.startsWith(`${node.path}/`))

const tooLargeText = (refusal: string) => `too_large: ${refusal}`

/**
 * Passe 1 : le chemin réservé, le nœud créé vide s'il manque ; un chemin pris se juge selon `collision`. Un Contexte à
 * l'arrivée ne se remplace jamais : le nœud va au premier chemin libre à côté, comme quand le chemin est tenu par un
 * contenu qu'on ne voit pas, un ancien chemin ou un nom réservé. Sous un parent que l'import n'a pas pu créer, le nœud
 * est laissé, et le rapport le dit.
 */
async function reserve(run: Run, node: PlanNode): Promise<void> {
  const destination = destinationOf(run, node.path)
  if (destination === null) {
    run.report.notes.push(`${node.path}: its content goes directly under ${run.args.parent}; the root page itself is not created.`)
    return
  }
  // Avant toute lecture : un chemin trop long ne se cherche pas, et chaque nœud dessous l'est aussi, dit avec sa longueur.
  const long = tooLong(destination)
  if (long !== null) return void run.report.refused.push({ path: destination, reason: long })
  if (node.refusal !== undefined && !holdsOthers(run, node)) return void run.report.refused.push({ path: destination, reason: tooLargeText(node.refusal) })
  const { db, identity } = run.context
  const above = parentPath(destination)
  const underPlanned = above !== null && run.planned?.has(above) === true
  if (above !== null && above !== run.args.parent && !underPlanned && !(await findNode(db, identity, above))) {
    run.report.skipped.push({ path: destination, reason: "left out: its parent was not imported" })
    return
  }
  // Sous un nœud qu'un import créerait, rien n'existe encore.
  const existing = underPlanned ? null : await findNode(db, identity, destination)
  const top = topOf(run, node.path)
  // Un nœud déjà placé par un appel précédent (`continue_from`) est à sa place : il ne se replace pas.
  const suffixed = existing !== null && run.args.collision === "suffix" && top === node.path && run.cursor.placed[node.path] === undefined
  if (existing && !suffixed && (existing.node.kind !== "context" || run.cursor.placed[node.path] !== undefined)) {
    if (kindOf(existing.node) !== node.kind) run.report.refused.push({ path: destination, reason: `already a ${existing.node.kind}, not a ${node.kind}: left as it is` })
    return
  }
  const target = existing ? await placeBeside(run, node, destination) : destination
  if (existing?.node.kind === "context") run.report.notes.push(`${destination} is a Contexte: ${node.path} was imported at ${target}.`)
  try {
    await createEmpty(run, node, target)
  } catch (error) {
    // Un interblocage n'est pas un chemin tenu : refusé tel quel, jamais placé à côté.
    if (!isPlatformError(error) || error.code !== "conflict" || isDeadlockConflict(error) || target !== destination) {
      return void run.report.refused.push({ path: target, reason: refusalOf(error) })
    }
    // Le chemin est tenu (un contenu qu'on ne voit pas, l'ancien chemin d'un contenu déplacé, un nom réservé) : à côté.
    const beside = await placeBeside(run, node, destination)
    run.report.notes.push(`${destination} is not available: ${node.path} was imported at ${beside}.`)
    await createEmpty(run, node, beside).catch((again: unknown) => run.report.refused.push({ path: beside, reason: refusalOf(again) }))
  }
}

/** Au-delà, le rapport ne nomme plus les pages qui gardent leur en-tête. */
const UNREAD_MAX = 20
const MORE_UNREAD = `More pages than the ${UNREAD_MAX} above: ${UNREAD_IN_TEXT}.`

/** Une page dont l'en-tête ne se lit pas le garde dans son texte : dit au rapport. */
function noteUnread({ report: { notes } }: Run, path: string): void {
  if (notes.filter((note) => note.endsWith(`: ${UNREAD_IN_TEXT}.`)).length < UNREAD_MAX) notes.push(`${path}: ${UNREAD_IN_TEXT}.`)
  else if (!notes.includes(MORE_UNREAD)) notes.push(MORE_UNREAD)
}

/** Les sources d'une page que l'import a laissées, comptées au rapport. */
function leaveSources(run: Run, path: string, count: number): void {
  if (count > 0) run.report.sourcesLeft.push({ path, count })
}

/**
 * Le corps d'une page ou d'une procédure : ses fichiers joints d'abord (`carryFiles`, qui exige l'écriture sur la page), puis
 * tout son texte et ses sources en une écriture ; les sources refusées sont laissées et comptées. Une procédure
 * dont la publication est refusée (une fonction que ce catalogue n'a pas) garde son texte en brouillon, à corriger à
 * l'écran ou par l'assistant, plutôt que de disparaître de l'import. Rend faux quand la page reste telle quelle : sans
 * texte, aucune source n'a été écrite.
 */
async function writeBody(run: Run, node: PlanNode, destination: string, target: { node: NodeRow; created: boolean }): Promise<boolean> {
  const { db, identity } = run.context
  const carried = node.files ? await carryFiles(run.context, { id: target.node.id, path: destination }, node.markdown, node.files) : { markdown: node.markdown, failed: [] }
  for (const file of carried.failed) run.report.refused.push({ path: `${destination} (file ${file.name})`, reason: file.reason })
  const chunks = await chunksOf(run, { ...node, markdown: carried.markdown }, destination)
  const sources = node.sources && sourcesAt(run, node.sources)
  if (chunks.length === 0) {
    // Jugées avant l'écriture : toutes laissées, elles publieraient une révision où rien ne change.
    const judged = sources?.entries.length ? await prepareSources(db, identity, { node: target.node, state: "published", ...sources }) : null
    if (!judged || judged.set.length + judged.remove.length === 0) {
      leaveSources(run, destination, judged?.change.left ?? sources?.left ?? 0)
      return false
    }
  }
  // Chaque morceau en tête, du dernier au premier : l'ordre du texte, en une écriture qui remplace tout le corps.
  const ops = [...[...chunks].reverse().map((text) => ({ op: "insert_after", text })), ...sourcesOp(sources)]
  // Des sources sans texte laissent le corps déjà là.
  const origin: WriteOrigin = { kind: "agent", ctx: run.context.ctx ?? null, file: { replace: chunks.length > 0 } }
  const summary = target.created || target.node.summary === node.summary ? {} : { summary: node.summary }
  const input = { path: destination, base_revision: target.node.revision, ops, ...summary }
  const write = async (body: Record<string, unknown>) => {
    const { data } = await writeNodeLazily(db, identity, body, origin)
    leaveSources(run, destination, (sources?.left ?? 0) + Number(data?.sources_left ?? 0))
    if (node.sources?.unread) noteUnread(run, destination)
  }
  try {
    await write(input)
  } catch (error) {
    if (node.kind !== "procedure") throw error
    await write({ ...input, publish: false })
    const shell = target.created ? "created empty, its text kept as a draft: " : "its text kept as a draft: "
    run.report.drafts.push({ path: destination, reason: `${shell}${refusalOf(error)}` })
  }
  return true
}

/**
 * Un nœud créé par cet import que son contenu n'a pu remplir : à la corbeille, pour ne pas laisser une coquille publiée
 * vide ; il quitte les créés, et le refus dit pourquoi. S'il ne peut partir, il reste, et le refus le dit aussi.
 */
async function removeShell(run: Run, destination: string, reason: string): Promise<void> {
  run.report.created = run.report.created.filter((path) => path !== destination)
  const trashed = await trashNode(run.context.db, run.context.identity, { path: destination }).then(
    () => true,
    () => false,
  )
  run.report.refused.push({ path: destination, reason: trashed ? `${reason} (the empty node created for it was put in the trash)` : `${reason} (an empty node stays at this path)` })
}

/** Un fichier que l'import d'avant n'a pas pu joindre, avec le geste ; l'import d'aujourd'hui garde la page. */
const FILE_STILL_MISSING = `it did not arrive at an earlier import, and the page holds its mention only: attach it by hand, or import again with collision "overwrite", which replaces the content of every node of the source already there`

/**
 * Un nœud déjà là, avec du contenu, que l'import garde ; ce qui lui manque de la source se redit à chaque passage, pour que
 * « déjà là » ne passe pas pour « complet ». Un tableau sans toutes les lignes de la source (un import coupé en route, des
 * lignes refusées, un tableau changé depuis) : avec `complete`, rend faux, il reste à remplir ; sinon le rapport le dit avec
 * le geste, et la passe 3 n'y touche pas : fermé, il refuserait les lignes à venir. Une page : ses fichiers jamais arrivés.
 */
async function kept(run: Run, node: PlanNode, found: NodeRow): Promise<boolean> {
  const missing = node.table ? await missingRows(run.context, { destination: found.path, nodeId: found.id, rows: node.table.rows }) : null
  if (missing && run.args.collision === "complete") return false
  if (missing) {
    run.cursor.incomplete.push(node.path)
    run.report.incomplete.push({ path: found.path, ...missing })
    return true
  }
  run.report.skipped.push({ path: found.path, reason: "already there, with content" })
  if (node.files?.length) {
    const names = stillMissing(await loadBlocks(run.context.db, found.id, "published"), node.files)
    run.report.refused.push(...names.map((name) => ({ path: `${found.path} (file ${name})`, reason: FILE_STILL_MISSING })))
  }
  return true
}

/** Les lignes d'un tableau du pivot à partir de `from` ; un arrêt au milieu se dit, avec la ligne atteinte. */
async function fillTable(run: Run, table: { destination: string; nodeId: string }, rows: PlanRows, from: number): Promise<number | null> {
  const { destination } = table
  // Avec `complete`, seulement les lignes que le tableau n'a pas.
  const writeRows = run.args.collision === "complete" ? writeMissingRows : writeTableRows
  const next = await writeRows(run.context, run.report, { ...table, rows, from, asWritten: (row) => rowWrite(run, row), outOfTime: run.outOfTime })
  if (next !== null) run.report.notes.push(`${destination}: ${next} of ${rows.length} rows written so far; the next call goes on from there.`)
  return next
}

/** Les lignes d'un CSV de la source ; les dates lues jour d'abord se disent au rapport. */
async function fillFromCsv(run: Run, destination: string, csv: NonNullable<PlanNode["csv"]>): Promise<void> {
  const rows = await csvRows(run, csv.rows)
  const { dayFirst } = await importRows(run.context, { path: destination, by: run.origin, comment: `Importé de ${run.source}`, headers: csv.headers, rows })
  if (dayFirst) run.report.notes.push(`${destination}: ${dayFirstText(dayFirst)}`)
}

/**
 * Passe 2 : le contenu d'un nœud ; un chemin pris garde le sien s'il n'est pas vide, sauf avec `overwrite` (`kept`). Rend la ligne
 * d'où repartir quand le temps de l'appel s'achève au milieu d'un tableau, `null` sinon.
 */
async function fill(run: Run, node: PlanNode, fromRow: number): Promise<number | null> {
  const destination = destinationOf(run, node.path)
  if (node.refusal !== undefined) {
    // Une page sans enfant et un tableau sont déjà dits par la première passe, qui ne les crée pas.
    if (destination !== null && holdsOthers(run, node)) run.report.refused.push({ path: destination, reason: `${tooLargeText(node.refusal)} (its page is there for what goes under it)` })
    return null
  }
  // Un nœud sans contenu (la page d'un dossier, un tableau sans ligne) n'a rien à écrire après sa création.
  const content = node.markdown.trim() !== "" || (node.sources !== undefined && node.sources.entries.length + node.sources.left > 0) || (node.table?.rows.length ?? 0) > 0 || (node.csv?.rows.length ?? 0) > 0
  if (destination === null || !content || run.planned?.has(destination) || tooLong(destination) !== null) return null
  const { db, identity } = run.context
  const found = await findNode(db, identity, destination)
  if (!found || kindOf(found.node) !== node.kind) return null
  const created = run.report.created.includes(destination)
  // Un tableau commencé par l'appel précédent (`fromRow`) se poursuit : ses lignes déjà là sont les siennes.
  if (!created && fromRow === 0 && run.args.collision !== "overwrite" && !(await isEmpty(run, found.node)) && (await kept(run, node, found.node))) return null
  if (run.planned) {
    // Des entrées toutes laissées à la lecture n'écrivent rien.
    if (node.markdown.trim() !== "" || node.kind === "table" || (node.sources && sourcesAt(run, node.sources).entries.length > 0)) run.report.updated.push(destination)
    return null
  }
  try {
    if (node.kind === "table") {
      const next = node.table ? await fillTable(run, { destination, nodeId: found.node.id }, node.table.rows, fromRow) : null
      if (next !== null) return next
      if (node.csv) await fillFromCsv(run, destination, node.csv)
    } else {
      if (!(await writeBody(run, node, destination, { node: found.node, created }))) return null
    }
    if (!created) run.report.updated.push(destination)
  } catch (error) {
    // Seule une page sans enfant importé part à la corbeille : son corps s'écrit d'un coup (un refus n'a rien écrit) ; un
    // tableau a pu garder des lignes, et des enfants y suivraient leur parent.
    const leaf = !run.plan.nodes.some((other) => other.path.startsWith(`${node.path}/`))
    if (created && node.kind === "page" && leaf) await removeShell(run, destination, refusalOf(error))
    else run.report.refused.push({ path: destination, reason: refusalOf(error) })
    return null
  }
  await keepOrigin(run.context, run.report, { node, destination, isNew: false })
  return null
}

type TableRules = Pick<TableHeader, "lifecycle" | "closed" | "proof">

/**
 * Les règles à poser sur un tableau : celles de la source, sans jamais en relâcher une que le tableau porte déjà. Sa fermeture
 * et sa preuve exigée restent ; sa file aussi, sauf avec `overwrite`, qu'on demande pour remplacer. `kept` : ce qui reste
 * malgré la source, à dire. Une file qui reste n'est pas dans `patch` : un plafond propre déjà rangé ne se réécrit pas. Rend
 * `patch: null` quand rien ne change ; un tableau que l'import vient de créer ne porte aucune règle.
 */
function rulesToSet(source: TableRules, current: TableRules, overwrite: boolean): { patch: TableRules | null; kept: string[] } {
  const keepsQueue = current.lifecycle !== undefined && !overwrite
  const differs = JSON.stringify(source.lifecycle) !== JSON.stringify(current.lifecycle)
  const lifecycle = keepsQueue || !differs ? undefined : source.lifecycle
  const [closed, proof] = [current.closed || source.closed, current.proof || source.proof]
  const changes = lifecycle !== undefined || closed !== current.closed || proof !== current.proof
  const kept = [
    ...(current.closed && !source.closed ? ["closed"] : []),
    ...(current.proof && !source.proof ? ["proof"] : []),
    ...(keepsQueue && source.lifecycle && differs ? ["work queue"] : []),
  ]
  return { patch: changes ? { ...(lifecycle ? { lifecycle } : {}), closed, proof } : null, kept }
}

/** Passe 3 : l'en-tête complet d'un tableau du pivot, ce que sa création a laissé (file de travail, fermeture, preuve). */
async function finish(run: Run, node: PlanNode): Promise<void> {
  const destination = destinationOf(run, node.path)
  const header = node.table?.header
  if (destination === null || !header || run.planned || run.cursor.incomplete.includes(node.path) || tooLong(destination) !== null || (!header.lifecycle && !header.closed && !header.proof)) return
  const { db, identity } = run.context
  const found = await findNode(db, identity, destination)
  if (!found || found.node.kind !== "table") return
  const current = publishedHeader(found.node)
  if (!("header" in current)) return
  const { patch, kept } = rulesToSet(header, current.header, run.args.collision === "overwrite")
  if (kept.length > 0) run.report.notes.push(`${destination}: kept its own rules where the source differs (${kept.join(", ")}); an import never loosens a table already there.`)
  if (!patch) return
  try {
    await writeNodeLazily(db, identity, { path: destination, base_revision: found.node.revision, header: patch }, run.origin)
  } catch (error) {
    return void run.report.refused.push({ path: `${destination} (header)`, reason: refusalOf(error) })
  }
  await keepOrigin(run.context, run.report, { node, destination, isNew: false })
}

/**
 * L'import d'un plan sous `parent` : le parent doit exister et se lire ; chaque étape à partir du curseur, jusqu'au bout
 * ou jusqu'à la fin du temps d'un appel, qui rend l'étape d'où repartir.
 */
export async function runImport(
  context: FunctionContext,
  plan: ImportPlan,
  args: TreeImportArgs & { source: string },
  now: () => number = Date.now,
): Promise<ImportRun> {
  const parent = await findNode(context.db, context.identity, args.parent)
  if (!parent) throw new PlatformError("not_found", `Unknown parent ${args.parent}. Use ${context.identity.org.prefix}_find to locate it.`)
  const collision: TreeCollision = args.collision ?? "skip"
  const origin: WriteOrigin = { kind: "agent", ctx: context.ctx ?? null }
  // L'espace demandé que le parent n'admet pas se refuse avant la première création, jamais nœud par nœud.
  if (args.space) ownerAtCreation(context.identity, { parent: parent.node, space: args.space, origin })
  const origins = originsNote(context, plan, args.take_over === true)
  const started = now()
  const run: Run = {
    context,
    plan,
    args: { parent: parent.node.path, root_folder: args.root_folder ?? true, collision, space: args.space },
    planned: args.check_only ? new Set() : null,
    origin,
    source: args.source,
    paths: new Set(plan.nodes.map((node) => node.path)),
    prefixes: plan.sourcePrefix && plan.sourcePrefix !== context.identity.org.prefix ? { from: plan.sourcePrefix, to: context.identity.org.prefix } : null,
    cursor: decodeCursor(args.continue_from),
    report: emptyReport([...plan.notes, ...origins]),
    outOfTime: () => now() - started > TIME_BUDGET_MS,
  }
  const all = steps(plan)
  let step = run.cursor.step
  let row: number | null = null
  for (; step < all.length; step++) {
    // Une validation à blanc ne se reprend pas : elle ne lit que des chemins, et va au bout.
    if (!run.planned && step > run.cursor.step && run.outOfTime()) break
    const { pass, node } = all[step]
    if (pass === "reserve") await reserve(run, node)
    else if (pass === "fill") {
      row = await fill(run, node, step === run.cursor.step ? run.cursor.row : 0)
      if (row !== null) break
    } else await finish(run, node)
  }
  const next = step < all.length ? encodeCursor({ step, row: row ?? 0, placed: run.cursor.placed, incomplete: run.cursor.incomplete }) : null
  const roots = plan.nodes.filter((node) => topOf(run, node.path) === node.path).map((node) => destinationOf(run, node.path) ?? run.args.parent)
  let spaces: Arrival[] = []
  if (run.planned) run.report.notes.push(...(await plannedArrival(context, parent.node, { space: args.space, origin })))
  else if (!next) {
    const paths = plan.nodes.flatMap((node) => destinationOf(run, node.path) ?? [])
    const seen = await arrivals(context, { paths, parent: parent.node, space: args.space })
    spaces = seen.spaces
    run.report.notes.push(...seen.notes)
  }
  if (!next) run.report.notes.push(...longTables(plan.nodes, (path) => destinationOf(run, path) ?? path))
  return { report: run.report, total: all.length, done: step, next, nodes: plan.nodes.length, roots: [...new Set(roots)], spaces, checkOnly: run.planned !== null, elapsedMs: now() - started }
}
