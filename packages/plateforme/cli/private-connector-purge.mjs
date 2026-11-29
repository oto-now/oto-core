/**
 * private-connector purge-version — efface le document d'une version d'un connecteur privé (`connecteurs-prives.md` §
 * Purge), par l'outillage de l'hôte, sur une connexion d'administration : un secret écrit par erreur dans une
 * définition, que tous les membres de l'organisation lisent, sort ainsi de son historique. Le document devient un
 * tombeau vide, daté (`purged_at`) ; la version garde son numéro, sa date et sa place dans l'historique, et ne peut plus
 * être servie à nouveau. La version servie est refusée : en servir une autre d'abord (un retour, un enregistrement
 * corrigé) ou retirer le connecteur. Sans `--yes`, la commande dit ce qu'elle ferait et n'écrit rien ; avec `--yes`, au
 * nom d'un membre de l'équipe plateforme (`--by`), elle purge et l'écrit au journal de l'équipe plateforme, en une
 * transaction. Relancée sur une version déjà purgée, elle le dit et ne change rien. Le journal ne garde jamais la
 * définition elle-même (son empreinte seulement) : il n'y a rien à y effacer. Rien du mot de passe de l'URL n'est
 * jamais écrit. TLS sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { SLUG, staffOf } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

const NAMESPACE = /^custom_[a-z0-9_]{1,33}$/
const VERSION = /^[1-9]\d{0,8}$/
/** La ligne de la purge au journal de l'équipe plateforme. */
const PURGE = { method: 'cli', tool: 'private_connector', op: 'purge_version' }

/** Un refus dit à l'opérateur : rien n'est écrit. */
export class PurgeRefusal extends Error {}

/**
 * La purge, en une transaction : le connecteur verrouillé, la version contrôlée (connue, pas déjà purgée, pas celle
 * servie), puis, avec `apply`, le tombeau et la ligne du journal.
 * @param {import('postgres').Sql} sql
 * @param {{ slug: string, namespace: string, version: number, by?: string, apply: boolean }} request
 * @returns {Promise<{ state: 'purged' | 'would' | 'already', slug: string, namespace: string, version: number, bytes: number }>}
 */
export async function purgeVersion(sql, { slug, namespace, version, by, apply }) {
  const started = Date.now()
  return sql.begin(async (tx) => {
    const [found] = await tx`
      select o.id as org_id, c.id, c.version as served, c.removed_at is not null as removed,
             v.version is not null as known, v.purged_at is not null as purged, octet_length(v.document::text) as bytes
        from platform.orgs o
        join platform.private_connectors c on c.org_id = o.id and c.namespace = ${namespace}
        left join platform.private_connector_versions v on v.private_connector_id = c.id and v.version = ${version}
       where o.slug = ${slug}
         for update of c`
    if (!found) throw new PurgeRefusal(`aucun connecteur privé ${namespace} dans l'organisation ${slug}`)
    if (!found.known) throw new PurgeRefusal(`${namespace} n'a pas de version ${version}`)
    const report = { slug, namespace, version, bytes: found.bytes }
    if (found.purged) return { state: 'already', ...report }
    if (found.served === version && !found.removed) {
      throw new PurgeRefusal(
        `la version ${version} de ${namespace} est servie : servez-en une autre d'abord (admin_connector restore_private_connector, ou save_private_connector corrigé), ou retirez le connecteur (remove_private_connector), puis relancez`,
      )
    }
    if (!apply) return { state: 'would', ...report }
    const staff = await staffOf(tx, by ?? '')
    await tx`
      update platform.private_connector_versions set document = '{}'::jsonb, purged_at = now()
       where private_connector_id = ${found.id} and version = ${version}`
    const line = { user_id: staff, ...PURGE, org_id: found.org_id, target: `private_connector:${namespace} v${version} purged`, args: tx.json({ namespace, version }), duration_ms: Date.now() - started }
    await tx`insert into platform.admin_journal ${tx(line)}`
    return { state: 'purged', ...report }
  })
}

/** Le compte rendu d'une purge, en une ligne. */
export function purgeLine(report) {
  const what = `version ${report.version} de ${report.namespace} (${report.slug})`
  if (report.state === 'already') return `private-connector purge-version : ${what} déjà purgée, rien n'est changé.`
  if (report.state === 'would') return `private-connector purge-version : ${what}, ${report.bytes} octet(s) de définition : rien n'est purgé sans --yes.`
  return `private-connector purge-version : ${what} purgée (${report.bytes} octet(s) remplacés par un tombeau), au journal de l'équipe plateforme.`
}

/**
 * La commande. `connect` : le client postgres.js (remplacé par les tests). Rend le code de sortie : 0 purgé, à purger
 * ou déjà purgé ; 1 refusé ou en échec (message sur `printError`).
 * @param {{ dbUrl: string, org: string, namespace: string, version: string, by?: string, yes: boolean,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres }} options
 */
export async function privateConnectorPurgeCommand({ dbUrl, org, namespace, version, by, yes, print, printError, connect = postgres }) {
  const secrets = [urlPassword(dbUrl)]
  const problem = !SLUG.test(org)
    ? `--org attend le slug d'une organisation (« ${org.slice(0, 40)} »)`
    : !NAMESPACE.test(namespace)
      ? `--namespace attend l'espace servi d'un connecteur privé, custom_… (« ${namespace.slice(0, 40)} »)`
      : !VERSION.test(version)
        ? `--version attend un numéro de version, un entier à partir de 1 (« ${version.slice(0, 12)} »)`
        : null
  if (problem) {
    printError(`private-connector purge-version : ${problem}`)
    return 1
  }
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform private-connector purge-version' } })
  try {
    print(purgeLine(await purgeVersion(sql, { slug: org, namespace, version: Number(version), by, apply: yes })))
    return 0
  } catch (error) {
    printError(mask(`private-connector purge-version : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`private-connector purge-version : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
