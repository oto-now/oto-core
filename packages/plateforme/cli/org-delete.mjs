/**
 * org delete — retire une organisation de `platform` et du stockage (`administration-et-cellule.md` § Suppression d'une
 * organisation), par l'outillage de l'hôte, sur une connexion d'administration : aucune porte de l'application ne le
 * fait. Elle affiche d'abord le relevé du mois en cours du grand livre de la clé de l'hôte (`connecteurs-et-comptes.md`
 * § Grand livre de la clé de l'hôte, Conservation), que l'hôte facture avant de supprimer : le grand livre part avec
 * l'organisation, et la commande ne refuse rien pour lui. Sans `--yes`, la commande compte et n'écrit rien ; avec
 * `--yes`, au nom d'un membre de l'équipe plateforme (`--by`), elle supprime les objets sous `<org_id>/` et `transit/<org_id>/`, puis la base
 * en une transaction (journal admin anonymisé, ligne « organisation supprimée »), puis repasse sur le stockage.
 * Relancée, elle reprend où elle s'est arrêtée, et ne change rien à ce qui est déjà supprimé. Rien du mot de passe de
 * l'URL ni des clés du stockage n'est jamais écrit. TLS sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { blockedProblem, deleteAccounts, grantTrace, outcomeLine, startedDeletion, surveyLines, tracedOnFailure, unconfirmedProblem, WITHOUT_CONNECTORS } from './live-grants.mjs'
import { mask, urlPassword } from './masking.mjs'
import { countOrgRows, ORG_TABLES } from './org-tables.mjs'
import { sslOption } from './ssl-option.mjs'
import { bucketObjects, STORAGE_VARIABLES, storageConfig, TRANSIT_PREFIX } from './storage.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Le slug d'une organisation (E08-S02 N18). */
export const SLUG = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/
/** Suppressions d'objets menées ensemble. */
const CONCURRENCY = 8
/** La ligne « organisation supprimée » du journal admin. */
const DELETION = { method: 'cli', tool: 'org', op: 'delete' }

/** Les tables dont les lignes de l'organisation restent après elle, jusqu'à leur terme. */
const KEPT = new Set(ORG_TABLES.filter((table) => table.fate === 'kept').map((table) => table.name))

/** Un refus dit à l'opérateur : rien n'est écrit. */
export class OrgDeleteRefusal extends Error {}

/**
 * @typedef {{ list(prefix: string): Promise<string[]>, remove(key: string): Promise<void> }} Bucket
 * @typedef {{ id: string, slug: string, name: string }} Org
 * @typedef {{ state: 'present', org: Org } | { state: 'deleted', orgId: string, at: string }} Target
 * @typedef {{ connector: string, function: string, unit: string, quantity: string, calls: number }} UsageLine
 * @typedef {{ month: string, settled: UsageLine[], held: UsageLine[] }} Usage
 */

/**
 * L'organisation du slug ; à défaut, celle qu'une ligne « organisation supprimée » nomme, pour une relance. Une ligne
 * qui nommerait une organisation existante est refusée : l'équipe plateforme peut écrire le journal admin, et le
 * stockage d'une autre organisation ne se vide pas sur sa foi.
 * @param {import('postgres').Sql} sql
 * @param {string} slug
 * @returns {Promise<Target>}
 */
export async function findTarget(sql, slug) {
  const [org] = await sql`select id, slug, name from platform.orgs where slug = ${slug}`
  if (org) return { state: 'present', org }
  const [line] = await sql`
    select args ->> 'org_id' as org_id, to_json(ts) #>> '{}' as at from platform.admin_journal
     where method = ${DELETION.method} and tool = ${DELETION.tool} and op = ${DELETION.op} and target = ${`org:${slug}`} and not is_error
     order by ts desc, id desc limit 1`
  if (!line) throw new OrgDeleteRefusal(`organisation inconnue : ${slug}`)
  const [alive] = UUID.test(line.org_id ?? '') ? await sql`select 1 from platform.orgs where id = ${line.org_id}` : [true]
  if (alive) throw new OrgDeleteRefusal(`la ligne « organisation supprimée » de ${slug} ne nomme pas une organisation supprimée`)
  return { state: 'deleted', orgId: line.org_id, at: line.at }
}

