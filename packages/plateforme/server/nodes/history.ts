// L'historique des versions d'un contenu (tiroir « Historique des versions » de l'écran) : les versions publiées, lues
// dans leurs instantanés (`node_versions`), de la plus récente à la plus ancienne, avec qui ; l'écart
// d'une version à la précédente gardée ; et le retour à une version, publié comme une révision de plus (`restore.ts`).
// La lecture est décidée avant toute requête (`findTarget`, niveau 1 : `security-patterns.md § Droits dans le service`).
// Les lignes d'un tableau n'ont pas d'historique : ses instantanés ne gardent que son en-tête. Sans lui, personne ne voit
// ce qui a changé d'une version à l'autre, ni qui l'a changé.
import { sectionOfBlock } from "../../schemas"
import { listItemTexts } from "../../schemas/blocks"
import { linksIn } from "../../schemas/link-syntax"
import {
  HISTORY_DIFF_BLOCKS_MAX,
  HISTORY_PAGE_SIZE,
  nodeHistoryDiffQuerySchema,
  nodeHistoryQuerySchema,
  type HistoryBlockChange,
  type HistoryBlockPlace,
  type HistoryEntry,
  type HistoryPlaceKind,
  type HistoryHeaderChange,
  type HistorySummary,
  type NodeHistoryDiffView,
  type NodeHistoryView,
} from "../../schemas/node-history"
import { ACCESS_LEVELS } from "../access"
import type { Json } from "../database"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { cut } from "../journal"
import { diffBlocks } from "./diff"
import { blockMarkdown, type DocBlock } from "./document"
import { findTarget, type NodeRow } from "./lookup"
import { citedByPage } from "./sources"
import { loadBlocks, snapshotBlocks } from "./store"
import { kindOf, memberNames } from "./view"

/** Une version publiée, lue dans son instantané. */
export type Snapshot = { revision: number; at: string; author: string | null; title: string; summary: string; kind: string; meta: Json; blocks: DocBlock[] }

type SnapshotRecord = Omit<Snapshot, "blocks"> & { blocks: Json }

/** Les instantanés de ces révisions, par révision ; une révision absente n'y est pas. */
export async function loadSnapshots(db: PlatformDb, nodeId: string, revisions: readonly number[]): Promise<Map<number, Snapshot>> {
  if (revisions.length === 0) return new Map()
  const rows = await inTransaction(db, "node_versions: history", (sql) => sql<SnapshotRecord[]>`
    select revision, to_json(created_at) #>> '{}' as at, author, title, summary, kind, meta, blocks
      from platform.node_versions where node_id = ${nodeId} and revision in ${sql([...revisions])}`)
  return new Map(rows.map((row) => [row.revision, { ...row, blocks: snapshotBlocks(row.blocks) }]))
}

/** La révision gardée juste avant `revision`, ou `null`. */
async function previousRevision(db: PlatformDb, nodeId: string, revision: number): Promise<number | null> {
  const [row] = await inTransaction(db, "node_versions: previous", (sql) => sql<{ revision: number }[]>`
    select revision from platform.node_versions where node_id = ${nodeId} and revision < ${revision} order by revision desc limit 1`)
  return row?.revision ?? null
}

/** Le nœud lu par l'appelant, décidé avant toute lecture de ses versions ; un nœud invisible est inconnu (H68). */
export async function readableNode(db: PlatformDb, identity: Identity, path: string) {
  return findTarget(db, identity, { path })
}

/** Un tableau n'a pas de blocs : « Ce bloc » ne s'y lit pas. */
function checkBlockScope(node: NodeRow, block: string | undefined): void {
  if (block !== undefined && node.kind === "table") throw new PlatformError("invalid_arguments", `${node.path} is a table: its versions have no blocks.`)
}

/** Le même JSON (lu en `jsonb`, clés déjà ordonnées par la base). */
function sameJson(a: Json, b: Json): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Une seule section ajoutée ou retirée, et rien d'autre : son titre. */
function lonelySection(added: readonly DocBlock[], deleted: readonly DocBlock[], others: number): HistorySummary["section"] {
  if (others > 0 || (added.length > 0) === (deleted.length > 0)) return null
  const blocks = added.length > 0 ? added : deleted
  const headings = blocks.filter((block) => block.type === "heading")
  if (headings.length !== 1 || blocks[0] !== headings[0]) return null
  return { title: headings[0].text ?? "", change: added.length > 0 ? "added" : "deleted" }
}

