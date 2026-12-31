/**
 * journal purge — retire du journal des appels, du journal de l'équipe plateforme et des tickets `feedback` ce qui
 * dépasse la durée de rétention de l'hôte (`pseudonymisation.md` § Les quatre primitives), et du grand livre de la clé de
 * l'hôte le détail réglé au-delà de sa durée de conservation, en mois après le mois facturé (`connecteurs-et-comptes.md`
 * § Grand livre de la clé de l'hôte, Conservation). Chaque passage efface aussi, sans option, les accords donnés avant un
 * branchement arrivés à leur terme (§ Journal des accords), les envois depuis un compte hébergé (§ Plafonds d'envoi) et les
 * lignes de la liste des effacements de plus de 120 jours, déposées ou non (`base-et-portabilite.md` § Effacements gardés hors de la base).
 * Tout passe par `platform.purge_retention` (12 mois au moins), pour le journal et les retours puis pour le grand
 * livre, par `platform.purge_at_term` et par `platform.purge_erasures`, chaque appel dans sa transaction (un échec n'annule pas les précédents),
 * sous le rôle du serveur sans personne (`server-task.mjs`) ; sur la connexion du propriétaire, par les fonctions qu'elle appelle (`purge_expired`,
 * `purge_usage`, `purge_terms_agreements`, `purge_connector_sends`), sans plancher. L'hôte la lance de sa tâche
 * planifiée ; les durées sont les
 * siennes, pour toutes ses organisations. Sans durée pour une table, elle reste telle quelle. Rien du mot de passe de
 * l'URL n'est jamais écrit. TLS hors de la machine locale (`server-task.mjs`).
 */
import postgres from 'postgres'
import { droppedLine, dropOldErasures } from './erasures-send.mjs'
import { mask, urlPassword } from './masking.mjs'
import { connectTask, taskSession } from './server-task.mjs'

/** Une durée en jours : un entier de 1 à 36 500, comme la fonction SQL l'exige. */
const MAX_DAYS = 36500
/** Une durée en mois : un entier de 1 à 1 200, comme la fonction SQL l'exige. */
const MAX_MONTHS = 1200

/**
 * La durée lue d'une option, `null` absente, ou le problème.
 * @param {string | undefined} text
 * @param {string} option
 * @returns {number | null | string}
 */
function daysOf(text, option) {
  if (text === undefined) return null
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > MAX_DAYS) return `${option} attend un nombre de jours, de 1 à ${MAX_DAYS}`
  return Number(text)
}

/**
 * La durée de conservation du grand livre, en mois après le mois facturé, `null` absente, ou le problème.
 * @param {string | undefined} text
 * @returns {number | null | string}
 */
function monthsOf(text) {
  if (text === undefined) return null
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > MAX_MONTHS) return `--usage-months attend un nombre de mois, de 1 à ${MAX_MONTHS}`
  return Number(text)
}

/**
 * Les durées de l'hôte, sous le rôle du serveur : `purge_retention`, qui refuse une durée sous son plancher de 12 mois (22023).
 * @param {import('postgres').TransactionSql} tx
 * @param {number | null} journal @param {number | null} feedback @param {number | null} usage
 */
const retention = (tx, journal, feedback, usage) =>
  tx`select journal, admin_journal, feedback, usage from platform.purge_retention(${journal}::integer, ${feedback}::integer, ${usage}::integer)`

/**
 * Les mêmes, sur la connexion du propriétaire : `purge_expired` et `purge_usage`, sans plancher, pour l'hôte qui garde
 * moins de 12 mois ; une durée nulle laisse sa table telle quelle, comme
 * `purge_retention`.
 * @param {import('postgres').TransactionSql} tx
 * @param {number | null} journal @param {number | null} feedback @param {number | null} usage
 */
const ownerRetention = (tx, journal, feedback, usage) =>
  journal === null && feedback === null
    ? tx`select 0::bigint as journal, 0::bigint as admin_journal, 0::bigint as feedback, platform.purge_usage(${usage}::integer) as usage`
    : tx`select e.journal, e.admin_journal, e.feedback, platform.purge_usage(${usage}::integer) as usage
           from platform.purge_expired(${journal}::integer, ${feedback}::integer) e`

