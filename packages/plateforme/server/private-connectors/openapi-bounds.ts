// Les bornes d'un document OpenAPI avant et pendant sa conversion (`connecteurs-prives.md` § Création à l'écran) : c'est une
// donnée écrite par un tiers, dont la conversion développe les références et compile les schémas. Ses textes sont coupés et
// leurs caractères invisibles retirés, le poids de chaque opération, références développées, est compté avant de la
// développer, et un schéma n'est compilé que réduit à des mots connus, sans expression régulière coûteuse. Sans ce module,
// la conversion travaillerait sans borne.
import type { SchemaCompiler } from "@otomata_tech/connectors/custom-api"
import { schemaCompiler } from "../host-api/document"
import { isJsonObject } from "../json"

/** Au plus, les valeurs d'un document. */
const DOCUMENT_VALUES_MAX = 500_000
/** Au plus, en caractères, un texte du document, et un nom (clé, `operationId`, titre). */
const TEXT_MAX = 2_000
const NAME_MAX = 200
/** Au plus, les valeurs d'une opération une fois ses références développées, et celles de toutes les opérations gardées. */
const OPERATION_VALUES_MAX = 3_000
const OPERATIONS_VALUES_MAX = 200_000
/** La profondeur de références que suit la conversion. */
const REFERENCES_MAX = 8

/** Caractères de contrôle, invisibles ou qui renversent le sens d'un texte : aucun n'a sa place dans une description relue. */
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu
const NAMES = new Set(["operationId", "name", "title", "version"])

/** Le document en texte borné et lisible, ou `null` s'il porte trop de valeurs. Sa profondeur est déjà bornée. */
export function boundedDocument(document: Record<string, unknown>): Record<string, unknown> | null {
  let left = DOCUMENT_VALUES_MAX
  const bounded = (value: unknown, max: number): unknown => {
    if (--left < 0) return null
    if (typeof value === "string") return value.slice(0, max).toWellFormed().replace(UNSEEN, "")
    if (Array.isArray(value)) return value.map((item) => bounded(item, max))
    if (!isJsonObject(value)) return value
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]): [string, unknown][] =>
        key.length > NAME_MAX || key === "__proto__" ? [] : [[key, bounded(item, NAMES.has(key) ? NAME_MAX : TEXT_MAX)]],
      ),
    )
  }
  const out = Object.fromEntries(Object.entries(document).map(([key, value]) => [key, bounded(value, TEXT_MAX)]))
  return left < 0 ? null : out
}

/** Où mène une référence interne au document ; `undefined` : nulle part, ou hors de lui. */
function targetOf(document: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined
  let target: unknown = document
  for (const raw of ref.slice(2).split("/")) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~")
    if (typeof target !== "object" || target === null || !Object.hasOwn(target, part)) return undefined
    // Un objet ou un tableau JSON, dont `part` est une clé propre.
    target = (target as Record<string, unknown>)[part]
  }
  return target
}

/** Le nombre de valeurs d'un nœud, références développées comme la conversion les développe, chacune comptée une fois par profondeur. */
function expandedSize(document: Record<string, unknown>): (node: unknown) => number {
  const known = new Map<string, number>()
  const size = (node: unknown, depth: number): number => {
    if (typeof node !== "object" || node === null) return 1
    const ref = isJsonObject(node) ? node.$ref : undefined
    if (typeof ref === "string") {
      if (depth >= REFERENCES_MAX) return 1
      const key = `${depth} ${ref}`
      const found = known.get(key) ?? size(targetOf(document, ref), depth + 1)
      known.set(key, found)
      return found
    }
    let total = 1
    for (const child of Object.values(node)) total = Math.min(total + size(child, depth), Number.MAX_SAFE_INTEGER / 2)
    return total
  }
  return (node) => size(node, 0)
}

export type HeavyOperation = { path: string; method: string; code: string }
const METHODS = new Set(["get", "post", "put", "patch", "delete"])

