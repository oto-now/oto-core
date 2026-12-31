/**
 * erasures send — dépose hors de la base les effacements que `platform.erasures` tient en attente
 * (`base-et-portabilite.md` § Effacements gardés hors de la base), sur une connexion d'administration ; l'hôte la lance
 * de sa tâche planifiée. L'effacement lui-même n'attend jamais le stockage : il est déjà fait. Une ligne ne se marque
 * déposée qu'une fois son objet écrit ; un stockage qui refuse arrête la passe, code 1, et tout ce qui attend se reprend
 * à la suivante. Un objet écrit deux fois est le même objet. Rien du mot de passe de l'URL ni des clés n'est jamais écrit.
 */
import postgres from 'postgres'
import { seal, SIGNING_VARIABLE, signingKey } from './erasures-seal.mjs'
import { erasuresStore } from './erasures-store.mjs'
import { mask, urlPassword } from './masking.mjs'
import { failureOf } from './not-migrated.mjs'
import { sslOption } from './ssl-option.mjs'

/** Lignes lues, puis déposées ensemble. */
const BATCH = 8
/** Une ligne reste ce temps en base après son effacement, déposée ou non (`platform.purge_erasures`) : plus que la garde du stockage, pour qu'un objet encore là y soit connu. */
export const KEPT_DAYS = 120

/**
 * Retire de la base les lignes de plus de `KEPT_DAYS`, déposées ou non, et rend les deux nombres. `journal purge` le fait
 * aussi : la durée tient même si le dépôt ne tourne pas. La base fixe la durée (`purge_erasures`) : la tâche du serveur n'a
 * aucun droit sur la table. @param {import('postgres').Sql | import('postgres').TransactionSql} sql
 * @returns {Promise<{ sent: number, neverSent: number }>}
 */
export async function dropOldErasures(sql) {
  const [{ sent, never_sent: neverSent }] = await sql`select sent::int, never_sent::int from platform.purge_erasures()`
  return { sent, neverSent }
}

/** Ce qui est retiré, en nombres. @param {{ sent: number, neverSent: number }} dropped */
export const droppedLine = ({ sent, neverSent }) =>
  `effacements de plus de ${KEPT_DAYS} jours retirés de la base : ${sent} déposé(s) hors d'elle, ${neverSent} jamais déposé(s)`

/**
 * L'identifiant de la liste de cette base ; une erreur si la base n'est plus là où sa liste a été créée : une copie, ou une
 * sauvegarde restaurée, qui mêlerait ses propres gestes à la vraie liste. @param {import('postgres').Sql} sql
 */
async function originHere(sql) {
  const [origin] = await sql`select id, place = platform.erasures_place() as here from platform.erasures_origin`
  if (!origin?.here) throw new Error("cette base est une copie ou une sauvegarde restaurée : rien n'est déposé. Remise en service, elle passe d'abord par « erasures replay --yes » ; pour un essai, il n'y a rien à faire")
  return origin.id
}

/**
 * Dépose ce qui attend, le plus ancien d'abord, puis retire les lignes trop vieilles.
 * @param {{ sql: import('postgres').Sql, store: Pick<import('./erasures-store.mjs').ErasuresStore, 'put'>, key: string }} deps
 * @returns {Promise<{ sent: number, dropped: { sent: number, neverSent: number } }>}
 */
export async function sendErasures({ sql, store, key }) {
  const origin = await originHere(sql)
  let sent = 0
  for (;;) {
    /** @type {import('./erasures-seal.mjs').Erasure[]} */
    const batch = await sql`
      select id, kind, subject, to_json(at) #>> '{}' as at from platform.erasures
       where sent_at is null order by at, id limit ${BATCH}`
    if (batch.length === 0) break
    const answers = await Promise.allSettled(batch.map((erasure) => store.put(seal(erasure, origin, key))))
    const stored = batch.filter((_, index) => answers[index].status === 'fulfilled').map(({ id }) => id)
    if (stored.length > 0) await sql`update platform.erasures set sent_at = now() where id in ${sql(stored)}`
    sent += stored.length
    const refused = answers.find((answer) => answer.status === 'rejected')
    if (refused) throw refused.reason
  }
  return { sent, dropped: await dropOldErasures(sql) }
}

/**
 * La commande. `connect` : le client postgres.js ; `store` : le stockage, à la place de celui des variables (tests).
 * Rend le code de sortie : 0 rien n'attend plus ; 1 stockage absent ou en panne, base injoignable.
 * @param {{ dbUrl: string, env: Record<string, string | undefined>, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: typeof postgres, store?: Pick<import('./erasures-store.mjs').ErasuresStore, 'put'> }} options
 */
export async function erasuresSendCommand({ dbUrl, env, print, printError, connect = postgres, store }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_ERASURES_SECRET_ACCESS_KEY, env.PLATFORM_ERASURES_ACCESS_KEY_ID, env[SIGNING_VARIABLE]]
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform erasures send' } })
  try {
    const { sent, dropped } = await sendErasures({ sql, store: store ?? erasuresStore(env), key: signingKey(env) })
    print(`erasures send : ${sent} effacement(s) déposé(s) ; ${droppedLine(dropped)}.`)
    return 0
  } catch (error) {
    printError(mask(`erasures send : ${failureOf(error)}`, secrets))
    // Ce qui attend, pour l'alerte de l'hôte ; une base injoignable a déjà été dite.
    const [waiting] = await sql`select count(*)::int as count, to_json(min(at)) #>> '{}' as oldest from platform.erasures where sent_at is null`.catch(() => [])
    if (waiting?.count > 0) printError(`erasures send : ${waiting.count} effacement(s) en attente, le plus ancien du ${waiting.oldest}, repris à la passe suivante.`)
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`erasures send : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