/** Ce que `after` a changé depuis `before` (la version gardée juste avant, `null` pour la première). */
export function summaryOf(before: Snapshot | null, after: Snapshot): HistorySummary {
  const none = { title: false, summary: false, kind: false, schema: false, added: 0, changed: 0, moved: 0, deleted: 0, section: null }
  if (!before) return { created: true, ...none }
  const { changes, deleted } = diffBlocks(before.blocks, after.blocks)
  const added = changes.filter((change) => change.kind === "added").map((change) => change.block)
  const changed = changes.filter((change) => change.kind === "changed").length
  const moved = changes.filter((change) => change.kind === "moved").length
  return {
    created: false,
    title: before.title !== after.title,
    summary: before.summary !== after.summary,
    kind: before.kind !== after.kind,
    schema: after.kind === "table" && !sameJson(before.meta, after.meta),
    added: added.length,
    changed,
    moved,
    deleted: deleted.length,
    section: lonelySection(added, deleted, changed + moved),
  }
}

/** Où revient un bloc supprimé depuis, et son rang dans la page : en tête, après un bloc de la page, ou en fin. */
export type RestoredPlace = { at: "start"; rank: 0 } | { at: "after"; rank: number; block: DocBlock } | { at: "end"; rank: number }

/**
 * Où un retour remet le bloc de rang `at` de `version`, supprimé depuis de `current` : en tête s'il y était le premier,
 * après le bloc qui le précédait dans la version, en fin de page si celui-ci n'est plus dans `current` (décision de JB
 * du 03/12/2026). Fonction pure : le retour (`restore.ts`) et la liste qui le dit avant (`block_place`) la partagent.
 */
export function restoredPlace(current: readonly DocBlock[], version: readonly DocBlock[], at: number): RestoredPlace {
  if (at === 0) return { at: "start", rank: 0 }
  const previous = current.findIndex((block) => block.id !== null && block.id === version[at - 1].id)
  return previous === -1 ? { at: "end", rank: current.length } : { at: "after", rank: previous + 1, block: current[previous] }
}

/** Le début du texte d'un bloc, dans la phrase qui dit où un bloc revient : sa première ligne, coupée court. */
const PLACE_EXCERPT_MAX = 40

/** Les marqueurs d'un titre en tête d'une ligne (`## Possible`). */
const HEADING_MARKERS = /^#{1,6}[ \t]+/u

/** Les types que la place nomme quand le bloc d'avant n'a pas de texte lisible (choix du pilote, et de JB le 04/12). */
const PLACE_KINDS: ReadonlySet<string> = new Set<HistoryPlaceKind>([
  "image",
  "divider",
  "call",
  "reference",
  "embed",
  "simple_table",
  "file",
  "paragraph",
  "code",
  "mermaid",
  "callout",
])

/**
 * Le texte lisible d'un bloc selon son type, sans syntaxe : le premier élément non vide d'une liste ou d'une liste à
 * cocher, le résumé d'un repli, la légende d'une image, le texte d'un titre, d'un paragraphe ou d'un encadré ; rien pour
 * les autres, un code et un schéma compris, dont la source ne se lit jamais.
 */
function readableText(block: DocBlock): string {
  if (block.type === "list" || block.type === "checklist") return listItemTexts(block.data.items).find((item) => readLine(item) !== "") ?? ""
  if (block.type === "toggle") return typeof block.data.summary === "string" ? block.data.summary : ""
  return ["heading", "paragraph", "image", "callout"].includes(block.type) ? (block.text ?? "") : ""
}

/**
 * La première ligne d'un texte comme la page la lit : sans marqueurs de titre, un lien `[[chemin|libellé]]` par son
 * libellé, `[[chemin]]` par son chemin (le titre de sa cible n'est pas lu ici).
 */
function readLine(text: string): string {
  const line = text.trim().split("\n")[0].trim().replace(HEADING_MARKERS, "")
  let read = ""
  let from = 0
  for (const { start, end, link } of linksIn(line)) {
    if (link === null) continue
    read += `${line.slice(from, start)}${link.label === "" ? link.path : link.label}`
    from = end
  }
  return `${read}${line.slice(from)}`.trim()
}

/**
 * Ce que la liste dit de la place d'un retour : l'extrait du bloc d'avant, sinon son type ; rien quand ce bloc n'a ni
 * texte lisible ni type nommé (une liste aux éléments tous vides : l'écran dit alors seulement que le bloc est remis).
 */
function placeOf(place: RestoredPlace): HistoryBlockPlace | null {
  if (place.at !== "after") return { at: place.at }
  const line = readLine(readableText(place.block))
  if (line !== "") return { at: "after", excerpt: cut(line, PLACE_EXCERPT_MAX) }
  const type = place.block.type
  return isPlaceKind(type) ? { at: "after", kind: type } : null
}

