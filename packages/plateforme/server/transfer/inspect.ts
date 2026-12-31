// L'inventaire et le contrôle d'une arborescence (1.4.3), derrière `call`, sans outil ajouté (ADR-002) : `node.tree` liste
// ce qu'on lit sous une racine (chemin, genre, titre, publié ou non, révision), page par page ; `node.check` y cherche ce
// qui casse un usage : un lien `[[…]]` vers un chemin qui n'existe pas ou qu'on ne lit pas, un bloc `call` que la
// publication refuserait aujourd'hui, une cellule qui vaut un chemin inconnu, un outil nommé avec le préfixe d'une autre organisation. L'import
// d'une arborescence le lance sur ce qu'il a importé. Les droits sont ceux de la lecture (`readableSubtree`) : rien de ce
// qu'on ne lit pas n'est listé ni contrôlé, et un lien vers un contenu qu'on ne voit pas se dit comme un lien sans cible.
// Sans lui, inventorier un dossier demandait un export et un script, et un import ne se vérifiait qu'à la main.
import * as z from "zod/v4"
import { JOURNAL_PATH } from "../../schemas/journal"
import { NODE_PATH_PATTERN, nodePathSchema } from "../../schemas/nodes"
import { ACCESS_LEVELS, nodeLevels } from "../access"
import { defineFunction, type FunctionContext, type FunctionOutput } from "../catalog/define"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import { HELP_PATH } from "../help"
import type { Identity } from "../identity"
import { formatCount } from "../nodes/document"
import { findNode, type NodeRow } from "../nodes/lookup"
import { loadBlocks } from "../nodes/store"
import { isJsonObject } from "../json"
import { FUNCTIONS_PATH } from "../reserved-paths"
import { rowPages } from "../tables/rows"
import { MAX_DATA_CHARS } from "../tool-output"
import { citedPaths, readableSubtree } from "./collect"
import { fileLinkTargets } from "./file-links"
import { toolPrefixesIn } from "./links"

/** Contenus par page de `node.tree` et de `citation.cited_by`, au plus. */
const TREE_PAGE = 200

/** Le temps d'un contrôle avant de rendre la main : la route MCP a 60 s, et l'import le lance après 20 s au plus. */
export const CHECK_BUDGET_MS = 30_000

/** Chemins vérifiés par requête. */
const PATHS_PER_READ = 5_000

/** Problèmes au plus que le texte de `node.check` nomme : au-delà, le compte. */
const PROBLEMS_MAX = 200

/** Problèmes au plus qu'un appel garde : arrivé là, il rend la main comme à la fin de son temps. */
const FINDINGS_MAX = 2_000

const treeArgsSchema = z.strictObject({
  path: nodePathSchema.describe("The root to list, with everything under it that you can read, e.g. sav."),
  continue_from: z.number().int().min(0).optional().describe("The value given by a previous answer that stopped before the end (default: from the start)."),
})

const checkArgsSchema = z.strictObject({
  path: nodePathSchema.describe("The root to check, with everything under it that you can read, e.g. csm_sav/sav."),
  continue_from: z.number().int().min(0).optional().describe("The value given by a previous answer that stopped before the end (time limit; default: from the start)."),
})

/** La racine et ce qu'on lit sous elle ; une racine inconnue ou illisible refuse, comme `read`. */
async function treeOf(db: PlatformDb, identity: Identity, path: string): Promise<NodeRow[]> {
  const found = await findNode(db, identity, path)
  if (!found) throw new PlatformError("not_found", `Unknown path ${path}. Use ${identity.org.prefix}_find to locate it.`)
  return readableSubtree(db, identity, found.node)
}

/** L'identifiant stable et la place d'un nœud, en données. */
const treeEntry = (node: NodeRow) => ({ id: node.id, path: node.path, kind: node.kind, title: node.title, revision: node.revision })

/**
 * Une page d'une liste de contenus (`node.tree`, `citation.cited_by`) à partir de `from` : 200 au plus, et ce que les données
 * d'une réponse transmettent. Au-delà de `MAX_DATA_CHARS`, la porte les omet toutes, et les identifiants avec elles.
 */
