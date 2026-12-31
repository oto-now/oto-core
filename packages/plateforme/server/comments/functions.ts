// Les commentaires d'une page derrière `call` : `comment.list` sert les fils d'un nœud, `comment.add` ouvre un fil ou y
// répond, `comment.edit` et `comment.delete` (deux temps) corrigent et retirent un commentaire de l'appelant,
// `comment.resolve` résout ou rouvre un fil, `comment.mark_read` marque des fils comme lus ou non lus par la personne. Adaptateurs minces sur les services de l'écran (`threads.ts`,
// `comments.ts`), qui décident chaque droit : l'assistant agit comme sa personne, mêmes refus ; un commentaire écrit
// par ici est marqué `via_assistant`. Sans elles, un fil adressé à l'assistant par `@assistant` reste sans réponse.
import {
  commentAddArgsSchema,
  commentDeleteArgsSchema,
  commentEditArgsSchema,
  commentListArgsSchema,
  commentResolveArgsSchema,
  type CommentAddArgs,
} from "../../schemas"
import { commentMarkReadArgsSchema } from "../../schemas/comments"
import { defineFunction, type FunctionContext, type FunctionOutput } from "../catalog/define"
import { PlatformError } from "../errors"
import { resolveBlockRef } from "../nodes/document"
import { plural } from "../nodes/op-kit"
import { loadBlocks } from "../nodes/store"
import { deleteComment, deletionPreview, editComment } from "./comments"
import { handWhole, listThreads, servedThreads } from "./list"
import { markThreads } from "./person-reads"
import { commentedNode, journalTeam, postComment, setThreadStatus, type CommentedNode } from "./threads"

/** Caractères d'un commentaire cités au plus par le récapitulatif de `comment.delete`. */
const QUOTED_CHARS = 200

const UNKNOWN_PATH = "Unknown path: not a page you can read."

const CHANGED = "The comments changed meanwhile: read them again, then retry."

export const commentList = defineFunction({
  name: "comment.list",
  connector: "comment",
  class: "read",
  origin: "paquet",
  description:
    "Lists the comment threads of a page, procedure or table, the open ones by default, or, without a path, the open threads meant for the user on all pages, the unread ones first. For one page: where each thread sits (a block by its short reference, or the page), its quote, its comments with their author and date, whether it waits for an assistant, and the exact calls to reply and to resolve. Without a path, or with under: true on a folder: one line per thread, with its page, last comment, author, date and link. Use it without a path when the user asks for their new comments or for those waiting for their reply (awaiting_reply), and with since for what is new since the last time; with one, when they ask what was commented or what is left to handle on a page or in a folder, or to get the id of one of their comments before comment.edit or comment.delete. Reading the page already serves its open threads. In French: mes nouveaux commentaires, commentaires récents, en attente de ma réponse, fils, remarques, relecture, propositions de modification.",
  schema: commentListArgsSchema,
  examples: [{}, { awaiting_reply: true, since: "2026-12-29T08:00:00Z" }, { path: "ventes/devis" }, { path: "ventes/devis", status: "all" }, { path: "ventes", under: true }],
  refusals: [UNKNOWN_PATH, "A cursor of another list, or unreadable: start again without cursor."],
  next: ["comment.add", "comment.resolve"],
  run: listThreads,
})

/** Le bloc publié que désigne une référence courte, par son identifiant ; inconnue ou partagée par plusieurs blocs : refusée. */
async function blockOf(context: FunctionContext, node: CommentedNode, ref: string): Promise<string> {
  const prefix = context.identity.org.prefix
  const found = resolveBlockRef(await loadBlocks(context.db, node.id, "published"), ref)
  if ("block" in found && found.block.id !== null) return found.block.id
  const why = "matches" in found ? `Reference ${ref} matches ${found.matches} blocks of ${node.path}` : `Unknown block ${ref} in ${node.path}`
  throw new PlatformError("invalid_arguments", `${why}: read the page with ${prefix}_read {"path": "${node.path}", "refs": true} and give the reference of a published block, or none to comment the whole page.`)
}

