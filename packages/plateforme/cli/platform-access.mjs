/**
 * access — l'accès de l'équipe plateforme aux organisations (`docs/conception/acces-de-l-equipe-plateforme.md`), par
 * l'outillage de l'hôte, sur une connexion d'administration. `open` rouvre un accès échu : personne ne peut le faire de
 * l'application quand plus aucun collègue n'a d'accès en cours, et ce geste-là ne passe donc que par qui tient la base.
 * `date` donne une échéance aux accès ouverts avant elles : un geste à part de la migration, pour que rien ne se ferme
 * sans être décidé. `own-org` marque une organisation de l'équipe elle-même, où ses membres prennent place. `count` :
 * l'inventaire, en nombres et en dates, sans nom ni identifiant, en lecture seule.
 * Sans `--yes`, la commande dit ce qu'elle ferait et n'écrit rien ; avec `--yes`, au nom d'un membre de l'équipe
 * (`--by`), elle écrit, et l'inscrit au journal d'administration dans la même transaction. Rien du mot de passe de l'URL
 * n'est jamais écrit. TLS sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { SLUG, staffOf } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

/** Un refus dit à l'opérateur : rien n'est écrit. */
export class AccessRefusal extends Error {}

const line = (staff, op, rest) => ({ user_id: staff, method: 'cli', tool: 'access', op, ...rest })

async function orgOf(tx, slug) {
  if (!SLUG.test(slug)) throw new AccessRefusal(`slug « ${slug} » invalide`)
  const [org] = await tx`select id, slug from platform.orgs where slug = ${slug}`
  if (!org) throw new AccessRefusal(`aucune organisation ${slug}`)
  return org
}

/** Rouvre ou renouvelle l'accès d'un membre de l'équipe : la ligne d'avant close, une neuve ouverte pour 7 jours. */
export async function openAccess(sql, { org: slug, email, reason, by, apply }) {
  const why = reason.trim()
  if (!why || why.length > 500) throw new AccessRefusal('le motif tient en 1 à 500 caractères')
  return sql.begin(async (tx) => {
    const org = await orgOf(tx, slug)
    const user = await staffOf(tx, email)
    const [current] = await tx`
      select expires_at is null or expires_at > now() as open from platform.platform_grants
       where org_id = ${org.id} and user_id = ${user} and revoked_at is null for update`
    const state = !current ? 'aucun accès en cours' : current.open ? 'accès en cours, remplacé' : 'accès échu, remplacé'
    if (!apply) return `access open : ${slug}, ${state} : rien n'est écrit sans --yes.`
    const staff = await staffOf(tx, by ?? '')
    await tx`update platform.platform_grants set revoked_at = now(), revoked_by = ${staff} where org_id = ${org.id} and user_id = ${user} and revoked_at is null`
    const [opened] = await tx`
      insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${org.id}, ${user}, ${staff}, ${why})
      returning to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as until`
    await tx`insert into platform.admin_journal ${tx(line(staff, 'open', { org_id: org.id, target: `org:${slug}`, args: tx.json({ reason: why }) }))}`
    return `access open : ${slug}, ${state} ; ouvert jusqu'au ${opened.until} UTC.`
  })
}

/** Donne 7 jours, à compter d'aujourd'hui, à chaque accès ouvert sans échéance. */
export async function dateAccesses(sql, { by, apply }) {
  return sql.begin(async (tx) => {
    const [{ n }] = await tx`select count(*)::int as n from platform.platform_grants where revoked_at is null and expires_at is null`
    if (!apply) return `access date : ${n} accès ouvert(s) sans échéance : rien n'est écrit sans --yes.`
    const staff = await staffOf(tx, by ?? '')
    const dated = await tx`update platform.platform_grants set expires_at = now() + interval '7 days' where revoked_at is null and expires_at is null returning id`
    await tx`insert into platform.admin_journal ${tx(line(staff, 'date', { args: tx.json({ dated: dated.length }) }))}`
    return `access date : ${dated.length} accès daté(s), chacun prend fin dans 7 jours.`
  })
}

/**
 * Le départ d'un membre de l'équipe : ses accès en cours clos, sa ligne `platform_staff` retirée, et la liste des places
 * qu'il garde chez des clients et dans les organisations de l'équipe, que cette commande ne retire pas. Les connecteurs fermés le restent pour lui.
 */