function isPlaceKind(type: string): type is HistoryPlaceKind {
  return PLACE_KINDS.has(type)
}

/** Pour un bloc supprimé depuis, où le retour de chaque version listée qui l'a le remet, par révision. */
async function placesOf(db: PlatformDb, nodeId: string, blockId: string, snapshots: ReadonlyMap<number, Snapshot>): Promise<Map<number, HistoryBlockPlace>> {
  const current = await loadBlocks(db, nodeId, "published")
  return new Map(
    [...snapshots].flatMap(([revision, snapshot]) => {
      const at = snapshot.blocks.findIndex((block) => block.id === blockId)
      const place = at === -1 ? null : placeOf(restoredPlace(current, snapshot.blocks, at))
      return place === null ? [] : [[revision, place] as const]
    }),
  )
}

type BlockRevision = { revision: number; block: number | null }

/**
 * La révision d'un bloc dans chaque version, de la plus ancienne à la plus récente (`null` : il n'y est pas), et s'il
 * n'est plus dans la page publiée (`deleted`, que la confirmation d'un retour dit avant) : lu dans l'instantané de la
 * révision courante, sinon, sans cet instantané, dans les blocs publiés, dans la même transaction.
 */
async function blockRevisions(db: PlatformDb, node: Pick<NodeRow, "id" | "revision">, blockId: string): Promise<{ rows: BlockRevision[]; deleted: boolean }> {
  return inTransaction(db, "node_versions: block history", async (sql) => {
    const rows = await sql<BlockRevision[]>`
      select v.revision,
             (select (e ->> 'revision')::int from jsonb_array_elements(v.blocks) e where e ->> 'id' = ${blockId} limit 1) as block
        from platform.node_versions v where v.node_id = ${node.id} order by v.revision`
    const last = rows.at(-1)
    if (last?.revision === node.revision) return { rows, deleted: last.block === null }
    const published = await sql<{ id: string }[]>`select id from platform.blocks where node_id = ${node.id} and state = 'published' and id = ${blockId}`
    return { rows, deleted: published.length === 0 }
  })
}

/**
 * Les révisions d'une page de la liste, et la précédente gardée de chacune : toutes, ou celles où le bloc a changé ;
 * pour un bloc, s'il n'est plus dans la page publiée.
 */
async function listedRevisions(
  db: PlatformDb,
  node: Pick<NodeRow, "id" | "revision">,
  request: { block?: string; cursor?: number },
): Promise<{ listed: number[]; previous: Map<number, number | null>; more: boolean; deleted?: boolean }> {
  const nodeId = node.id
  const { block, cursor } = request
  if (block === undefined) {
    const rows = await inTransaction(db, "node_versions: page", (sql) => sql<{ revision: number }[]>`
      select revision from platform.node_versions
       where node_id = ${nodeId} and (${cursor ?? null}::int is null or revision < ${cursor ?? null}::int)
       order by revision desc limit ${HISTORY_PAGE_SIZE + 1}`)
    const revisions = rows.map((row) => row.revision)
    const listed = revisions.slice(0, HISTORY_PAGE_SIZE)
    return { listed, previous: new Map(listed.map((revision, rank) => [revision, revisions[rank + 1] ?? null])), more: revisions.length > HISTORY_PAGE_SIZE }
  }
  const { rows, deleted } = await blockRevisions(db, node, block)
  const previous = new Map(rows.map((row, rank) => [row.revision, rank > 0 ? rows[rank - 1].revision : null]))
  const changed = rows.filter((row, rank) => row.block !== (rank > 0 ? rows[rank - 1].block : null)).map((row) => row.revision)
  const after = changed.reverse().filter((revision) => cursor === undefined || revision < cursor)
  return { listed: after.slice(0, HISTORY_PAGE_SIZE), previous, more: after.length > HISTORY_PAGE_SIZE, deleted }
}

/** Le contenu publié a au moins une source, celles que l'appelant ne lit pas comprises. */
async function hasSources(db: PlatformDb, node: NodeRow): Promise<boolean> {
  const { sources, hidden } = await inTransaction(db, "history: sources", (sql) => citedByPage(sql, node, { state: "published", links: false }))
  return sources.length + hidden > 0
}

/**
 * `GET nodes/history` : les versions publiées d'un contenu, de la plus récente à la plus ancienne, 20 par page ;
 * `block` : celles où ce bloc a changé (créé, modifié, retiré), et, s'il est supprimé depuis, où le retour de chacune le
 * remet (`block_place`, lu sur les blocs publiés comme le retour les lit) ; `cursor` : la page sous cette révision.
 * `has_sources` : la question du retour dit que les sources restent.
 */