export function pageOf<T>(items: readonly T[], from: number, entryOf: (item: T) => unknown): T[] {
  const page: T[] = []
  let left = MAX_DATA_CHARS - 1_000
  for (const item of items.slice(from, from + TREE_PAGE)) {
    left -= JSON.stringify(entryOf(item)).length + 1
    if (left < 0 && page.length > 0) break
    page.push(item)
  }
  return page
}

async function runTree(context: FunctionContext, args: z.infer<typeof treeArgsSchema>): Promise<FunctionOutput> {
  const nodes = await treeOf(context.db, context.identity, args.path)
  const from = args.continue_from ?? 0
  const page = pageOf(nodes, from, treeEntry)
  const next = from + page.length < nodes.length ? from + page.length : null
  const lines = page.map((node) => `- ${node.path} (${node.kind}, ${node.revision === 0 ? "never published" : `revision ${node.revision}`}): ${node.title}`)
  const head = `${nodes.length} node(s) under ${args.path} that you can read${next === null ? "" : `, ${from + 1} to ${from + page.length} here`}:`
  const tail = next === null ? [] : [`Call node.tree again with continue_from ${next} for the next ones.`]
  const data = {
    total: nodes.length,
    // L'identifiant stable de chaque nœud, en données seulement : un hôte qui garde ses pages par `id` le relève ici.
    nodes: page.map(treeEntry),
    ...(next === null ? {} : { continue_from: next }),
  }
  return { text: [head, ...lines, ...tail].join("\n"), data }
}

/** Les chemins qui mènent à un contenu que l'appelant lit, à sa place ou par un ancien chemin ; un contenu de niveau 0 vaut absent (H68). */
async function readablePaths(db: PlatformDb, identity: Identity, paths: readonly string[]): Promise<Set<string>> {
  const readable = new Set<string>()
  for (let from = 0; from < paths.length; from += PATHS_PER_READ) {
    const asked = paths.slice(from, from + PATHS_PER_READ)
    const rows = await inTransaction(db, "check: paths", (sql) => sql<{ path: string; id: string }[]>`
      select path, id from platform.nodes where org_id = ${identity.org.id} and deleted_at is null and path in ${sql(asked)}
      union
      select a.old_path as path, n.id from platform.node_aliases a join platform.nodes n on n.id = a.node_id
       where a.org_id = ${identity.org.id} and n.deleted_at is null and a.old_path in ${sql(asked)}`)
    const levels = await nodeLevels(db, identity, [...new Set(rows.map((row) => row.id))])
    for (const row of rows) if ((levels.get(row.id) ?? ACCESS_LEVELS.none) > ACCESS_LEVELS.none) readable.add(row.path)
  }
  return readable
}

const RESERVED: ReadonlySet<string> = new Set([JOURNAL_PATH, FUNCTIONS_PATH, HELP_PATH])

/** Un chemin cité qui se vérifie : il a la forme d'un chemin, et n'est ni un chemin réservé ni un nom de fonction. */
const checkable = (path: string) => NODE_PATH_PATTERN.test(path) && !RESERVED.has(path)

/** Les préfixes d'outils d'une autre organisation qu'un texte nomme. */
function foreignPrefixes(text: string, prefix: string): string[] {
  return toolPrefixesIn(text).filter((one) => one !== prefix)
}

/** Les blocs où un lien Markdown n'est que du texte. */
const NOT_PROSE: ReadonlySet<string> = new Set(["code", "mermaid", "call", "row"])

/** Les textes d'un bloc : son texte, et les textes de ses éléments de liste. */
function blockTexts(block: { text: string | null; data: Record<string, unknown> }): string[] {
  const items = Array.isArray(block.data.items) ? block.data.items.flatMap((item: unknown) => (typeof item === "string" ? [item] : isJsonObject(item) && typeof item.text === "string" ? [item.text] : [])) : []
  return [...(block.text ? [block.text] : []), ...items]
}

