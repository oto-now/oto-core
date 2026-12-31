// La sortie taillée d'une fonction décrite (`connecteurs-et-comptes.md` § Moteur des connecteurs décrits ; `connectors :
// docs/conception/format-de-description.md` § Retirer de la sortie) : chaque chemin de `strip` (`call.recording`)
// retiré, à travers les listes, puis l'objet à chaque chemin de `keep` réduit aux clés listées, puis les clés de premier
// niveau de `projection` gardées ; et `strip` et `keep` contrôlés à la déclaration comme les règles 18 et 32 de la
// fabrique. Sans ce module, une clé désignée par un chemin (l'adresse signée d'une réponse emballée) ou un champ que le
// tiers ajoute à un objet (le patient d'une facture) sortirait vers l'assistant.
import { isJsonObject } from "../json"
import type { ConnectorFunctionDefinition } from "./definition"
import type { PreparedFunction } from "./engine"
import { lostAnswer } from "./http"

/**
 * `value` sans la clé au bout de `keys` (les segments d'un chemin de `strip`), copiée là où elle change, jamais modifiée
 * sur place : une liste se traverse, le chemin valant pour chacun de ses éléments ; une valeur absente, nulle ou qui
 * n'est pas un objet n'a rien à retirer ; une clé présente part quelle que soit sa valeur. Un segment n'est jamais un
 * indice.
 */
function without(value: unknown, keys: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((element) => without(element, keys))
  const [key, ...rest] = keys
  if (!isJsonObject(value) || !Object.hasOwn(value, key)) return value
  if (rest.length === 0) return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key))
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, name === key ? without(inner, rest) : inner]))
}

/** Ce que `reduced` lit d'un chemin de `keep` : ses clés gardées, si l'objet peut manquer, et le refus de l'appel. */
type Kept = { keys: readonly string[]; optional: boolean; refuse: (code: "keep_not_an_object" | "keep_path_missing") => never }

/**
 * `value` dont l'objet au bout de `keys` ne garde que les clés listées, dans l'ordre reçu, copiée là où elle change. Une
 * liste se traverse, en chemin comme à la place ; `null` et une liste vide ne portent rien et restent tels quels. Une
 * clé du chemin absente, ou un scalaire en chemin, refuse l'appel sauf si l'objet est facultatif : renommé par le tiers,
 * il sortirait entier. À la place, toute autre valeur qu'un objet refuse l'appel.
 */
function reduced(value: unknown, keys: readonly string[], kept: Kept): unknown {
  if (Array.isArray(value)) return value.map((element) => reduced(element, keys, kept))
  if (value === null) return null
  const [key, ...rest] = keys
  if (key === undefined) {
    if (!isJsonObject(value)) return kept.refuse("keep_not_an_object")
    return Object.fromEntries(Object.entries(value).filter(([name]) => kept.keys.includes(name)))
  }
  if (!isJsonObject(value) || !Object.hasOwn(value, key)) return kept.optional ? value : kept.refuse("keep_path_missing")
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, name === key ? reduced(inner, rest, kept) : inner]))
}

const KEEP_REFUSALS = { keep_not_an_object: "is not an object", keep_path_missing: "is missing" } as const

/**
 * Les chemins de `keep`, du plus court au plus long : l'objet du dessus est réduit avant celui qu'il embarque, et l'ordre
 * d'écriture de la table ne change ni la sortie ni le refus.
 */
const outermostFirst = (keep: Readonly<Record<string, readonly string[]>>) =>
  Object.entries(keep).sort(([a], [b]) => a.split(".").length - b.split(".").length || (a < b ? -1 : 1))

/**
 * Un enregistrement taillé par `output` (un élément de `items`, ou la réponse entière) : chaque chemin de `strip`
 * retiré, puis l'objet à chaque chemin de `keep` réduit, puis seules les clés de premier niveau de `projection` gardées ;
 * la réponse du tiers n'est pas modifiée. Un objet de `keep` absent ou d'une autre forme refuse l'appel, sans jamais
 * dire la valeur ; d'une écriture, le refus dit que l'action a pu aboutir (`lostAnswer`).
 */
export function shaped(record: unknown, { connector, fn, api }: Pick<PreparedFunction, "connector" | "fn" | "api">): unknown {
  const { strip, keep, keepOptional, projection } = fn.output ?? {}
  const stripped = (strip ?? []).reduce((value, path) => without(value, path.split(".")), record)
  const kept = outermostFirst(keep ?? {}).reduce((value, [path, keys]) => {
    const refuse: Kept["refuse"] = (code) => {
      console.error(`[platform] connector ${connector.name}: ${fn.name} answer refused at output.keep ${path} (${code})`)
      throw lostAnswer(api, `sent an answer whose ${JSON.stringify(path)} ${KEEP_REFUSALS[code]}, so it is withheld (${code})`, undefined, "Calling again will not help: the description of this function no longer matches the service.")
    }
    return reduced(value, path.split("."), { keys, optional: keepOptional?.includes(path) ?? false, refuse })
  }, stripped)
  if (!projection || !isJsonObject(kept)) return kept
  return Object.fromEntries(Object.entries(kept).filter(([key]) => projection.includes(key)))
}

const isDistinctList = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0 && new Set(value).size === value.length

/** Un chemin de `strip` ou de `keep` : des clés non vides séparées par des points. */
const wellFormed = (path: unknown): path is string => typeof path === "string" && !path.split(".").includes("")

