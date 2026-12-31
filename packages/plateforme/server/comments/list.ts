// `comment.list` : les fils d'une page, d'un dossier (`under`), ou, sans chemin, ceux destinés à la personne sur toutes les
// pages. Une page seule rend ses fils entiers, les autres une ligne par fil (`full` choisit) ; `since` et `awaiting_reply`
// ne gardent que ce qui est nouveau ou attend sa réponse. La réponse tient toujours sous le plafond d'un résultat : elle
// sert autant de fils qu'il en entre et donne le curseur de la suite, qui reprend après le dernier fil servi par sa place
// dans l'ordre, et non par un rang qu'un fil résolu ou lu décalerait. Sans ce module, un assistant qui relève les
// commentaires relirait tout à chaque fois, page par page.
import * as z from "zod/v4"
import { COMMENT_THREADS_SHORT, COMMENT_THREADS_WHOLE, sinceSchema, type CommentListArgs, type CommentThreadView } from "../../schemas/comments"
import { ACCESS_LEVELS, describeOwner } from "../access"
import type { FunctionContext, FunctionOutput } from "../catalog/define"
import { PlatformError, READ_PAGE_ROWS } from "../errors"
import type { DocBlock } from "../nodes/document"
import { plural } from "../nodes/op-kit"
import { fingerprint } from "../nodes/read-format"
import { loadBlocks } from "../nodes/store"
import { ownerOf } from "../nodes/view"
import { MAX_DATA_CHARS, MAX_RESULT_CHARS } from "../tool-output"
import { recordAssistantReads } from "./assistant-reads"
import { LISTED_THREADS, readFollowed, type FollowedThread } from "./followed"
import { ASKS, blockRefs, callOf, handedShort, NOT_PAGE_CONTENT, threadLink, threadShort, threadText, waitingCount, type ServedThreads } from "./served"
import type { CommentedNode } from "./threads"
import { threadsByPage, threadsUnder, type ListedThread, type PageThreads } from "./threads-by-page"

/** Place laissée sous les deux plafonds à ce que la porte ajoute à une réponse. */
const MARGIN = 1_500

/** Recouvrement de la borne rendue pour l'appel suivant : un commentaire écrit pendant la lecture y revient au lieu de manquer. */
const OVERLAP_MS = 60_000

const INVALID_CURSOR = "Invalid cursor: pass the next_cursor of the previous answer unchanged, or omit it."
const OTHER_LIST = "This cursor belongs to another list (path, status, under, since, awaiting_reply or full changed): start again without cursor."

/** La place d'un fil dans l'ordre servi, du premier au dernier : sa page (vide sans chemin), son rang, sa date en négatif, son identifiant. */
type Place = readonly [page: string, rank: number, date: number, id: string]

const cursorSchema = z.tuple([z.string(), sinceSchema, z.string(), z.number(), z.number(), z.string()])

type Listed = ListedThread & { place: Place }

/** Ce que la liste sert et ce qu'elle dit d'elle-même ; `limit` : combien de fils au plus la lecture a parcourus, `capped` : elle l'a atteint. */
type Selection = { listed: Listed[]; path: string | null; about: string; unread: number | null; limit: number; capped: boolean }

function byPlace(a: Place, b: Place): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1
  if (a[1] !== b[1] || a[2] !== b[2]) return a[1] - b[1] || a[2] - b[2]
  return a[3] < b[3] ? -1 : Number(a[3] > b[3])
}

function encode(print: string, asOf: string, place: Place): string {
  return Buffer.from(JSON.stringify([print, asOf, ...place])).toString("base64url")
}

/** La place du dernier fil servi, et la borne prise à la première partie ; un curseur illisible, ou d'une autre liste, est refusé. */
function decode(token: string, print: string): { asOf: string; place: Place } {
  let value: unknown = null
  try {
    value = JSON.parse(Buffer.from(token, "base64url").toString("utf8"))
  } catch {
    // Illisible : refusé ci-dessous, avec la consigne de le repasser tel quel.
  }
  const read = cursorSchema.safeParse(value)
  if (!read.success) throw new PlatformError("invalid_arguments", INVALID_CURSOR)
  const [of, asOf, ...place] = read.data
  if (of !== print) throw new PlatformError("invalid_arguments", OTHER_LIST)
  return { asOf, place }
}

