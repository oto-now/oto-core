// Les valeurs fixes d'une définition de connecteur privé qui ressemblent à un secret (`connecteurs-prives.md` §
// Validation) : la définition est lue par tous les membres de son organisation, un secret n'y a donc jamais sa place.
// Sont jugées les seules valeurs littérales qu'elle envoie : les en-têtes du connecteur, et les constantes d'en-tête,
// de query et de corps de chaque fonction. Une valeur qui vient d'un argument (`call.headers`, `call.query`) ou d'un
// champ du compte (`auth`) reste permise : la définition n'en porte que le nom. Oto en juge lui-même, sans s'en
// remettre au profil de la lib, qui ne refuse que quelques noms d'en-tête.
import { isJsonObject } from "../json"

/** Un nom qui porte un secret : son dernier mot (`X-Erp-Key`, `access_token`, `apiKey`, `Authorization`). */
const SECRET_NAME = /(?:^|[-_.\s])(?:authorization|auth|api[-_]?key|apikey|key|token|secret|password|passwd|pwd|passphrase|credentials?|signature|cookie|bearer)$/i

/** Une valeur qui porte un schéma d'authentification, quel que soit son nom (`Bearer …`, `Basic …`). */
const SECRET_VALUE = /^\s*(?:bearer|basic|token|digest)\s+\S/i

/** Un littéral qui ressemble à un secret, sous son nom. */
export function looksSecret(name: string, value: unknown): boolean {
  if (typeof value === "string") {
    if (value.trim() === "") return false
    if (SECRET_VALUE.test(value)) return true
  } else if (typeof value !== "number") {
    return false
  }
  return SECRET_NAME.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2"))
}

/** Les places, sous `at`, d'un littéral secret d'une table de valeurs fixes ; un corps se parcourt en profondeur. */
function secretPlaces(table: unknown, at: string, deep: boolean): string[] {
  if (!isJsonObject(table)) return []
  return Object.entries(table).flatMap(([name, value]) => {
    if (deep && isJsonObject(value)) return secretPlaces(value, `${at}.${name}`, true)
    return looksSecret(name, value) ? [`${at}.${name}`] : []
  })
}

/** Les places des littéraux secrets d'une définition : en-têtes du connecteur, constantes de chaque fonction. */
export function literalSecretPlaces(document: Record<string, unknown>): string[] {
  const connector = isJsonObject(document.connector) ? document.connector : {}
  const places = secretPlaces(connector.headers, "connector.headers", false)
  const functions = Array.isArray(document.functions) ? document.functions : []
  functions.forEach((fn, i) => {
    const call = isJsonObject(fn) && isJsonObject(fn.call) ? fn.call : {}
    const constants = isJsonObject(call.constants) ? call.constants : {}
    const at = `functions.${i}.call.constants`
    places.push(...secretPlaces(constants.headers, `${at}.headers`, false), ...secretPlaces(constants.query, `${at}.query`, false), ...secretPlaces(constants.body, `${at}.body`, true))
  })
  return places
}
