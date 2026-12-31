/**
 * accounts reseal — rechiffre sous la clé courante du coffre (`PLATFORM_VAULT_KEY`) ce qui l'est encore sous la clé
 * précédente (`PLATFORM_VAULT_KEY_PREVIOUS`), après une rotation (`connecteurs-et-comptes.md` § Coffre et secret à
 * l'appel) : le secret et le jeton d'un échange des comptes, les arguments et l'issue des travaux en tâche de fond, le
 * secret de l'application OAuth de chaque connecteur privé et de chaque organisation, le jeton de chaque autorisation à
 * révoquer, le destinataire et le message des envois. Sans
 * `--yes`, la commande compte et n'écrit rien ; avec `--yes`, chaque chiffré se réécrit seul, filtré sur le chiffré lu
 * (un secret reposé entre-temps est laissé, déjà sous la clé courante). Laissés et nommés par leur ligne : un chiffré
 * qu'aucune des deux clés n'ouvre, un secret au format v1 sous la clé précédente (il ne s'écrit plus : le reposer par
 * `accounts secret`). Code 1 dès qu'un chiffré reste hors de la clé courante, à blanc (à rechiffrer ou laissé) comme
 * après `--yes` (laissé) ; 0 quand tout y est. Rien d'un secret, d'un chiffré, d'une clé ni du mot de passe de l'URL n'est
 * jamais écrit. TLS sauf `sslmode` écrit dans l'URL (`ssl-option.mjs`).
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { sslOption } from './ssl-option.mjs'
import { open, PREVIOUS_VAULT_KEY_VARIABLE, readVaultKeys, seal, VAULT_KEY_VARIABLE, VaultError } from './vault.mjs'

/**
 * La réécriture de chaque colonne chiffrée, filtrée sur le chiffré lu : écrites une à une, sans gabarit d'identifiant.
 * @type {Record<string, (sql: any, id: string, from: string, to: string) => PromiseLike<unknown[]>>}
 */
const WRITES = {
  'accounts.secret_ciphertext': (sql, id, from, to) =>
    sql`update platform.accounts set secret_ciphertext = ${to} where id = ${id} and secret_ciphertext = ${from} returning id`,
  'accounts.token_ciphertext': (sql, id, from, to) =>
    sql`update platform.accounts set token_ciphertext = ${to} where id = ${id} and token_ciphertext = ${from} returning id`,
  'jobs.arguments_ciphertext': (sql, id, from, to) =>
    sql`update platform.jobs set arguments_ciphertext = ${to} where id = ${id} and arguments_ciphertext = ${from} returning id`,
  'jobs.outcome_ciphertext': (sql, id, from, to) =>
    sql`update platform.jobs set outcome_ciphertext = ${to} where id = ${id} and outcome_ciphertext = ${from} returning id`,
  'private_connector_applications.client_secret_ciphertext': (sql, id, from, to) =>
    sql`update platform.private_connector_applications set client_secret_ciphertext = ${to} where private_connector_id = ${id} and client_secret_ciphertext = ${from} returning private_connector_id`,
  'connector_sends.target_ciphertext': (sql, id, from, to) =>
    sql`update platform.connector_sends set target_ciphertext = ${to} where id = ${id} and target_ciphertext = ${from} returning id`,
  'connector_sends.message_ciphertext': (sql, id, from, to) =>
    sql`update platform.connector_sends set message_ciphertext = ${to} where id = ${id} and message_ciphertext = ${from} returning id`,
  'org_oauth_applications.client_secret_ciphertext': (sql, id, from, to) =>
    sql`update platform.org_oauth_applications set client_secret_ciphertext = ${to} where id = ${id} and client_secret_ciphertext = ${from} returning id`,
  'pending_revocations.token_ciphertext': (sql, id, from, to) =>
    sql`update platform.pending_revocations set token_ciphertext = ${to} where id = ${id} and token_ciphertext = ${from} returning id`,
}

/**
 * @typedef {{ place: string, id: string, subject: string, column: string, ciphertext: string }} Sealed
 *   `place` : table et colonne ; `subject` : ce que le chiffré lie (le compte, l'empreinte ou l'identifiant du travail, le connecteur privé, l'envoi, l'application, l'autorisation à révoquer).
 */

