/**
 * storage check — dit si le stockage de l'hôte accepte les envois du navigateur (`fichiers-et-stockage.md` § Envoi en trois
 * temps), avant une mise à jour ou à l'installation. Deux contrôles : la règle CORS, par la demande préalable qu'un
 * navigateur ferait de chaque adresse de l'application (sans clé ni signature), et l'usage unique d'une adresse d'envoi, par
 * un fichier de quelques octets envoyé deux fois puis supprimé. Sans elle, un réglage manquant se découvre au premier
 * fichier joint. Aucun message ne cite une adresse signée ni une clé d'accès.
 */
import { randomUUID } from 'node:crypto'
import { bucketBase, OPERATION_TIMEOUT_MS, removeObject, s3Client, STORAGE_VARIABLES, storageConfig } from './storage.mjs'

/** Les en-têtes qu'un navigateur annonce pour un envoi : ceux de `uploadUrl` (`server/files/s3.ts`). */
const UPLOAD_HEADERS = ['content-type', 'if-none-match']

/** Vie de l'adresse d'essai, en secondes. */
const TRIAL_SECONDS = 60

/** La règle que l'hôte pose sur son bucket, au format de `put-bucket-cors`. */
const ruleFor = (origins) => JSON.stringify({ CORSRules: [{ AllowedOrigins: origins, AllowedMethods: ['PUT', 'GET'], AllowedHeaders: UPLOAD_HEADERS }] })

/** Les valeurs d'un en-tête de réponse à virgules, en minuscules. */
const listed = (answer, name) => (answer.headers.get(name) ?? '').split(',').map((value) => value.trim().toLowerCase())

/**
 * Ce que la règle CORS refuse à une adresse de l'application, comme un navigateur le jugerait ; `null` si l'envoi passe.
 * @param {string} url
 * @param {string} origin
 * @returns {Promise<string | null>}
 */
async function corsRefusal(url, origin) {
  const answer = await fetch(url, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': UPLOAD_HEADERS.join(',') },
    signal: AbortSignal.timeout(OPERATION_TIMEOUT_MS),
  })
  await answer.body?.cancel()
  const admitted = answer.headers.get('access-control-allow-origin')
  if (!answer.ok || (admitted !== '*' && admitted !== origin)) return `adresse, méthode ou en-tête refusé (HTTP ${answer.status})`
  const methods = listed(answer, 'access-control-allow-methods')
  if (!methods.includes('put') && !methods.includes('*')) return 'méthode PUT non admise'
  const headers = listed(answer, 'access-control-allow-headers')
  const missing = UPLOAD_HEADERS.filter((name) => !headers.includes(name) && !headers.includes('*'))
  return missing.length === 0 ? null : `en-tête non admis : ${missing.join(', ')}`
}

/**
 * Ce qui manque au stockage pour qu'une adresse d'envoi ne serve qu'une fois ; `null` s'il le tient. L'objet d'essai est
 * supprimé dans tous les cas.
 * @param {ReturnType<typeof s3Client>} client
 * @param {string} base
 * @returns {Promise<string | null>}
 */
async function writeOnceRefusal(client, base) {
  const key = `controle/${randomUUID()}`
  const headers = { 'content-type': 'text/plain', 'if-none-match': '*' }
  const signed = await client.sign(`${base}/${key}?X-Amz-Expires=${TRIAL_SECONDS}`, { method: 'PUT', headers, aws: { signQuery: true, allHeaders: true } })
  const send = async (body) => {
    const answer = await fetch(signed.url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(OPERATION_TIMEOUT_MS) })
    await answer.body?.cancel()
    return answer.status
  }
  try {
    const first = await send('un')
    if (first !== 200) return `premier envoi refusé (HTTP ${first})`
    const second = await send('deux')
    return second === 412 ? null : `second envoi à la même adresse : HTTP ${second}, 412 attendu`
  } finally {
    await removeObject(client, base, key)
  }
}

/**
 * La commande : 0 si tout envoi passe, 1 sinon, avec la règle CORS à poser.
 * @param {{ origins: string[], env: Record<string, string | undefined>, print: (line: string) => void, printError: (line: string) => void }} options
 */
export async function storageCheckCommand({ origins, env, print, printError }) {
  const config = storageConfig(env)
  if (!config) {
    printError(`storage check : stockage non configuré : posez ${STORAGE_VARIABLES.join(', ')}`)
    return 1
  }
  const at = bucketBase(config)
  if ('problem' in at) {
    printError(`storage check : ${at.problem}`)
    return 1
  }
  // Une panne de réseau est un contrôle en échec, dit avec sa cause ; `fetch` n'y met pas l'adresse.
  const outcome = (run) => run.catch((error) => `stockage injoignable ou en échec (${error instanceof Error ? error.message : 'erreur inconnue'})`)
  let failed = false
  let cors = false
  for (const origin of origins) {
    const refusal = await outcome(corsRefusal(`${at.base}/controle/cors`, origin))
    if (refusal === null) print(`storage check : ${origin} peut envoyer un fichier depuis le navigateur.`)
    else {
      failed = true
      cors = true
      printError(`storage check : ${origin} ne peut pas envoyer de fichier depuis le navigateur : ${refusal}`)
    }
  }
  if (cors) printError(`storage check : règle CORS à poser sur le bucket : ${ruleFor(origins)}`)
  const once = await outcome(writeOnceRefusal(s3Client(config), at.base))
  if (once === null) print("storage check : une adresse d'envoi ne sert qu'une fois.")
  else {
    failed = true
    printError(`storage check : usage unique d'une adresse d'envoi non tenu : ${once}`)
  }
  return failed ? 1 : 0
}