/**
 * Le membre de l'équipe plateforme au nom de qui la suppression se fait, par son email.
 * @param {import('postgres').Sql} sql
 * @param {string} email
 * @returns {Promise<string>} son identifiant
 */
export async function staffOf(sql, email) {
  const found = await sql`select user_id from platform.platform_staff where email = ${email.trim().toLowerCase()} limit 2`
  if (found.length !== 1) throw new OrgDeleteRefusal(`--by : ${email} n'est pas un membre de l'équipe plateforme (platform_staff)`)
  return found[0].user_id
}

/**
 * Les membres de l'organisation qui ne le sont d'aucune autre ni de l'équipe plateforme : ils gardent leur ligne
 * `identities`, que seul `forget_user` retire.
 * @param {import('postgres').Sql} sql
 * @param {string} orgId
 */
async function soleMembers(sql, orgId) {
  const [row] = await sql`
    select count(*)::int as people from platform.members m
     where m.org_id = ${orgId}
       and not exists (select 1 from platform.members o where o.user_id = m.user_id and o.org_id <> ${orgId})
       and not exists (select 1 from platform.platform_staff s where s.user_id = m.user_id)`
  return row.people
}

/**
 * Le relevé du mois civil UTC en cours du grand livre de la clé de l'hôte, par `platform.read_usage` (compté à la date
 * de règlement) : les quantités réglées et les réservations en cours, par connecteur, fonction et unité, sans personne
 * ni compte. Une lecture seule : les réservations échues ne sont pas balayées, elles comptent en cours, au pire cas.
 * @param {import('postgres').Sql} sql
 * @param {string} orgId
 * @returns {Promise<Usage>}
 */
export async function monthUsage(sql, orgId) {
  const rows = await sql`
    with m as (select pg_catalog.date_trunc('month', pg_catalog.now() at time zone 'UTC')::date as month)
    select to_char(m.month, 'YYYY-MM') as month, u.state, u.connector, u.function, u.unit,
           trim_scale(sum(u.quantity))::text as quantity, sum(u.calls)::int as calls
      from m left join lateral platform.read_usage(${orgId}::uuid, m.month) u on true
     group by m.month, u.state, u.connector, u.function, u.unit
     order by u.connector, u.function, u.unit`
  /** @param {'settled' | 'held'} state */
  const of = (state) => rows.filter((row) => row.state === state).map(({ connector, function: fn, unit, quantity, calls }) => ({ connector, function: fn, unit, quantity, calls }))
  return { month: rows[0].month, settled: of('settled'), held: of('held') }
}

/**
 * Le relevé dit à l'opérateur, avant toute écriture, et le rappel que l'hôte le facture avant de supprimer.
 * @param {Org} org
 * @param {Usage} usage
 * @returns {string[]}
 */
export function usageLines(org, usage) {
  /** @param {string} label @param {UsageLine} line */
  const line = (label, { connector, function: fn, unit, quantity, calls }) => `  ${label} : ${connector}, ${fn}, ${unit} : ${quantity} (${calls} appel(s))`
  const lines = [...usage.settled.map((row) => line('réglé', row)), ...usage.held.map((row) => line('réservé en cours, au pire cas', row))]
  return [
    `org delete : relevé du grand livre de la clé de l'hôte de ${org.slug}, mois en cours ${usage.month} (UTC), sans personne :`,
    ...(lines.length > 0 ? lines : [`  aucun appel sur la clé de l'hôte ce mois-ci`]),
    `  l'hôte facture ce mois, réservations en cours comprises, avant de supprimer : le grand livre part avec l'organisation.`,
  ]
}

/**
 * Les clés d'une organisation : ses fichiers joints et ses exports, puis ses fichiers en transit rangés à part.
 * @param {Bucket} store
 * @param {string} orgId
 */
