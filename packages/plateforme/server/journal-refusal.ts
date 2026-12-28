// Ce que le journal garde d'un appel refusé avant que son entrée soit admise (outil, champs, fonction, arguments) : une
// ligne construite, jamais l'entrée dont on aurait retiré des valeurs. Rien ne dit encore quelle place occupe une valeur
// (argument mal nommé, champ d'un autre outil, texte à la place d'un nom) : aucune n'est gardée, sauf un champ de routage
// qui a la forme d'un nom ou d'un code. Aussi la marque qu'une ligne refusée porte dès cette règle : sans elle, la lecture
// ne sert le contenu de la ligne qu'à son auteur (`journal-rows.ts`). Sans ce module, un refus garderait au journal, lu
// par l'administrateur et l'équipe plateforme, un contenu que l'appel admis n'y laisse pas.
import { CTX_PATTERN } from "../schemas/ctx"
import { NODE_PATH_PATTERN } from "../schemas/nodes"
import type { Json } from "./database"
import { isJsonObject } from "./json"
import { looksSecret } from "./private-connectors/literals"

/** Un nom de champ ou d'argument que le schéma ne déclare pas : il peut porter du texte. */
export const UNKNOWN = "[unknown]"
/** Un nom attendu (outil, fonction, chemin, équipe, compte) dont la valeur n'a pas la forme. */
export const UNREADABLE = "[unreadable]"
/** La valeur d'un champ d'une entrée que rien n'a admise. */
export const WITHHELD = "[withheld]"

/**
 * La clé réservée des arguments d'une ligne refusée : construite `before` ou `after` l'admission de l'entrée, ou `kept`, avec
 * les arguments et le message de l'appel, que son auteur seul lit.
 */
export const REFUSAL_KEY = "_refusal"

const FUNCTION_NAME = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/i
const TOOL_NAME = /^[a-z0-9][a-z0-9_-]*$/i
const SLUG = /^[a-z0-9][a-z0-9_-]*$/i

const shaped = (pattern: RegExp, max: number) => (value: string) => value.length <= max && pattern.test(value)
const isFunctionName = shaped(FUNCTION_NAME, 100)
const isPath = shaped(NODE_PATH_PATTERN, 200)
const slugShaped = shaped(SLUG, 64)
/** Un nom court qui n'a pas la forme d'une clé : collée à la place d'un compte ou d'une équipe, elle en a l'air. */
const isSlug = (value: string) => slugShaped(value) && !looksSecret("", value)

/** L'opération d'un outil d'administration, telle que sa ligne la garde : une des siennes (`known`), sinon `[unknown]`. */
export const opNamed = (op: string, known: readonly string[]): string => (known.includes(op) ? op : UNKNOWN)

/** Le nom d'un outil tel que la ligne le garde. */
export const toolNamed = (name: string): string => (shaped(TOOL_NAME, 64)(name) ? name : UNREADABLE)

/** La fonction, le chemin ou l'identifiant, tel que la ligne le garde ; `null` sans valeur. */
export function targetNamed(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const name = typeof value === "string" ? value.trim() : ""
  return isFunctionName(name) || isPath(name) || isSlug(name) ? name : UNREADABLE
}

const slugNamed = (value: unknown): string => (typeof value === "string" && isSlug(value.trim()) ? value.trim() : UNREADABLE)

/** Les champs de routage, gardés quand ils ont leur forme. */
const ROUTING: Readonly<Record<string, (value: unknown) => Json>> = {
  ctx: (value) => (typeof value === "string" && CTX_PATTERN.test(value.trim().toUpperCase()) ? value.trim().toUpperCase() : UNREADABLE),
  function: targetNamed,
  path: targetNamed,
  team: slugNamed,
  account: slugNamed,
  org: slugNamed,
  op: slugNamed,
  confirm: (value) => (typeof value === "boolean" ? value : WITHHELD),
}

/** Les noms d'une entrée, sans une valeur : ceux que `declared` contient, les autres réunis sous `[unknown]`. */
export function namesOnly(value: unknown, declared: readonly string[]): Json {
  if (value === undefined || value === null) return null
  if (!isJsonObject(value)) return WITHHELD
  return Object.fromEntries(Object.keys(value).map((name) => [declared.includes(name) ? name : UNKNOWN, WITHHELD]))
}

/** Ce que la ligne d'un appel refusé avant l'admission garde : ses arguments, sa cible, et le motif, sans rien de l'entrée. */
export type Refusal = {
  args: { [key: string]: Json }
  target: string | null
  reason: string
  /** Le champ qui porte le nom de la fonction. */
  named?: string
  /** L'entrée admise par le schéma, comme champs d'un outil ou comme arguments d'une fonction. */
  admitted?: "tool" | "function"
}

/**
 * Le refus d'une entrée dont l'outil déclare `declared` ; `target` : ce que l'appel vise, tel que sa ligne le garde ; `named` :
 * le champ qui le porte (`function`, ou `path` pour un `read` qui exécute une fonction), gardé de même.
 */
