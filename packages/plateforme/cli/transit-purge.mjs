/**
 * transit purge — retire, pour toutes les organisations de l'hôte, les fichiers en transit échus, les envois de fichier
 * vers une page jamais confirmés au bout de 24 heures et les traces d'effacement passé leurs 30 jours, puis les objets du stockage de tout fichier supprimé, joint ou en transit
 * (`fichiers-et-stockage.md` § Fichier en transit ; § Durée de vie, duplication, purge), et les exports d'arborescence
 * échus (`expired-exports.mjs`). Sans elle, un fichier
 * échu ne part qu'à l'entrée en transit suivante de son organisation (`purge_transit_objects`), et jamais dans une
 * organisation qui ne s'en sert plus. L'hôte la lance de sa tâche planifiée, sur la connexion du serveur : chaque
 * transaction y devient `platform_server` sans personne (`server-task.mjs`) et n'appelle que les fonctions `transit_purge_*`
 * (migration `20270102060700`), qui jugent elles-mêmes chaque condition et chaque délai ; la connexion d'administration,
 * dépréciée, joue les mêmes. L'échéance de 24 h plus la période de la tâche bornent la vie d'un fichier échu dans le
 * stockage. Les lignes partent en une transaction, où un déclencheur met chaque objet en file (`file_removals`), comme pour toute ligne supprimée par une
 * requête, une cascade ou en SQL ; la file se vide après le commit, l'objet puis son entrée : un objet refusé garde la
 * sienne et se reprend à la passe suivante. `files_erased_trace` pose la trace d'un fichier `ready`, une fois. Un fichier
 * gardé sur une page a un nœud : elle ne le voit pas. Rien du mot de passe de l'URL ni des clés du stockage n'est jamais
 * écrit. TLS hors de la machine locale (`server-task.mjs`).
 */
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { exportsPrefix, removeExpiredExports } from './expired-exports.mjs'
import { mask, urlPassword } from './masking.mjs'
import { failureOf } from './not-migrated.mjs'
import { connectTask, taskSession } from './server-task.mjs'
import { bucketObjects, STORAGE_VARIABLES, storageConfig, TRANSIT_PREFIX } from './storage.mjs'

/**
 * Lots de la file entièrement refusés, ou listes d'exports refusées, de suite avant d'arrêter la passe : un stockage muet
 * ne retient pas la tâche lot après lot, ni organisation après organisation.
 */
const REFUSED_IN_A_ROW_MAX = 3

/**
 * Les objets à retirer d'une entrée. Jamais l'adresse que porte une ligne présente : revenue sous le même identifiant (une
 * organisation restaurée en base), ou gardée sur une page, dont seul l'objet d'origine, sous `transit/`, est à retirer.
 * La clé d'un objet est `fileKey` (`server/files/store.ts`) : `<org_id>/<file_id>`, ou `transit/<org_id>/<file_id>`.
 * @param {{ file_id: string, org_id: string, transit_object: boolean, present: boolean, present_apart: boolean }} entry
 * @returns {string[]}
 */
function keysOf(entry) {
  const key = `${entry.org_id}/${entry.file_id}`
  // Une ligne présente encore en transit garde les deux : une garde en cours peut écrire la copie à cet instant.
  if (entry.present && entry.present_apart) return []
  const apart = entry.transit_object ? [`${TRANSIT_PREFIX}${key}`] : []
  return entry.present ? apart : [...apart, key]
}

/**
 * @typedef {ReturnType<typeof taskSession>} Session
 * @typedef {{ list(prefix: string): Promise<string[]>, remove(key: string): Promise<void> }} Bucket
 * @typedef {{ files: number, unconfirmed: number, traces: number, objects: number, exports: number, refused: string[], unlisted: string[], stopped: 'queue' | 'exports' | null }} TransitPurgeReport
 */

/**
 * Un lot de la file, chaque entrée essayée une fois : elle part avec ses objets (`keysOf`) une fois leur adresse
 * d'envoi expirée (`transit_purge_settle`), ou reste dès que l'un est refusé. Aucune transaction n'attend le stockage, et
 * chaque entrée part dans la sienne : deux passes simultanées ne s'attendent jamais l'une l'autre en croix.
 * @param {{ session: Session, store: Bucket }} deps
 * @param {import('postgres').RowList<import('postgres').Row[]>} batch
 * @param {string} started
 * @returns {Promise<{ objects: number, refused: string[] }>}
 */
