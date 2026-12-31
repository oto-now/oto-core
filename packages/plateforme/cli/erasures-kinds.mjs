/**
 * Ce que `oto-platform erasures replay` fait de chaque nature (`base-et-portabilite.md` § Effacements gardés hors de la
 * base) : les identifiants qu'elle porte, puis `redo`, le geste, dans la transaction qu'on lui donne, ou `review`, ce qu'une
 * personne doit revoir et que rien ne refait. Chaque geste relit d'abord la ligne : partie, il ne fait rien (`absent`) ; née
 * après l'effacement, il la laisse (`newer`) ; sinon il le refait (`done`). Les natures sont celles des déclencheurs de
 * `20261231190000` et d'`empty_journal` ; `org`, qui touche le stockage et tient sa propre transaction, est dans
 * `erasures-replay.mjs`. `topic` : deux effacements du même sujet, seul le dernier compte. Une ligne à revoir le reste tant que la
 * base relue n'est pas dans l'état voulu ; une équipe, un secret et une entrée réduite ne se relisent pas entièrement : la
 * personne les acquitte (`--reviewed`).
 */
import { accountName, emailOf, nodeName, subjectName } from './erasures-labels.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const uuid = (value) => typeof value === 'string' && UUID.test(value)
const version = (value) => Number.isInteger(value) && value >= 1
const connector = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(value)
const oneOf = (...words) => (value) => words.includes(value)
const date = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value))

/**
 * @typedef {import('postgres').TransactionSql} Tx
 * @typedef {{ state: 'done' | 'absent' | 'newer' | 'review', note?: string, confirm?: string, unsettled?: boolean }} Outcome
 *   `confirm` : ce que la personne doit nommer ; `unsettled` : rien à faire aujourd'hui, à relire au passage suivant
 * @typedef {{ fields: Record<string, (value: unknown) => boolean>, topic?: (subject: any) => string,
 *   redo?: (tx: Tx, subject: any, at: string) => Promise<Outcome>, review?: (tx: Tx, subject: any) => Promise<string | null | Outcome> }} Kind
 */

/** Un effacement que la commande ne peut pas refaire : la raison, et quoi faire à la place. */
export class ReplayRefusal extends Error {}

/** L'instant d'un effacement, à la microseconde : passé en date, le pilote la perdrait. */
const instant = (tx, at) => tx`${at}::text::timestamptz`

/**
 * Le geste ordinaire : la ligne à effacer, relue et verrouillée avec sa date de naissance (`born`), puis `act`.
 * @param {(tx: Tx, subject: any) => import('postgres').PendingQuery<any>} find  rend `born`
 * @param {(tx: Tx, subject: any) => Promise<unknown>} act  rend une note, ou rien
 */
const onRow = (find, act) => async (tx, subject, at) => {
  const [row] = await tx`select f.born > ${instant(tx, at)} as newer from (${find(tx, subject)}) f`
  if (!row) return { state: 'absent' }
  if (row.newer) return { state: 'newer' }
  const note = await act(tx, subject)
  return typeof note === 'string' ? { state: 'done', note } : { state: 'done' }
}

/** Une organisation qu'un retrait laisse sans administrateur : la copie peut ignorer celui nommé depuis. */
async function adminNote(tx, orgId) {
  const [{ alone }] = await tx`select not exists (select 1 from platform.members where org_id = ${orgId} and role = 'admin') as alone`
  return alone ? "l'organisation n'a plus d'administrateur : en nommer un (admin_org add_admin)" : undefined
}

/** @type {(tx: Tx, erasure: { kind: string, subject: any }, reviewed: boolean) => Promise<Outcome>} */
export async function reviewOf(tx, { kind, subject }, reviewed) {
  const said = await KINDS[kind].review(tx, subject)
  if (said === null) return { state: 'absent' }
  if (typeof said !== 'string') return said
  return reviewed ? { state: 'absent', note: `${said} ; revu, laissé ainsi` } : { state: 'review', note: said }
}

