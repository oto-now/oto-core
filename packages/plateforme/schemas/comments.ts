// Les commentaires d'une page (parcours 5.4) : les saisies que valident le service et l'écran (`server/comments/`,
// `ui/noeud/commentaires/`), et les formes que rend le service. Sans ce module, le service, l'API et l'écran
// décriraient chacun un fil, et l'écran écrirait en chiffres les bornes de la base.
import * as z from "zod/v4"
import { nodePathSchema } from "./nodes"

/** Longueur d'un commentaire (`comments_text_check`). */
export const COMMENT_MAX_CHARS = 4000

/** Longueur d'un passage cité (`comment_threads_quote_check`). */
export const COMMENT_QUOTE_MAX_CHARS = 500

/** Membres mentionnés par un commentaire, au plus (`comments_mentions_check`). */
export const COMMENT_MENTIONS_MAX = 50

export const COMMENT_THREAD_STATUSES = ["open", "resolved"] as const

/**
 * Le paramètre d'adresse d'une page qui ouvre un de ses fils à l'arrivée (`/n/<chemin>?fil=<identifiant>`) : le lien de
 * l'email groupé (`THREAD_PARAM` de `cli/comments-mail.mjs`, qui ne charge pas ce module) et l'îlot de l'accueil.
 */
export const COMMENT_THREAD_PARAM = "fil"

export type CommentThreadStatus = (typeof COMMENT_THREAD_STATUSES)[number]

const commentTextSchema = z.string().trim().min(1).max(COMMENT_MAX_CHARS)

/**
 * `POST comments` : un commentaire sur le nœud de `path`. Avec `thread`, une réponse à ce fil ; sinon un nouveau fil, sur
 * la page entière ou sur un bloc publié (`block`, son identifiant), avec en option un passage cité de ce bloc (`quote`).
 */
export const createCommentSchema = z
  .strictObject({
    path: nodePathSchema,
    thread: z.uuid().optional(),
    block: z.uuid().optional(),
    quote: z.string().trim().min(1).max(COMMENT_QUOTE_MAX_CHARS).optional(),
    text: commentTextSchema,
  })
  .refine((value) => value.thread === undefined || (value.block === undefined && value.quote === undefined), {
    path: ["thread"],
    message: "A reply takes neither block nor quote: they belong to the thread",
  })
  .refine((value) => value.quote === undefined || value.block !== undefined, { path: ["quote"], message: "A quote needs the block it is taken from" })

export type CreateCommentInput = z.input<typeof createCommentSchema>

/** `PATCH comments/<id>` : le nouveau texte d'un commentaire. */
export const editCommentSchema = z.strictObject({ text: commentTextSchema })

export type EditCommentInput = z.input<typeof editCommentSchema>

/** `PATCH comment-threads/<id>` : résoudre (`resolved`) ou rouvrir (`open`) un fil. */
export const threadStatusSchema = z.strictObject({ status: z.enum(COMMENT_THREAD_STATUSES) })

export type ThreadStatusInput = z.input<typeof threadStatusSchema>

/** Fils marqués au plus par un geste de l'écran : autant que l'accueil en suit. */
export const MARKED_THREADS_MAX = 200

/**
 * `POST comment-threads/read` : marquer des fils comme lus (`read: true`), chacun jusqu'à `upTo`, la dernière écriture que
 * la personne a eue sous les yeux (`writtenAt` du fil), ou comme non lus.
 */
export const markThreadsSchema = z
  .strictObject({
    read: z.boolean(),
    threads: z.array(z.strictObject({ thread: z.uuid(), upTo: z.iso.datetime({ offset: true }).optional() })).min(1).max(MARKED_THREADS_MAX),
  })
  .refine((value) => !value.read || value.threads.every((one) => one.upTo !== undefined), { path: ["threads"], message: "Marking as read needs upTo for each thread: the last writing the person has seen" })

export type MarkThreadsInput = z.input<typeof markThreadsSchema>

// Les arguments des fonctions de `call` (`server/comments/functions.ts`), décrits pour le contrat que `read` sert
// (`mcp-patterns.md § 3`). Sans eux, l'assistant d'une personne ne peut ni répondre à un fil ni le résoudre.
const commentedPath = nodePathSchema.describe("Path of the commented page, procedure or table, e.g. ventes/devis.")

const threadId = z.uuid().describe("Id of the comment thread, as read or comment.list serves it.")

const commentId = z.uuid().describe("Id of the comment, as comment.list serves it for the comments of the user.")

