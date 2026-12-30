/**
 * transit purge — retire, pour toutes les organisations de l'hôte, les fichiers en transit échus, les envois de fichier
 * vers une page jamais confirmés au bout de 24 heures et les traces d'effacement passé leurs 30 jours, puis les objets du stockage de tout fichier supprimé, joint ou en transit
 * (`fichiers-et-stockage.md` § Fichier en transit ; § Durée de vie, duplication, purge), et les exports d'arborescence
 * échus (`expired-exports.mjs`). Sans elle, un fichier
 * échu ne part qu'à l'entrée en transit suivante de son organisation (`purge_transit_objects`), et jamais dans une
 * organisation qui ne s'en sert plus. L'hôte la lance de sa tâche planifiée, sur une connexion d'administration :
 * l'échéance de 24 h plus la période de la tâche bornent la vie d'un fichier échu dans le stockage. Les lignes partent en
 * une transaction, où un déclencheur met chaque objet en file (`file_removals`), comme pour toute ligne supprimée par une
 * requête, une cascade ou en SQL ; la file se vide après le commit, l'objet puis son entrée : un objet refusé garde la
 * sienne et se reprend à la passe suivante. `files_erased_trace` pose la trace d'un fichier `ready`, une fois. Un fichier
 * gardé sur une page a un nœud : elle ne le voit pas. Rien du mot de passe de l'URL ni des clés du stockage n'est jamais
 * écrit. TLS sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { exportsPrefix, removeExpiredExports } from './expired-exports.mjs'
import { mask, urlPassword } from './masking.mjs'
import { sslOption } from './ssl-option.mjs'
import { bucketObjects, STORAGE_VARIABLES, storageConfig, TRANSIT_PREFIX } from './storage.mjs'

/**
 * Un envoi vers une page jamais confirmé (`pending`) part après ce délai, le même que celui d'un fichier en transit. Une
 * demande d'envoi de l'organisation l'emporte dès une heure (`purge_pending_files`) ; sans elle, il restait. Rien ne le
 * lit, et aucun bloc ne cite un envoi : il ne s'écrit qu'une fois le fichier `ready`. Une exception, la copie d'un fichier
 * d'une page dupliquée : elle naît `pending`, et le bloc de la page copiée la cite déjà. Copie manquée, elle le reste, et
 * part ici elle aussi ; le bloc dit alors le fichier indisponible, et l'original reste.
 */
const UNCONFIRMED = '24 hours'

/** Entrées de la file lues, puis supprimées du stockage ensemble, comme `org delete`. */
const BATCH = 8

/**
 * Lots de la file entièrement refusés, ou listes d'exports refusées, de suite avant d'arrêter la passe : un stockage muet
 * ne retient pas la tâche lot après lot, ni organisation après organisation.
 */
const REFUSED_IN_A_ROW_MAX = 3

/**
 * Un fichier rangé sous `transit/` attend ce délai en file : une garde commencée avant sa suppression a pu copier son
 * objet à l'adresse d'un fichier joint, et une copie arrivée après la passe ne serait plus reprise.
 */
const COPY_SETTLED = '10 minutes'

/**
 * Une entrée reste en file ce délai, son objet pourtant retiré à chaque passe : l'adresse d'envoi (5 minutes,
 * `UPLOAD_URL_SECONDS`) n'accepte qu'un objet tant qu'il existe, et en reprend un une fois qu'il est supprimé. Passé ce
 * délai, elle a expiré : la dernière suppression est définitive. Une ligne présente n'a rien à retirer : son entrée part.
 */
const ADDRESS_EXPIRED = '10 minutes'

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
 * @typedef {{ list(prefix: string): Promise<string[]>, remove(key: string): Promise<void> }} Bucket
 * @typedef {{ files: number, unconfirmed: number, traces: number, objects: number, exports: number, refused: string[], unlisted: string[], stopped: 'queue' | 'exports' | null }} TransitPurgeReport
 */

/**
 * Un lot de la file, chaque entrée essayée une fois : elle part avec ses objets (`keysOf`) une fois leur adresse
 * d'envoi expirée (`ADDRESS_EXPIRED`), ou reste dès que l'un est refusé. Aucune transaction n'attend le stockage.
 * @param {{ sql: import('postgres').Sql, store: Bucket }} deps
 * @param {import('postgres').RowList<import('postgres').Row[]>} batch
 * @param {string} started
 * @returns {Promise<{ objects: number, refused: string[] }>}
 */
async function removeBatch({ sql, store }, batch, started) {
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
    await sql`
      delete from platform.file_removals
       where file_id = ${file_id} and queued_at = ${queued_at}::text::timestamptz and transit_object = ${transit_object}
         and (${present} or queued_at <= ${started}::text::timestamptz - ${ADDRESS_EXPIRED}::interval)`
  return { objects, refused }
}

/**
 * Vide la file de ce qui y était à `started` : les entrées par lots, dans l'ordre de leur clé, un objet refusé n'arrêtant
 * pas les suivants. `REFUSED_IN_A_ROW_MAX` lots de suite entièrement refusés arrêtent la passe (`stopped`), les entrées
 * restantes gardées. La passe part de `from` et revient au début : tirée au hasard, cette clé change à chaque passe, et
 * des objets toujours refusés ne cachent pas les autres. Ce qu'une requête supprime pendant la passe attend la suivante :
 * la passe finit. `objects` compte aussi les objets déjà absents, que la requête ou une passe d'avant avait supprimés.
 * @param {{ sql: import('postgres').Sql, store: Bucket, only?: string[] }} deps
 * @param {string} started
 * @param {string} from
 * @returns {Promise<{ objects: number, refused: string[], stopped: boolean }>}
 */
