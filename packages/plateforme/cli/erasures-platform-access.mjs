/**
 * L'équipe plateforme fermée par un client, puis autorisée de nouveau (`acces-de-l-equipe-plateforme.md` § Une révocation du
 * client tient) : ce qu'en fait `erasures replay`. Déclencheurs : `20261231200000`.
 */
import { instant, oneOf, uuid } from './erasures-fields.mjs'

/** @typedef {import('./erasures-kinds.mjs').Kind} Kind */

/**
 * La révocation d'un client : sans elle, l'équipe plateforme pourrait de nouveau s'ouvrir un accès. Un accès ouvert depuis la
 * restauration ne la remplace pas, une levée si.
 * @type {Kind}
 */
export const platform_access_blocked = {
  fields: { org_id: uuid, origin: oneOf('access', 'seat', 'history') },
  topic: (s) => `platform_access:${s.org_id}`,
  redo: async (tx, s, at) => {
    const [org] = await tx`
      select exists (select 1 from platform.platform_access_blocks l where l.org_id = o.id and l.lifted_at > ${instant(tx, at)}) as newer
        from platform.orgs o where o.id = ${s.org_id}`
    if (!org) return { state: 'absent' }
    if (org.newer) return { state: 'newer' }
    const { count } = await tx`
      insert into platform.platform_access_blocks as b (org_id, blocked_at, origin) values (${s.org_id}, ${instant(tx, at)}, ${s.origin})
      on conflict (org_id) where (lifted_at is null)
      do update set blocked_at = excluded.blocked_at, blocked_by = null, origin = excluded.origin where b.origin = 'history' and excluded.origin <> 'history'`
    return { state: count === 0 ? 'absent' : 'done' }
  },
}

/**
 * Jamais refaite : elle rouvre la porte à l'équipe. L'administrateur du client la redonne à l'écran.
 * @type {Kind}
 */
export const platform_access_allowed = {
  fields: { org_id: uuid },
  topic: (s) => `platform_access:${s.org_id}`,
  review: async (tx, s) => {
    const [org] = await tx`select slug from platform.orgs where id = ${s.org_id} and platform.platform_access_blocked(id)`
    return org ? `${org.slug} autorisait de nouveau l'équipe plateforme, la base restaurée la bloque` : null
  },
}