/** Les cellules texte d'une ligne de tableau. */
const cellsOf = (data: unknown): string[] => (data !== null && typeof data === "object" ? Object.values(data).filter((value): value is string => typeof value === "string") : [])

/** Un problème d'un nœud ; `link` : un chemin cité qui n'existe pas. */
type Finding = { path: string; problem: string; link?: true }

/**
 * Ce qu'un contrôle a relevé, à mémoire bornée : les chemins cités attendent d'être vérifiés par lots de
 * `PATHS_PER_READ`, seuls ceux qui ne mènent à rien de lisible restent, et `FINDINGS_MAX` problèmes au plus.
 */
function findingsLedger(db: PlatformDb, identity: Identity) {
  let findings: Finding[] = []
  const cited = new Map<string, Set<string>>()
  const missing = new Map<string, Set<string>>()
  let links = 0
  let trimmed = false
  const full = () => findings.length + links >= FINDINGS_MAX
  const miss = (path: string, source: string) => {
    const sources = missing.get(path) ?? new Set()
    if (sources.has(source)) return
    if (full()) return void (trimmed = true)
    missing.set(path, sources.add(source))
    links++
  }
  return {
    full,
    /** Un problème de plus, ou le constat qu'il n'y a plus de place. */
    add(finding: Finding) {
      if (full()) trimmed = true
      else findings.push(finding)
    },
    cite(path: string, source: string) {
      if (missing.has(path)) miss(path, source)
      else if (checkable(path)) cited.set(path, (cited.get(path) ?? new Set()).add(source))
    },
    /** Vérifie les chemins en attente, dès qu'il y en a un lot, ou tous avec `all`. */
    async verify({ all }: { all: boolean }) {
      if (cited.size === 0 || (!all && cited.size < PATHS_PER_READ)) return
      const readable = await readablePaths(db, identity, [...cited.keys()])
      for (const [path, sources] of cited) if (!readable.has(path)) for (const source of sources) miss(path, source)
      cited.clear()
    },
    /** Retire ce qu'un nœud a donné : il sera relu en entier par l'appel suivant. */
    forget(source: string) {
      findings = findings.filter((finding) => finding.path !== source)
      for (const sources of [...cited.values()]) sources.delete(source)
      for (const [path, sources] of missing) {
        if (sources.delete(source)) links--
        if (sources.size === 0) missing.delete(path)
      }
      trimmed = false
    },
    done: () => ({
      findings: [...findings, ...[...missing].flatMap(([path, sources]) => [...sources].map((source): Finding => ({ path: source, problem: `links to ${path}, which does not exist or that you cannot read`, link: true })))],
      trimmed,
    }),
  }
}

type Ledger = ReturnType<typeof findingsLedger>

/**
 * Ce qu'on contrôle d'un nœud : ses liens et ses mentions, ses appels (procédure), ses cellules (tableau). Un tableau
 * s'arrête entre deux pages de lignes quand `outOfTime` le dit ou que le relevé est plein : rend alors le nombre de lignes
 * lues, `null` pour un nœud lu en entier.
 */
