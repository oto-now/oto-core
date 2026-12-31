// Les fils de commentaires destinés à une personne (parcours 5.3 et 5.2) : ce que son accueil montre (bloc
// « Commentaires », lus ou non) et ce que `context` dit à son assistant (« 2 new comments » sur la ligne de la page). Un
// fil lui est destiné quand l'un de ses commentaires la prévient, par la règle de l'email groupé (`recipientsOf`,
// `cli/comments-mail.mjs`, la seule) : elle y est mentionnée, un autre a écrit dans un fil où elle a écrit, ou elle gère
// la page (`managersOf`) et le fil est nouveau ; jamais pour ses seuls commentaires. Seuls les fils ouverts,
// d'une page hors corbeille qu'elle lit encore (niveau 1, décidé ici par `nodeLevels`, `security-patterns.md § Droits
// dans le service`). « Non lu » se lit sur sa dernière visite de la page à l'écran et sur ce qu'elle a marqué
// (`unseenBy`, `person-reads.ts`). Sans ce module, un fil qui attend une personne ne se voit que sur sa page.
import { managersOf, recipientsOf } from "../../cli/comments-mail.mjs"
import { HOME_COMMENT_EXCERPT_CHARS, HOME_COMMENTS_SHOWN, type HomeComments } from "../../schemas/accueil"
import { ACCESS_LEVELS, nodeLevels } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import { cut } from "../journal"
import { memberNames } from "../nodes/view"
import { assistantReadAt, writtenAfter, writtenAt } from "./assistant-reads"
import { unseenBy } from "./person-reads"

/** Fils lus au plus, les plus récemment ouverts, avant la règle et le filtre de lecture. */
const FOLLOWED_THREADS = 200

/** Le même plafond pour `comment.list`, qui parcourt tout par parties. */
export const LISTED_THREADS = 1000

/** Un commentaire d'un fil, tel que la règle le lit. */
type RuledComment = { author: string | null; mentions: readonly string[] }

/** Un fil tel que la règle le lit : son auteur, ceux qui gèrent sa page (`managersOf`), ses commentaires du plus ancien au plus récent. */
export type RuledThread = { author: string | null; managers: readonly string[]; comments: readonly RuledComment[] }

/**
 * Le fil est-il destiné à `person` ? Oui quand l'un de ses commentaires la prévient (`recipientsOf`, la règle de l'email
 * groupé) : le premier commentaire du fil est un nouveau fil, les autres des réponses.
 */
export function concerns(person: string, thread: RuledThread): boolean {
  return thread.comments.some((comment, rank) =>
    recipientsOf({
      author: comment.author,
      mentions: comment.mentions,
      first: rank === 0,
      threadAuthor: thread.author,
      earlierAuthors: thread.comments.slice(0, rank).flatMap((earlier) => earlier.author ?? []),
      managers: thread.managers,
    }).includes(person),
  )
}

/** Un fil tel que la règle le lit, chaque commentaire marqué `unseen` quand la personne ne l'a pas vu (`unseenBy`). */
export type SeenThread = Omit<RuledThread, "comments"> & { comments: readonly (RuledComment & { unseen: boolean })[] }

/**
 * Le fil ouvert est-il non lu pour `person` ? Il lui est destiné (`concerns`) et un commentaire d'un autre
 * n'a pas été vu : la règle de l'accueil (`homeCommentsOf`), que l'écran d'une page lit aussi
 * (`listComments`, `threads.ts`).
 */
export function unreadBy(person: string, thread: SeenThread): boolean {
  return concerns(person, thread) && thread.comments.some((comment) => comment.author !== person && comment.unseen)
}

/**
 * Un commentaire d'un autre dans un fil destiné à la personne : `unseen`, elle ne l'a pas vu (`unseenBy`) ;
 * `fresh`, il suit la borne demandée.
 */
export type OtherComment = { author: string | null; viaAssistant: boolean; text: string; at: string; unseen: boolean; fresh: boolean }

/**
 * Un fil ouvert destiné à la personne, sur une page qu'elle lit : les commentaires des autres, du plus ancien au plus
 * récent ; `writtenAt` : la dernière écriture du fil, celle qu'une marque « lu » porte ; `assistantReadAt` : quand son assistant les a tous reçus, nul s'il lui en reste un à lire ; `awaiting` : le
 * dernier commentaire est d'un autre, ni d'elle ni de son assistant.
 */
export type FollowedThread = { id: string; node: { id: string; path: string; kind: string; title: string }; others: OtherComment[]; writtenAt: string; assistantReadAt: string | null; awaiting: boolean }

type Row = {
  thread_id: string
  thread_author: string | null
  node_id: string
  path: string
  kind: string
  title: string
  owner_kind: string | null
  owner_user: string | null
  led: boolean
  full_access: boolean
  author: string | null
  mentions: string[]
  text: string
  via_assistant: boolean
  at: string
  unseen: boolean
  fresh: boolean
  written_at: string
  assistant_read_at: string | null
  capped: boolean
}