export async function orgKeys(store, orgId) {
  return [...(await store.list(`${orgId}/`)), ...(await store.list(`${TRANSIT_PREFIX}${orgId}/`))]
}

/**
 * Supprime les objets d'une organisation (`orgKeys`), page après page, jusqu'à des préfixes vides. Rend le nombre d'objets supprimés.
 * @param {Bucket | null} store
 * @param {string} orgId  un uuid : son préfixe ne couvre jamais celui d'une autre organisation
 */
export async function sweepObjects(store, orgId) {
  if (!store) return 0
  if (!UUID.test(orgId)) throw new Error(`identifiant d'organisation invalide : ${orgId}`)
  const removed = new Set()
  for (;;) {
    const keys = await orgKeys(store, orgId)
    if (keys.length === 0) return removed.size
    const again = keys.find((key) => removed.has(key))
    if (again !== undefined) throw new Error(`le stockage liste encore un objet supprimé (${again})`)
    for (let at = 0; at < keys.length; at += CONCURRENCY) await Promise.all(keys.slice(at, at + CONCURRENCY).map((key) => store.remove(key)))
    for (const key of keys) removed.add(key)
  }
}

/**
 * La base, en une transaction : l'organisation verrouillée, le journal admin anonymisé, les comptes de connecteur puis
 * l'organisation supprimés (les cascades emportent le reste), le contrôle qu'aucune table de la carte ne garde une
 * ligne, la ligne « organisation supprimée ». Les tables rattachées à leur parent suivent sa clé étrangère.
 * @param {import('postgres').Sql} sql
 * @param {{ org: Org, staff: string, started: number, acceptUnrevoked: boolean, trace: ReturnType<typeof grantTrace> & { _started?: string } }} deletion
 */
async function deleteRows(sql, { org, staff, started, acceptUnrevoked, trace }) {
  return sql.begin(async (tx) => {
    const [locked] = await tx`select id from platform.orgs where id = ${org.id} and slug = ${org.slug} for update`
    if (!locked) throw new OrgDeleteRefusal(`l'organisation ${org.slug} a changé pendant la commande : relancez-la`)
    const rows = await countOrgRows(tx, org.id)
    await tx`update platform.admin_journal set args = null, target = null, error = null, ctx = null, org_id = null where org_id = ${org.id}`
    // Les comptes d'abord : leurs règles partent avec eux sans écrire au journal des partages (`account_share_journal`).
    const undone = await deleteAccounts(tx, { orgId: org.id }, acceptUnrevoked)
    if (undone) throw new OrgDeleteRefusal(undone)
    await tx`delete from platform.orgs where id = ${org.id}`
    // La file des objets à retirer n'a pas de clé vers `orgs`, et la cascade vient d'y mettre les fichiers : le stockage de
    // l'organisation se vide par son préfixe, avant et après cette transaction (`sweepObjects`).
    await tx`delete from platform.file_removals where org_id = ${org.id}`
    const left = Object.entries(await countOrgRows(tx, org.id)).filter(([name, count]) => count > 0 && !KEPT.has(name))
    if (left.length > 0) throw new Error(`lignes restantes après la suppression, rien n'est supprimé : ${left.map(([name, count]) => `${name} ${count}`).join(', ')}`)
    const line = { user_id: staff, ...DELETION, target: `org:${org.slug}`, args: tx.json({ org_id: org.id, ...trace }), duration_ms: Date.now() - started }
    await tx`insert into platform.admin_journal ${tx(line)}`
    return rows
  })
}

/**
 * Le service : ce que la suppression ferait (`apply` faux, rien n'est écrit) ou ce qu'elle a fait. `store` : le bucket,
 * `null` pour un hôte sans stockage (refusé si l'organisation porte une ligne `files`, ou un objet encore à retirer). `announce` reçoit le relevé du
 * mois en cours (`usageLines`) avant toute écriture, à blanc comme pour de bon : une panne après la suppression de la
 * base ne le perd pas.
 * `authorizations` : ce qui compte et révoque les autorisations de ses comptes chez un tiers, avant le stockage et la base :
 * un refus laisse l'organisation entière, fichiers compris. Celles qui ne peuvent pas l'être, ou que le tiers ne confirme
 * pas, arrêtent la suppression, sauf `acceptUnrevoked`.
 * @param {{ sql: import('postgres').Sql, store: Bucket | null, announce?: (lines: string[]) => void, authorizations?: import('./live-grants.mjs').Authorizations }} deps
 * @param {{ slug: string, by?: string, apply: boolean, acceptUnrevoked?: boolean }} request
 */