const servedText = commentTextSchema.describe(`Text of the comment, ${COMMENT_MAX_CHARS} characters at most. @Full Name mentions a member who reads the page; @assistant asks the next assistant of a person who can edit the page.`)

/** Les fils que `comment.list` sert : les ouverts (défaut), les résolus, ou tous. */
export const COMMENT_LIST_STATUSES = [...COMMENT_THREAD_STATUSES, "all"] as const

/** Fils servis au plus par une réponse de `comment.list`, en forme courte et en entier ; la suite se lit par `cursor`. */
export const COMMENT_THREADS_SHORT = 50
export const COMMENT_THREADS_WHOLE = 20

/** Une date ISO que la base sait comparer : l'an 0 et avant n'y ont pas d'écriture. Aucun commentaire n'est d'avant 2000. */
export const sinceSchema = z.iso.datetime({ offset: true }).refine((value) => Date.parse(value) >= Date.UTC(2000, 0, 1), { message: "Give a date from the year 2000 on" })

/**
 * `comment.list` : les fils d'un nœud, ouverts par défaut ; avec `under`, ceux des pages qu'il range ; sans `path`, les fils
 * ouverts destinés à l'appelant, toutes pages confondues. Une page seule rend ses fils entiers, les deux autres une ligne
 * par fil, sauf `full`.
 */
export const commentListArgsSchema = z
  .strictObject({
    path: commentedPath.optional().describe("Path of the commented page, procedure or table, e.g. ventes/devis. Leave it out for the open threads meant for the user on all pages, the unread ones first."),
    status: z.enum(COMMENT_LIST_STATUSES).default("open").describe("open (default): the threads still to handle; resolved; or all."),
    under: z.boolean().default(false).describe("true: the threads of this page and of every page under it that the user reads, grouped by page; false (default): this page only."),
    since: sinceSchema
      .optional()
      .describe("Only the threads with a comment written or edited since this date and time, those of the user's own assistant aside, e.g. 2026-12-29T08:00:00Z. Give back the one the previous answer names to get only what is new."),
    awaiting_reply: z.boolean().default(false).describe("Without a path only. true: only the threads whose last comment is by someone else than the user or their assistant."),
    full: z.boolean().optional().describe("true: every comment of each thread; false: one line per thread with its last comment. Default: true for one page, false otherwise."),
    cursor: z.string().min(1).max(2000).optional().describe("The next_cursor of the previous answer, with the same other arguments."),
  })
  .refine((value) => value.path !== undefined || (value.status === "open" && !value.under), { path: ["path"], message: "Without a path, only the open threads meant for the user are listed: give a path with status or under" })
  .refine((value) => value.path === undefined || !value.awaiting_reply, { path: ["awaiting_reply"], message: "awaiting_reply goes without a path: it lists the threads meant for the user on all pages" })

export type CommentListArgs = z.infer<typeof commentListArgsSchema>

/**
 * `comment.add` : une réponse à un fil (`thread`), sinon un nouveau fil sur la page entière ou sur un bloc publié, désigné
 * par sa référence courte telle que `read` la sert avec `refs: true` (`block`), avec en option un passage cité (`quote`).
 */
export const commentAddArgsSchema = z
  .strictObject({
    path: commentedPath,
    thread: threadId.optional().describe("Reply to this thread (its id). Without it, a new thread is opened."),
    block: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .describe("New thread only: the published block it comments, by its short reference as read with refs: true serves it (<!-- ref: … -->). Without it, the thread comments the whole page."),
    quote: z.string().trim().min(1).max(COMMENT_QUOTE_MAX_CHARS).optional().describe("New thread on a block only: a passage of that block, quoted exactly."),
    text: servedText,
  })
  .refine((value) => value.thread === undefined || (value.block === undefined && value.quote === undefined), {
    path: ["thread"],
    message: "A reply takes neither block nor quote: they belong to the thread",
  })
  .refine((value) => value.quote === undefined || value.block !== undefined, { path: ["quote"], message: "A quote needs the block it is taken from" })

export type CommentAddArgs = z.infer<typeof commentAddArgsSchema>

/** `comment.edit` : le nouveau texte d'un commentaire de l'appelant. */
export const commentEditArgsSchema = z.strictObject({ comment: commentId, text: servedText })

/** `comment.delete` : un commentaire de l'appelant. */
export const commentDeleteArgsSchema = z.strictObject({ comment: commentId })

