/**
 * Les natures inscrites par `20261231201500` : ce par quoi une organisation, l'équipe plateforme ou un tiers entre (ouvertures,
 * applications OAuth, adresses, échéances, autorisations) et les noms d'origine. Réunies à `KINDS` (`erasures-kinds.mjs`).
 *
 * Ne se refait seul que ce qui ferme un accès sans pouvoir en ouvrir un, et sans perdre un contenu. Le reste, et tout cas où
 * la base restaurée laisse un doute, se dit à revoir ; un `review` à côté d'un `redo` porte ces cas.
 *
 * Les blocages de l'équipe plateforme par un client sont à part (`erasures-platform-access.mjs`).
 */
import { connector, date, instant, uuid } from './erasures-fields.mjs'
import { onRow } from './erasures-gestures.mjs'
import { emailOf } from './erasures-labels.mjs'

/** @typedef {import('./erasures-gestures.mjs').Kind} Kind */

const flag = (value) => typeof value === 'boolean'

/** L'ouverture d'un connecteur dans la base restaurée ; `newer` : changée depuis l'effacement. */
async function openingOf(tx, s, at) {
  const [row] = await tx`
    select o.slug, c.application, c.domains, c.updated_at > ${instant(tx, at)} as newer
      from platform.connector_openings c join platform.orgs o on o.id = c.org_id
     where c.org_id = ${s.org_id} and c.connector = ${s.connector} for update of c`
  return row ?? null
}

const openingSaid = ({ application, domains }) =>
  `par l'application de ${application === 'org' ? "l'organisation" : "l'hôte"}${domains.length > 0 ? `, pour ${domains.join(', ')}` : ''}`

/** L'application OAuth d'un connecteur privé dans la base restaurée. */
async function privateApplicationOf(tx, s, at) {
  const [row] = await tx`
    select o.slug || ', connecteur ' || c.name as name, a.updated_at > ${instant(tx, at)} as newer
      from platform.private_connector_applications a
      join platform.private_connectors c on c.id = a.private_connector_id join platform.orgs o on o.id = a.org_id
     where a.private_connector_id = ${s.private_connector_id} for update of a`
  return row ?? null
}

/** L'application OAuth d'une organisation dans la base restaurée, et ce qui en dépend encore. */
async function orgApplicationOf(tx, s, at) {
  const [row] = await tx`
    select o.slug || ', application de ' || a.provider as name, a.updated_at > ${instant(tx, at)} as newer,
           (select count(*)::int from platform.accounts c where c.application_id = a.id) as accounts,
           (select count(*)::int from platform.pending_revocations r where r.application_id = a.id) as revocations
      from platform.org_oauth_applications a join platform.orgs o on o.id = a.org_id
     where a.id = ${s.id} for update of a`
  return row ?? null
}

/** Les adresses de l'organisation rattachées à l'instant que porte la ligne. */
const domainsOf = (tx, s) => tx`select host from platform.org_domains where org_id = ${s.org_id} and created_at = ${instant(tx, s.created_at)} for update`

