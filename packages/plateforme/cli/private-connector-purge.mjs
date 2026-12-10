/**
 * private-connector purge-version — efface le document de versions d'un connecteur privé (`connecteurs-prives.md` §
 * Purge), par l'outillage de l'hôte, sur une connexion d'administration : un secret écrit par erreur dans une
 * définition, que tous les membres de l'organisation lisent, sort ainsi de son historique. Chaque document devient un
 * tombeau vide, daté (`purged_at`) ; la version garde son numéro, sa date et sa place dans l'historique, et ne peut plus
 * être servie à nouveau. `--version` se répète : un secret repris par plusieurs versions (un libellé changé depuis) se
 * purge en une fois. La version servie est refusée : en servir une autre d'abord (un retour, un enregistrement corrigé)
 * ou retirer le connecteur. La purge couvre les versions au contenu identique (un retour copie le document d'une
 * version, un réenregistrement peut le reprendre) : toutes sont purgées ensemble, et si l'une d'elles est servie, la
 * purge est refusée. `--place` nomme la place du secret (`connector.headers.X-Token`) : le compte rendu dit alors les
 * versions non purgées, servie comprise, qui portent la même valeur à cette place, sans la citer ; elles ne sont pas
 * purgées sans être nommées. Sans `--yes`, la commande dit ce qu'elle ferait et n'écrit rien ; avec `--yes`, au nom d'un
 * membre de l'équipe plateforme (`--by`), elle purge et l'écrit au journal de l'équipe plateforme, en une transaction.
 * Relancée sur des versions déjà purgées, elle le dit et ne change rien. Le journal ne garde jamais la définition
 * elle-même (son empreinte seulement) : il n'y a rien à y effacer. Rien du mot de passe de l'URL n'est jamais écrit. TLS
 * sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { SLUG, staffOf } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

const NAMESPACE = /^custom_[a-z0-9_]{1,33}$/
const VERSION = /^[1-9]\d{0,8}$/
/** Une place de la définition, en notation pointée, un rang de liste en nombre : `functions.0.call.constants.query.apiKey`. */
const PLACE = /^[^.\s]{1,100}(?:\.[^.\s]{1,100}){0,19}$/
/** La ligne de la purge au journal de l'équipe plateforme. */
const PURGE = { method: 'cli', tool: 'private_connector', op: 'purge_version' }

/** Un refus dit à l'opérateur : rien n'est écrit. */
export class PurgeRefusal extends Error {}

/** « la version 2 », « les versions 2, 3 ». */
const named = (versions) => (versions.length > 1 ? `les versions ${versions.join(', ')}` : `la version ${versions[0]}`)

/**
 * La purge, en une transaction : le connecteur verrouillé, les versions demandées contrôlées (connues ; déjà purgées,
 * laissées), leurs copies (les versions non purgées au document identique) relevées, aucune d'elles servie, et, avec
 * `place`, les autres versions non purgées qui portent la même valeur à cette place ; puis, avec `apply`, le tombeau de
 * chacune et la ligne du journal.
 * @param {import('postgres').Sql} sql
 * @param {{ slug: string, namespace: string, versions: number[], place?: string, by?: string, apply: boolean }} request
 * @returns {Promise<{ state: 'purged' | 'would' | 'already', slug: string, namespace: string, requested: number[], versions: number[], bytes: number, place: string | null, sharing: number[], served: number | null }>}
 */
export async function purgeVersion(sql, { slug, namespace, versions: asked, place, by, apply }) {
  const started = Date.now()
  const requested = [...new Set(asked)].sort((a, b) => a - b)
  return sql.begin(async (tx) => {
    const [found] = await tx`
      select o.id as org_id, c.id, c.version as served, c.removed_at is not null as removed
        from platform.orgs o
        join platform.private_connectors c on c.org_id = o.id and c.namespace = ${namespace}
       where o.slug = ${slug}
         for update of c`
    if (!found) throw new PurgeRefusal(`aucun connecteur privé ${namespace} dans l'organisation ${slug}`)
    const rows = await tx`
      select version, purged_at is not null as purged from platform.private_connector_versions
       where private_connector_id = ${found.id} and version in ${tx(requested)}`
    const unknown = requested.filter((version) => !rows.some((row) => row.version === version))
    if (unknown.length > 0) throw new PurgeRefusal(`${namespace} n'a pas de version ${unknown.join(', ')}`)
    const served = found.removed ? null : found.served
    const report = { slug, namespace, requested, place: place ?? null, served }
    const pending = requested.filter((version) => rows.some((row) => row.version === version && !row.purged))
    if (pending.length === 0) return { state: 'already', ...report, versions: requested, bytes: 0, sharing: [] }
    // Les versions demandées et leurs copies : les versions non purgées du connecteur au document identique.
    const copies = await tx`
      select v.version, octet_length(v.document::text) as bytes from platform.private_connector_versions v
       where v.private_connector_id = ${found.id} and v.purged_at is null
         and exists (select 1 from platform.private_connector_versions s
                      where s.private_connector_id = ${found.id} and s.version in ${tx(pending)} and s.document = v.document)
       order by v.version`
    const versions = copies.map((row) => row.version)
    const bytes = copies.reduce((sum, row) => sum + row.bytes, 0)
    if (served !== null && versions.includes(served)) {
      const which = pending.includes(served) ? `la version ${served}` : `la version ${served}, au même contenu que ${named(pending)},`
      throw new PurgeRefusal(
        `${which} de ${namespace} est servie : servez-en une autre d'abord (admin_connector restore_private_connector, ou save_private_connector corrigé), ou retirez le connecteur (remove_private_connector), puis relancez`,
      )
    }
    const sharing = place ? await sharingVersions(tx, found.id, { namespace, place, pending, versions }) : []
    const done = { ...report, versions, bytes, sharing }
    if (!apply) return { state: 'would', ...done }
    const staff = await staffOf(tx, by ?? '')
    const purged = await tx`
      update platform.private_connector_versions set document = '{}'::jsonb, purged_at = now()
       where private_connector_id = ${found.id} and version in ${tx(versions)} and purged_at is null returning version`
    if (purged.length !== versions.length) throw new PurgeRefusal(`${namespace} a changé pendant la purge : relancez`)
    const line = { user_id: staff, ...PURGE, org_id: found.org_id, target: `private_connector:${namespace} v${versions.join(',v')} purged`, args: tx.json({ namespace, requested, versions }), duration_ms: Date.now() - started }
    await tx`insert into platform.admin_journal ${tx(line)}`
    return { state: 'purged', ...done }
  })
}

