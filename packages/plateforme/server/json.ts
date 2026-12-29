// Garde « objet JSON » de `server/` (M10, doublon relevé par E08-S04) : une colonne `jsonb`
// (`orgs.brand`, `orgs.flags`, `members.profile`, `sim_outbox.payload`) peut porter `null`, un
// tableau, une chaîne ou un nombre ; ses champs ne se lisent qu'après cette garde. Sans ce module,
// chaque lecteur d'une telle colonne recopiait la même garde. Aussi les feuilles d'une valeur, que le journal compare
// pour retirer une donnée personnelle (`jsonLeaves`), les bornes de forme d'une entrée (`jsonShapeRefusal`), et une valeur
// écrite en texte (`asText`).
import { PlatformError } from "./errors"

/** Vrai pour un objet JSON, jamais pour `null` ni pour un tableau : ses champs se lisent alors par clé. */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Une valeur écrite en texte (query, chemin, en-tête, partie d'un formulaire) : texte tel quel, nombre et booléen
 * écrits, le reste en JSON.
 */
export function asText(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return JSON.stringify(value)
}

/** Chaque chaîne non vide et chaque nombre fini (en texte) d'une valeur, à toute profondeur, clés exclues. */
export function jsonLeaves(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === "string") {
    if (value !== "") into.add(value)
  } else if (typeof value === "number" && Number.isFinite(value)) into.add(String(value))
  else if (Array.isArray(value)) for (const item of value) jsonLeaves(item, into)
  else if (isJsonObject(value)) for (const item of Object.values(value)) jsonLeaves(item, into)
  return into
}

/**
 * Bornes de forme d'une entrée JSON (corps de l'API, arguments d'un outil MCP), jugées avant tout schéma : Zod parcourt
 * un tableau entier avant de juger sa longueur, et un parcours récursif (journal, masquage) épuise la pile sur une
 * imbrication profonde. Au-dessus des plus grandes entrées admises : un lot d'import de l'écran (500 lignes de 100
 * cellules, ~51 000 valeurs), 1 000 opérations d'une écriture de l'écran, les trois niveaux d'une liste.
 */
export const JSON_DEPTH_MAX = 32
export const JSON_VALUES_MAX = 100_000
export const JSON_ARRAY_MAX = 10_000

const count = (n: number) => n.toLocaleString("en-US")

/**
 * Le refus `too_large` d'une valeur plus profonde que `JSON_DEPTH_MAX` objets ou tableaux, qui porte un tableau de plus
 * de `JSON_ARRAY_MAX` éléments ou plus de `JSON_VALUES_MAX` valeurs en tout, rendu et non levé, `null` sinon ; `what`
 * la nomme (« Request body »). Rendu : un serveur MCP le journalise avant de le lever, la porte de l'API le lève aussitôt.
 * `sizes` à faux ne juge que la profondeur : l'entrée vient du serveur de l'hôte, qui répond de sa taille (`callFunction`).
 * Parcours itératif, arrêté à la première borne passée : ni la pile ni le temps ne dépendent de ce qui suit.
 */
export function jsonShapeRefusal(value: unknown, what: string, { sizes = true }: { sizes?: boolean } = {}): PlatformError | null {
  const pending: [unknown, number][] = [[value, 1]]
  let values = 1
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [current, depth] = next
    if (typeof current !== "object" || current === null) continue
    if (depth > JSON_DEPTH_MAX) return new PlatformError("too_large", `${what}: more than ${JSON_DEPTH_MAX} levels of nested objects or arrays.`)
    if (sizes && Array.isArray(current) && current.length > JSON_ARRAY_MAX) {
      return new PlatformError("too_large", `${what}: an array of more than ${count(JSON_ARRAY_MAX)} items.`)
    }
    const children = Array.isArray(current) ? current : Object.values(current)
    values += children.length
    if (sizes && values > JSON_VALUES_MAX) return new PlatformError("too_large", `${what}: more than ${count(JSON_VALUES_MAX)} values.`)
    for (const child of children) pending.push([child, depth + 1])
  }
  return null
}
