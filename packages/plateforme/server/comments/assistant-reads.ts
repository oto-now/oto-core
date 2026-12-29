// Ce que l'assistant d'une personne a lu des commentaires (`comment_assistant_reads`) : noté quand le texte d'un fil lui est
// transmis (`read` d'une page, `comment.list`, `comment.add`), lu par la personne seule, sur sa page et son accueil.
// « Lu » veut dire transmis, pas traité ; la visite de la page à l'écran reste dans `node_views`, et un fil lu par
// l'assistant reste non lu pour la personne. Sans ce module, elle ne saurait pas ce que son assistant a déjà vu, et
// « lis mes nouveaux commentaires » resservirait les mêmes fils.
import type { CommentThreadView } from "../../schemas"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"

/**
 * La dernière écriture d'un commentaire (`alias`) : sa création, ou sa modification. Tout ce qui dit « reçu » ou « depuis »
 * se compare à elle : un commentaire modifié après avoir été transmis, avec une mention de plus par exemple, est à relire.
 */
export function writtenAt(sql: Tx, alias: "c" | "e" | "w") {
  return sql`greatest(${sql(alias)}.created_at, ${sql(alias)}.edited_at)`
}

/** Quand l'assistant de `person` a reçu tous les commentaires des autres, tels qu'ils sont écrits ; nul s'il lui en reste un à lire, ou sans aucun. */
export function assistantReadAt(person: string, comments: readonly { author: string | null; assistant_read_at: string | null }[]): string | null {
  const others = comments.filter((comment) => comment.author !== person)
  return others.every((comment) => comment.assistant_read_at !== null) ? (others.at(-1)?.assistant_read_at ?? null) : null
}

/**
 * Note que l'assistant de l'appelant a reçu ces fils, jusqu'à la dernière écriture d'un autre telle qu'elle a été servie :
 * un commentaire arrivé ou modifié depuis reste à lire. N'écrit rien pour un fil déjà lu en entier, ni pour l'équipe plateforme entrée
 * sans être membre. L'heure n'avance qu'avec une écriture de plus. `lastOnly` : seul le dernier commentaire a été transmis
 * (la forme courte de `comment.list`) ; un fil où un autre commentaire reste à recevoir n'est pas noté.
 */
export async function recordAssistantReads(db: PlatformDb, identity: Identity, threads: readonly CommentThreadView[], lastOnly = false): Promise<void> {
  if (identity.viaGrant) return
  const served = threads.flatMap((thread) => (thread.assistantReadAt === null ? thread.comments.filter((comment) => !comment.mine).slice(lastOnly ? -1 : 0) : []))
  if (served.length === 0) return
  await inTransaction(db, "comments: assistant reads", (sql) => sql`
    insert into platform.comment_assistant_reads (thread_id, user_id, org_id, last_comment_at)
    select c.thread_id, ${identity.user.id}::uuid, c.org_id, max(greatest(c.created_at, s.edited_at::timestamptz))
      from unnest(${served.map((comment) => comment.id)}::uuid[], ${served.map((comment) => comment.editedAt)}::text[]) as s(id, edited_at)
      join platform.comments c on c.id = s.id
     where c.org_id = ${identity.org.id}
       and (not ${lastOnly}::boolean or not exists (
         select 1 from platform.comments e
          where e.thread_id = c.thread_id and e.author is distinct from ${identity.user.id} and (e.created_at, e.id) < (c.created_at, c.id)
            and not exists (select 1 from platform.comment_assistant_reads r where r.thread_id = e.thread_id and r.user_id = ${identity.user.id} and r.last_comment_at >= ${writtenAt(sql, "e")})))
     group by c.thread_id, c.org_id
    on conflict (thread_id, user_id) do update set last_comment_at = excluded.last_comment_at, read_at = now()
     where comment_assistant_reads.last_comment_at < excluded.last_comment_at`)
}

/**
 * Le fil `t` porte un commentaire écrit ou modifié depuis `since`, ceux de l'assistant de la personne mis à part : une réponse qu'il
 * vient d'écrire ne lui revient pas comme une nouveauté. Toujours vrai sans borne.
 */
export function writtenAfter(sql: Tx, me: string, since: string | null) {
  return sql`(${since}::text is null or exists (
    select 1 from platform.comments w where w.thread_id = t.id and ${writtenAt(sql, "w")} >= ${since}::text::timestamptz and (w.author is distinct from ${me} or not w.via_assistant)))`
}