export async function deleteOrg({ sql, store, announce = () => {}, authorizations = WITHOUT_CONNECTORS }, { slug, by, apply, acceptUnrevoked = false }) {
  const started = Date.now()
  const target = await findTarget(sql, slug)
  const staff = apply ? await staffOf(sql, by ?? '') : null
  if (target.state === 'deleted') {
    const objects = apply ? await sweepObjects(store, target.orgId) : store ? (await orgKeys(store, target.orgId)).length : 0
    return { state: 'deleted', slug, orgId: target.orgId, at: target.at, applied: apply, objects }
  }
  const { org } = target
  const usage = await monthUsage(sql, org.id)
  announce(usageLines(org, usage))
  const rows = await countOrgRows(sql, org.id)
  if (!store && rows.files + rows.file_removals > 0) throw new OrgDeleteRefusal(`--without-storage, mais ${org.slug} porte ${rows.files} fichier(s) et ${rows.file_removals} objet(s) à retirer du stockage : posez ${STORAGE_VARIABLES.join(', ')}`)
  const survey = await authorizations.survey(sql, { orgId: org.id })
  announce(surveyLines(survey).map((line) => `org delete : ${line}`))
  const people = await soleMembers(sql, org.id)
  const report = { state: 'present', org, applied: apply, usage, rows, anonymized: rows.admin_journal, people }
  if (!apply) return { ...report, objects: store ? (await orgKeys(store, org.id)).length : 0 }
  const problem = blockedProblem(survey, acceptUnrevoked)
  if (problem) throw new OrgDeleteRefusal(problem)
  // Un stockage qui ne répond pas arrête tout avant la révocation, qui ne se reprend pas.
  if (store) await orgKeys(store, org.id)
  const line = { user_id: staff, ...DELETION, target: `org:${org.slug}` }
  const mark = await startedDeletion(sql, line, survey)
  const outcome = await authorizations.revoke(sql, { orgId: org.id }, acceptUnrevoked)
  announce([`org delete : ${outcomeLine(outcome)}`])
  const trace = { ...grantTrace(outcome, survey), ...mark }
  const { before, deletedRows } = await tracedOnFailure(sql, line, trace, async () => {
    const unconfirmed = unconfirmedProblem(outcome, acceptUnrevoked)
    if (unconfirmed) throw new OrgDeleteRefusal(unconfirmed)
    const before = await sweepObjects(store, org.id)
    return { before, deletedRows: await deleteRows(sql, { org, staff, started, acceptUnrevoked, trace }) }
  })
  let after
  try {
    after = await sweepObjects(store, org.id)
  } catch (error) {
    throw new Error(`base supprimée, stockage en échec (${error?.message ?? error}) : relancez la commande pour retirer les objets restants`)
  }
  return { ...report, rows: deletedRows, anonymized: deletedRows.admin_journal, objects: before + after }
}

/**
 * Le compte rendu, une ligne par table de la carte.
 * @param {Awaited<ReturnType<typeof deleteOrg>>} report
 * @returns {string[]}
 */
