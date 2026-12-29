/**
 * journal purge — retire du journal des appels, du journal de l'équipe plateforme et des tickets `feedback` ce qui
 * dépasse la durée de rétention de l'hôte (`pseudonymisation.md` § Les quatre primitives), par la fonction
 * `platform.purge_expired`, et du grand livre de la clé de l'hôte le détail réglé au-delà de sa durée de conservation, en
 * mois après le mois facturé (`connecteurs-et-comptes.md` § Grand livre de la clé de l'hôte, Conservation), par
 * `platform.purge_usage`, sur une connexion d'administration. Chaque passage efface aussi, sans option, les accords donnés
 * avant un branchement arrivés à leur terme (`platform.purge_terms_agreements`, § Journal des accords), et les envois
 * depuis un compte hébergé (`platform.purge_connector_sends`, § Plafonds d'envoi). L'hôte la lance de sa tâche planifiée ; les durées sont les
 * siennes, pour toutes ses organisations. Sans durée pour une table, elle reste telle quelle. Rien du mot de passe de
 * l'URL n'est jamais écrit. TLS sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { sslOption } from './ssl-option.mjs'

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
 * Purge. `connect` : le client postgres.js (remplacé par les tests). Rend le code de sortie : 0 purgé ; 1 durée mal
 * écrite, aucune durée, base injoignable ou fonction refusée (message sur `printError`).
 * @param {{ dbUrl: string, journalDays?: string, feedbackDays?: string, usageMonths?: string, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: typeof postgres }} options
 */
export async function purgeCommand({ dbUrl, journalDays, feedbackDays, usageMonths, print, printError, connect = postgres }) {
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
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform journal purge' } })
  try {
    if (journal !== null || feedback !== null) {
      const [row] = await sql`select journal, admin_journal, feedback from platform.purge_expired(${journal}::integer, ${feedback}::integer)`
      print(`journal purge : ${row.journal} ligne(s) du journal, ${row.admin_journal} du journal de l'équipe plateforme, ${row.feedback} retour(s) retirés.`)
    }
    // Le grand livre seulement sur sa durée : un hôte qui ne la pose pas garde tout, et n'a pas besoin de la migration.
    if (usage !== null) {
      const [row] = await sql`select platform.purge_usage(${usage}::integer) as purged`
      print(`journal purge : ${row.purged} ligne(s) réglée(s) du grand livre retirée(s), au-delà de ${usage} mois après le mois facturé.`)
    }
    const [terms] = await sql`select disconnected, never_connected from platform.purge_terms_agreements()`
    print(`journal purge : ${terms.disconnected} accord(s) effacé(s), cinq ans après le débranchement ; ${terms.never_connected} sans branchement, après 30 jours.`)
    const [sends] = await sql`select platform.purge_connector_sends() as purged`
    print(`journal purge : ${sends.purged} envoi(s) depuis un compte hébergé retiré(s), à leur terme.`)
    return 0
  } catch (error) {
    printError(mask(`journal purge : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`journal purge : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