/**
 * Le problème de `output.strip`, comme la règle 18 de la fabrique (`connectors : docs/conception/fabrique.md`), avec
 * son code, celui des cas communs : une liste d'au moins un chemin, comme le schéma ; chaque chemin, des clés non vides
 * séparées par des points (`strip_path_malformed`), déclaré une fois (`strip_path_twice`), jamais sous un autre chemin de
 * la liste, qui le retire déjà en entier (`strip_path_overlaps`) ; `null` : aucun. Qu'un chemin désigne une clé de la
 * réponse n'est pas jugé : rien ne déclare la forme de la réponse avant `strip`.
 */
function stripProblem(fn: ConnectorFunctionDefinition): string | null {
  const strip: unknown = fn.output?.strip
  if (strip === undefined) return null
  if (!Array.isArray(strip)) return `${fn.name}: output.strip must be a list of paths.`
  if (strip.length === 0) return `${fn.name}: output.strip must list at least one path (absent, nothing is removed).`
  const at = (path: unknown) => `${fn.name}: output.strip ${JSON.stringify(path)}`
  const seen = new Set<string>()
  for (const path of strip as unknown[]) {
    if (!wellFormed(path)) return `${at(path)} is malformed: keys separated by dots, each non-empty (strip_path_malformed).`
    if (seen.has(path)) return `${at(path)} is declared twice (strip_path_twice).`
    seen.add(path)
  }
  for (const path of seen) {
    const above = [...seen].find((other) => path.startsWith(`${other}.`))
    if (above !== undefined) return `${at(path)} lies under ${JSON.stringify(above)}, which is already removed whole (strip_path_overlaps).`
  }
  return null
}

/**
 * Le problème d'`output.keep`, comme la règle 32 de la fabrique, dans son ordre et avec ses codes, ceux des cas communs :
 * une table non vide d'un chemin à une liste non vide et sans doublon, comme le schéma ; chaque chemin bien formé
 * (`keep_path_malformed`), ni sous un autre chemin de `keep` dont le plus proche ne garde pas la clé qui y mène (admis
 * sinon : il réduit encore, jamais il n'élargit), ni égal à un chemin de `strip` ou sous l'un d'eux (`keep_path_overlaps`) ; chaque clé gardée non vide et sans point (`keep_key_malformed`) ; chaque chemin de
 * `keepOptional`, un chemin de `keep` (`keep_optional_unknown`), de premier niveau et avec `projection`, qui seule retient
 * un objet facultatif renommé par le tiers et ne va pas plus loin (`keep_optional_unprojected`) ; `null` : aucun.
 */
function keepProblem(fn: ConnectorFunctionDefinition): string | null {
  const keep: unknown = fn.output?.keep
  const optional: unknown = fn.output?.keepOptional
  if (keep === undefined && optional === undefined) return null
  const table = keep === undefined ? {} : keep
  if (!isJsonObject(table) || (keep !== undefined && Object.keys(table).length === 0)) return `${fn.name}: output.keep must map at least one path to the keys it keeps.`
  if (optional !== undefined && !isDistinctList(optional)) return `${fn.name}: output.keepOptional must be a non-empty list of distinct paths.`
  const at = (path: unknown) => `${fn.name}: output.keep ${JSON.stringify(path)}`
  const paths = Object.keys(table)
  const lists = Object.entries(table).find(([, keys]) => !isDistinctList(keys))
  if (lists) return `${at(lists[0])} must list at least one key, each once.`
  const malformed = paths.find((path) => !wellFormed(path))
  if (malformed !== undefined) return `${at(malformed)} is malformed: keys separated by dots, each non-empty (keep_path_malformed).`
  for (const path of paths) {
    const above = paths.filter((other) => path.startsWith(`${other}.`)).sort((a, b) => b.length - a.length)[0]
    const towards = above === undefined ? undefined : path.slice(above.length + 1).split(".")[0]
    if (towards !== undefined && !(table[above] as unknown[]).includes(towards))
      return `${at(path)} lies under ${JSON.stringify(above)}, whose list does not hold ${JSON.stringify(towards)}: add it there (keep_path_overlaps).`
    const removed = (fn.output?.strip ?? []).find((other) => path === other || path.startsWith(`${other}.`))
    if (removed !== undefined) return `${at(path)} is or lies under ${JSON.stringify(removed)}, which is already removed (keep_path_overlaps).`
  }
  for (const [path, keys] of Object.entries(table)) {
    const bad = (isDistinctList(keys) ? keys : []).find((key) => typeof key !== "string" || key === "" || key.includes("."))
    if (bad !== undefined) return `${at(path)} keeps ${JSON.stringify(bad)}, which is not a key of the object: non-empty, without a dot (keep_key_malformed).`
  }
  const unknown = (isDistinctList(optional) ? optional : []).find((path) => typeof path !== "string" || !Object.hasOwn(table, path))
  if (unknown !== undefined) return `${at(unknown)} is optional but not a path of keep (keep_optional_unknown).`
  const projected = Array.isArray(fn.output?.projection)
  const unprojected = (isDistinctList(optional) ? optional : []).find((path) => !projected || String(path).includes("."))
  if (unprojected !== undefined) return `${at(unprojected)} is optional: it needs output.projection and a path of the first level (keep_optional_unprojected).`
  return null
}

/** Le premier problème de la taille d'une sortie, `strip` puis `keep` (l'ordre de la fabrique) ; `null` : aucun. */
export const shapingProblem = (fn: ConnectorFunctionDefinition): string | null => stripProblem(fn) ?? keepProblem(fn)
