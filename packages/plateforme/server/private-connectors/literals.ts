// Les valeurs fixes d'une définition de connecteur privé qui ressemblent à un secret (`connecteurs-prives.md` §
// Validation) : la définition est lue par tous les membres de son organisation, un secret n'y a donc jamais sa place.
// Sont jugées les seules valeurs littérales qu'elle envoie : les en-têtes du connecteur, les constantes d'en-tête,
// de query et de corps de chaque fonction (tableaux et objets du corps compris), et les segments de chemin de ses
// adresses fixes. Une valeur qui vient d'un argument (`call.headers`, `call.query`) ou d'un champ du compte (`auth`)
// reste permise : la définition n'en porte que le nom. Oto en juge lui-même, sans s'en remettre au profil de la lib,
// qui ne refuse que quelques noms d'en-tête. Le nom et la forme se jugent tous deux : un secret sous un nom anodin
// (`X-Trace`, `ref`) se reconnaît à sa valeur.
import { isJsonObject } from "../json"

/** Un nom qui porte un secret : son dernier mot (`X-Erp-Key`, `access_token`, `apiKey`, `Authorization`). */
const SECRET_NAME = /(?:^|[-_.\s])(?:authorization|auth|api[-_]?key|apikey|key|token|secret|password|passwd|pwd|passphrase|credentials?|signature|cookie|bearer)$/i

/** Une valeur qui porte un schéma d'authentification, quel que soit son nom (`Bearer …`, `Basic …`). */
const SECRET_VALUE = /^\s*(?:bearer|basic|token|digest)\s+\S/i

/**
 * Une clé à préfixe connu, n'importe où dans la valeur, après un caractère qui n'est ni lettre ni chiffre : Stripe
 * (secrète ou restreinte), Supabase, GitHub, GitLab, npm, Slack, Anthropic et OpenAI, AWS, Google, SendGrid, clé privée
 * PEM. Le préfixe seul ne suffit pas : un corps de 20 caractères au moins le suit. Chaque essai lit au plus son préfixe
 * et 20 caractères avant d'échouer, ou réussit : lecture linéaire (`security-patterns.md § Validation des inputs`).
 */
