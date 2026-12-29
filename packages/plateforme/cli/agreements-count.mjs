/**
 * agreements count — le nombre de comptes branchés sans accord à la version courante du texte d'un connecteur
 * (`connecteurs-et-comptes.md` § Journal des accords), toutes organisations réunies, au nom d'un membre de l'équipe
 * plateforme (`--by`) : des nombres seuls, sans nom, adresse ni identifiant. La version courante se donne (`--version`) :
 * l'application la déclare dans son code, la base ne la connaît qu'au premier accord. Même règle que le rappel de l'écran
 * (`server/connectors/hosted-terms-pending.ts`). Tracée au journal de l'équipe plateforme, comme la lecture.
 */
import postgres from 'postgres'
import { traceReading } from './agreements-read.mjs'
import { mask, urlPassword } from './masking.mjs'
import { staffOf } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

/**
 * Le service. `version_known` : quelqu'un a déjà accepté cette version ; faux, elle est neuve, ou mal saisie.
 * @param {import('postgres').Sql} db
 * @param {{ by: string, connector: string, version: string }} request
 */
export async function countAgreements(db, { by, connector, version }) {
  const started = Date.now()
  return db.begin(async (sql) => {
    const staff = await staffOf(sql, by)
    const [counted] = await sql`
      select count(*)::integer as connected,
             (count(*) filter (where terms_version is distinct from ${version} or cardinality(terms_agreements) = 0))::integer as without_agreement,
             exists (select 1 from platform.terms_texts t where t.connector = ${connector} and t.version = ${version}) as version_known
        from platform.accounts
       where connector = ${connector} and owner_kind = 'user' and status <> 'disabled' and linked_id is not null`
    await traceReading(sql, { staff, op: 'count', args: { connector, version }, started })
    return { connector, version, connected: counted.connected, without_agreement: counted.without_agreement, version_known: counted.version_known }
  })
}

/**
 * La commande. Rend le code de sortie : 0 compté ; 1 refusé ou en échec (message sur `printError`).
 * @param {{ dbUrl: string, by: string, connector: string, version: string, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: typeof postgres }} options
 */
export async function agreementsCountCommand({ dbUrl, by, connector, version, print, printError, connect = postgres }) {
  const secrets = [urlPassword(dbUrl)]
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform agreements count' } })
  try {
    print(JSON.stringify(await countAgreements(sql, { by, connector, version }), null, 2))
    return 0
  } catch (error) {
    printError(mask(`agreements count : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`agreements count : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
