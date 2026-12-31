// Ce qu'une personne a lu des commentaires. Deux gestes le disent, et le plus récent décide : ouvrir la page à l'écran
// (`node_views.last_at`), ou marquer un fil comme lu ou non lu sans l'ouvrir (`comment_reads`, une ligne par fil et par
// personne), à l'écran ou en le demandant à son assistant. Une marque « lu » s'arrête à la dernière écriture que la
// personne a eue sous les yeux : un commentaire neuf ou modifié ensuite rend le fil non lu. La lecture par son assistant
// ne marque rien (`assistant-reads.ts`). Sans ce module, un fil traité sans ouvrir sa page resterait « Non lu ».
import { markThreadsSchema } from "../../schemas/comments"
import { ACCESS_LEVELS, nodeLevels } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { writtenAt } from "./assistant-reads"

/**
 * Le commentaire `c` n'a pas été vu : il suit la dernière ouverture de la page (`seen`, nulle sans visite) et la marque du
 * fil (`m`, la ligne de `comment_reads`). Un fil marqué non lu après cette ouverture est à lire en entier.
 */
export function unseenBy(sql: Tx, seen: "s" | "f") {
  const seenAt = sql`${sql(seen)}.seen_at`
  return sql`(case when m.read_through is null and m.marked_at >= coalesce(${seenAt}, '-infinity') then true
    else ${writtenAt(sql, "c")} > coalesce(greatest(${seenAt}, m.read_through), '-infinity') end)`
}

/** Les pages des fils marqués, et si elles sont une seule : la cible que la ligne de journal de l'appel nomme. */
export type MarkedThreads = { read: boolean; threads: string[]; nodeIds: string[] }

/**
 * Marque des fils comme lus (`read: true`), chacun jusqu'à l'écriture `upTo` que la personne a vue, ou comme non lus. Tous
 * ou aucun : un fil inconnu, ou d'une page qu'elle ne lit pas, lève `not_found` sans dire lequel des deux, et rien n'est
 * écrit. `forbidden` à qui n'est entré que par un accès plateforme : la marque part avec l'appartenance. Marquer lu deux
 * fois ne recule jamais. `origin` : à l'écran, ou par son assistant ; `screen_through` ne suit que l'écran, et l'email groupé
 * cite encore une mention directe que seul l'assistant a marquée.
 */
export async function markThreads(db: PlatformDb, identity: Identity, input: unknown, origin: "screen" | "assistant" = "screen"): Promise<MarkedThreads> {
  const parsed = markThreadsSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  if (identity.viaGrant) throw new PlatformError("forbidden", "Only a member of the organisation marks comment threads as read here.")
  const { read, threads } = parsed.data
  const upTo = new Map(threads.map((one) => [one.thread, one.upTo ?? null]))
  const ids = [...upTo.keys()]
  const org = identity.org.id
  const me = identity.user.id
  return inTransaction(db, "comments: mark threads", async (sql) => {
    const found = await sql<{ id: string; node_id: string }[]>`
      select t.id, n.id as node_id from platform.comment_threads t join platform.nodes n on n.id = t.node_id and n.org_id = t.org_id and n.deleted_at is null
       where t.org_id = ${org} and t.id = any(${ids}::uuid[])`
    const nodeIds = [...new Set(found.map((thread) => thread.node_id))]
    const levels = await nodeLevels(db, identity, nodeIds)
    const readable = new Set(found.filter((thread) => (levels.get(thread.node_id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read).map((thread) => thread.id))
    const unknown = ids.find((id) => !readable.has(id))
    if (unknown !== undefined) throw new PlatformError("not_found", `No comment thread ${unknown} on a page of ${identity.org.name}. No thread was marked.`)
    await sql`
      insert into platform.comment_reads (thread_id, user_id, org_id, read_through, screen_through)
      select seen.thread_id, ${me}::uuid, ${org}::uuid, seen.through, case when ${origin === "screen"}::boolean then seen.through end from (
        select c.thread_id, case when ${read}::boolean then least(max(${writtenAt(sql, "c")}), max(s.up_to::timestamptz)) end as through
        from unnest(${ids}::uuid[], ${ids.map((id) => upTo.get(id) ?? null)}::text[]) as s(id, up_to)
        join platform.comments c on c.thread_id = s.id and c.org_id = ${org}
       group by c.thread_id) seen
      on conflict (thread_id, user_id) do update
        set read_through = case when excluded.read_through is not null then greatest(comment_reads.read_through, excluded.read_through) end,
            screen_through = case when excluded.read_through is not null then greatest(comment_reads.screen_through, excluded.screen_through) end, marked_at = now()`
    return { read, threads: ids, nodeIds }
  })
}