async function removeBatch({ session, store }, batch, started) {
  const refused = []
  const settled = []
  let objects = 0
  await Promise.all(
    batch.map(async (entry) => {
      for (const key of keysOf(entry)) {
        try {
          await store.remove(key)
        } catch {
          refused.push(key)
          return
        }
        objects += 1
      }
      settled.push(entry)
    }),
  )
  // L'entrée lue, jamais une autre : une ligne supprimée depuis la lecture a remis la sienne en file, avec une autre heure.
  for (const { file_id, queued_at, transit_object, present } of settled)
    await session(
      (tx) => tx`select platform.transit_purge_settle(${file_id}::uuid, ${queued_at}::text::timestamptz, ${transit_object}::boolean, ${present}::boolean, ${started}::text::timestamptz)`,
    )
  return { objects, refused }
}

/**
 * Vide la file de ce qui y était à `started` : les entrées par lots de huit (`transit_purge_queue`), dans l'ordre de leur
 * clé, un objet refusé n'arrêtant
 * pas les suivants. `REFUSED_IN_A_ROW_MAX` lots de suite entièrement refusés arrêtent la passe (`stopped`), les entrées
 * restantes gardées. La passe part de `from` et revient au début : tirée au hasard, cette clé change à chaque passe, et
 * des objets toujours refusés ne cachent pas les autres. Ce qu'une requête supprime pendant la passe attend la suivante :
 * la passe finit. `objects` compte aussi les objets déjà absents, que la requête ou une passe d'avant avait supprimés.
 * @param {{ session: Session, store: Bucket, only?: string[] }} deps
 * @param {string} started
 * @param {string} from
 * @returns {Promise<{ objects: number, refused: string[], stopped: boolean }>}
 */
async function drainRemovals({ session, store, only }, started, from) {
  const refused = []
  let objects = 0
  let inARow = 0
  for (const [low, high] of [[from, null], [null, from]]) {
    let after = low
    for (;;) {
      // `::text::timestamptz` : passé en date, le pilote perdrait les microsecondes, et avec elles les lignes de cette passe.
      const batch = await session(
        (tx) => tx`
          select file_id, org_id, transit_object, queued_at::text as queued_at, present, present_apart
            from platform.transit_purge_queue(${started}::text::timestamptz, ${after}::uuid, ${high}::uuid, ${only ?? null}::uuid[])`,
      )
      if (batch.length === 0) break
      const passed = await removeBatch({ session, store }, batch, started)
      objects += passed.objects
      refused.push(...passed.refused)
      // Un seul objet retiré, même d'une entrée refusée ensuite, et le stockage répond.
      inARow = passed.objects === 0 && passed.refused.length === batch.length ? inARow + 1 : 0
      if (inARow === REFUSED_IN_A_ROW_MAX) return { objects, refused: refused.sort(), stopped: true }
      after = batch[batch.length - 1].file_id
    }
  }
  return { objects, refused: refused.sort(), stopped: false }
}

/**
 * Les exports échus de chaque organisation, l'une après l'autre. Une liste refusée n'arrête pas les suivantes : son
 * préfixe est rendu dans `unlisted`. `REFUSED_IN_A_ROW_MAX` de suite arrêtent la passe (`stopped`) : les organisations
 * restantes se reprennent à la suivante.
 * @param {{ session: Session, store: Bucket, only?: string[] }} deps
 * @returns {Promise<{ exports: number, refused: string[], unlisted: string[], stopped: boolean }>}
 */
async function purgeExports({ session, store, only }) {
  const refused = []
  const unlisted = []
  let exports = 0
  let inARow = 0
  for (const { id } of await session((tx) => tx`select id from platform.transit_purge_orgs(${only ?? null}::uuid[]) as id`)) {
    try {
      const passed = await removeExpiredExports(store, id, Date.now())
      exports += passed.removed
      refused.push(...passed.refused)
      inARow = 0
    } catch {
      unlisted.push(exportsPrefix(id))
      inARow += 1
      if (inARow === REFUSED_IN_A_ROW_MAX) return { exports, refused, unlisted, stopped: true }
    }
  }
  return { exports, refused, unlisted, stopped: false }
}