/** Le document sans les opérations trop lourdes à développer, et celles-ci. Ses réponses ne comptent pas : rien ne les lit. */
export function withoutHeavyOperations(document: Record<string, unknown>): { document: Record<string, unknown>; heavy: HeavyOperation[] } {
  const sizeOf = expandedSize(document)
  const heavy: HeavyOperation[] = []
  let spent = 0
  const paths = Object.entries(isJsonObject(document.paths) ? document.paths : {}).map(([path, node]): [string, unknown] => {
    const item = isJsonObject(node) && typeof node.$ref === "string" ? targetOf(document, node.$ref) : node
    if (!isJsonObject(item)) return [path, node]
    const shared = sizeOf(item.parameters)
    const kept = Object.entries(item).filter(([method, operation]) => {
      if (!METHODS.has(method) || !isJsonObject(operation)) return true
      const size = shared + sizeOf(operation.parameters) + sizeOf(operation.requestBody)
      const refused = size > OPERATION_VALUES_MAX ? "openapi_operation_too_large" : spent + size > OPERATIONS_VALUES_MAX ? "openapi_too_many_operations" : null
      if (refused === null) spent += size
      else heavy.push({ path, method: method.toUpperCase(), code: refused })
      return refused === null
    })
    return [path, Object.fromEntries(kept)]
  })
  return { document: { ...document, paths: Object.fromEntries(paths) }, heavy }
}

/** Les mots d'un schéma gardés tels quels, ceux dont la valeur est un schéma, une liste de schémas ou un schéma par nom. */
const PLAIN = new Set([
  "type", "format", "title", "description", "default", "enum", "const", "examples", "required", "minimum", "maximum", "exclusiveMinimum",
  "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems", "uniqueItems", "minProperties", "maxProperties",
  "readOnly", "writeOnly", "deprecated",
])
const NESTED = new Set(["items", "additionalProperties", "not"])
const LISTED = new Set(["anyOf", "oneOf", "allOf", "prefixItems"])

/** Une expression régulière que tout moteur parcourt vite : courte, lisible, sans groupe répété, ni renvoi, ni plus de deux répétitions sans borne. */
function plainPattern(pattern: unknown): boolean {
  if (typeof pattern !== "string" || pattern.length > 200) return false
  try {
    new RegExp(pattern, "u")
  } catch {
    return false
  }
  if (/\\[1-9k]/.test(pattern)) return false
  // Sans ses caractères échappés ni ses classes : ne reste que la structure.
  const structure = pattern.replace(/\\./g, "x").replace(/\[[^\]]*\]/g, "x")
  if (/\(\?[=!<]|\)[*+{?]/.test(structure)) return false
  return (structure.match(/[*+]|\{\d+,\d*\}/g) ?? []).length <= 2
}

/** Une borne exclusive d'OpenAPI 3.0 (un booléen à côté de `minimum`) écrite comme JSON Schema 2020-12 l'attend. */
function withNumericBounds(schema: Record<string, unknown>): Record<string, unknown> {
  const out = { ...schema }
  for (const [exclusive, bound] of [["exclusiveMinimum", "minimum"], ["exclusiveMaximum", "maximum"]] as const) {
    if (typeof out[exclusive] !== "boolean") continue
    if (out[exclusive] === true && typeof out[bound] === "number") {
      out[exclusive] = out[bound]
      delete out[bound]
    } else delete out[exclusive]
  }
  return out
}

/** Un schéma réduit aux mots connus : ni référence, ni identifiant, ni expression régulière coûteuse. */
export function plainSchema(schema: unknown): unknown {
  if (!isJsonObject(schema)) return typeof schema === "boolean" ? schema : {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(withNumericBounds(schema))) {
    if (key === "required") {
      if (Array.isArray(value)) out.required = [...new Set(value.filter((name) => typeof name === "string"))]
    } else if (PLAIN.has(key)) out[key] = value
    else if (key === "pattern" && plainPattern(value)) out.pattern = value
    else if (NESTED.has(key)) out[key] = plainSchema(value)
    else if (LISTED.has(key) && Array.isArray(value) && value.length > 0) out[key] = value.map(plainSchema)
    else if (key === "properties" && isJsonObject(value)) out.properties = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, plainSchema(item)]))
  }
  return out
}

/** Le validateur d'un import : un schéma qui ne se compile pas est une erreur de la fonction qui le porte, jamais un échec de tout le document. */
export function importCompiler(): SchemaCompiler {
  const compile = schemaCompiler()
  return (schema) => {
    try {
      return compile(schema)
    } catch {
      return () => [{ instancePath: "", keyword: "schema", message: "the input is not a valid JSON Schema" }]
    }
  }
}
