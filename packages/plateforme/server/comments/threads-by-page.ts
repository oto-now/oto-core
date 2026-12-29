// Les fils de plusieurs pages à la fois, pour `comment.list` : la liste légère de ceux d'une page ou d'un dossier
// (`threadsUnder`), et les vues d'une liste choisie, groupées par page (`threadsByPage`). Chaque page se lit avec les vues
// de `threads.ts`, au niveau exact de l'appelant ; une page qu'il ne lit pas n'est ni servie, ni comptée, ni nommée. Sans
// lui, un assistant ouvrirait chaque page une à une.
import type { CommentThreadStatus, CommentThreadView } from "../../schemas"
import { ACCESS_LEVELS, nodeDecisions } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction, READ_PAGE_ROWS } from "../errors"
import type { Identity } from "../identity"
import { writtenAfter } from "./assistant-reads"
import { commentedNode, readThreads, threadViews, type CommentedNode } from "./threads"

/** Un fil à servir : son identifiant et sa page. */
export type ListedThread = { id: string; node: { id: string; path: string; kind: string } }

/** Les fils d'une page, chacun tel que l'appelant le lit. */
export type PageThreads = { node: CommentedNode; threads: CommentThreadView[] }

type UnderRow = { id: string; node_id: string; path: string; kind: string; open: boolean; created_at: string }

/**
 * Les fils du nœud au chemin donné, et avec `under` des nœuds hors corbeille qu'il range à tout niveau, dans un état (`null` :
 * tous), sur les seules pages que l'appelant lit (la règle de lecture de `comment_threads` écarte les autres avant la limite,
 * `nodeDecisions` revérifie) : `READ_PAGE_ROWS` lus au plus (`capped`), dans l'ordre des chemins. Le nœud du
 * chemin se lit comme pour `listComments` (`not_found` sinon). Une lecture, sans ligne de journal.
 */
export async function threadsUnder(
  db: PlatformDb,
  identity: Identity,
  { path, under, status, since }: { path: string; under: boolean; status: CommentThreadStatus | null; since: string | null },
): Promise<{ path: string; threads: (ListedThread & { open: boolean; createdAt: string })[]; capped: boolean }> {
  return inTransaction(db, "comments: threads under", async (sql) => {
    const folder = await commentedNode(db, identity, path)
    const rows = await sql<UnderRow[]>`
      select t.id, n.id as node_id, n.path, n.kind, t.status = 'open' as open, to_json(t.created_at) #>> '{}' as created_at
        from platform.comment_threads t
        join platform.nodes n on n.id = t.node_id and n.org_id = t.org_id and n.deleted_at is null
        join platform.nodes f on f.id = ${folder.id} and f.org_id = n.org_id
       where t.org_id = ${identity.org.id} and (n.id = f.id or (${under}::boolean and f.lpath operator(extensions.@>) n.lpath))
         and (${status}::text is null or t.status = ${status}::text)
         and ${writtenAfter(sql, identity.user.id, since)}
       order by n.path, t.status = 'open' desc, t.created_at desc, t.id
       limit ${READ_PAGE_ROWS}`
    if (rows.length === 0) return { path: folder.path, threads: [], capped: false }
    const decisions = await nodeDecisions(db, identity, [...new Set(rows.map((row) => row.node_id))])
    return {
      path: folder.path,
      threads: rows
        .filter((row) => (decisions.get(row.node_id)?.level ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read)
        .map((row) => ({ id: row.id, node: { id: row.node_id, path: row.path, kind: row.kind }, open: row.open, createdAt: row.created_at })),
      capped: rows.length === READ_PAGE_ROWS,
    }
  })
}

/**
 * Ces fils, tels que l'appelant les lit, groupés par page : les pages dans l'ordre de leur premier fil demandé, sur les
 * seules pages qu'il lit encore, et les fils encore dans l'état demandé. Une lecture, sans ligne de journal.
 */
export async function threadsByPage(db: PlatformDb, identity: Identity, wanted: readonly ListedThread[], status: CommentThreadStatus | null): Promise<PageThreads[]> {
  if (wanted.length === 0) return []
  const nodes = new Map(wanted.map(({ node }) => [node.id, node]))
  const ids = new Set(wanted.map((thread) => thread.id))
  return inTransaction(db, "comments: threads by page", async (sql) => {
    // Niveau exact : `canResolve` se décide à l'écriture, que `nodeLevels` ne dit pas exactement.
    const decisions = await nodeDecisions(db, identity, [...nodes.keys()])
    const pages: PageThreads[] = []
    for (const { id, path, kind } of nodes.values()) {
      const level = decisions.get(id)?.level ?? ACCESS_LEVELS.none
      if (level < ACCESS_LEVELS.read) continue
      const node = { id, path, kind, level }
      const rows = (await readThreads(sql, id, null, status)).filter((row) => ids.has(row.id))
      const threads = await threadViews({ db, sql }, identity, node, rows)
      if (threads.length > 0) pages.push({ node, threads })
    }
    return pages
  })
}