/**
 * Un contenu déplacé, relu à l'endroit où son dernier geste l'a mis. À revoir si une personne ou une équipe devait l'avoir et ne
 * l'a pas, ou si une règle ou un lien ne porte que sur l'un des deux dossiers, celui d'ici ou celui d'après.
 * @type {Kind}
 */
const placed = {
  fields: { id: uuid, parent_id: uuid, owner_kind: oneOf('team', 'user', 'org'), owner_id: uuid },
  topic: (s) => `place:${s.id}`,
  review: async (tx, s) => {
    const [node] = await tx`
      select p.path as wanted, n.parent_id is distinct from ${s.parent_id}::uuid as elsewhere,
             ${s.owner_kind} <> 'org' and coalesce(n.owner_team_id, n.owner_user_id) is distinct from ${s.owner_id}::uuid as given,
             p.id is null or exists (
               select 1 from platform.nodes a
                where a.org_id = n.org_id and a.parent_id is not null
                  and (a.id = n.parent_id or starts_with(n.path, a.path || '/')) <> (a.id = p.id or starts_with(p.path, a.path || '/'))
                  and (exists (select 1 from platform.access_rules r where r.node_id = a.id)
                       or exists (select 1 from platform.node_shares l where l.node_id = a.id and l.include_children and l.revoked_at is null))) as differs
        from platform.nodes n left join platform.nodes p on p.id = ${s.parent_id} where n.id = ${s.id}`
    if (!node || !(node.given || node.elsewhere)) return null
    if (!node.given && !node.differs) return { state: 'absent', note: 'déplacé depuis, sous les mêmes accès', unsettled: true }
    const said = [
      node.given && `était passé à ${await subjectName(tx, s.owner_kind, s.owner_id)}`,
      node.elsewhere && `avait été déplacé ${node.wanted ? `dans ${node.wanted}` : 'dans un dossier que la base restaurée ne connaît pas'}`,
    ]
    return `${(await nodeName(tx, s.id)).name} ${said.filter(Boolean).join(' et ')}`
  },
}

/**
 * L'exigence d'un second facteur dans une organisation, telle que son dernier geste l'a laissée. À revoir, jamais remise seule :
 * si l'hôte ne sait pas le prouver, plus personne n'entre.
 * @type {(required: boolean, said: string) => Kind}
 */
const secondFactor = (required, said) => ({
  fields: { org_id: uuid },
  topic: (s) => `factor:${s.org_id}`,
  review: async (tx, s) => {
    const [org] = await tx`select slug from platform.orgs where id = ${s.org_id} and (platform.second_factor_since(id) is not null) <> ${required}`
    return org ? `${org.slug} ${said}` : null
  },
})

/** Tout ce qu'une personne a dans la base et que `forget_user` retire, par sorte, avec la date de la ligne la plus jeune. */
const belongings = (tx, user) => tx`
  with own as (select id, org_id, lpath, created_at from platform.nodes where owner_user_id = ${user})
  select s.said, count(*)::int as count, max(s.born) as born from (
    select 1 as rank, 'appartenance(s)' as said, created_at as born from platform.members where user_id = ${user}
    union all select 2, 'équipe(s)', created_at from platform.team_members where user_id = ${user}
    union all select 3, 'contenu(s)', n.created_at from platform.nodes n
      where (n.owner_kind is null or n.owner_user_id = ${user}) and exists (select 1 from own where own.org_id = n.org_id and n.lpath operator(extensions.<@) own.lpath)
    union all select 4, 'compte(s) de connecteur', created_at from platform.accounts where owner_user_id = ${user}
    union all select 5, 'règle(s) d''accès', created_at from platform.access_rules where subject_user_id = ${user}
    union all select 6, 'accès plateforme', granted_at from platform.platform_grants where user_id = ${user}
    union all select 7, 'place dans l''équipe plateforme', added_at from platform.platform_staff where user_id = ${user}
    union all select 8, 'correspondance(s)', created_at from platform.identities where user_id = ${user}
  ) s group by s.rank, s.said order by s.rank`