/**
 * Les accords et les envois arrivés à leur terme, que la base fixe : `purge_at_term` sous le rôle du serveur, les deux
 * fonctions qu'elle appelle sur la connexion du propriétaire.
 * @param {import('postgres').TransactionSql} tx
 * @param {'server' | 'admin'} role
 */
const atTerm = (tx, role) =>
  role === 'server'
    ? tx`select disconnected, never_connected, sends from platform.purge_at_term()`
    : tx`select t.disconnected, t.never_connected, platform.purge_connector_sends() as sends from platform.purge_terms_agreements() t`

/** `undefined_function` et `invalid_schema_name` : la base n'a pas les migrations de ce paquet. */
const NOT_MIGRATED = new Set(['42883', '3F000'])

/** L'échec, tel que l'hôte le lit : une base en retard sur le paquet dit quoi faire, pas l'erreur SQL. @param {any} error */
const failure = (error) =>
  NOT_MIGRATED.has(error?.code)
    ? "la base n'a pas toutes les migrations de ce paquet : appliquez-les (« oto-platform migrations apply » ou « supabase db push »), puis relancez. Ce qui est dit purgé plus haut l'est"
    : (error?.message ?? error)

/**
 * Purge. `role` : le rôle de la connexion (`taskDbUrl`) ; `connect` : le client postgres.js (remplacé par les tests).
 * Rend le code de sortie : 0 purgé ; 1 durée mal écrite, aucune durée, base injoignable ou fonction refusée (message
 * sur `printError`).
 * @param {{ dbUrl: string, role?: 'server' | 'admin', journalDays?: string, feedbackDays?: string, usageMonths?: string,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres }} options
 */
export async function purgeCommand({ dbUrl, role = 'server', journalDays, feedbackDays, usageMonths, print, printError, connect = postgres }) {
  const journal = daysOf(journalDays, '--journal-days')
  const feedback = daysOf(feedbackDays, '--feedback-days')
  const usage = monthsOf(usageMonths)
  const problem = [journal, feedback, usage].find((value) => typeof value === 'string')
  if (problem) {
    printError(`journal purge : ${problem}`)
    return 1
  }
  if (journal === null && feedback === null && usage === null) {
    printError('journal purge : rien à purger : --journal-days <jours>, --feedback-days <jours>, --usage-months <mois>, une au moins')
    return 1
  }
  const secrets = [urlPassword(dbUrl)]
  const sql = connectTask(connect, { url: dbUrl, role, name: 'oto-platform journal purge' })
  try {
    const session = taskSession(sql, role)
    const purge = role === 'server' ? retention : ownerRetention
    if (journal !== null || feedback !== null) {
      const [row] = await session((tx) => purge(tx, journal, feedback, null))
      print(`journal purge : ${row.journal} ligne(s) du journal, ${row.admin_journal} du journal de l'équipe plateforme, ${row.feedback} retour(s) retirés.`)
    }
    // Le grand livre seulement sur sa durée : un hôte qui ne la pose pas garde tout.
    if (usage !== null) {
      const [ledger] = await session((tx) => purge(tx, null, null, usage))
      print(`journal purge : ${ledger.usage} ligne(s) réglée(s) du grand livre retirée(s), au-delà de ${usage} mois après le mois facturé.`)
    }
    const [term] = await session((tx) => atTerm(tx, role))
    print(`journal purge : ${term.disconnected} accord(s) effacé(s), cinq ans après le débranchement ; ${term.never_connected} sans branchement, après 30 jours.`)
    print(`journal purge : ${term.sends} envoi(s) depuis un compte hébergé retiré(s), à leur terme.`)
    print(`journal purge : ${droppedLine(await session(dropOldErasures))}.`)
    return 0
  } catch (error) {
    printError(mask(`journal purge : ${failure(error)}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`journal purge : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