async function drainRemovals({ sql, store, only }, started, from) {
  const refused = []
  let objects = 0
  let inARow = 0
  for (const [low, high] of [[from, null], [null, from]]) {
    let after = low
    for (;;) {
      // `::text::timestamptz` : passé en date, le pilote perdrait les microsecondes, et avec elles les lignes de cette passe.
      const batch = await sql`
        select r.file_id, r.org_id, r.transit_object, r.queued_at::text as queued_at, f.id is not null as present, coalesce(f.transit_object, false) as present_apart
          from platform.file_removals r
          left join platform.files f on f.org_id = r.org_id and f.id = r.file_id
         where r.queued_at <= ${started}::text::timestamptz - case when r.transit_object then ${COPY_SETTLED}::interval else interval '0' end
           ${only === undefined ? sql`` : sql`and r.org_id in ${sql(only)}`}
           and (${after}::uuid is null or r.file_id > ${after}::uuid)
           and (${high}::uuid is null or r.file_id <= ${high}::uuid)
         order by r.file_id limit ${BATCH}`
      if (batch.length === 0) break
      const passed = await removeBatch({ sql, store }, batch, started)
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
 * @param {{ sql: import('postgres').Sql, store: Bucket, only?: string[] }} deps
 * @returns {Promise<{ exports: number, refused: string[], unlisted: string[], stopped: boolean }>}
 */
async function purgeExports({ sql, store, only }) {
  const refused = []
  const unlisted = []
  let exports = 0
  let inARow = 0
  for (const { id } of await sql`select id from platform.orgs ${only === undefined ? sql`` : sql`where id in ${sql(only)}`} order by id`) {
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
 * stockage muet, les exports attendent aussi la passe suivante. `from` : d'où part la file, fixé par les tests ;
 * `only` borne la passe à des organisations : les tests, sur une base que d'autres suites partagent. La commande ne le pose jamais.
 * @param {{ sql: import('postgres').Sql, store: Bucket, from?: string, only?: string[] }} deps
 * @returns {Promise<TransitPurgeReport>}
 */
export async function purgeTransit({ sql, store, from = randomUUID(), only }) {
  const { files, unconfirmed, traces, started } = await sql.begin(async (tx) => {
    const bound = only === undefined ? tx`` : tx`and org_id in ${tx(only)}`
    // La file lue d'abord : sans sa migration, la transaction échoue ici et ne supprime aucune ligne.
    const [queue] = await tx`select now()::text as started from (select count(*) from platform.file_removals) as waiting`
    const erased = await tx`delete from platform.erased_files where keep_until <= now() ${bound}`
    // Le prédicat de `purge_transit_files`, pour toutes les organisations ; `pending` compris (un envoi jamais confirmé).
    const expired = await tx`delete from platform.files where node_id is null and expires_at <= now() ${bound}`
    const abandoned = await tx`delete from platform.files where node_id is not null and status = 'pending' and created_at <= now() - ${UNCONFIRMED}::interval ${bound}`
    return { files: expired.count, unconfirmed: abandoned.count, traces: erased.count, started: queue.started }
  })
  const drained = await drainRemovals({ sql, store, only }, started, from)
  if (drained.stopped) return { files, unconfirmed, traces, objects: drained.objects, exports: 0, refused: drained.refused, unlisted: [], stopped: 'queue' }
  const { exports, refused, unlisted, stopped } = await purgeExports({ sql, store, only })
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
 * La commande. `connect` : le client postgres.js ; `store` : le bucket, à la place de celui des variables, et `only`,
 * les organisations auxquelles borner la passe (tests).
 * Rend le code de sortie : 0 purgé ; 1 stockage non configuré, base injoignable, ou objet ou liste refusés par le stockage, repris
 * à la passe suivante (message sur `printError`).
 * @param {{ dbUrl: string, env: Record<string, string | undefined>, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: typeof postgres, store?: Bucket, only?: string[] }} options
 */
export async function transitPurgeCommand({ dbUrl, env, print, printError, connect = postgres, store, only }) {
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
    const report = await purgeTransit({ sql, store: bucket, only })
    print(`transit purge : ${report.files} fichier(s) en transit échu(s) retiré(s), ${report.unconfirmed} envoi(s) de fichier jamais confirmé(s), ${report.traces} trace(s) d'effacement de plus de 30 jours, ${report.objects} objet(s) de fichiers supprimés partis du stockage, ${report.exports} export(s) échu(s) retiré(s).`)
    if (report.unlisted.length > 0) printError(`transit purge : exports que le stockage a refusé de lister, repris à la passe suivante : ${report.unlisted.join(', ')}${report.stopped === 'exports' ? ` ; purge des exports arrêtée après ${REFUSED_IN_A_ROW_MAX} refus de suite, les autres organisations attendent la passe suivante` : ''}`)
    if (report.refused.length === 0) return report.unlisted.length === 0 ? 0 : 1
    printError(`transit purge : ${report.refused.length} objet(s) que le stockage a refusé de supprimer, repris à la passe suivante : ${report.refused.join(', ')}${report.stopped === 'queue' ? ` ; passe arrêtée après ${REFUSED_IN_A_ROW_MAX} lots de suite entièrement refusés, le reste de la file et les exports attendent la suivante` : ''}`)
    return 1
  } catch (error) {
    printError(mask(`transit purge : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`transit purge : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