/**
 * Les fils ouverts destinés à l'appelant, sur les pages hors corbeille qu'il lit. Une lecture : les fils où il a écrit,
 * où il est mentionné, ou d'une page qu'il gère (les faits de `managersOf` pour lui : le propriétaire effectif par
 * `node_owner`, l'équipe qu'il mène, une règle « Accès complet » de la page ou d'un ancêtre qui le vise),
 * `FOLLOWED_THREADS` au plus, avec leurs commentaires dans l'ordre et sa dernière visite de chaque page ; puis la règle
 * (`concerns`) et les niveaux en un lot. `since` : la borne de `fresh` (texte, converti dans la requête), nulle pour
 * l'accueil, qui ne la lit pas. `within` élargit le plafond et ne garde que les fils où l'on a écrit depuis `writtenSince`
 * (`writtenAfter`, dans la requête : le plafond ne compte qu'eux). `capped` : la requête a atteint le plafond, avant la règle
 * et les niveaux ; il peut rester des fils destinés à la personne.
 */
export async function readFollowed(db: PlatformDb, identity: Identity, since: string | null, within: { limit: number; writtenSince: string | null }): Promise<{ threads: FollowedThread[]; capped: boolean }> {
  const org = identity.org.id
  const me = identity.user.id
  const led = identity.teams.filter((team) => team.role === "lead").map((team) => team.id)
  const mine = identity.teams.map((team) => team.id)
  // Administrateur par son rôle de membre, comme la commande de l'email (`members.role`).
  const admin = identity.member.role === "admin"
  const rows = await inTransaction(db, "comments: followed threads", (sql) => sql<Row[]>`
    with followed as (
      select t.id, t.created_by, n.id as node_id, n.path, n.kind, n.title, o.owner_kind, o.owner_user_id::text as owner_user,
             coalesce(o.owner_kind = 'team' and o.owner_team_id = any(${led}::uuid[]), false) as led, fa.full_access,
             (select max(v.last_at) from platform.node_views v where v.org_id = t.org_id and v.node_id = n.id and v.user_id = ${me}) as seen_at
        from platform.comment_threads t
        join platform.nodes n on n.id = t.node_id and n.org_id = t.org_id and n.deleted_at is null
        left join lateral platform.node_owner(n.id) o on true
        left join lateral (
          select exists (
            select 1 from platform.nodes a join platform.access_rules r on r.node_id = a.id and r.level = 'manage'
             where a.org_id = n.org_id and a.lpath operator(extensions.@>) n.lpath
               and (r.subject_user_id = ${me} or r.subject_team_id = any(${mine}::uuid[]) or r.subject_org)) as full_access
        ) fa on true
       where t.org_id = ${org} and t.status = 'open'
         and (t.created_by = ${me} or (o.owner_kind = 'org' and ${admin}::boolean) or (o.owner_kind = 'team' and o.owner_team_id = any(${led}::uuid[]))
              or (o.owner_kind = 'user' and o.owner_user_id = ${me}) or fa.full_access
              or exists (select 1 from platform.comments c where c.thread_id = t.id and (c.author = ${me} or ${me}::uuid = any(c.mentions))))
         and ${writtenAfter(sql, me, within.writtenSince)}
       order by t.created_at desc, t.id
       limit ${within.limit}
    )
    select f.id as thread_id, f.created_by as thread_author, f.node_id, f.path, f.kind, f.title, f.owner_kind, f.owner_user, f.led, f.full_access,
           c.author, c.mentions::text[] as mentions, c.text, c.via_assistant, to_json(c.created_at) #>> '{}' as at,
           ${unseenBy(sql, "f")} as unseen, to_json(max(${writtenAt(sql, "c")}) over (partition by f.id)) #>> '{}' as written_at,
           coalesce(c.created_at > ${since}::text::timestamptz, false) as fresh,
           case when ${writtenAt(sql, "c")} <= r.last_comment_at then to_json(r.read_at) #>> '{}' end as assistant_read_at,
           (select count(*) from followed) >= ${within.limit} as capped
      from followed f
      join platform.comments c on c.thread_id = f.id
      left join platform.comment_assistant_reads r on r.thread_id = f.id and r.user_id = ${me}
      left join platform.comment_reads m on m.thread_id = f.id and m.user_id = ${me}
     order by c.created_at, c.id`)
  const capped = rows[0]?.capped ?? false
  const byThread = new Map<string, Row[]>()
  for (const row of rows) byThread.set(row.thread_id, [...(byThread.get(row.thread_id) ?? []), row])
  const destined = [...byThread.values()].filter((comments) =>
    concerns(me, {
      author: comments[0].thread_author,
      // Les faits de `managersOf` lus pour l'appelant seul : la règle dit s'il est de ceux qui gèrent la page.
      managers: managersOf({
        ownerKind: comments[0].owner_kind,
        ownerUser: comments[0].owner_user,
        admins: admin ? [me] : [],
        teamLeads: comments[0].led ? [me] : [],
        fullAccess: comments[0].full_access ? [me] : [],
      }),
      comments,
    }),
  )
  if (destined.length === 0) return { threads: [], capped }
  const levels = await nodeLevels(db, identity, [...new Set(destined.map(([first]) => first.node_id))])
  // Un filtre de liste compare `nodeLevels` à 1 seulement (`security-patterns.md § Droits dans le service`).
  const threads = destined
    .filter(([first]) => (levels.get(first.node_id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read)
    .map((comments) => ({
      id: comments[0].thread_id,
      node: { id: comments[0].node_id, path: comments[0].path, kind: comments[0].kind, title: comments[0].title },
      others: comments
        .filter((comment) => comment.author !== me)
        .map((comment) => ({ author: comment.author, viaAssistant: comment.via_assistant, text: comment.text, at: comment.at, unseen: comment.unseen, fresh: comment.fresh })),
      writtenAt: comments[0].written_at,
      assistantReadAt: assistantReadAt(me, comments),
      awaiting: comments[comments.length - 1].author !== me,
    }))
  return { threads, capped }
}

/** Les mêmes fils pour l'accueil et `context` : les `FOLLOWED_THREADS` plus récemment ouverts. */
export async function followedThreads(db: PlatformDb, identity: Identity, since: string | null): Promise<FollowedThread[]> {
  return (await readFollowed(db, identity, since, { limit: FOLLOWED_THREADS, writtenSince: null })).threads
}

/**
 * Le bloc de l'accueil, sur des fils déjà lus : les non lus d'abord, puis du dernier commentaire d'un autre le plus
 * récent au plus ancien (à date égale, par identifiant), `HOME_COMMENTS_SHOWN` au plus, et combien restent. Chaque
 * ligne dit le dernier commentaire d'un autre : son auteur par `nameOf`, son extrait (blancs réduits, coupé par `cut`).
 * Un fil sans commentaire d'un autre n'a pas de ligne. `unread` : tous les non lus, ceux qui restent compris.
 */
export function homeCommentsOf(threads: readonly FollowedThread[], nameOf: (userId: string) => string | undefined): HomeComments {
  const lines = threads.flatMap((thread) => {
    const last = thread.others.at(-1)
    if (!last) return []
    return [
      {
        id: thread.id,
        path: thread.node.path,
        title: thread.node.title,
        author: last.author === null ? null : (nameOf(last.author) ?? null),
        viaAssistant: last.viaAssistant,
        excerpt: cut(last.text.replace(/\s+/g, " ").trim(), HOME_COMMENT_EXCERPT_CHARS),
        at: last.at,
        unread: thread.others.some((comment) => comment.unseen),
        writtenAt: thread.writtenAt,
        assistantReadAt: thread.assistantReadAt,
      },
    ]
  })
  lines.sort((a, b) => Number(b.unread) - Number(a.unread) || Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id))
  return {
    threads: lines.slice(0, HOME_COMMENTS_SHOWN),
    more: Math.max(lines.length - HOME_COMMENTS_SHOWN, 0),
    unread: lines.filter((line) => line.unread).map((line) => ({ thread: line.id, upTo: line.writtenAt })),
  }
}

/** Le bloc « Commentaires » de l'accueil : les fils ouverts destinés à l'appelant (`followedThreads`), lus ou non. */
export async function homeComments(db: PlatformDb, identity: Identity): Promise<HomeComments> {
  const threads = await followedThreads(db, identity, null)
  if (threads.length === 0) return { threads: [], more: 0, unread: [] }
  const names = await memberNames(db, identity.org.id)
  return homeCommentsOf(threads, (userId) => names.get(userId))
}

/** Un contenu dont des fils destinés à l'appelant portent `comments` commentaires d'un autre depuis la borne ; `at` : le dernier (ISO). */
export type CommentedPage = { path: string; kind: string; title: string; comments: number; at: string }

/**
 * Les contenus dont un fil destiné à l'appelant porte un commentaire d'un autre depuis `since` (la borne des nouveautés
 * de `context`), avec leur nombre : ce que le bloc des contenus récents dit sur la ligne de la page.
 */
export async function pagesWithNewComments(db: PlatformDb, identity: Identity, since: string): Promise<CommentedPage[]> {
  const pages = new Map<string, CommentedPage>()
  for (const thread of await followedThreads(db, identity, since)) {
    const fresh = thread.others.filter((comment) => comment.fresh)
    const last = fresh.at(-1)
    if (!last) continue
    const { id, path, kind, title } = thread.node
    const known = pages.get(id)
    const at = new Date(last.at).toISOString()
    pages.set(id, { path, kind, title, comments: (known?.comments ?? 0) + fresh.length, at: known && Date.parse(known.at) > Date.parse(at) ? known.at : at })
  }
  return [...pages.values()]
}
