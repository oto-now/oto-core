/**
 * Ce que l'archive d'une personne porte d'elle seule (`OWN`, `org-map.mjs`) : ses favoris, ce qu'elle a marqué lu des
 * commentaires, et ce que son assistant en a lu. Chaque ligne désigne un contenu, souvent partagé : elle ne part que si la personne le lit à la date
 * de l'instantané, avec son adresse et son titre. Sinon la ligne n'est pas écrite, comme le menu ne la montre plus : un
 * contenu illisible ne se distingue pas d'un contenu supprimé.
 */
import { exportedAddresses } from './org-addresses.mjs'

/**
 * @typedef {import('postgres').Sql} Sql
 * @typedef {import('./org-map.mjs').ExportedTable} ExportedTable
 */

/** Le contenu que désigne une ligne de `t` : le sien, ou la page de son fil. */
const nodeOf = (/** @type {Sql} */ sql, /** @type {ExportedTable} */ table) =>
  table.columns.includes('node_id') ? sql`t.node_id` : sql`(select h.node_id from platform.comment_threads h where h.id = t.thread_id)`

/**
 * Les contenus de ces lignes que la personne lit encore, hors corbeille : page → adresse. Le niveau est celui de la base
 * (`node_level_of`), qui vaut 0 pour qui n'est plus membre. L'adresse d'une page à elle est celle que `nodes.jsonl` lui
 * donne ; celle d'une autre commence après le dernier dossier que la personne ne lit pas.
 * @param {Sql} sql
 * @param {import('./org-scope.mjs').Scope} space
 * @returns {Promise<Record<string, string>>}
 */
export async function readBy(sql, space) {
  const { org, person } = space
  const chain = await sql`
    with held as (
      select f.node_id from platform.node_favorites f where f.org_id = ${org} and f.user_id = ${person}
      union
      select h.node_id from platform.comment_assistant_reads r join platform.comment_threads h on h.id = r.thread_id where r.org_id = ${org} and r.user_id = ${person}
      union
      select h.node_id from platform.comment_reads m join platform.comment_threads h on h.id = m.thread_id where m.org_id = ${org} and m.user_id = ${person}
    ), above as (
      select a.id, bool_or(a.id = n.id) as held
        from held join platform.nodes n on n.id = held.node_id and n.org_id = ${org}
        join platform.nodes a on a.org_id = n.org_id and a.lpath operator(extensions.@>) n.lpath
       group by a.id
    )
    select a.id, a.parent_id, a.path, above.held,
           a.deleted_at is null and platform.node_level_of(${person}, a.org_id, a.lpath, a.owner_kind, a.owner_team_id, a.owner_user_id) >= 1 as read
      from above join platform.nodes a on a.id = above.id`
  const pages = /** @type {{ id: string, parent_id: string | null, path: string, held: boolean, read: boolean }[]} */ (/** @type {unknown} */ (chain))
  const read = pages.filter((page) => page.read)
  const short = exportedAddresses(pages, new Set(read.map((page) => page.id)))
  const own = new Set(space.nodes)
  return Object.fromEntries(read.filter((page) => page.held).map(({ id, path }) => [id, (own.has(id) ? space.addresses : short)[id] ?? path]))
}

/** Les lignes dont la personne lit le contenu (`readBy`) ; aucune sans lui. */
export const ownRows = (/** @type {Sql} */ sql, /** @type {ExportedTable} */ table, /** @type {Record<string, string>} */ read = {}) =>
  sql`and ${sql.json(read)}::jsonb ? ${nodeOf(sql, table)}::text`

/** L'adresse et le titre du contenu, écrits en plus des colonnes de la table. */
export const ownColumns = (/** @type {Sql} */ sql, /** @type {ExportedTable} */ table, /** @type {Record<string, string>} */ read = {}) => ({
  path: sql`${sql.json(read)}::jsonb ->> ${nodeOf(sql, table)}::text`,
  title: sql`(select n.title from platform.nodes n where n.id = ${nodeOf(sql, table)})`,
})