async function add(context: FunctionContext, args: CommentAddArgs): Promise<FunctionOutput> {
  const { db, identity } = context
  const node = await commentedNode(db, identity, args.path)
  const block = args.block === undefined ? undefined : await blockOf(context, node, args.block)
  const { data, teamId } = await postComment(db, identity, { path: node.path, thread: args.thread, block, quote: args.quote, text: args.text }, "assistant")
  const served = await servedThreads(context, node, [data.thread])
  const done = data.created ? `Comment thread ${data.thread.id} opened on ${node.path}.` : `Reply added to thread ${data.thread.id} of ${node.path}.`
  return {
    ...(await handWhole(context, data.thread, served, {
      before: `${done}\n\n`,
      data: { path: node.path, thread: data.thread.id, comment: data.comment, created: data.created, waiting_assistant: data.thread.waitingAssistant },
    })),
    teamId,
  }
}

export const commentAdd = defineFunction({
  name: "comment.add",
  connector: "comment",
  class: "write",
  origin: "paquet",
  description:
    "Writes a comment on a page, procedure or table, in the name of the user and signed as their assistant: a reply to a thread (thread), or a new thread on the whole page or on one published block (block: its short reference, read with refs: true; quote: a passage of that block). Reading the page is enough to comment. Use it to answer a thread that waits for an assistant once the user agreed and you have done what it asks, or when the user asks to leave a remark on a page without editing it. It does not edit the page: use write for that. In French: commenter, répondre à un commentaire, laisser une remarque.",
  schema: commentAddArgsSchema,
  examples: [
    { path: "ventes/devis", thread: "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d", text: "Corrigé : le délai est de 30 jours partout." },
    { path: "ventes/devis", block: "a1b2c3d4", quote: "sous 15 jours", text: "@Léa Roux ce délai est-il toujours le bon ?" },
  ],
  refusals: [
    UNKNOWN_PATH,
    "An unknown thread of that page, or a resolved one: reopen it with comment.resolve, then reply.",
    "A block reference that is not a published block of the page, or a quote that is not in the text of that block; nothing is written.",
    "block or quote given with thread: they belong to the thread.",
  ],
  next: ["comment.resolve", "comment.list"],
  run: (context, args) => add(context, args),
})

