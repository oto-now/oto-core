/**
 * transit purge — retire, pour toutes les organisations de l'hôte, les fichiers en transit échus, ligne et objet, et
 * les traces d'effacement passé leurs 30 jours (`fichiers-et-stockage.md` § Fichier en transit). Sans elle, un fichier
 * échu ne part qu'à l'entrée en transit suivante de son organisation (`purge_transit_files`), et jamais dans une
 * organisation qui ne s'en sert plus. L'hôte la lance de sa tâche planifiée, sur une connexion d'administration :
 * l'échéance de 24 h plus la période de la tâche bornent la vie d'un fichier échu dans le stockage. Les lignes partent en
 * une transaction, les objets après le commit, comme au fil d'une requête (`removeObjects`) : le déclencheur
 * `files_erased_trace` pose la trace d'un fichier `ready` quel que soit le chemin, et une ligne déjà supprimée (fichier
 * consommé, ou purgé au même instant par une requête) n'est rendue qu'une fois. Un fichier gardé sur une page a un nœud :
 * elle ne le voit pas. Rien du mot de passe de l'URL ni des clés du stockage n'est jamais écrit. TLS sauf `sslmode`
 * écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { sslOption } from './ssl-option.mjs'
import { bucketObjects, STORAGE_VARIABLES, storageConfig } from './storage.mjs'

/** Suppressions d'objets menées ensemble, comme `org delete`. */
const CONCURRENCY = 8

/**
 * @typedef {{ remove(key: string): Promise<void> }} Bucket
 * @typedef {{ files: number, traces: number, orphans: string[] }} TransitPurgeReport
 */

/**
 * Le service : les lignes échues de toutes les organisations, puis leurs objets. Un objet que le bucket refuse de
 * supprimer reste orphelin, nommé dans `orphans` par sa clé (identifiants seuls) : la ligne est partie, une relance ne
 * le retrouverait pas.
 * @param {{ sql: import('postgres').Sql, store: Bucket }} deps
 * @returns {Promise<TransitPurgeReport>}
 */
export async function purgeTransit({ sql, store }) {
  const { files, traces } = await sql.begin(async (tx) => {
    const erased = await tx`delete from platform.erased_files where keep_until <= now()`
    // Le prédicat de `purge_transit_files`, pour toutes les organisations ; `pending` compris (un envoi jamais confirmé).
    const rows = await tx`delete from platform.files where node_id is null and expires_at <= now() returning org_id, id`
    return { files: rows.map((row) => `${row.org_id}/${row.id}`), traces: erased.count }
  })
  const orphans = []
  for (let at = 0; at < files.length; at += CONCURRENCY) {
    // La clé d'un objet est `objectKey` (`server/files/store.ts`) : `<org_id>/<file_id>`.
    await Promise.all(files.slice(at, at + CONCURRENCY).map((key) => store.remove(key).catch(() => orphans.push(key))))
  }
  return { files: files.length, traces, orphans: orphans.sort() }
}

/**
 * Le bucket des cinq variables. Pas d'hôte sans stockage ici : sans stockage, aucun fichier en transit n'existe, et la
 * tâche qui lance la commande est mal posée.
 * @param {Record<string, string | undefined>} env
 * @returns {Bucket}
 */
function commandStore(env) {
  const config = storageConfig(env)
  if (!config) throw new Error(`stockage non configuré : posez ${STORAGE_VARIABLES.join(', ')}`)
  const bucket = bucketObjects(config)
  if ('problem' in bucket) throw new Error(bucket.problem)
  return bucket.store
}

/**
 * La commande. `connect` : le client postgres.js ; `store` : le bucket, à la place de celui des variables (tests).
 * Rend le code de sortie : 0 purgé ; 1 stockage non configuré, base injoignable, ou objet resté orphelin (message sur
 * `printError`).
 * @param {{ dbUrl: string, env: Record<string, string | undefined>, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: typeof postgres, store?: Bucket }} options
 */
export async function transitPurgeCommand({ dbUrl, env, print, printError, connect = postgres, store }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_STORAGE_SECRET_ACCESS_KEY, env.PLATFORM_STORAGE_ACCESS_KEY_ID]
  let bucket
  try {
    bucket = store ?? commandStore(env)
  } catch (error) {
    printError(mask(`transit purge : ${error?.message ?? error}`, secrets))
    return 1
  }
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform transit purge' } })
  try {
    const report = await purgeTransit({ sql, store: bucket })
    print(`transit purge : ${report.files} fichier(s) en transit échu(s) retiré(s), ${report.traces} trace(s) d'effacement de plus de 30 jours.`)
    if (report.orphans.length === 0) return 0
    printError(`transit purge : ${report.orphans.length} objet(s) que le stockage n'a pas supprimé(s), restés orphelins : ${report.orphans.join(', ')}`)
    return 1
  } catch (error) {
    printError(mask(`transit purge : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`transit purge : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