/** Les chiffrés de la base : comptes, travaux, applications, envois. */
async function sealedValues(sql) {
  const accounts = await sql`
    select id, secret_ciphertext, token_ciphertext from platform.accounts
     where secret_ciphertext is not null or token_ciphertext is not null order by id`
  const jobs = await sql`
    select id, digest, arguments_ciphertext, outcome_ciphertext from platform.jobs
     where arguments_ciphertext is not null or outcome_ciphertext is not null order by id`
  const applications = await sql`
    select private_connector_id as id, client_secret_ciphertext from platform.private_connector_applications order by private_connector_id`
  const sends = await sql`
    select id, target_ciphertext, message_ciphertext from platform.connector_sends
     where target_ciphertext is not null or message_ciphertext is not null order by id`
  const orgApplications = await sql`select id, client_secret_ciphertext from platform.org_oauth_applications order by id`
  const revocations = await sql`select id, token_ciphertext from platform.pending_revocations where token_ciphertext is not null order by id`
  /** @type {Sealed[]} */
  const values = [
    ...accounts.flatMap((row) => [
      { place: 'accounts.secret_ciphertext', id: row.id, subject: row.id, column: 'secret_ciphertext', ciphertext: row.secret_ciphertext },
      { place: 'accounts.token_ciphertext', id: row.id, subject: row.id, column: 'token_ciphertext', ciphertext: row.token_ciphertext },
    ]),
    ...jobs.flatMap((row) => [
      { place: 'jobs.arguments_ciphertext', id: row.id, subject: row.digest, column: 'arguments_ciphertext', ciphertext: row.arguments_ciphertext },
      { place: 'jobs.outcome_ciphertext', id: row.id, subject: row.id, column: 'outcome_ciphertext', ciphertext: row.outcome_ciphertext },
    ]),
    ...applications.map((row) => ({
      place: 'private_connector_applications.client_secret_ciphertext',
      id: row.id,
      subject: row.id,
      column: 'client_secret_ciphertext',
      ciphertext: row.client_secret_ciphertext,
    })),
    ...sends.flatMap((row) => [
      { place: 'connector_sends.target_ciphertext', id: row.id, subject: row.id, column: 'target_ciphertext', ciphertext: row.target_ciphertext },
      { place: 'connector_sends.message_ciphertext', id: row.id, subject: row.id, column: 'message_ciphertext', ciphertext: row.message_ciphertext },
    ]),
    ...orgApplications.map((row) => ({
      place: 'org_oauth_applications.client_secret_ciphertext',
      id: row.id,
      subject: row.id,
      column: 'client_secret_ciphertext',
      ciphertext: row.client_secret_ciphertext,
    })),
    ...revocations.map((row) => ({ place: 'pending_revocations.token_ciphertext', id: row.id, subject: row.id, column: 'token_ciphertext', ciphertext: row.token_ciphertext })),
  ]
  return values.filter((value) => typeof value.ciphertext === 'string')
}

/** Le texte d'un chiffré sous `key`, ou `null` si elle ne l'ouvre pas. */
function openedBy(key, value) {
  try {
    return open(key, value.subject, value.column, value.ciphertext).text
  } catch (error) {
    if (!(error instanceof VaultError)) throw error
    return null
  }
}

/**
 * Le sort d'un chiffré : déjà sous la clé courante, à rechiffrer (son texte), ou laissé (la raison).
 * @param {Buffer[]} keys
 * @param {Sealed} value
 * @returns {{ state: 'current' } | { state: 'reseal', text: string } | { state: 'left', why: string }}
 */
function verdictOf([current, previous], value) {
  if (openedBy(current, value) !== null) return { state: 'current' }
  const text = previous ? openedBy(previous, value) : null
  if (text === null) return { state: 'left', why: `ni ${VAULT_KEY_VARIABLE} ni ${PREVIOUS_VAULT_KEY_VARIABLE} ne l'ouvre` }
  if (value.ciphertext.startsWith('v1:')) return { state: 'left', why: 'format v1 sous la clé précédente : reposer le secret (accounts secret)' }
  return { state: 'reseal', text }
}

/**
 * Rechiffre sous la clé courante. `connect` : le client postgres.js (remplacé par les tests). Rend le code de sortie : 0
 * tout est sous la clé courante ; 1 clé absente ou mal écrite, chiffré laissé, chiffré encore à rechiffrer (sans `--yes`),
 * base injoignable ou écriture refusée (message sur `printError`).
 * @param {{ dbUrl: string, yes: boolean, env: Record<string, string | undefined>, print: (line: string) => void,
 *   printError: (line: string) => void, connect?: (url: string, options: object) => any }} options
 */
export async function resealCommand({ dbUrl, yes, env, print, printError, connect = postgres }) {
  let keys
  try {
    keys = readVaultKeys(env)
  } catch (error) {
    if (!(error instanceof VaultError)) throw error
    printError(`accounts reseal : ${error.message}`)
    return 1
  }
  const secrets = [urlPassword(dbUrl), env[VAULT_KEY_VARIABLE]?.trim(), env[PREVIOUS_VAULT_KEY_VARIABLE]?.trim()]
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform accounts reseal' } })
  try {
    const counts = { current: 0, resealed: 0, left: 0 }
    for (const value of await sealedValues(sql)) {
      const verdict = verdictOf(keys, value)
      if (verdict.state === 'current') counts.current += 1
      if (verdict.state === 'left') {
        counts.left += 1
        printError(`accounts reseal : laissé ${value.place} de ${value.id} : ${verdict.why}`)
      }
      if (verdict.state !== 'reseal') continue
      if (!yes) {
        counts.resealed += 1
        continue
      }
      const written = await WRITES[value.place](sql, value.id, value.ciphertext, seal(keys[0], value.subject, value.column, verdict.text))
      if (written.length > 0) counts.resealed += 1
      // Réécrit ou effacé par le serveur entre la lecture et l'écriture : plus rien sous la clé précédente.
      else counts.current += 1
    }
    const head = yes ? `${counts.resealed} rechiffré(s)` : `${counts.resealed} à rechiffrer, rien n'est écrit sans --yes`
    const without = keys.length === 1 ? ` (${PREVIOUS_VAULT_KEY_VARIABLE} absente)` : ''
    print(`accounts reseal : ${head} ; ${counts.current} déjà sous la clé courante ; ${counts.left} laissé(s)${without}.`)
    return counts.left > 0 || (!yes && counts.resealed > 0) ? 1 : 0
  } catch (error) {
    printError(mask(`accounts reseal : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    // Chaque chiffré est écrit ou laissé avant : une connexion mal fermée ne change pas le code rendu.
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`accounts reseal : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
