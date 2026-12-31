/**
 * Un effacement tel qu'il est déposé hors de la base (`base-et-portabilite.md` § Effacements gardés hors de la base) : la
 * ligne, l'identifiant de la liste de sa base (`origin`), et une signature, avec un secret (`PLATFORM_ERASURES_SIGNING_KEY`)
 * qui n'est pas celui du stockage. Seul ce que l'hôte a signé est à refaire.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

/** Le secret qui signe, à côté des cinq réglages du stockage. */
export const SIGNING_VARIABLE = 'PLATFORM_ERASURES_SIGNING_KEY'
/** L'ancien, après un changement : `erasures replay` le lit encore, rien ne signe plus avec lui. */
export const PREVIOUS_SIGNING_VARIABLE = 'PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS'

const MIN_KEY = 32

/**
 * @typedef {{ id: string, kind: string, subject: Record<string, unknown>, at: string }} Erasure
 * @typedef {Erasure & { origin: string, signature: string }} SealedErasure
 */

/** Le secret de l'environnement, ou une erreur qui dit quoi poser. @param {Record<string, string | undefined>} env */
export function signingKey(env, name = SIGNING_VARIABLE) {
  const key = env[name]?.trim() ?? ''
  if (key.length < MIN_KEY) throw new Error(`${name} attend un secret d'au moins ${MIN_KEY} caractères`)
  return key
}

/** Les secrets dont la signature se croit : celui d'aujourd'hui, et l'ancien s'il est posé. @param {Record<string, string | undefined>} env */
export const trustedKeys = (env) => [signingKey(env), ...(env[PREVIOUS_SIGNING_VARIABLE] ? [signingKey(env, PREVIOUS_SIGNING_VARIABLE)] : [])]

/** La signature, sur une forme fixe : l'ordre des identifiants n'y compte pas. @param {Erasure & { origin: string }} erasure @param {string} key */
function signatureOf({ origin, id, kind, subject, at }, key) {
  const fields = Object.entries(subject).sort(([one], [other]) => (one < other ? -1 : 1))
  return createHmac('sha256', key).update(JSON.stringify([origin, id, kind, at, fields])).digest('hex')
}

/** @param {Erasure} erasure @param {string} origin @param {string} key @returns {SealedErasure} */
export function seal({ id, kind, subject, at }, origin, key) {
  const erasure = { id, kind, subject, at, origin }
  return { ...erasure, signature: signatureOf(erasure, key) }
}

/** @param {SealedErasure} sealed @param {string} key */
export function isSealed(sealed, key) {
  const given = Buffer.from(String(sealed.signature))
  const expected = Buffer.from(signatureOf(sealed, key))
  return given.length === expected.length && timingSafeEqual(given, expected)
}