export const commentEdit = defineFunction({
  name: "comment.edit",
  connector: "comment",
  class: "write",
  origin: "paquet",
  description:
    "Replaces the text of a comment written by the user (or by their assistant in their name): mentions and @assistant are read again on the new text, and the comment shows as edited. Use it to correct a comment; to answer, use comment.add. Get the comment id with comment.list. In French: modifier, corriger un commentaire.",
  schema: commentEditArgsSchema,
  examples: [{ comment: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", text: "Corrigé : le délai est de 30 jours." }],
  refusals: ["Unknown comment: not a comment of a page you can read.", "A comment of someone else: only its author edits it; the refusal names them. Reply in the thread instead.", CHANGED],
  next: ["comment.list"],
  run: async (context, args) => {
    const { data, target, teamId } = await editComment(context.db, context.identity, args.comment, { text: args.text })
    return { text: `Comment ${args.comment} of ${target} edited.`, data: { path: target, thread: data.thread.id, comment: args.comment }, teamId }
  },
})

/** Les premiers caractères d'un texte, coupé entre deux points de code. */
function quoted(text: string): string {
  const points = Array.from(text)
  return points.length > QUOTED_CHARS ? `${points.slice(0, QUOTED_CHARS).join("")}…` : text
}

export const commentDelete = defineFunction({
  name: "comment.delete",
  connector: "comment",
  class: "sensitive",
  origin: "paquet",
  description:
    "Deletes a comment written by the user (or by their assistant in their name); the first comment of a thread takes the thread and all its replies with it, and nothing brings them back. Use it when the user asks to remove one of their comments; to close a discussion, use comment.resolve instead. Two steps: a summary of what would go, then confirm set to its confirm_token after the user agreed. Get the comment id with comment.list. In French: supprimer, retirer un commentaire.",
  schema: commentDeleteArgsSchema,
  examples: [{ comment: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" }],
  refusals: ["Unknown comment: not a comment of a page you can read.", "A comment of someone else: only its author deletes it; the refusal names them.", CHANGED],
  summarize: async (context, args) => {
    const preview = await deletionPreview(context.db, context.identity, args.comment)
    const replies = preview.whole ? ` It is the first comment of its thread: the thread and its ${preview.replies} ${preview.replies === 1 ? "reply" : "replies"} would go with it.` : ""
    return {
      text: `Would delete the comment of the user on ${preview.path}: « ${quoted(preview.text)} ».${replies} Nothing brings it back.`,
      data: { path: preview.path, comment: args.comment, thread_deleted: preview.whole, replies: preview.replies },
    }
  },
  run: async (context, args) => {
    const { data, target, teamId } = await deleteComment(context.db, context.identity, args.comment)
    const whole = data.thread === null
    return { text: `Comment ${data.comment} of ${target} deleted${whole ? ", with its thread and replies" : ""}.`, data: { path: target, comment: data.comment, thread_deleted: whole }, teamId }
  },
})

export const commentResolve = defineFunction({
  name: "comment.resolve",
  connector: "comment",
  class: "write",
  origin: "paquet",
  description:
    "Resolves a comment thread, or reopens a resolved one (status: open). The thread stays readable, with who resolved it. Allowed to the author of the thread and to those who can edit the page. Use it once what the thread asks is done and answered, or when the user says a discussion is closed. In French: résoudre, clore, rouvrir un fil de commentaires.",
  schema: commentResolveArgsSchema,
  examples: [{ thread: "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d" }, { thread: "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d", status: "open" }],
  refusals: [
    "Unknown thread: not a thread of a page you can read.",
    "Resolving and reopening are reserved to the author of the thread and to those who can edit the page: the refusal names them.",
    CHANGED,
  ],
  next: ["comment.list"],
  run: async (context, args) => {
    const { data, target, teamId } = await setThreadStatus(context.db, context.identity, args.thread, { status: args.status })
    return {
      text: `Thread ${data.thread.id} of ${target} ${args.status === "resolved" ? "resolved" : "reopened"}.`,
      data: { path: target, thread: data.thread.id, status: data.thread.status },
      teamId,
    }
  },
})

export const commentMarkRead = defineFunction({
  name: "comment.mark_read",
  connector: "comment",
  class: "write",
  origin: "paquet",
  description:
    "Marks comment threads as read by the user, as if they had opened the page, or as unread again (read: false). Call it only when the user asks for it, or says yes when you offer it, and only for threads you have just shown them: never on your own because you read a thread. Their home and the page stop showing these threads as unread, and the grouped email leaves them out, except a comment that mentions the user; a comment written or edited afterwards makes the thread unread again. It answers nothing and resolves nothing. Take up_to from last_written_at in the answer of comment.list. In French: marquer comme lu, c'est lu, tout marquer comme lu, marquer comme non lu.",
  schema: commentMarkReadArgsSchema,
  examples: [
    { threads: [{ thread: "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d", up_to: "2026-12-31T00:24:08.092603+00:00" }] },
    { threads: [{ thread: "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d" }], read: false },
  ],
  refusals: ["Unknown thread: not a thread of a page you can read. No thread is marked then, not even the others.", "up_to missing for a thread to mark as read."],
  next: ["comment.list"],
  run: async (context, args) => {
    const { read, threads, nodeIds } = await markThreads(context.db, context.identity, { read: args.read, threads: args.threads.map(({ thread, up_to }) => ({ thread, ...(up_to === undefined ? {} : { upTo: up_to }) })) }, "assistant")
    return {
      text: `${threads.length} comment ${plural(threads.length, "thread")} marked as ${read ? "read" : "unread"} for the user.${read ? " A comment written or edited since you listed them stays unread." : ""}`,
      data: { read, threads },
      teamId: nodeIds.length === 1 ? await journalTeam(context.db, { id: nodeIds[0] }) : null,
    }
  },
})
