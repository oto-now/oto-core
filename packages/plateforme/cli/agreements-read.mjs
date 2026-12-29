/**
 * agreements read — lit le journal des accords donnés avant un branchement hébergé (`connecteurs-et-comptes.md` § Journal
 * des accords), par l'outillage de l'hôte, sur une connexion d'administration : ni la personne, ni l'administrateur de
 * son organisation, ni aucune porte de l'application ne le lit. Au nom d'un membre de l'équipe plateforme (`--by`), pour
 * une personne ou une organisation nommée, supprimées comprises. La lecture s'écrit au journal de l'équipe plateforme
 * dans la même transaction, avant toute sortie : les identifiants des lignes lues, jamais l'adresse cherchée. Rien du mot
 * de passe de l'URL n'est jamais écrit. TLS sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { findTarget, OrgDeleteRefusal, SLUG, staffOf } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * La ligne d'une lecture au journal de l'équipe plateforme (`agreements read`, `agreements count`), dans sa transaction.
 * @param {import('postgres').TransactionSql} sql
 * @param {{ staff: string, op: 'read' | 'count', args: import('postgres').JSONValue, started: number }} reading
 */
export async function traceReading(sql, { staff, op, args, started }) {
  const line = { user_id: staff, method: 'cli', tool: 'agreements', op, target: 'terms_agreements', args: sql.json(args), duration_ms: Date.now() - started }
  await sql`insert into platform.admin_journal ${sql(line)}`
}

/**
 * L'identifiant de l'organisation cherchée, par son slug, supprimée comprise (`findTarget`), ou donné tel quel.
 * @param {import('postgres').Sql} sql
 * @param {string} org
 */
async function orgIdOf(sql, org) {
  if (UUID.test(org)) return org
  if (!SLUG.test(org)) throw new OrgDeleteRefusal(`--org attend le slug ou l'identifiant d'une organisation (« ${org.slice(0, 40)} »)`)
  const target = await findTarget(sql, org)
  return target.state === 'present' ? target.org.id : target.orgId
}

/**
 * Le service : les accords d'une personne, d'une organisation ou des deux, du plus ancien au plus récent, et le texte
 * exact de leurs versions ; la lecture tracée, même vide.
 * @param {import('postgres').Sql} db
 * @param {{ by: string, person?: string, org?: string, connector?: string }} request
 */
export async function readAgreements(db, { by, person, org, connector }) {
  const started = Date.now()
  return db.begin(async (sql) => {
    const staff = await staffOf(sql, by)
    const orgId = org === undefined ? null : await orgIdOf(sql, org)
    const userId = person !== undefined && UUID.test(person) ? person : null
    const email = person !== undefined && userId === null ? person.trim().toLowerCase() : null
    const agreements = await sql`
      select id, user_id, user_email, org_id, connector, version, checks, locale, accepted_at, disconnected_at from platform.terms_agreements
       where (${orgId}::uuid is null or org_id = ${orgId}::uuid) and (${userId}::uuid is null or user_id = ${userId}::uuid)
         and (${email}::text is null or lower(user_email) = ${email}::text) and (${connector ?? null}::text is null or connector = ${connector ?? null}::text)
       order by accepted_at, id`
    const texts = await sql`
      select t.connector, t.version, t.content, t.archived_at from platform.terms_texts t
       where exists (select 1 from platform.terms_agreements g where g.id = any (${agreements.map((row) => row.id)}::uuid[]) and g.connector = t.connector and g.version = t.version)
       order by t.connector, t.archived_at`
    const args = { by: [...(person === undefined ? [] : ['person']), ...(org === undefined ? [] : ['org'])], agreements: agreements.map((row) => row.id) }
    await traceReading(sql, { staff, op: 'read', args, started })
    return { agreements: [...agreements], texts: [...texts] }
  })
}

/**
 * La commande. `connect` : le client postgres.js (remplacé par les tests). Rend le code de sortie : 0 lu (même vide) ;
 * 1 refusé ou en échec (message sur `printError`).
 * @param {{ dbUrl: string, by: string, person?: string, org?: string, connector?: string, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: typeof postgres }} options
 */
export async function agreementsReadCommand({ dbUrl, by, person, org, connector, print, printError, connect = postgres }) {
  const secrets = [urlPassword(dbUrl)]
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform agreements read' } })
  try {
    print(JSON.stringify(await readAgreements(sql, { by, person, org, connector }), null, 2))
    return 0
  } catch (error) {
    printError(mask(`agreements read : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`agreements read : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