async function readNode(db: PlatformDb, identity: Identity, node: NodeRow, { ledger, outOfTime }: { ledger: Ledger; outOfTime: () => boolean }): Promise<number | null> {
  let stoppedAt: number | null = null
  const cite = (path: string) => ledger.cite(path, node.path)
  const foreign = new Set<string>()
  const read = (texts: readonly string[]) => {
    for (const other of foreignPrefixes(texts.join("\n"), identity.org.prefix)) foreign.add(other)
  }
  if (node.kind === "table") {
    // Page par page, sans borne de lignes : un grand tableau ne se garde pas en mémoire. Les chemins des nœuds d'avant sont
    // vérifiés d'abord : ce qui attend ensuite n'est que de ce tableau, que `forget` peut retirer.
    await ledger.verify({ all: true })
    let seen = 0
    for await (const rows of rowPages(db, node.id)) {
      if (seen > 0 && (outOfTime() || ledger.full())) {
        stoppedAt = seen
        break
      }
      seen += rows.length
      const cells = rows.flatMap((row) => cellsOf(row.data))
      read(cells)
      for (const cell of cells.filter((one) => one.includes("/"))) cite(cell)
      await ledger.verify({ all: false })
    }
  } else if (node.revision > 0) {
    const blocks = await loadBlocks(db, node.id, "published")
    for (const block of blocks) {
      read(blockTexts(block))
      for (const path of citedPaths({ type: block.type, text: block.text, data: block.data, key: null })) cite(path)
    }
    // Un lien écrit dans du code n'en est pas un.
    for (const target of fileLinkTargets(blocks.filter((block) => !NOT_PROSE.has(block.type)).flatMap(blockTexts))) ledger.add({ path: node.path, problem: `links to the file ${target}, which is not a page of this workspace: write [[path|label]]` })
    if (node.kind === "procedure") {
      // Importé à l'appel : le contrôle des procédures relit le registre du catalogue, qui importe ce module (`write-lazy.ts`).
      const { checkProcedureBlocks } = await import("../procedures-check")
      for (const refusal of await checkProcedureBlocks(db, identity, blocks)) ledger.add({ path: node.path, problem: `procedure: ${refusal.message}` })
    }
  }
  for (const other of foreign) {
    ledger.add({ path: node.path, problem: `names tools of another organisation (${other}_…): write read, write, find, call without prefix` })
  }
  return stoppedAt
}

/**
 * Les procédures rangées sous une procédure de l'arbre : elles sont routées et listées comme la procédure principale,
 * qui doit l'être seule ; ses sous-étapes s'écrivent en pages sous elle, citées par ses étapes.
 */
function nestedProcedures(nodes: readonly NodeRow[]): Finding[] {
  const procedures = new Set(nodes.filter((node) => node.kind === "procedure").map((node) => node.path))
  return nodes
    .filter((node) => node.kind === "procedure" && procedures.has(node.path.slice(0, node.path.lastIndexOf("/"))))
    .map((node) => ({
      path: node.path,
      problem: `a procedure under the procedure ${node.path.slice(0, node.path.lastIndexOf("/"))}: write its steps in a page under it, linked from the main procedure, then trash this one`,
    }))
}

/**
 * Un contrôle, entier ou arrêté : `next`, le rang du nœud d'où repartir, `null` une fois au bout ; `partial`, ce qu'aucun
 * appel suivant ne lira (la suite d'un tableau trop grand pour un appel entier, des problèmes au-delà de la borne), dit en
 * clair. Un contrôle n'est complet que sans `next` ni `partial`.
 */
export type TreeCheck = { findings: Finding[]; total: number; next: number | null; partial: string[] }

/**
 * Les problèmes de l'arbre lisible sous `path`, à partir du nœud de rang `from` : au moins un nœud, puis jusqu'à la fin de
 * l'arbre, du temps d'un appel ou de la place du relevé. Un tableau que l'appel n'a pu finir se relit en entier par le
 * suivant, qui commence par lui ; s'il ne tient pas dans un appel à lui seul, ses premières lignes comptent, `partial` dit
 * où la lecture s'est arrêtée, et le contrôle passe au nœud d'après.
 */