export function refusalOf(input: Record<string, unknown>, declared: readonly string[], target: string | null = null, named?: string): Refusal {
  const args: { [key: string]: Json } = {}
  for (const [name, value] of Object.entries(input)) {
    if (!declared.includes(name)) args[UNKNOWN] = WITHHELD
    else if (name === named) args[name] = target
    else if (Object.hasOwn(ROUTING, name)) args[name] = ROUTING[name](value)
    else args[name] = name === "arguments" ? namesOnly(value, []) : WITHHELD
  }
  return { args, target, ...(named === undefined ? {} : { named }), reason: "Refused before its arguments were accepted." }
}

/** Le même refus une fois l'entrée admise : il ne sert plus que si une valeur est refusée ensuite (`builtRefusal`). */
export const admittedAs = (refusal: Refusal | undefined, admitted: "tool" | "function"): Refusal | undefined => refusal && { ...refusal, admitted }

const REFUSED_VALUES = { invalid_arguments: "Refused: a value it was given is not valid.", not_found: "Refused: nothing matches what it was given." } as const

/**
 * Le refus dont la ligne est construite : tout refus avant l'admission ; après elle, tout `invalid_arguments`, et le
 * `not_found` d'un outil (chemin, section, fichier), car ces messages citent la valeur reçue, qui peut être une phrase
 * qu'un schéma admet. `undefined` : la ligne garde ses arguments, moins ceux que la fonction marque.
 */
export function builtRefusal(refusal: Refusal | undefined, code: string): Refusal | undefined {
  if (!refusal?.admitted) return refusal
  if (code === "invalid_arguments" || (code === "not_found" && refusal.admitted === "tool")) return { ...refusal, reason: REFUSED_VALUES[code] }
  return undefined
}

/** Le message d'un refus sans ligne à construire (fin d'un travail) : jamais celui d'une valeur refusée. */
export const jobFailureMessage = (failure: { code: string; message: string }): string => (failure.code === "invalid_arguments" ? REFUSED_VALUES.invalid_arguments : failure.message)

/** La cible d'une ligne d'administration construite (`org:acme`) : gardée sans un blanc, sinon illisible. */
export const adminTargetNamed = (target: string | null): string | null => (target === null || /^[a-z_]+:\S{1,200}$/i.test(target) ? target : UNREADABLE)

/** Le même refus une fois la fonction `fn` trouvée : son nom, et ceux de ses arguments déclarés, se lisent. */
export function withFunction(refusal: Refusal, fn: { name: string; declared: readonly string[] }, args: unknown): Refusal {
  const named = refusal.named === undefined ? {} : { [refusal.named]: fn.name }
  return { ...refusal, target: fn.name, args: { ...refusal.args, ...named, arguments: namesOnly(args ?? {}, fn.declared) } }
}

/** Le motif d'arguments refusés : les champs déclarés en cause, jamais le message du schéma, qui nomme une clé inconnue. */
export function fieldsReason(issues: readonly { path: readonly PropertyKey[] }[], declared: readonly string[]): string {
  const fields = [...new Set(issues.map((issue) => String(issue.path[0] ?? "")))]
  const known = fields.filter((field) => declared.includes(field))
  return `Invalid arguments: ${[...known, ...(known.length < fields.length ? ["unknown or missing fields"] : [])].join(", ")}.`
}

/** Les refus dont le message ne redit jamais l'entrée : une consigne fixe, une taille, ou une fonction connue et son connecteur. */
const FIXED_MESSAGES: ReadonlySet<string> = new Set(["ctx_missing", "ctx_stale", "too_large", "not_enabled", "internal"])

/** Le message d'un refus tel que sa ligne le garde : le sien s'il est fixe, sinon le motif construit. */
export const refusalMessage = (refusal: Refusal, failure: { code: string; message: string }): string => (FIXED_MESSAGES.has(failure.code) ? failure.message : refusal.reason)

/** Les arguments d'une ligne refusée, avec la marque de cette règle. */
export const markedRefusal = (args: Json | null | undefined, when: "before" | "after" | "kept"): Json => ({ ...(isJsonObject(args) ? (args as { [key: string]: Json }) : {}), [REFUSAL_KEY]: when })

/** Vrai pour une ligne refusée qui n'est pas construite : ses arguments et son message sont ceux de l'appel. */
export const keepsRefusedContent = (line: { is_error: boolean }, args: unknown): boolean =>
  line.is_error && !(isJsonObject(args) && (args[REFUSAL_KEY] === "before" || args[REFUSAL_KEY] === "after"))

/** Vrai pour une ligne refusée écrite avant cette règle : ses arguments, sa cible et son message peuvent porter un contenu. */
export const isOldRefusal = (line: { is_error: boolean }, args: unknown): boolean => line.is_error && !(isJsonObject(args) && REFUSAL_KEY in args)