export function reportLines(report) {
  if (report.state === 'deleted') {
    const objects = report.applied ? `${report.objects} objet(s) supprimé(s)` : `${report.objects} objet(s) restant(s), rien n'est supprimé sans --yes`
    return [`org delete : organisation ${report.slug} déjà supprimée le ${report.at} (${report.orgId}) ; stockage : ${objects}.`]
  }
  const { org, applied, rows } = report
  const head = applied ? `org delete : organisation ${org.slug} (${org.name}, ${org.id}) supprimée.` : `org delete : organisation ${org.slug} (${org.name}, ${org.id}) : rien n'est supprimé sans --yes. Seraient supprimés :`
  const tables = ORG_TABLES.filter((table) => table.fate === 'deleted').map((table) => `  ${table.name} : ${rows[table.name]} ligne(s)`)
  return [
    head,
    ...tables,
    `  admin_journal : ${report.anonymized} ligne(s) ${applied ? 'anonymisée(s), et la ligne « organisation supprimée »' : 'à anonymiser'}`,
    `  terms_agreements : ${rows.terms_agreements} accord(s) donné(s) avant un branchement ${applied ? 'gardé(s)' : 'à garder'}, avec l'adresse e-mail de leur personne, jusqu'à cinq ans après le débranchement (${applied ? 'écrit à cette date' : 'écrit à la date de la suppression'} pour un compte encore branché)`,
    `  account_share_proofs : les partages des comptes de ces personnes ${applied ? 'gardés' : 'à garder'} aussi longtemps que leur accord (${rows.account_share_proofs} ligne(s) de comptes déjà supprimés)`,
    `  stockage : ${report.objects} objet(s) sous ${org.id}/ et ${TRANSIT_PREFIX}${org.id}/${applied ? ' supprimé(s)' : ''}`,
    `  personnes membres de cette seule organisation : ${report.people} (gardées dans identities ; forgetPerson pour les oublier)`,
  ]
}

/**
 * Le bucket de la commande : celui des cinq variables ; aucun avec `--without-storage`, refusé si elles sont posées.
 * @param {Record<string, string | undefined>} env
 * @param {boolean} withoutStorage
 * @returns {import("./storage.mjs").CommandStore | null}
 */
export function commandStore(env, withoutStorage) {
  const config = storageConfig(env)
  if (withoutStorage) {
    if (config) throw new OrgDeleteRefusal(`--without-storage, mais ${STORAGE_VARIABLES.join(', ')} sont posées`)
    return null
  }
  if (!config) throw new OrgDeleteRefusal(`stockage non configuré : posez ${STORAGE_VARIABLES.join(', ')}, ou --without-storage pour un hôte sans stockage`)
  const bucket = bucketObjects(config)
  if ('problem' in bucket) throw new OrgDeleteRefusal(bucket.problem)
  return bucket.store
}

/**
 * La commande. `connect` : le client postgres.js ; `store` : le bucket, à la place de celui des variables (tests).
 * Rend le code de sortie : 0 compté, supprimé ou déjà supprimé ; 1 refusé ou en échec (message sur `printError`).
 * @param {{ dbUrl: string, org: string, by?: string, yes: boolean, withoutStorage: boolean, acceptUnrevoked?: boolean, authorizations?: import('./live-grants.mjs').Authorizations, env: Record<string, string | undefined>,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres, store?: Bucket | null }} options
 */
export async function orgDeleteCommand({ dbUrl, org, by, yes, withoutStorage, acceptUnrevoked, authorizations, env, print, printError, connect = postgres, store }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_STORAGE_SECRET_ACCESS_KEY, env.PLATFORM_STORAGE_ACCESS_KEY_ID]
  let bucket
  try {
    if (!SLUG.test(org)) throw new OrgDeleteRefusal(`--org attend le slug d'une organisation (« ${org.slice(0, 40)} »)`)
    bucket = store === undefined ? commandStore(env, withoutStorage) : store
  } catch (error) {
    printError(mask(`org delete : ${error?.message ?? error}`, secrets))
    return 1
  }
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform org delete' } })
  try {
    const announce = (/** @type {string[]} */ lines) => lines.forEach((line) => print(line))
    const report = await deleteOrg({ sql, store: bucket, announce, authorizations }, { slug: org, by, apply: yes, acceptUnrevoked })
    for (const line of reportLines(report)) print(line)
    if (yes && bucket) print('org delete : une adresse d\'envoi signée avant la suppression vit encore 5 minutes : relancer la commande après ce délai retire ce qui serait arrivé.')
    return 0
  } catch (error) {
    printError(mask(`org delete : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`org delete : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
