/**
 * Le stockage de la liste des effacements (`base-et-portabilite.md` § Effacements gardés hors de la base) : un bucket à
 * part de celui des fichiers, un objet par effacement, sous `erasures/<jour UTC de l'effacement>/<id>.json`. Le serveur
 * qui dépose n'a que le droit d'écrire ; relire demande une autre clé, posée le temps d'une restauration. Aucun message
 * ne cite une adresse signée ni une clé d'accès.
 */
import { bucketBase, OPERATION_TIMEOUT_MS, s3Client, STORAGE_VARIABLES, storageConfig, storageFailure, xmlValues } from './storage.mjs'

/** `PLATFORM_STORAGE_BUCKET` → `PLATFORM_ERASURES_BUCKET` : les mêmes cinq réglages, pour un autre bucket. */
const erasuresName = (/** @type {string} */ name) => name.replace('PLATFORM_STORAGE_', 'PLATFORM_ERASURES_')

/** Les cinq variables, toutes exigées. */
export const ERASURES_VARIABLES = STORAGE_VARIABLES.map(erasuresName)

/**
 * @typedef {import('./erasures-seal.mjs').SealedErasure} SealedErasure
 * @typedef {{ key: string, version: string, modified: string, deleted: boolean }} StoredVersion  `deleted` : une marque de suppression
 * @typedef {{ put(erasure: SealedErasure): Promise<void>, versions(day: string): Promise<StoredVersion[]>, read(stored: StoredVersion): Promise<string> }} ErasuresStore
 */

/** Les versions d'une page de `ListObjectVersions`. @param {string} body @returns {StoredVersion[]} */
const versionsOf = (body) =>
  ['Version', 'DeleteMarker'].flatMap((name) =>
    xmlValues(body, name).map((entry) => {
      const [[key], [version], [modified]] = ['Key', 'VersionId', 'LastModified'].map((field) => xmlValues(entry, field))
      return { key, version, modified, deleted: name === 'DeleteMarker' }
    }),
  )

/** La clé d'un effacement, par le jour UTC de sa date. @param {{ id: string, at: string }} erasure */
export const erasureKey = ({ id, at }) => `erasures/${new Date(at).toISOString().slice(0, 10)}/${id}.json`

/**
 * Le stockage des cinq variables ; une erreur dit ce qui manque.
 * @param {Record<string, string | undefined>} env
 * @returns {ErasuresStore}
 */
export function erasuresStore(env) {
  const config = storageConfig(Object.fromEntries(STORAGE_VARIABLES.map((name) => [name, env[erasuresName(name)]])))
  if (!config) throw new Error(`stockage des effacements non configuré : posez ${ERASURES_VARIABLES.join(', ')}`)
  // Dans le bucket des fichiers, la clé du serveur pourrait effacer la liste.
  if (config.bucket === env.PLATFORM_STORAGE_BUCKET?.trim()) throw new Error('PLATFORM_ERASURES_BUCKET désigne le bucket des fichiers : la liste des effacements demande un bucket à part')
  const at = bucketBase(config)
  if ('problem' in at) throw new Error(erasuresName(at.problem))
  const client = s3Client(config)
  /** @param {string} method @param {string} path @param {string} [body] */
  const call = async (method, path, body) => {
    const headers = body === undefined ? undefined : { 'content-type': 'application/json' }
    const answer = await client.fetch(`${at.base}${path}`, { method, headers, body, signal: AbortSignal.timeout(OPERATION_TIMEOUT_MS) })
    const text = await answer.text()
    if (!answer.ok) throw storageFailure(method, answer.status)
    return text
  }
  return {
    put: async (erasure) => void (await call('PUT', `/${erasureKey(erasure)}`, JSON.stringify(erasure))),
    read: ({ key, version }) => call('GET', `/${key}?${new URLSearchParams({ versionId: version })}`),
    // Toutes les pages, sans plafond : une liste coupée tairait des effacements.
    versions: async (day) => {
      const found = []
      for (let marker = {}; ; ) {
        const body = await call('GET', `?versions&${new URLSearchParams({ prefix: `erasures/${day}/`, ...marker })}`)
        found.push(...versionsOf(body))
        const [[key], [version]] = [xmlValues(body, 'NextKeyMarker'), xmlValues(body, 'NextVersionIdMarker')]
        if (!key) return found
        marker = { 'key-marker': key, ...(version ? { 'version-id-marker': version } : {}) }
      }
    },
  }
}