/** @type {Record<string, Kind>} */
export const ACCESS_KINDS = {
  // Sans ligne, un connecteur sur ouverture n'existe plus, mais un connecteur ouvert à tous revient à l'application de l'hôte :
  // ouvert par celle de l'organisation, le refermer pourrait donc ouvrir, et la base ne dit pas lequel des deux il est.
  connector_opening_closed: {
    fields: { org_id: uuid, connector },
    topic: (s) => `opening:${s.org_id}:${s.connector}`,
    review: async (tx, s, at) => {
      const row = await openingOf(tx, s, at)
      if (row?.newer) return `${row.slug}, connecteur ${s.connector} : refermé, puis rouvert ou changé dans cette base`
      return row?.application === 'org' ? `${row.slug}, connecteur ${s.connector} : refermé depuis, ouvert dans la base restaurée ${openingSaid(row)}` : null
    },
    redo: async (tx, s) => {
      const gone = await tx`delete from platform.connector_openings where org_id = ${s.org_id} and connector = ${s.connector} returning connector`
      return { state: gone.length > 0 ? 'done' : 'absent' }
    },
  },
  // Réduite, élargie, passée à une autre application, ou rouverte : la liste ne porte aucun domaine, seule la personne sait.
  connector_opening_changed: {
    fields: { org_id: uuid, connector },
    topic: (s) => `opening:${s.org_id}:${s.connector}`,
    review: async (tx, s, at) => {
      const row = await openingOf(tx, s, at)
      return row && !row.newer ? `${row.slug}, connecteur ${s.connector} : ouverture changée depuis ; dans la base restaurée, ${openingSaid(row)}` : null
    },
  },
  // Une fermeture s'ajoute : elle retire des comptes à l'équipe plateforme, et n'en rend aucun.
  staff_connector_closed: {
    fields: { connector },
    redo: async (tx, s) => {
      const added = await tx`insert into platform.staff_closed_connectors (connector) values (${s.connector}) on conflict do nothing returning connector`
      return { state: added.length > 0 ? 'done' : 'absent' }
    },
  },
  // Sans application, personne ne se connecte et les comptes connectés cessent de servir ; ils restent.
  private_application_removed: {
    fields: { private_connector_id: uuid },
    topic: (s) => `application:${s.private_connector_id}`,
    review: async (tx, s, at) => {
      const row = await privateApplicationOf(tx, s, at)
      return row?.newer ? `${row.name} : application OAuth retirée, puis écrite de nouveau dans cette base` : null
    },
    redo: async (tx, s) => {
      const gone = await tx`delete from platform.private_connector_applications where private_connector_id = ${s.private_connector_id} returning private_connector_id`
      return { state: gone.length > 0 ? 'done' : 'absent' }
    },
  },
  private_application_replaced: {
    fields: { private_connector_id: uuid },
    topic: (s) => `application:${s.private_connector_id}`,
    review: async (tx, s, at) => {
      const row = await privateApplicationOf(tx, s, at)
      return row && !row.newer ? `${row.name} : application OAuth saisie de nouveau depuis, l'ancienne est revenue` : null
    },
  },
  // Son identifiant est neuf à chaque application : la même est bien celle qui a été retirée. Tant qu'un compte en dépend, le
  // service refuse de la retirer ; la base aussi.
  org_application_removed: {
    fields: { id: uuid },
    topic: (s) => `application:${s.id}`,
    review: async (tx, s, at) => {
      const row = await orgApplicationOf(tx, s, at)
      if (row?.newer) return `${row.name} : retirée, puis saisie de nouveau dans cette base`
      return row && row.accounts + row.revocations > 0
        ? `${row.name} : retirée depuis ; dans la base restaurée, ${row.accounts} compte(s) et ${row.revocations} autorisation(s) à révoquer en dépendent`
        : null
    },
    redo: async (tx, s) => {
      const gone = await tx`delete from platform.org_oauth_applications where id = ${s.id} returning id`
      return { state: gone.length > 0 ? 'done' : 'absent' }
    },
  },
  org_application_replaced: {
    fields: { id: uuid },
    topic: (s) => `application:${s.id}`,
    review: async (tx, s, at) => {
      const row = await orgApplicationOf(tx, s, at)
      return row && !row.newer ? `${row.name} : saisie de nouveau depuis, l'ancienne est revenue` : null
    },
  },
  // La date de rattachement désigne l'adresse. Une autre de la même organisation peut porter la même : à choisir alors.
  org_domain: {
    fields: { org_id: uuid, created_at: date, alone: flag },
    review: async (tx, s) => {
      const hosts = await domainsOf(tx, s)
      if (hosts.length === 0 || (hosts.length === 1 && s.alone)) return null
      const [org] = await tx`select slug from platform.orgs where id = ${s.org_id}`
      return `${org.slug} : une adresse retirée depuis, parmi celles rattachées ensemble : ${hosts.map(({ host }) => host).sort().join(', ')}`
    },
    redo: async (tx, s) => {
      const [gone] = await tx`delete from platform.org_domains where org_id = ${s.org_id} and created_at = ${instant(tx, s.created_at)} returning host`
      if (!gone) return { state: 'absent' }
      const [{ none }] = await tx`select not exists (select 1 from platform.org_domains where org_id = ${s.org_id}) as none`
      return { state: 'done', note: none ? `${gone.host} ; l'organisation n'a plus d'adresse : en rattacher une (admin_org add_host)` : gone.host }
    },
  },
  // L'échéance ne fait qu'avancer : une base restaurée qui en a une plus proche la garde.
  platform_grant_shortened: {
    fields: { id: uuid, expires_at: date },
    redo: onRow(
      (tx, s) => tx`
        select granted_at as born from platform.platform_grants
         where id = ${s.id} and revoked_at is null and (expires_at is null or expires_at > ${instant(tx, s.expires_at)}) for update`,
      (tx, s) => tx`update platform.platform_grants set expires_at = ${instant(tx, s.expires_at)} where id = ${s.id}`,
    ),
  },
  // Le jeton qui la révoquait n'est plus dans la base : seule la personne, ou le tiers, peut encore la retirer.
  revocation_pending: {
    fields: { id: uuid, org_id: uuid, user_id: uuid, connector },
    topic: (s) => `revocation:${s.id}`,
    review: async (tx, s) => {
      const [kept] = await tx`select 1 from platform.pending_revocations where id = ${s.id}`
      return kept ? null : `${s.connector}, autorisation de ${(await emailOf(tx, s.user_id)) ?? s.user_id} : elle restait à révoquer chez le tiers, et la base restaurée ne l'a plus`
    },
  },
  // Réglée : revenue avec la sauvegarde, elle se redemande au tiers sans dommage.
  revocation_settled: {
    fields: { id: uuid },
    topic: (s) => `revocation:${s.id}`,
    review: async () => null,
  },
  origins_forgotten: {
    fields: { org_id: uuid },
    review: async (tx, s) => {
      const [org] = await tx`
        select slug from platform.orgs where id = ${s.org_id} and (
          exists (select 1 from platform.node_origins i join platform.nodes n on n.id = i.node_id where n.org_id = ${s.org_id} and num_nonnulls(i.created_by, i.updated_by) > 0)
          or exists (select 1 from platform.row_origins i join platform.blocks b on b.id = i.block_id and b.state = i.block_state where b.org_id = ${s.org_id} and num_nonnulls(i.created_by, i.updated_by) > 0))`
      return org ? `${org.slug} : un nom avait été retiré des origines de ses contenus` : null
    },
  },
}