export async function nodeHistory(db: PlatformDb, identity: Identity, input: unknown): Promise<NodeHistoryView> {
  const parsed = nodeHistoryQuerySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { node, level } = await readableNode(db, identity, parsed.data.path)
  checkBlockScope(node, parsed.data.block)
  const { listed, previous, more, deleted } = await listedRevisions(db, node, parsed.data)
  const wanted = [...new Set(listed.flatMap((revision) => [revision, previous.get(revision) ?? null]).filter((revision) => revision !== null))]
  const block = parsed.data.block
  const [snapshots, names, sourced] = await Promise.all([
    loadSnapshots(db, node.id, wanted),
    memberNames(db, identity.org.id),
    block === undefined && parsed.data.cursor === undefined ? hasSources(db, node) : false,
  ])
  const places = deleted === true && block !== undefined ? await placesOf(db, node.id, block, snapshots) : new Map<number, HistoryBlockPlace>()
  const entries = listed.flatMap((revision): HistoryEntry[] => {
    const after = snapshots.get(revision)
    if (!after) return []
    const before = snapshots.get(previous.get(revision) ?? 0) ?? null
    const name = after.author === null ? undefined : names.get(after.author)
    const place = places.get(revision)
    return [{ revision, at: after.at, author: name === undefined ? null : { name }, summary: summaryOf(before, after), ...(place ? { block_place: place } : {}) }]
  })
  return { path: node.path, kind: kindOf(node.kind), revision: node.revision, writable: level >= ACCESS_LEVELS.write, entries, next: more ? (listed.at(-1) ?? null) : null, ...(deleted === undefined ? {} : { block_deleted: deleted }), ...(sourced ? { has_sources: true } : {}) }
}

/** Les champs de l'en-tête qui ont changé, avant et après. */
function headerChanges(before: Snapshot, after: Snapshot): NodeHistoryDiffView["header"] {
  const fields = ["title", "summary", "kind"] as const
  return Object.fromEntries(
    fields.flatMap((field): [string, HistoryHeaderChange][] => (before[field] === after[field] ? [] : [[field, { before: before[field], after: after[field] }]])),
  )
}

/** Les blocs changés de `before` à `after`, dans l'ordre d'arrivée, puis les retirés. */
function blockChanges(before: readonly DocBlock[], after: readonly DocBlock[]): HistoryBlockChange[] {
  const { changes, deleted } = diffBlocks(before, after)
  const old = new Map(before.flatMap((block) => (block.id ? [[block.id, block] as const] : [])))
  const kept = changes.flatMap(({ kind, block }): HistoryBlockChange[] => {
    if (block.id === null) return []
    const was = old.get(block.id)
    return [{ id: block.id, change: kind, section: sectionOfBlock(after, block.id), before: was ? blockMarkdown(was) : null, after: blockMarkdown(block) }]
  })
  const gone = deleted.flatMap((block): HistoryBlockChange[] =>
    block.id === null ? [] : [{ id: block.id, change: "deleted", section: sectionOfBlock(before, block.id), before: blockMarkdown(block), after: null }],
  )
  return [...kept, ...gone]
}

/**
 * `GET nodes/history/diff` : ce qu'une version a changé depuis la précédente gardée, bloc par bloc (texte d'avant et
 * d'après) et en-tête ; `block` : ce seul bloc. Une révision inconnue est refusée en le disant.
 */
export async function nodeHistoryDiff(db: PlatformDb, identity: Identity, input: unknown): Promise<NodeHistoryDiffView> {
  const parsed = nodeHistoryDiffQuerySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { revision, block } = parsed.data
  const { node } = await readableNode(db, identity, parsed.data.path)
  checkBlockScope(node, block)
  const previous = await previousRevision(db, node.id, revision)
  const snapshots = await loadSnapshots(db, node.id, previous === null ? [revision] : [revision, previous])
  const after = snapshots.get(revision)
  if (!after) throw new PlatformError("not_found", `Unknown revision ${revision} of ${node.path}.`)
  const before = previous === null ? null : (snapshots.get(previous) ?? null)
  const all = blockChanges(before?.blocks ?? [], after.blocks).filter((change) => block === undefined || change.id === block)
  return {
    revision,
    previous,
    header: block === undefined && before ? headerChanges(before, after) : {},
    schema: block === undefined && before !== null && after.kind === "table" && !sameJson(before.meta, after.meta),
    blocks: all.slice(0, HISTORY_DIFF_BLOCKS_MAX),
    total: all.length,
  }
}