export async function checkTree(
  db: PlatformDb,
  identity: Identity,
  path: string,
  { from = 0, now = Date.now, budgetMs = CHECK_BUDGET_MS }: { from?: number; now?: () => number; budgetMs?: number } = {},
): Promise<TreeCheck> {
  const started = now()
  const outOfTime = () => now() - started > budgetMs
  const nodes = await treeOf(db, identity, path)
  const ledger = findingsLedger(db, identity)
  const partial: string[] = []
  let at = from
  for (; at < nodes.length; at++) {
    if (at > from && (ledger.full() || outOfTime())) break
    const node = nodes[at]
    const stoppedAt = await readNode(db, identity, node, { ledger, outOfTime })
    if (stoppedAt === null) continue
    if (at > from) {
      ledger.forget(node.path)
      break
    }
    const why = ledger.full() ? `at ${formatCount(FINDINGS_MAX)} problems` : "by the time limit"
    partial.push(`${node.path}: reading stopped ${why} after its first ${formatCount(stoppedAt)} rows, the others are not checked.`)
  }
  // Vu sur tout l'arbre d'un coup : dit une fois, par le premier appel.
  if (from === 0) nestedProcedures(nodes).forEach(ledger.add)
  await ledger.verify({ all: true })
  const { findings, trimmed } = ledger.done()
  if (trimmed && partial.length === 0) partial.push(`More than ${formatCount(FINDINGS_MAX)} problems in this call: the first ones only are given. Fix them, then check again from the same place.`)
  return { findings, total: nodes.length, next: at < nodes.length ? at : null, partial }
}

/** Un problème, sur une ligne : `<chemin>: <problème>`. */
export const findingLine = (finding: Finding): string => `${finding.path}: ${finding.problem}`

async function runCheck(context: FunctionContext, args: z.infer<typeof checkArgsSchema>): Promise<FunctionOutput> {
  const from = args.continue_from ?? 0
  const { findings, total, next, partial } = await checkTree(context.db, context.identity, args.path, { from })
  const problems = findings.map(findingLine)
  const part = next === null && from === 0 ? "" : ` (nodes ${Math.min(from + 1, total)} to ${next ?? total} of ${total})`
  const tail = [...partial, ...(next === null ? [] : [`Stopped before the end (time limit, or ${formatCount(FINDINGS_MAX)} problems): call node.check again with continue_from ${next} for the next nodes.`])]
  const more = { ...(partial.length === 0 ? {} : { partial }), ...(next === null ? {} : { continue_from: next }) }
  const nothing = partial.length === 0 ? `Nothing to fix under ${args.path}${part}: links, calls, table cells and tool names hold.` : `No problem in what was read under ${args.path}${part}, which is not all of it.`
  if (problems.length === 0) return { text: [nothing, ...tail].join("\n"), data: { problems: [], ...more } }
  const shown = problems.slice(0, PROBLEMS_MAX)
  const rest = problems.length > PROBLEMS_MAX ? [`… and ${problems.length - PROBLEMS_MAX} more.`] : []
  return { text: [`${problems.length} problem(s) under ${args.path}${part}:`, ...shown.map((line) => `- ${line}`), ...rest, ...tail].join("\n"), data: { problems, ...more } }
}

export const nodeTree = defineFunction({
  name: "node.tree",
  connector: "node",
  class: "read",
  origin: "paquet",
  description:
    "Lists a root and everything under it that you can read: path, kind, title, whether it was ever published, revision, and each stable id in the data; 200 nodes per answer at most, fewer when their paths are long, continue_from for the next ones. Use it to take stock of a folder before reorganising, copying or checking it; find returns a few results only. In French: lister, inventorier, arborescence d'un dossier.",
  schema: treeArgsSchema,
  examples: [{ path: "sav" }, { path: "sav", continue_from: 200 }],
  refusals: ["An unknown root, or one you cannot read."],
  next: ["node.check"],
  run: runTree,
})

export const nodeCheck = defineFunction({
  name: "node.check",
  connector: "node",
  class: "read",
  origin: "paquet",
  description:
    "Checks a root and everything under it that you can read: links [[…]] to a path that does not exist or that you cannot read, call blocks of a procedure that publication would refuse now (unknown function or table), table cells naming a path that does not exist, tools named with another organisation's prefix, a procedure under a procedure. One line per problem, with its path; a large tree answers continue_from: call again with it; a table too large for one call is read in part, and partial says how far. Use it after an import, a reorganisation or before relying on a folder. In French: vérifier, contrôler, liens cassés.",
  schema: checkArgsSchema,
  examples: [{ path: "csm_sav/sav" }],
  refusals: ["An unknown root, or one you cannot read."],
  next: [],
  run: runCheck,
})
