// L'inventaire et le contrôle d'une arborescence (1.4.3), derrière `call`, sans outil ajouté (ADR-002) : `node.tree` liste
// ce qu'on lit sous une racine (chemin, genre, titre, publié ou non, révision), page par page ; `node.check` y cherche ce
// qui casse un usage : un lien `[[…]]` vers un chemin qui n'existe pas, un bloc `call` que la publication refuserait
// aujourd'hui, une cellule qui vaut un chemin inconnu, un outil nommé avec le préfixe d'une autre organisation. L'import
// d'une arborescence le lance sur ce qu'il a importé. Les droits sont ceux de la lecture (`readableSubtree`) : rien de ce
// qu'on ne lit pas n'est listé ni contrôlé, et un lien vers un contenu qu'on ne voit pas compte comme un lien qui tient.
// Sans lui, inventorier un dossier demandait un export et un script, et un import ne se vérifiait qu'à la main.
import * as z from "zod/v4"
import { JOURNAL_PATH } from "../../schemas/journal"
import { NODE_PATH_PATTERN, nodePathSchema } from "../../schemas/nodes"
import { defineFunction, type FunctionContext, type FunctionOutput } from "../catalog/define"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import { HELP_PATH } from "../help"
import type { Identity } from "../identity"
import { findNode, type NodeRow } from "../nodes/lookup"
import { loadBlocks } from "../nodes/store"
import { FUNCTIONS_PATH } from "../reserved-paths"
import { rowPages } from "../tables/rows"
import { MAX_DATA_CHARS } from "../tool-output"
import { citedPaths, readableSubtree } from "./collect"
import { toolPrefixesIn } from "./links"

/** Nœuds par page de `node.tree`, au plus. */
const TREE_PAGE = 200

/** Le temps d'un contrôle avant de rendre la main : la route MCP a 60 s, et l'import le lance après 20 s au plus. */
const CHECK_BUDGET_MS = 30_000

/** Chemins vérifiés par requête. */
const PATHS_PER_READ = 5_000

/** Problèmes au plus que `node.check` rend : au-delà, le compte. */
const PROBLEMS_MAX = 200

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
 * Une page de l'inventaire à partir de `from` : 200 nœuds au plus, et ce que les données d'une réponse transmettent. Au-delà
 * de `MAX_DATA_CHARS`, la porte les omet toutes, et les identifiants avec elles.
 */
function pageOf(nodes: readonly NodeRow[], from: number): NodeRow[] {
  const page: NodeRow[] = []
  let left = MAX_DATA_CHARS - 1_000
  for (const node of nodes.slice(from, from + TREE_PAGE)) {
    left -= JSON.stringify(treeEntry(node)).length + 1
    if (left < 0 && page.length > 0) break
    page.push(node)
  }
  return page
}