/** `comment.resolve` : résoudre un fil (défaut), ou le rouvrir (`status: "open"`). */
export const commentResolveArgsSchema = z.strictObject({
  thread: threadId,
  status: z.enum(COMMENT_THREAD_STATUSES).default("resolved").describe("resolved (default) closes the thread; open reopens a resolved thread."),
})

/** Fils marqués au plus par un appel de `comment.mark_read` : une réponse de `comment.list`. */
export const COMMENT_MARKS_MAX = 50

/** `comment.mark_read` : marquer des fils comme lus par la personne, ou comme non lus (`read: false`). */
export const commentMarkReadArgsSchema = z
  .strictObject({
    threads: z
      .array(
        z.strictObject({
          thread: threadId,
          up_to: sinceSchema.optional().describe("The last_written_at that comment.list gave for this thread, copied unchanged: a comment written or edited since then stays unread. Required to mark as read."),
        }),
      )
      .min(1)
      .max(COMMENT_MARKS_MAX)
      .describe(`The threads the user has just seen or named, ${COMMENT_MARKS_MAX} at most.`),
    read: z.boolean().default(true).describe("true (default): mark as read; false: mark as unread again."),
  })
  .refine((value) => !value.read || value.threads.every((one) => one.up_to !== undefined), { path: ["threads"], message: "Give up_to for each thread: its last_written_at in the answer of comment.list" })

/**
 * Un commentaire tel que le lit l'appelant. `author` : le nom de son auteur, nul quand il n'est plus membre ou a été
 * oublié (« Ancien membre » à l'écran) ; `mine` : l'appelant en est l'auteur, lui seul le modifie et le supprime ;
 * `mentions` : les membres mentionnés encore connus, sous leur nom d'aujourd'hui ; `editedAt` : nul tant que le texte n'a
 * pas changé.
 */
export type CommentView = {
  id: string
  author: string | null
  mine: boolean
  text: string
  mentions: { id: string; name: string }[]
  createdAt: string
  editedAt: string | null
  /** Le texte s'adresse à l'assistant (`@assistant`). */
  toAssistant: boolean
  /** Écrit par l'assistant de son auteur (« Assistant de <nom> » à l'écran). */
  viaAssistant: boolean
}

/**
 * Où en est le passage commenté, calculé à la lecture : `page`, le fil commente la page entière ; `intact`, son bloc est
 * publié à la révision commentée ; `changed`, le bloc a été publié de nouveau depuis (« passage modifié depuis ») ;
 * `deleted`, le bloc n'est plus publié (« passage supprimé » : le fil se lit sur la page, sa citation gardée).
 */
export type CommentAnchor = "page" | "intact" | "changed" | "deleted"

/**
 * Un fil tel que le lit l'appelant. `block` : l'identifiant du bloc commenté tant qu'il est publié, nul pour la page
 * entière et pour un passage supprimé ; `section` : le titre de la section de ce bloc, nul avant le premier titre ou
 * sans bloc ; `canResolve` : l'appelant peut le résoudre et le rouvrir (son auteur, ou qui écrit la page) ;
 * `resolvedBy` : le nom de qui l'a résolu, nul s'il est ouvert ou si cette personne n'est plus membre.
 */
export type CommentThreadView = {
  id: string
  status: CommentThreadStatus
  anchor: CommentAnchor
  block: string | null
  quote: string | null
  section: string | null
  canResolve: boolean
  resolvedBy: string | null
  resolvedAt: string | null
  createdAt: string
  /** Ouvert, adressé à l'assistant, et sans réponse d'un assistant depuis (« en attente d'un assistant »). */
  waitingAssistant: boolean
  /**
   * Ouvert, destiné à l'appelant, et un commentaire d'un autre qu'il n'a pas vu, ni en ouvrant la page ni en marquant le
   * fil : la règle de son accueil (`unreadBy`). La page de l'hôte lit les fils avant de compter la visite en cours.
   */
  unread: boolean
  /** Ouvert et destiné à l'appelant : il peut le marquer comme lu ou non lu. */
  followed: boolean
  /** La dernière écriture du fil, création ou modification d'un commentaire : ce que porte une marque « lu ». */
  writtenAt: string
  /**
   * Quand l'assistant de l'appelant a reçu tous les commentaires des autres ; nul s'il lui en reste un à lire. Transmis, pas
   * traité. Visible de l'appelant seul, et sans effet sur `unread`.
   */
  assistantReadAt: string | null
  comments: CommentView[]
}

/**
 * `GET comments?path=` : les fils du nœud, ouverts d'abord, puis du plus récent au plus ancien ; `readers` : les membres
 * qui lisent le nœud, par nom, ceux qu'un commentaire peut mentionner par `@`.
 */