/** @type {Record<string, Kind>} */
export const KINDS = {
  org: { fields: { id: uuid } },
  member: {
    fields: { org_id: uuid, user_id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.members where org_id = ${s.org_id} and user_id = ${s.user_id} for update`,
      async (tx, s) => {
        await tx`delete from platform.members where org_id = ${s.org_id} and user_id = ${s.user_id}`
        return adminNote(tx, s.org_id)
      },
    ),
  },
  member_role: {
    fields: { org_id: uuid, user_id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.members where org_id = ${s.org_id} and user_id = ${s.user_id} and role = 'admin' for update`,
      async (tx, s) => {
        await tx`update platform.members set role = 'member' where org_id = ${s.org_id} and user_id = ${s.user_id}`
        return adminNote(tx, s.org_id)
      },
    ),
  },
  // Une exclusion s'ajoute : sans elle, la personne retirée rentrerait par l'entrée sans invitation.
  member_exclusion: {
    fields: { org_id: uuid, user_id: uuid },
    redo: async (tx, s, at) => {
      const [now] = await tx`
        select exists (select 1 from platform.orgs where id = ${s.org_id}) as org,
               exists (select 1 from platform.member_exclusions where org_id = ${s.org_id} and user_id = ${s.user_id}) as excluded,
               exists (select 1 from platform.members where org_id = ${s.org_id} and user_id = ${s.user_id} and created_at > ${instant(tx, at)}) as back`
      if (!now.org || now.excluded) return { state: 'absent' }
      if (now.back) return { state: 'newer' }
      await tx`insert into platform.member_exclusions (org_id, user_id, excluded_at) values (${s.org_id}, ${s.user_id}, ${instant(tx, at)})`
      return { state: 'done' }
    },
  },
  team_member: {
    fields: { team_id: uuid, user_id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.team_members where team_id = ${s.team_id} and user_id = ${s.user_id} for update`,
      (tx, s) => tx`delete from platform.team_members where team_id = ${s.team_id} and user_id = ${s.user_id}`,
    ),
  },
  team_member_role: {
    fields: { team_id: uuid, user_id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.team_members where team_id = ${s.team_id} and user_id = ${s.user_id} and role = 'lead' for update`,
      (tx, s) => tx`update platform.team_members set role = 'member' where team_id = ${s.team_id} and user_id = ${s.user_id}`,
    ),
  },
  platform_staff: {
    fields: { user_id: uuid },
    redo: onRow(
      (tx, s) => tx`select added_at as born from platform.platform_staff where user_id = ${s.user_id} for update`,
      (tx, s) => tx`delete from platform.platform_staff where user_id = ${s.user_id}`,
    ),
  },
  platform_grant: {
    fields: { id: uuid },
    redo: onRow(
      (tx, s) => tx`select granted_at as born from platform.platform_grants where id = ${s.id} and revoked_at is null for update`,
      (tx, s) => tx`update platform.platform_grants set revoked_at = now() where id = ${s.id}`,
    ),
  },
  invitation: {
    fields: { id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.invitations where id = ${s.id} and num_nonnulls(accepted_at, declined_at, revoked_at) = 0 for update`,
      (tx, s) => tx`update platform.invitations set revoked_at = now() where id = ${s.id}`,
    ),
  },
  node_share: {
    fields: { id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.node_shares where id = ${s.id} and revoked_at is null for update`,
      (tx, s) => tx`update platform.node_shares set revoked_at = now() where id = ${s.id}`,
    ),
  },
  node_share_reduced: {
    fields: { id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.node_shares where id = ${s.id} and include_children and revoked_at is null for update`,
      (tx, s) => tx`update platform.node_shares set include_children = false where id = ${s.id}`,
    ),
  },
  // À la corbeille, avec son sous-arbre, comme à l'écran : la restaurer reste possible, 30 jours à compter du rejeu.
  node_trashed: {
    fields: { id: uuid },
    topic: (s) => `node:${s.id}`,
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.nodes where id = ${s.id} and deleted_at is null and parent_id is not null for update`,
      async (tx, s) => {
        const { name } = await nodeName(tx, s.id)
        const { count } = await tx`
          update platform.nodes n set deleted_at = now() from platform.nodes top
           where top.id = ${s.id} and n.org_id = top.org_id and n.deleted_at is null and (n.id = top.id or starts_with(n.path, top.path || '/'))`
        return `${name}, ${count} contenu(s), à la corbeille`
      },
    ),
  },
  node_restored: {
    fields: { id: uuid },
    topic: (s) => `node:${s.id}`,
    review: async (tx, s) => {
      const node = await nodeName(tx, s.id)
      return node?.trashed ? `${node.name}, restauré depuis, est encore à la corbeille` : null
    },
  },
  // Passé à une personne ou à une équipe, ou sorti de son dossier : les deux disent où il est, seul le dernier compte.
  node_moved: placed,
  node_left: placed,
  open_entry_reduced: {
    fields: { id: uuid },
    topic: (s) => `entry:${s.id}`,
    review: async (tx, s) => {
      const [org] = await tx`select slug, settings #> '{open_entry,email_domains}' as domains from platform.orgs where id = ${s.id} and settings #>> '{open_entry,enabled}' = 'true'`
      return org ? `${org.slug} : l'entrée sans invitation, refermée ou réduite depuis, est ouverte à ${(org.domains ?? []).join(', ')}` : null
    },
  },
  second_factor_required: secondFactor(true, "exigeait un second facteur, la base restaurée ne l'exige pas"),
  second_factor_lifted: secondFactor(false, "n'exigeait plus de second facteur, la base restaurée l'exige"),
  access_rule: {
    fields: { target_kind: oneOf('node', 'account'), target_id: uuid, subject_kind: oneOf('team', 'user', 'org'), subject_id: uuid, level: oneOf('none', 'read', 'write', 'sensitive', 'manage', 'removed') },
    topic: (s) => `rule:${s.target_id}:${s.subject_kind}:${s.subject_id}`,
    review: async (tx, s) => {
      const target = s.target_kind === 'node' ? (await nodeName(tx, s.target_id))?.name : await accountName(tx, s.target_id)
      if (!target) return null
      const [rule] = await tx`
        select level from platform.access_rules
         where coalesce(node_id, account_id) = ${s.target_id} and case ${s.subject_kind}::text when 'org' then subject_org when 'team' then subject_team_id = ${s.subject_id} else subject_user_id = ${s.subject_id} end`
      const level = rule?.level ?? 'removed'
      const said = (one) => (one === 'removed' ? 'aucune règle' : one)
      return level === s.level ? null : `${target}, pour ${await subjectName(tx, s.subject_kind, s.subject_id)} : ${said(level)} dans la base restaurée, ${said(s.level)} avant la perte`
    },
  },
  team: {
    fields: { id: uuid, org_id: uuid },
    review: async (tx, s) => {
      const [team] = await tx`select o.slug || ', équipe ' || t.slug as name from platform.teams t join platform.orgs o on o.id = t.org_id where t.id = ${s.id}`
      return team ? `${team.name} avait été supprimée` : null
    },
  },
  account_secret: {
    fields: { id: uuid },
    topic: (s) => `secret:${s.id}`,
    review: async (tx, s) => {
      const [kept] = await tx`select 1 from platform.accounts where id = ${s.id} and num_nonnulls(secret_ciphertext, token_ciphertext) > 0`
      return kept ? `${await accountName(tx, s.id)} : son secret avait été changé ou effacé, l'ancien est revenu` : null
    },
  },
  account: {
    fields: { id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.accounts where id = ${s.id} for update`,
      (tx, s) => tx`delete from platform.accounts where id = ${s.id}`,
    ),
  },
  // L'état seul : le secret reste, comme à l'écran.
  account_disabled: {
    fields: { id: uuid },
    topic: (s) => `state:${s.id}`,
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.accounts where id = ${s.id} and status <> 'disabled' for update`,
      (tx, s) => tx`update platform.accounts set status = 'disabled' where id = ${s.id}`,
    ),
  },
  account_enabled: {
    fields: { id: uuid },
    topic: (s) => `state:${s.id}`,
    review: async (tx, s) => {
      const [off] = await tx`select 1 from platform.accounts where id = ${s.id} and status = 'disabled'`
      return off ? `${await accountName(tx, s.id)}, réactivé depuis, est encore désactivé` : null
    },
  },
  // Sans ligne, un connecteur est ouvert : la fermeture s'ajoute, comme à l'écran.
  connector_closed: {
    fields: { org_id: uuid, connector },
    redo: async (tx, s, at) => {
      const [now] = await tx`
        select a.state, a.updated_at > ${instant(tx, at)} as newer
          from platform.orgs o
          left join platform.connector_activations a on a.org_id = o.id and a.connector = ${s.connector}
         where o.id = ${s.org_id}`
      if (!now || now.state === 'inactive') return { state: 'absent' }
      if (now.newer) return { state: 'newer' }
      // Déclaré depuis la sauvegarde, il n'est pas dans la liste de l'hôte ; son libellé s'y pose à sa déclaration.
      await tx`insert into platform.connectors (name) values (${s.connector}) on conflict (name) do nothing`
      await tx`
        insert into platform.connector_activations (org_id, connector, state) values (${s.org_id}, ${s.connector}, 'inactive')
        on conflict (org_id, connector) do update set state = 'inactive'`
      return { state: 'done' }
    },
  },
  private_connector: {
    fields: { id: uuid },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.private_connectors where id = ${s.id} and removed_at is null for update`,
      async (tx, s) => {
        await tx`update platform.private_connectors set removed_at = now() where id = ${s.id}`
        await tx`delete from platform.private_connector_applications where private_connector_id = ${s.id}`
      },
    ),
  },
  private_connector_version: {
    fields: { private_connector_id: uuid, version },
    redo: onRow(
      (tx, s) => tx`select created_at as born from platform.private_connector_versions where private_connector_id = ${s.private_connector_id} and version = ${s.version} and purged_at is null for update`,
      async (tx, s) => {
        // Vide, la version servie casserait le connecteur : même refus que `private-connector purge-version`.
        const [served] = await tx`select 1 from platform.private_connectors where id = ${s.private_connector_id} and version = ${s.version} and removed_at is null`
        if (served) throw new ReplayRefusal('cette version est servie dans la base restaurée : servir une version corrigée ou retirer le connecteur, puis relancer')
        await tx`update platform.private_connector_versions set document = '{}'::jsonb, purged_at = now() where private_connector_id = ${s.private_connector_id} and version = ${s.version}`
      },
    ),
  },
  journal: {
    fields: { org_id: uuid, before: date },
    redo: async (tx, s) => {
      const [{ count }] = await tx`select count(*)::int as count from platform.journal where org_id = ${s.org_id} and ts < ${instant(tx, s.before)}`
      if (count === 0) return { state: 'absent' }
      await tx`select platform.empty_journal(${s.org_id}, ${instant(tx, s.before)})`
      return { state: 'done', note: `${count} ligne(s) du journal` }
    },
  },
  person: {
    fields: { user_id: uuid },
    redo: async (tx, s, at) => {
      const own = await belongings(tx, s.user_id)
      const [{ newer }] = await tx`select coalesce(max(b.born) > ${instant(tx, at)}, false) as newer from (${belongings(tx, s.user_id)}) b`
      if (newer) return { state: 'newer' }
      const confirm = (await emailOf(tx, s.user_id)) ?? s.user_id
      await tx`select platform.forget_user(${s.user_id})`
      const said = own.map(({ said: what, count }) => `${count} ${what}`).join(', ')
      return { state: 'done', note: said || "plus rien à elle ; ce qui la nomme encore s'efface", confirm }
    },
  },
}