async function runTree(context: FunctionContext, args: z.infer<typeof treeArgsSchema>): Promise<FunctionOutput> {
  const nodes = await treeOf(context.db, context.identity, args.path)
  const from = args.continue_from ?? 0
  const page = pageOf(nodes, from)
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

/** Les chemins qui existent, rangés ou anciens chemins d'un contenu déplacé, parmi ceux qu'on demande. */
async function existingPaths(db: PlatformDb, identity: Identity, paths: readonly string[]): Promise<Set<string>> {
  const existing = new Set<string>()
  for (let from = 0; from < paths.length; from += PATHS_PER_READ) {
    const asked = paths.slice(from, from + PATHS_PER_READ)
    const rows = await inTransaction(db, "check: paths", (sql) => sql<{ path: string }[]>`
      select path from platform.nodes where org_id = ${identity.org.id} and deleted_at is null and path in ${sql(asked)}
      union
      select old_path as path from platform.node_aliases where org_id = ${identity.org.id} and old_path in ${sql(asked)}`)
    for (const row of rows) existing.add(row.path)
  }
  return existing
}

const RESERVED: ReadonlySet<string> = new Set([JOURNAL_PATH, FUNCTIONS_PATH, HELP_PATH])

/** Un chemin cité qui se vérifie : il a la forme d'un chemin, et n'est ni un chemin réservé ni un nom de fonction. */
const checkable = (path: string) => NODE_PATH_PATTERN.test(path) && !RESERVED.has(path)

/** Les préfixes d'outils d'une autre organisation qu'un texte nomme. */
function foreignPrefixes(text: string, prefix: string): string[] {
  return toolPrefixesIn(text).filter((one) => one !== prefix)
}

/** Les textes d'un bloc : son texte, et les textes de ses éléments de liste. */
function blockTexts(block: { text: string | null; data: Record<string, unknown> }): string[] {
  const items = Array.isArray(block.data.items) ? block.data.items.flatMap((item: unknown) => (typeof item === "string" ? [item] : [])) : []
  return [...(block.text ? [block.text] : []), ...items]
}

/** Les cellules texte d'une ligne de tableau. */
const cellsOf = (data: unknown): string[] => (data !== null && typeof data === "object" ? Object.values(data).filter((value): value is string => typeof value === "string") : [])

/** Un problème d'un nœud ; `link` : un chemin cité qui n'existe pas. */
type Finding = { path: string; problem: string; link?: true }

/** Ce qu'on contrôle d'un nœud : ses liens et ses mentions, ses appels (procédure), ses cellules (tableau). */
async function nodeFindings(db: PlatformDb, identity: Identity, node: NodeRow, cited: Map<string, Set<string>>): Promise<Finding[]> {
  const findings: Finding[] = []
  const cite = (path: string) => {
    if (checkable(path)) cited.set(path, (cited.get(path) ?? new Set()).add(node.path))
  }
  const foreign = new Set<string>()
  const read = (texts: readonly string[]) => {
    for (const other of foreignPrefixes(texts.join("\n"), identity.org.prefix)) foreign.add(other)
  }
  if (node.kind === "table") {
    // Page par page, sans borne de lignes : un grand tableau ne se garde pas en mémoire.
    for await (const rows of rowPages(db, node.id)) {
      const cells = rows.flatMap((row) => cellsOf(row.data))
      read(cells)
      for (const cell of cells.filter((one) => one.includes("/"))) cite(cell)
    }
  } else if (node.revision > 0) {
    const blocks = await loadBlocks(db, node.id, "published")
    for (const block of blocks) {
      read(blockTexts(block))
      for (const path of citedPaths({ type: block.type, text: block.text, data: block.data, key: null })) cite(path)
    }
    if (node.kind === "procedure") {
      // Importé à l'appel : le contrôle des procédures relit le registre du catalogue, qui importe ce module (`write-lazy.ts`).
      const { checkProcedureBlocks } = await import("../procedures-check")
      for (const refusal of await checkProcedureBlocks(db, identity, blocks)) findings.push({ path: node.path, problem: `procedure: ${refusal.message}` })
    }
  }
  for (const other of foreign) {
    findings.push({ path: node.path, problem: `names tools of another organisation (${other}_…): write read, write, find, call without prefix` })
  }
  return findings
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

/** Un contrôle, entier ou arrêté par le temps : `next`, le rang du nœud d'où repartir, `null` une fois au bout. */
export type TreeCheck = { findings: Finding[]; total: number; next: number | null }

/**
 * Les problèmes de l'arbre lisible sous `path`, à partir du nœud de rang `from` : au moins un nœud, puis jusqu'à la fin de
 * l'arbre ou du temps d'un appel. Les chemins cités sont vérifiés à la fin, ensemble.
 */
export async function checkTree(db: PlatformDb, identity: Identity, path: string, { from = 0, now = Date.now }: { from?: number; now?: () => number } = {}): Promise<TreeCheck> {
  const started = now()
  const nodes = await treeOf(db, identity, path)
  const cited = new Map<string, Set<string>>()
  // Vu sur tout l'arbre d'un coup : dit une fois, par le premier appel.
  const nested = from === 0 ? nestedProcedures(nodes) : []
  const findings: Finding[] = []
  let at = from
  for (; at < nodes.length; at++) {
    if (at > from && now() - started > CHECK_BUDGET_MS) break
    findings.push(...(await nodeFindings(db, identity, nodes[at], cited)))
  }
  findings.push(...nested)
  const existing = await existingPaths(db, identity, [...cited.keys()])
  for (const [target, sources] of cited) {
    if (existing.has(target)) continue
    for (const source of sources) findings.push({ path: source, problem: `links to ${target}, which does not exist`, link: true })
  }
  return { findings, total: nodes.length, next: at < nodes.length ? at : null }
}

/** Un problème, sur une ligne : `<chemin>: <problème>`. */
export const findingLine = (finding: Finding): string => `${finding.path}: ${finding.problem}`

async function runCheck(context: FunctionContext, args: z.infer<typeof checkArgsSchema>): Promise<FunctionOutput> {
  const from = args.continue_from ?? 0
  const { findings, total, next } = await checkTree(context.db, context.identity, args.path, { from })
  const problems = findings.map(findingLine)
  const part = next === null && from === 0 ? "" : ` (nodes ${Math.min(from + 1, total)} to ${next ?? total} of ${total})`
  const tail = next === null ? [] : [`Stopped by the time limit: call node.check again with continue_from ${next} for the next nodes.`]
  const more = next === null ? {} : { continue_from: next }
  if (problems.length === 0) return { text: [`Nothing to fix under ${args.path}${part}: links, calls, table cells and tool names hold.`, ...tail].join("\n"), data: { problems: [], ...more } }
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
    "Checks a root and everything under it that you can read: links [[…]] to a path that does not exist, call blocks of a procedure that publication would refuse now (unknown function or table), table cells naming a path that does not exist, tools named with another organisation's prefix, a procedure under a procedure. One line per problem, with its path; a large tree answers continue_from: call again with it. Use it after an import, a reorganisation or before relying on a folder. In French: vérifier, contrôler, liens cassés.",
  schema: checkArgsSchema,
  examples: [{ path: "csm_sav/sav" }],
  refusals: ["An unknown root, or one you cannot read."],
  next: [],
  run: runCheck,
})
