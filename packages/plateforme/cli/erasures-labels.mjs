/**
 * Ce qu'un effacement désigne, relu dans la base restaurée : l'organisation, l'équipe, l'adresse de la personne. Pour l'écran
 * de qui relit (`erasures-replay.mjs`) seulement : rien d'ici n'entre dans la liste, ni au journal.
 */

/** La table dont une ligne, par son `id`, dit l'organisation d'un effacement qui ne la porte pas. */
const TABLES = {
  platform_grant: 'platform_grants',
  invitation: 'invitations',
  node_share: 'node_shares',
  node_share_reduced: 'node_shares',
  node_trashed: 'nodes',
  node_restored: 'nodes',
  node_moved: 'nodes',
  node_left: 'nodes',
  account: 'accounts',
  account_disabled: 'accounts',
  account_enabled: 'accounts',
  account_secret: 'accounts',
  private_connector: 'private_connectors',
  org_application_removed: 'org_oauth_applications',
  org_application_replaced: 'org_oauth_applications',
  platform_grant_shortened: 'platform_grants',
  revocation_settled: 'pending_revocations',
}

/** L'adresse d'une personne, ou `null` : la base n'en a pas. @param {any} sql @param {string} id @returns {Promise<string | null>} */
export async function emailOf(sql, id) {
  const [row] = await sql`
    select email from (select 1 as rank, email, created_at as born from platform.members where user_id = ${id}
                       union all select 2, email, added_at from platform.platform_staff where user_id = ${id}) e
     where email is not null order by rank, born limit 1`
  return row?.email ?? null
}

/** Un contenu, par son organisation et son chemin ; `null` s'il n'est pas dans la base. */
export async function nodeName(tx, id) {
  const [node] = await tx`select o.slug || ':' || n.path as name, n.deleted_at is not null as trashed from platform.nodes n join platform.orgs o on o.id = n.org_id where n.id = ${id}`
  return node ?? null
}

/** Une personne, une équipe ou une organisation, comme la personne qui relit la reconnaît. */
export async function subjectName(tx, kind, id) {
  const [row] = await (kind === 'team'
    ? tx`select slug as name from platform.teams where id = ${id}`
    : kind === 'org'
      ? tx`select slug as name from platform.orgs where id = ${id}`
      : [{ name: await emailOf(tx, id) }])
  return `${{ team: "l'équipe", org: "l'organisation", user: 'la personne' }[kind]} ${row?.name ?? id}`
}

/** Un compte de connecteur ; `null` s'il n'est pas dans la base. */
export async function accountName(tx, id) {
  const [account] = await tx`select o.slug || ', compte ' || a.connector || ' « ' || a.label || ' »' as name from platform.accounts a join platform.orgs o on o.id = a.org_id where a.id = ${id}`
  return account?.name ?? null
}

/** L'identifiant de l'organisation, ou `null`. */
async function orgIdOf(sql, { kind, subject }) {
  if (kind === 'org' || kind === 'open_entry_reduced') return subject.id
  if (subject.org_id) return subject.org_id
  const [table, id] = subject.team_id
    ? ['teams', subject.team_id]
    : kind === 'access_rule'
      ? [subject.target_kind === 'node' ? 'nodes' : 'accounts', subject.target_id]
      : subject.private_connector_id
        ? ['private_connectors', subject.private_connector_id]
        : [TABLES[kind], subject.id]
  if (!table) return null
  const [row] = await sql`select org_id from ${sql(`platform.${table}`)} where id = ${id}`
  return row?.org_id ?? null
}

/**
 * @param {any} sql
 * @param {{ kind: string, subject: any }} erasure
 * @returns {Promise<{ org: string | null, team: string | null, person: string | null }>}
 */
export async function labelOf(sql, erasure) {
  const { user_id: user, team_id: team } = erasure.subject
  const org = await orgIdOf(sql, erasure)
  const [row] = await sql`select (select slug from platform.orgs where id = ${org}::uuid) as org, (select slug from platform.teams where id = ${team ?? null}::uuid) as team`
  return { ...row, person: user ? await emailOf(sql, user) : null }
}
