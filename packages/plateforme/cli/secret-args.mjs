/**
 * Les valeurs dont le nom indique un secret, masquées dans les arguments d'un appel : une seule liste de noms et une seule
 * fonction, pour l'écriture et la lecture du journal (`server/journal.ts`) et pour les commandes, qui ne chargent aucun
 * module de `server/`. Sans ce module, chaque côté tiendrait sa liste, et l'un garderait ce que l'autre tait.
 */

/** Ce qui remplace une valeur masquée. */
export const MASKED = '[masked]'

/** Profondeur parcourue, un niveau par objet ou tableau traversé ; plus bas, l'objet ou le tableau entier est masqué. */
export const MASK_DEPTH = 64

// Nom de clé comparé sans casse, sans `-` ni `_` (N5) : `api_key`, `x-api-key`, `passwd` et `private_key` compris. `key`
// seul n'y est pas : c'est la clé métier des lignes de tableau.
const SECRET_KEY = /secret|token|passw|authorization|apikey|privatekey/
// `source_url` d'`upload.link` (E10-S02, AC-f14) : l'adresse d'un fichier, parfois signée, jamais gardée au journal.
// Nom normalisé comparé en entier : `resource_url` ou `datasource_url` restent lisibles.
const MASKED_NAMES = new Set(['sourceurl'])

/** @param {string} key */
function isSecretKey(key) {
  const name = key.toLowerCase().replace(/[-_]/g, '')
  return SECRET_KEY.test(name) || MASKED_NAMES.has(name)
}

/** @param {unknown} value @param {number} depth @returns {unknown} */
function masked(value, depth) {
  if (value === null || typeof value !== 'object') return value
  if (depth === 0) return MASKED
  if (Array.isArray(value)) return value.map((item) => masked(item, depth - 1))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, isSecretKey(key) ? MASKED : masked(item, depth - 1)]))
}

/** Les arguments, chaque valeur dont le nom indique un secret masquée, à tous les niveaux. @param {unknown} args @returns {unknown} */
export function maskSecretArgs(args) {
  return masked(args, MASK_DEPTH)
}