export type NodeCommentsView = {
  path: string
  threads: CommentThreadView[]
  readers: { id: string; name: string }[]
  /** L'hôte a un relais d'envoi : une personne mentionnée recevra l'email groupé. */
  mailEnabled: boolean
}

// La lecture des mentions d'un texte, que le service enregistre (`server/comments/`) et que l'écran annonce avant
// l'envoi et met en valeur (`ui/noeud/commentaires/mentions.ts`). Sans elle ici, l'écran et le service liraient chacun
// `@` à leur façon, et l'écran annoncerait une personne que le service ne mentionne pas.

/** La forme sous laquelle un nom et un texte se comparent : même composition des accents, sans casse. */
const comparable = (text: string) => text.normalize("NFC").toLowerCase()

const WORD_CHARACTER = /[\p{L}\p{N}_]/u

/** Un nom ne se lit pas au milieu d'un mot : « @Léa Rouxel » ne mentionne pas Léa Roux, « a@Léa Roux » non plus. */
const inWord = (character: string | undefined) => character !== undefined && WORD_CHARACTER.test(character)

/** Le mot qui adresse un commentaire à l'assistant, après `@`. */
const ASSISTANT_WORD = "assistant"

/**
 * Le texte s'adresse à l'assistant : un `@assistant` qui ne suit pas un mot, sans casse, que ne prolonge aucune lettre
 * ni chiffre (« @assistante » et « a@assistant » non). Lecture en temps linéaire : une comparaison par `@`.
 */
export function addressesAssistant(text: string): boolean {
  const haystack = comparable(text)
  for (let at = haystack.indexOf("@"); at !== -1; at = haystack.indexOf("@", at + 1)) {
    if (!inWord(haystack[at - 1]) && haystack.startsWith(ASSISTANT_WORD, at + 1) && !inWord(haystack[at + 1 + ASSISTANT_WORD.length])) return true
  }
  return false
}

/**
 * Les mentions de `text` parmi `names`, dans l'ordre du texte : un `@` qui ne suit pas un mot, suivi d'un nom entier
 * (sans casse), que ne prolonge aucune lettre ni chiffre ; de deux noms possibles, le plus long (« @Léa Roux Martin »
 * avant « @Léa Roux »). `start` (le `@`) et `end` sont des places dans le texte composé (`text.normalize("NFC")`),
 * `name` le nom sous sa forme comparée. Lecture en temps linéaire du texte : à chaque `@`, les seuls noms qui commencent
 * par le caractère qui le suit.
 */
export function mentionPlaces(text: string, names: readonly string[]): { start: number; end: number; name: string }[] {
  const byInitial = new Map<string, string[]>()
  for (const name of new Set(names.map((given) => comparable(given.trim())))) {
    if (name === "") continue
    const known = byInitial.get(name[0]) ?? []
    known.push(name)
    byInitial.set(name[0], known)
  }
  // Le plus long d'abord : le premier nom trouvé est le plus précis.
  for (const known of byInitial.values()) known.sort((a, b) => b.length - a.length)

  const haystack = comparable(text)
  const places: { start: number; end: number; name: string }[] = []
  for (let at = haystack.indexOf("@"); at !== -1; at = haystack.indexOf("@", at + 1)) {
    if (inWord(haystack[at - 1])) continue
    const found = (byInitial.get(haystack[at + 1]) ?? []).find((name) => haystack.startsWith(name, at + 1) && !inWord(haystack[at + 1 + name.length]))
    if (found) places.push({ start: at, end: at + 1 + found.length, name: found })
  }
  return places
}

/**
 * Les lecteurs mentionnés par `text` (`mentionPlaces`), dans l'ordre de leur première mention, chacun une fois,
 * `COMMENT_MENTIONS_MAX` au plus. Des homonymes sont tous mentionnés : le texte ne les distingue pas.
 */
export function readMentions(text: string, readers: readonly { id: string; name: string }[]): string[] {
  const named = new Map<string, string[]>()
  for (const reader of readers) {
    const name = comparable(reader.name.trim())
    const ids = named.get(name) ?? []
    ids.push(reader.id)
    named.set(name, ids)
  }
  const mentioned = new Set<string>()
  for (const place of mentionPlaces(text, readers.map((reader) => reader.name))) {
    for (const id of named.get(place.name) ?? []) if (mentioned.size < COMMENT_MENTIONS_MAX) mentioned.add(id)
  }
  return [...mentioned]
}