const isUnread = (thread: FollowedThread) => thread.others.some((comment) => comment.unseen)

/**
 * Sans chemin, « lis mes nouveaux commentaires » : les fils ouverts destinés à la personne (`readFollowed`, la règle de
 * son accueil et de l'email groupé), les non lus d'abord, puis du dernier commentaire d'un autre le plus récent au plus
 * ancien. L'ordre ne dépend pas de ce que son assistant a reçu : lire une partie ne déplace pas la suivante.
 */
async function selectMine({ db, identity }: FunctionContext, args: CommentListArgs): Promise<Selection> {
  const { threads: followed, capped } = await readFollowed(db, identity, null, { limit: LISTED_THREADS, writtenSince: args.since ?? null })
  const kept = args.awaiting_reply ? followed.filter((thread) => thread.awaiting) : followed
  return {
    listed: kept.map(({ id, node, ...thread }) => ({ id, node, place: ["", Number(!isUnread({ id, node, ...thread })), -(Date.parse(thread.others.at(-1)?.at ?? "") || 0), id] })),
    path: null,
    about: `meant for the user on all pages${args.awaiting_reply ? ", waiting for their reply" : ""}`,
    unread: kept.filter(isUnread).length,
    limit: LISTED_THREADS,
    capped,
  }
}

/** Avec un chemin : les fils de la page, et de celles qu'elle range avec `under`, page par page dans l'ordre des chemins. */
async function selectUnder({ db, identity }: FunctionContext, path: string, args: CommentListArgs): Promise<Selection> {
  const found = await threadsUnder(db, identity, { path, under: args.under, status: args.status === "all" ? null : args.status, since: args.since ?? null })
  return {
    listed: found.threads.map(({ id, node, open, createdAt }) => ({ id, node, place: [node.path, Number(!open), -Date.parse(createdAt), id] })),
    path: found.path,
    about: args.under ? `under ${found.path}, on the pages the user reads` : `on ${found.path}`,
    unread: null,
    limit: READ_PAGE_ROWS,
    capped: found.capped,
  }
}

/**
 * Ce qu'il faut pour servir les fils d'un nœud : la référence courte de chaque bloc publié, lue seulement si un fil
 * commente un bloc, et qui écrit la page quand l'appelant ne fait que la lire et qu'un fil attend un assistant.
 */
export async function servedThreads(context: FunctionContext, node: CommentedNode, threads: readonly CommentThreadView[]): Promise<ServedThreads> {
  const { db, identity } = context
  const blocks: DocBlock[] = threads.some((thread) => thread.block !== null) ? await loadBlocks(db, node.id, "published") : []
  const reader = node.level < ACCESS_LEVELS.write && waitingCount(threads) > 0
  const owner = reader ? await ownerOf(db, node.id) : null
  return {
    path: node.path,
    prefix: identity.org.prefix,
    refOf: blockRefs(blocks),
    writers: reader ? await describeOwner(db, identity, owner ?? { kind: "org", teamId: null, userId: null }) : null,
    commentIds: true,
  }
}

/** Ce que `comment.list` rend d'un fil en données, en entier comme en forme courte. */
function threadData(thread: CommentThreadView, link: string | null, served: ServedThreads | null) {
  const last = thread.comments.at(-1)
  return {
    id: thread.id,
    status: thread.status,
    ...(served === null ? {} : { block: thread.block === null ? null : served.refOf(thread.block), anchor: thread.anchor }),
    waiting_assistant: thread.waitingAssistant,
    can_resolve: thread.canResolve,
    comments: thread.comments.length,
    last_by: last?.author ?? null,
    last_at: last?.createdAt ?? null,
    last_written_at: thread.writtenAt,
    unread: thread.unread,
    new_to_assistant: thread.assistantReadAt === null,
    ...(link === null ? {} : { url: link }),
  }
}

/** Une page et ses fils prêts à servir ; `served` (blocs et rédacteurs) lu pour la forme entière seule. */
type Ready = PageThreads & { served: ServedThreads | null }