export async function leaveStaff(sql, { email, by, apply }) {
  return sql.begin(async (tx) => {
    const user = await staffOf(tx, email)
    const seats = await tx`
      select o.slug, m.role, platform.is_platform_org(o.id) as own from platform.members m join platform.orgs o on o.id = m.org_id
       where m.user_id = ${user} order by o.slug`
    const named = (own) => seats.filter((seat) => seat.own === own).map((seat) => `${seat.slug} (${seat.role})`).join(', ')
    const kept = [
      named(false) ? `places gardées chez des clients, à retirer par leur administrateur : ${named(false)}` : 'aucune place chez un client',
      named(true) ? `places dans les organisations de l'équipe, à retirer aujourd'hui : ${named(true)}` : "aucune place dans une organisation de l'équipe",
    ].join(' ; ')
    const [{ n }] = await tx`select count(*)::int as n from platform.platform_grants where user_id = ${user} and revoked_at is null`
    if (!apply) return `access leave : ${n} accès à clore ; ${kept} : rien n'est écrit sans --yes.`
    const staff = await staffOf(tx, by ?? '')
    if (staff === user) throw new AccessRefusal('--by : un autre membre de l\'équipe que celui qui part')
    await tx`update platform.platform_grants set revoked_at = now(), revoked_by = ${staff} where user_id = ${user} and revoked_at is null`
    await tx`delete from platform.platform_staff where user_id = ${user}`
    await tx`insert into platform.admin_journal ${tx(line(staff, 'leave', { args: tx.json({ closed: n, seats: seats.length }) }))}`
    return `access leave : retiré de l'équipe plateforme, ${n} accès clos ; ${kept}.`
  })
}

/** Marque une organisation comme celle de l'équipe plateforme. */
export async function markOwnOrg(sql, { org: slug, by, apply }) {
  return sql.begin(async (tx) => {
    const org = await orgOf(tx, slug)
    if (!apply) return `access own-org : ${slug} deviendrait une organisation de l'équipe plateforme : rien n'est écrit sans --yes.`
    const staff = await staffOf(tx, by ?? '')
    const added = await tx`insert into platform.platform_orgs (org_id) values (${org.id}) on conflict do nothing returning org_id`
    if (!added.length) return `access own-org : ${slug} l'était déjà, rien n'est changé.`
    await tx`insert into platform.admin_journal ${tx(line(staff, 'own_org', { org_id: org.id, target: `org:${slug}` }))}`
    return `access own-org : ${slug} est une organisation de l'équipe plateforme.`
  })
}

/** L'inventaire, en nombres et en dates : aucun nom, email, slug ni identifiant. */
export const SQL_DE_L_INVENTAIRE = `with staff as (select user_id from platform.platform_staff),
client as (select o.id from platform.orgs o where not platform.is_platform_org(o.id)),
grants as (select g.* from platform.platform_grants g join client c on c.id = g.org_id),
seats as (select m.* from platform.members m join client c on c.id = m.org_id join staff s on s.user_id = m.user_id)
select (select count(*)::int from staff) as membres_de_l_equipe,
  (select count(*)::int from platform.platform_orgs) as organisations_de_l_equipe,
  (select count(*)::int from client) as autres_organisations,
  (select count(*)::int from grants where revoked_at is null and (expires_at is null or expires_at > now())) as acces_en_cours,
  (select count(distinct org_id)::int from grants where revoked_at is null and (expires_at is null or expires_at > now())) as organisations_avec_un_acces_en_cours,
  (select count(*)::int from grants where revoked_at is null and expires_at is null) as acces_sans_echeance,
  (select count(*)::int from grants where revoked_at is null and expires_at is null and nullif(btrim(reason), '') is null) as dont_sans_motif,
  (select count(*)::int from grants where revoked_at is null and expires_at is null and reason = 'creation') as dont_ouverts_a_la_creation,
  (select to_char(min(granted_at), 'YYYY-MM-DD') from grants where revoked_at is null and expires_at is null) as plus_ancien,
  (select to_char(max(granted_at), 'YYYY-MM-DD') from grants where revoked_at is null and expires_at is null) as plus_recent,
  (select count(*)::int from seats) as membres_de_l_equipe_chez_un_client,
  (select count(*)::int from seats where role = 'admin') as dont_administrateurs,
  (select count(*)::int from client c where not exists (select 1 from platform.members m where m.org_id = c.id and m.role = 'admin' and not platform.was_or_is_staff(m.user_id))) as autres_organisations_sans_administrateur_du_client`

export async function countAccesses(sql) {
  const [row] = await sql.begin('read only', (tx) => tx.unsafe(SQL_DE_L_INVENTAIRE))
  return Object.entries(row).map(([name, value]) => `${name.replaceAll('_', ' ')} : ${value ?? 'aucun'}`).join('\n')
}

const COMMANDS = { open: openAccess, date: dateAccesses, leave: leaveStaff, 'own-org': markOwnOrg, count: countAccesses }

/** La commande. Rend le code de sortie : 0 fait ou à faire, 1 refusé ou en échec (message sur `printError`). */
export async function accessCommand({ dbUrl, subcommand, yes, print, printError, connect = postgres, ...request }) {
  const secrets = [urlPassword(dbUrl)]
  const sql = connect(dbUrl, { max: 1, prepare: false, ...sslOption(dbUrl), onnotice: () => {}, connection: { application_name: `oto-platform access ${subcommand}` } })
  try {
    print(await COMMANDS[subcommand](sql, { ...request, apply: yes }))
    return 0
  } catch (error) {
    printError(mask(`access ${subcommand} : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {})
  }
}