const KEY_PREFIX = /(?:^|[^A-Za-z0-9])(?:(?:[sr]k_(?:live|test)_|sb_secret_|gh[pousr]_|github_pat_|glpat-|npm_|xox[abposr]-|sk-)[A-Za-z0-9_-]{20,}|A[KS]IA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|SG\.[\w-]{16,}\.[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY)/

/**
 * Un JWT : `eyJ` (un objet JSON en base64url), puis trois parties séparées par des points, la signature pouvant être
 * vide. Un essai ne commence qu'après un caractère hors de `[\w-]` : deux essais ne relisent jamais la même suite.
 */
const JWT = /(?:^|[^\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/

/** Ce qui sépare les jetons d'une valeur : tout caractère hors de l'alphabet base64 et base64url (`.`, `:`, espaces…). */
const TOKEN_SEPARATOR = /[^A-Za-z0-9+/=_-]+/

/**
 * La longueur d'un jeton jugé sur son entropie : un identifiant de compte ou d'objet (`acct_…`, 21 caractères) reste
 * en dessous ; les clés d'API courantes (hexadécimales de 32 ou 40, base64 de 40 et plus) l'atteignent.
 */
const ENTROPY_MIN_LENGTH = 32

/**
 * L'entropie minimale, en bits par caractère, d'un jeton hexadécimal jugé aléatoire : les 2 000 jetons hexadécimaux
 * aléatoires de 32 caractères du test « should refuse random tokens of 32 characters » (`private-connectors.test.ts`)
 * sont tous refusés.
 */
const HEX_MIN_ENTROPY = 3

/**
 * L'entropie minimale d'un jeton base62 ou base64 jugé aléatoire : dans le même test, les 1 109 jetons base62 qui ont
 * les trois classes sans suite de quatre minuscules, jugés sur leur seule entropie, sont tous refusés.
 */
const MIXED_MIN_ENTROPY = 3.9

/**
 * La part d'un jeton faite de mots (quatre minuscules ou plus d'affilée) au-delà de laquelle il est un identifiant
 * composé, même d'entropie élevée (`CustomerAccountNumber12345Europe` : 23 caractères sur 32, 0,72). Elle laisse passer
 * des jetons aléatoires : dans le même test, 1 982 jetons base62 sur 2 000 sont refusés, les 18 autres écartés par cette
 * part ou par une classe de caractères manquante.
 */
const MAX_WORD_SHARE = 0.4

/** L'entropie de Shannon d'une chaîne, en bits par caractère. */
function entropy(text: string): number {
  const counts = new Map<string, number>()
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) {
    const share = count / text.length
    bits -= share * Math.log2(share)
  }
  return bits
}

/** La part d'un jeton faite de suites de quatre minuscules ou plus. */
function wordShare(token: string): number {
  let inWords = 0
  for (const [word] of token.matchAll(/[a-z]{4,}/g)) inWords += word.length
  return inWords / token.length
}

/**
 * Un jeton aléatoire, à son entropie : hexadécimal (chiffres et lettres de `a` à `f`), ou mêlant minuscules,
 * majuscules et chiffres hors d'un assemblage de mots. Un UUID écrit avec ses tirets n'est ni l'un ni l'autre : il reste
 * permis, comme un identifiant.
 */
function randomToken(raw: string): boolean {
  // Le remplissage base64 retiré à la main : `/=+$/` relirait chaque suite de `=` suivie d'autre chose, en temps quadratique.
  let end = raw.length
  while (end > 0 && raw[end - 1] === "=") end--
  const token = raw.slice(0, end)
  if (token.length < ENTROPY_MIN_LENGTH) return false
  if (/^[0-9a-f]+$/i.test(token)) return /[0-9]/.test(token) && /[a-f]/i.test(token) && entropy(token) >= HEX_MIN_ENTROPY
  if (!/[a-z]/.test(token) || !/[A-Z]/.test(token) || !/[0-9]/.test(token)) return false
  return entropy(token) >= MIXED_MIN_ENTROPY && wordShare(token) < MAX_WORD_SHARE
}

/** Une valeur en forme de secret, quel que soit son nom : schéma d'authentification, clé à préfixe connu, JWT, jeton aléatoire. */
function secretShape(value: string): boolean {
  return SECRET_VALUE.test(value) || KEY_PREFIX.test(value) || JWT.test(value) || value.split(TOKEN_SEPARATOR).some(randomToken)
}

/** Un littéral qui ressemble à un secret, sous son nom ou par sa forme. */
export function looksSecret(name: string, value: unknown): boolean {
  if (typeof value === "string") {
    if (value.trim() === "") return false
    if (secretShape(value)) return true
  } else if (typeof value !== "number") {
    return false
  }
  return SECRET_NAME.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2"))
}

/** Le schéma et l'autorité d'une adresse (`https://hôte:port`), que `secretInPath` retire avant de lire son chemin. */
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i

/**
 * Une adresse fixe dont un segment de chemin a la forme d'un secret (`https://hôte/hooks/<jeton>`) : lu sans `URL`, qui
 * refuse un modèle (`https://{region}.hôte/…`). Le chemin seul : query et fragment sont refusés par ailleurs.
 */
export function secretInPath(address: string): boolean {
  const path = address.replace(ORIGIN, "").split(/[?#]/, 1)[0]
  return path.split("/").some((segment) => segment !== "" && secretShape(segment))
}

/**
 * Les places, sous `at`, d'un littéral secret d'une table de valeurs fixes ; un corps se parcourt en profondeur, objets
 * et tableaux, un élément de tableau jugé sous le nom de son tableau.
 */
function secretPlaces(table: unknown, at: string, deep: boolean): string[] {
  if (!isJsonObject(table)) return []
  return Object.entries(table).flatMap(([name, value]) => {
    if (deep) return deepPlaces(name, value, `${at}.${name}`)
    return looksSecret(name, value) ? [`${at}.${name}`] : []
  })
}

/** Les places d'un littéral secret dans une valeur du corps, sous le nom qui la porte. */
function deepPlaces(name: string, value: unknown, at: string): string[] {
  if (isJsonObject(value)) return secretPlaces(value, at, true)
  if (Array.isArray(value)) return value.flatMap((item, i) => deepPlaces(name, item, `${at}.${i}`))
  return looksSecret(name, value) ? [at] : []
}

/**
 * Les places des littéraux secrets d'une définition : en-têtes du connecteur, paramètres fixes d'une adresse
 * d'autorisation (`authorize_params`, qui partent dans l'adresse ouverte par le navigateur), constantes de chaque fonction.
 */
export function literalSecretPlaces(document: Record<string, unknown>): string[] {
  const connector = isJsonObject(document.connector) ? document.connector : {}
  const auth = isJsonObject(connector.auth) ? connector.auth : {}
  const places = [...secretPlaces(connector.headers, "connector.headers", false), ...secretPlaces(auth.authorize_params, "connector.auth.authorize_params", false)]
  const functions = Array.isArray(document.functions) ? document.functions : []
  functions.forEach((fn, i) => {
    const call = isJsonObject(fn) && isJsonObject(fn.call) ? fn.call : {}
    const constants = isJsonObject(call.constants) ? call.constants : {}
    const at = `functions.${i}.call.constants`
    places.push(...secretPlaces(constants.headers, `${at}.headers`, false), ...secretPlaces(constants.query, `${at}.query`, false), ...secretPlaces(constants.body, `${at}.body`, true))
  })
  return places
}