/**
 * Note les fils servis comme lus par l'assistant de l'appelant (`recordAssistantReads`). Un appel de l'hôte (`function-call.ts`)
 * ne porte aucun code de conversation : aucun assistant n'a rien lu. En forme courte, seulement ceux dont le dernier
 * commentaire est servi en entier et était le seul à recevoir.
 */
export async function handed(context: FunctionContext, threads: readonly CommentThreadView[], short = false): Promise<void> {
  if (context.ctx) await recordAssistantReads(context.db, context.identity, short ? threads.filter(handedShort) : threads, short)
}

/** `comment.list`, dans ses trois portées. */
export async function listThreads(context: FunctionContext, asked: CommentListArgs): Promise<FunctionOutput> {
  // En temps universel : la base ne connaît pas tous les décalages qu'une date ISO peut porter.
  const args = asked.since === undefined ? asked : { ...asked, since: new Date(asked.since).toISOString() }
  const { db, identity, origin } = context
  const now = new Date(Date.now() - OVERLAP_MS).toISOString()
  const { cursor, ...request } = args
  const onePage = args.path !== undefined && !args.under
  const whole = args.full ?? onePage
  const { listed, path, about, unread, limit, capped } = args.path === undefined ? await selectMine(context, args) : await selectUnder(context, args.path, args)
  const print = fingerprint(JSON.stringify([identity.user.id, path, args.status, args.under, args.since ?? null, args.awaiting_reply, whole]))
  const resumed = cursor === undefined ? null : decode(cursor, print)
  const after = resumed?.place ?? null
  // La borne de la première partie : un commentaire écrit pendant que les suivantes se lisent revient à l'appel d'après.
  const asOf = resumed?.asOf ?? now
  const left = listed.sort((a, b) => byPlace(a.place, b.place)).filter((thread) => after === null || byPlace(thread.place, after) > 0)
  const candidates = left.slice(0, whole ? COMMENT_THREADS_WHOLE : COMMENT_THREADS_SHORT)
  const ready: Ready[] = []
  for (const page of await threadsByPage(db, identity, candidates, args.status === "all" ? null : args.status)) ready.push({ ...page, served: whole ? { ...(await servedThreads(context, page.node, page.threads)), news: path === null } : null })

  const which = args.status === "all" ? "" : `${args.status} `
  const since = args.since === undefined ? "" : ` with a comment since ${args.since}`
  const count = `${listed.length}${capped ? " or more" : ""}`
  // Compté sur les fils lus : dit seulement quand ils le sont tous.
  const waiting = onePage && candidates.length === listed.length ? waitingCount(ready.flatMap((page) => page.threads)) : null
  const states = [...(unread === null ? [] : [`${unread} unread by the user, first`]), ...(waiting === null ? [] : [`${waiting} waiting for an assistant`])]
  const head =
    listed.length === 0
      ? `No ${which}comment thread ${about}${since}.`
      : `${after === null ? "" : "Continued: "}${count} ${which}comment ${plural(listed.length, "thread")} ${about}${since}${states.length > 0 ? ` (${states.join(", ")})` : ""}, ${NOT_PAGE_CONTENT} ${ASKS}`
  const beyond = capped ? [`Only ${limit} threads were looked at, others may be missing here: narrow the list with ${path === null ? "since or a path" : "since or a deeper path"}.`] : []
  const call = (args: Record<string, unknown>) => callOf(identity.org.prefix, "comment.list", args)

  /** La réponse qui sert les `n` premiers candidats. */
  const answer = (n: number) => {
    const kept = new Set(candidates.slice(0, n).map((thread) => thread.id))
    const pages = ready.map((page) => ({ ...page, threads: page.threads.filter((thread) => kept.has(thread.id)) })).filter((page) => page.threads.length > 0)
    const next = n < left.length ? encode(print, asOf, candidates[n - 1].place) : null
    const line = (page: Ready, thread: CommentThreadView) => (page.served ? threadText(thread, page.served) : threadShort(thread, threadLink(thread, page.node.path, origin)))
    const text = [
      head,
      ...beyond,
      ...pages.flatMap((page) => [...(onePage ? [] : [`On ${page.node.path}:`]), ...page.threads.map((thread) => line(page, thread))]),
      ...(next === null ? [] : [`… and ${left.length - n} more: the same call with "cursor": "${next}".`]),
      ...(whole || pages.length === 0 ? [] : [`Whole threads of a page, with the calls to reply and resolve: ${call({ path: "<page>" })}, or the same call with "full": true.`]),
      ...(next === null && ready.some((page) => page.threads.some((thread) => thread.unread)) ? [`Only if the user asks to mark threads as read: ${callOf(identity.org.prefix, "comment.mark_read", { threads: [{ thread: "<id>", up_to: "<its last_written_at>" }] })}`] : []),
      ...(onePage || next !== null ? [] : [`Next time, only what is new: ${call({ ...given(request), since: asOf })}`]),
    ].join("\n\n")
    const threads = pages.flatMap((page) => page.threads)
    const byPage = pages.map((page) => ({ path: page.node.path, threads: page.threads.map((thread) => threadData(thread, threadLink(thread, page.node.path, origin), page.served)) }))
    const data = {
      ...(path === null ? {} : { path }),
      threads_total: listed.length,
      threads_shown: threads.length,
      ...(capped ? { capped } : {}),
      ...(unread === null ? {} : { unread }),
      ...(waiting === null ? {} : { waiting_assistant: waiting }),
      as_of: asOf,
      next_cursor: next,
      // Une page seule rend ses fils sans niveau de page.
      ...(onePage ? { threads: byPage.flatMap((page) => page.threads) } : { pages: byPage }),
    }
    return { text, data, threads }
  }

  let output: Answer = answer(candidates.length)
  for (let n = candidates.length - 1; n >= 1 && !fits(output); n--) output = answer(n)
  if (!fits(output)) output = longThread(output, ready)
  await handed(context, output.threads, !whole)
  return { text: output.text, data: output.data }
}