/**
 * Les versions non purgées, hors de celles à purger, qui portent à `place` une valeur que porte l'une des versions
 * demandées (`#>` : la valeur JSON à ce chemin, comparée entière). Refus : aucune version demandée n'a de valeur à cette
 * place (une place mal écrite ne dit jamais « aucune autre »).
 */
async function sharingVersions(tx, id, { namespace, place, pending, versions }) {
  const path = place.split('.')
  const [{ held }] = await tx`
    select count(*)::int as held from platform.private_connector_versions
     where private_connector_id = ${id} and version in ${tx(pending)} and document #> ${path}::text[] is not null`
  if (held === 0) throw new PurgeRefusal(`${named(pending)} de ${namespace} n'${pending.length > 1 ? 'ont' : 'a'} aucune valeur à ${place}`)
  const rows = await tx`
    select v.version from platform.private_connector_versions v
     where v.private_connector_id = ${id} and v.purged_at is null and v.version not in ${tx(versions)}
       and v.document #> ${path}::text[] in (select s.document #> ${path}::text[] from platform.private_connector_versions s
                                              where s.private_connector_id = ${id} and s.version in ${tx(pending)})
     order by v.version`
  return rows.map((row) => row.version)
}

/** Le compte rendu d'une purge, en une ligne. */
export function purgeLine(report) {
  const many = (list) => (list.length > 1 ? 's' : '')
  const copies = report.versions.filter((version) => !report.requested.includes(version))
  const what = `version${many(report.requested)} ${report.requested.join(', ')} de ${report.namespace} (${report.slug})${copies.length ? `, et leurs copies au même contenu : version${many(copies)} ${copies.join(', ')}` : ''}`
  if (report.state === 'already') return `private-connector purge-version : ${what} déjà purgée${many(report.requested)}, rien n'est changé.`
  const sharing = report.sharing.map((version) => (version === report.served ? `${version} (servie)` : String(version)))
  const shared = !report.place
    ? ''
    : sharing.length
      ? ` ; même valeur à ${report.place}, non purgée${many(sharing)} : version${many(sharing)} ${sharing.join(', ')} (à nommer par --version, la servie remplacée d'abord ; le secret reste à faire tourner chez le fournisseur)`
      : ` ; aucune autre version non purgée ne porte la même valeur à ${report.place}`
  if (report.state === 'would') return `private-connector purge-version : ${what}, ${report.bytes} octet(s) de définition${shared} : rien n'est purgé sans --yes.`
  return `private-connector purge-version : ${what} purgée${many(report.versions)} (${report.bytes} octet(s) remplacés par un tombeau), au journal de l'équipe plateforme${shared}.`
}

/**
 * La commande. `version` : un numéro, ou plusieurs (`--version` répété). `connect` : le client postgres.js (remplacé
 * par les tests). Rend le code de sortie : 0 purgé, à purger ou déjà purgé ; 1 refusé ou en échec (message sur
 * `printError`).
 * @param {{ dbUrl: string, org: string, namespace: string, version: string | string[], place?: string, by?: string, yes: boolean,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres }} options
 */
export async function privateConnectorPurgeCommand({ dbUrl, org, namespace, version, place, by, yes, print, printError, connect = postgres }) {
  const secrets = [urlPassword(dbUrl)]
  const versions = [version].flat()
  const wrong = versions.find((one) => !VERSION.test(one))
  const problem = !SLUG.test(org)
    ? `--org attend le slug d'une organisation (« ${org.slice(0, 40)} »)`
    : !NAMESPACE.test(namespace)
      ? `--namespace attend l'espace servi d'un connecteur privé, custom_… (« ${namespace.slice(0, 40)} »)`
      : wrong !== undefined
        ? `--version attend un numéro de version, un entier à partir de 1 (« ${wrong.slice(0, 12)} »)`
        : place !== undefined && !PLACE.test(place)
          ? `--place attend une place de la définition en notation pointée, connector.headers.X-Token (« ${place.slice(0, 40)} »)`
          : null
  if (problem) {
    printError(`private-connector purge-version : ${problem}`)
    return 1
  }
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform private-connector purge-version' } })
  try {
    print(purgeLine(await purgeVersion(sql, { slug: org, namespace, versions: versions.map(Number), place, by, apply: yes })))
    return 0
  } catch (error) {
    printError(mask(`private-connector purge-version : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`private-connector purge-version : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