/**
 * Le service : les lignes échues de toutes les organisations, puis la file des objets à retirer, puis les exports échus. Un objet que le bucket
 * refuse de supprimer est nommé dans `refused` par sa clé (identifiants seuls) et reste en file. La file arrêtée par un
 * stockage muet, les exports attendent aussi la passe suivante. `session` : la transaction de chaque geste (`taskSession`) ;
 * `from` : d'où part la file, fixé par les tests ; `only` borne la passe à des organisations : les tests, sur une base que d'autres suites partagent. La commande ne le pose jamais.
 * @param {{ session: Session, store: Bucket, from?: string, only?: string[] }} deps
 * @returns {Promise<TransitPurgeReport>}
 */
export async function purgeTransit({ session, store, from = randomUUID(), only }) {
  const [{ files, unconfirmed, traces, started }] = await session(
    (tx) => tx`select files::int, unconfirmed::int, traces::int, started::text from platform.transit_purge_rows(${only ?? null}::uuid[])`,
  )
  const drained = await drainRemovals({ session, store, only }, started, from)
  if (drained.stopped) return { files, unconfirmed, traces, objects: drained.objects, exports: 0, refused: drained.refused, unlisted: [], stopped: 'queue' }
  const { exports, refused, unlisted, stopped } = await purgeExports({ session, store, only })
  return { files, unconfirmed, traces, objects: drained.objects, exports, refused: [...drained.refused, ...refused], unlisted, stopped: stopped ? 'exports' : null }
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
 * La commande. `role` : le rôle de la connexion (`taskDbUrl`) ; `connect` : le client postgres.js ; `store` : le bucket, à la place de celui des variables, et `only`,
 * les organisations auxquelles borner la passe (tests).
 * Rend le code de sortie : 0 purgé ; 1 stockage non configuré, base injoignable ou sans les migrations du paquet, ou objet ou liste refusés par le stockage, repris
 * à la passe suivante (message sur `printError`).
 * @param {{ dbUrl: string, role?: 'server' | 'admin', env: Record<string, string | undefined>, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: typeof postgres, store?: Bucket, only?: string[] }} options
 */
export async function transitPurgeCommand({ dbUrl, role = 'server', env, print, printError, connect = postgres, store, only }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_STORAGE_SECRET_ACCESS_KEY, env.PLATFORM_STORAGE_ACCESS_KEY_ID]
  let bucket
  try {
    bucket = store ?? commandStore(env)
  } catch (error) {
    printError(mask(`transit purge : ${error?.message ?? error}`, secrets))
    return 1
  }
  const sql = connectTask(connect, { url: dbUrl, role, name: 'oto-platform transit purge' })
  try {
    const report = await purgeTransit({ session: taskSession(sql, role), store: bucket, only })
    print(`transit purge : ${report.files} fichier(s) en transit échu(s) retiré(s), ${report.unconfirmed} envoi(s) de fichier jamais confirmé(s), ${report.traces} trace(s) d'effacement de plus de 30 jours, ${report.objects} objet(s) de fichiers supprimés partis du stockage, ${report.exports} export(s) échu(s) retiré(s).`)
    if (report.unlisted.length > 0) printError(`transit purge : exports que le stockage a refusé de lister, repris à la passe suivante : ${report.unlisted.join(', ')}${report.stopped === 'exports' ? ` ; purge des exports arrêtée après ${REFUSED_IN_A_ROW_MAX} refus de suite, les autres organisations attendent la passe suivante` : ''}`)
    if (report.refused.length === 0) return report.unlisted.length === 0 ? 0 : 1
    printError(`transit purge : ${report.refused.length} objet(s) que le stockage a refusé de supprimer, repris à la passe suivante : ${report.refused.join(', ')}${report.stopped === 'queue' ? ` ; passe arrêtée après ${REFUSED_IN_A_ROW_MAX} lots de suite entièrement refusés, le reste de la file et les exports attendent la suivante` : ''}`)
    return 1
  } catch (error) {
    printError(mask(`transit purge : ${failureOf(error)}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`transit purge : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