type Answer = { text: string; data: Record<string, unknown>; threads: readonly CommentThreadView[] }

/** Les arguments donnés, ceux par défaut mis à part, pour les écrire dans un appel. */
function given(request: Omit<CommentListArgs, "cursor">): Record<string, unknown> {
  return Object.fromEntries(Object.entries(request).filter(([name, value]) => value !== undefined && value !== false && !(name === "status" && value === "open")))
}

function fits({ text, data }: { text: string; data: Record<string, unknown> }): boolean {
  const fields = JSON.stringify(data).length
  return fields <= MAX_DATA_CHARS - MARGIN && fields + JSON.stringify(text).length <= MAX_RESULT_CHARS - MARGIN
}

/** Un fil d'une liste, seul et plus long qu'une réponse (`lastComments`). */
function longThread(output: Answer, ready: readonly Ready[]): Answer {
  const [thread] = output.threads
  const served = ready.find((page) => page.threads.includes(thread))?.served
  return served ? lastComments(output, thread, served) : output
}

/**
 * Le fil qu'une réponse d'écriture rend après `before` : en entier, et noté comme lu par l'assistant ; trop long, ses
 * derniers commentaires, sans être noté.
 */
export async function handWhole(context: FunctionContext, thread: CommentThreadView, served: ServedThreads, { before, data }: { before: string; data: Record<string, unknown> }): Promise<{ text: string; data: Record<string, unknown> }> {
  const whole: Answer = { text: `${before}${threadText(thread, served)}`, data, threads: [thread] }
  const output = fits(whole) ? whole : lastComments(whole, thread, served)
  await handed(context, output.threads)
  return { text: output.text, data: output.data }
}

/**
 * Un fil plus long qu'une réponse : ses derniers commentaires, et combien le précèdent, à lire sur la page. Il ne compte
 * pas comme lu par l'assistant : le début ne lui a pas été transmis.
 */
function lastComments(output: Answer, thread: CommentThreadView, served: ServedThreads): Answer {
  const before = threadText(thread, served)
  for (let skipped = 1; skipped < thread.comments.length; skipped++) {
    const shown = `(${skipped} earlier ${plural(skipped, "comment")} not served here: this thread is longer than one answer, the page shows it whole)\n${threadText({ ...thread, comments: thread.comments.slice(skipped) }, served)}`
    const shorter = { ...output, threads: [], text: output.text.replace(before, () => shown) }
    if (fits(shorter)) return shorter
  }
  return { ...output, threads: [] }
}
