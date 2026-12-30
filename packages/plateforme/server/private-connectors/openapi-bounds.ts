// Les bornes d'un document OpenAPI avant et pendant sa conversion (`connecteurs-prives.md` § Création à l'écran) : c'est une
// donnée écrite par un tiers, dont la conversion développe les références et compile les schémas. Ses textes sont coupés et
// leurs caractères invisibles retirés, chaque opération est développée dans une borne de valeurs, tout le document dans une
// autre, et un schéma n'est compilé que réduit à des mots connus, sans expression régulière coûteuse. Sans ce module,
// la conversion travaillerait sans borne.
import type { SchemaCompiler } from "@otomata_tech/connectors/custom-api"
import { schemaCompiler } from "../host-api/document"
import { isJsonObject } from "../json"

/** Au plus, les valeurs d'un document. */
const DOCUMENT_VALUES_MAX = 500_000
/** Au plus, en caractères, un texte du document, et un nom (clé, `operationId`, titre). */
const TEXT_MAX = 2_000
const NAME_MAX = 200
/** Au plus, les valeurs d'une opération, ses références développées, et celles de toutes les opérations gardées. */
const OPERATION_VALUES_MAX = 3_000
const OPERATIONS_VALUES_MAX = 200_000
/** Au plus, les opérations développées, et les valeurs parcourues pour tout le document, opérations écartées comprises. */
const OPERATIONS_MAX = 1_000
const WORK_MAX = 4_000_000
/** Au plus, les références suivies l'une dans l'autre. */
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

/** Une référence écrite dans une adresse (`%20`) ; mal écrite, elle reste telle quelle. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** Où mène une référence interne au document ; `undefined` : nulle part, ou hors de lui. */
function targetOf(document: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined
  let target: unknown = document
  for (const raw of ref.slice(2).split("/")) {
    const written = raw.replaceAll("~1", "/").replaceAll("~0", "~")
    if (typeof target !== "object" || target === null) return undefined
    const part = Object.hasOwn(target, written) ? written : decoded(raw).replaceAll("~1", "/").replaceAll("~0", "~")
    if (!Object.hasOwn(target, part)) return undefined
    // Un objet ou un tableau JSON, dont `part` est une clé propre.
    target = (target as Record<string, unknown>)[part]
  }
  return target
}

/** Le travail d'un document dépasse sa borne ; dit en clair par `proposal.ts`. */
export class TooMuchWork extends Error {}
/** Une opération dépasse la sienne : elle seule est écartée. */
class OperationTooLarge extends Error {}

/** Les mots dont la valeur est une donnée, jamais un schéma : une clé `$ref` n'y est pas une référence à suivre. */
const DATA = new Set(["example", "examples", "default", "enum", "const"])

/**
 * Les valeurs d'une opération, ses références développées. Une référence qui revient sur elle-même, ou trop profonde, se
 * coupe : il n'en reste que le type et la description, qui admettent toute valeur de ce type. Le travail se compte en
 * valeurs parcourues, dans la borne de l'opération et dans celle du document : une référence répétée se paie à chaque fois,
 * et le nombre de clés d'un objet, lu une fois, écarte un objet trop large avant de le parcourir.
 */
function expander(document: Record<string, unknown>) {
  const widths = new WeakMap<object, number>()
  let work = WORK_MAX
  let left = 0
  const spend = (count: number) => {
    work -= count
    left -= count
    if (work < 0) throw new TooMuchWork()
    if (left < 0) throw new OperationTooLarge()
  }
  const widthOf = (node: object): number => {
    const width = widths.get(node) ?? (Array.isArray(node) ? node.length : Object.keys(node).length)
    widths.set(node, width)
    return width
  }
  const cut = (target: unknown): Record<string, unknown> =>
    isJsonObject(target) ? Object.fromEntries(["type", "description"].flatMap((key) => (typeof target[key] === "string" ? [[key, target[key]]] : []))) : {}

  /** Le nœud où mène une chaîne de références, et celles suivies pour y arriver ; une référence qui ne mène nulle part reste. */
  const followed = (node: unknown, stack: readonly unknown[]): { node: unknown; stack: readonly unknown[]; cut: boolean } => {
    let at = node
    let trail = stack
    while (isJsonObject(at) && typeof at.$ref === "string") {
      spend(1 + Math.ceil(at.$ref.length / 100))
      const target = targetOf(document, at.$ref)
      if (target === undefined) return { node: at, stack: trail, cut: false }
      if (trail.includes(target) || trail.length >= REFERENCES_MAX) return { node: cut(target), stack: trail, cut: true }
      trail = [...trail, target]
      at = target
    }
    return { node: at, stack: trail, cut: false }
  }

  const copy = (node: unknown): void => {
    spend(1)
    if (typeof node !== "object" || node === null) return
    if (widthOf(node) > left) throw new OperationTooLarge()
    for (const child of Object.values(node)) copy(child)
  }

  /** `named` : les clés de `node` sont des noms (`properties`), pas des mots du format. */
  const expand = (node: unknown, stack: readonly unknown[], named = false): unknown => {
    spend(1)
    if (typeof node !== "object" || node === null) return node
    const found = named ? { node, stack, cut: false } : followed(node, stack)
    if (found.cut || typeof found.node !== "object" || found.node === null) return found.node
    if (widthOf(found.node) > left) throw new OperationTooLarge()
    if (Array.isArray(found.node)) return found.node.map((item) => expand(item, found.stack))
    if (typeof (found.node as Record<string, unknown>).$ref === "string" && !named) return found.node
    return Object.fromEntries(
      Object.entries(found.node).map(([key, value]) => {
        if (named || !DATA.has(key)) return [key, expand(value, found.stack, key === "properties" && !named)]
        copy(value)
        return [key, value]
      }),
    )
  }
  return {
    spend,
    /** Compte les clés d'un nœud avant de les lire toutes. */
    open: (node: object) => spend(widthOf(node)),
    /** Une opération dans sa borne ; `null` : trop lourde. */
    operation<T>(max: number, build: () => T): { value: T; size: number } | null {
      left = max
      try {
        const value = build()
        return { value, size: max - left }
      } catch (error) {
        if (error instanceof OperationTooLarge) return null
        throw error
      }
    },
    follow: (node: unknown) => followed(node, []),
    expand: (node: unknown) => expand(node, []),
  }
}

export type HeavyOperation = { path: string; method: string; code: string }
const METHODS = new Set(["get", "post", "put", "patch", "delete"])
/** Des méthodes d'OpenAPI que la lib écarte en les nommant. */
const OTHER_METHODS = ["head", "options", "trace"]
const isJsonMedia = (media: string) => media.split(";")[0].trim() === "application/json" || media.endsWith("+json")

/** Les paramètres (nom et place) par lesquels le document envoie une clé : le compte la porte, jamais un argument. */
function keyParameters(document: Record<string, unknown>): ReadonlySet<string> {
  const components = isJsonObject(document.components) ? document.components : {}
  const schemes = "swagger" in document ? document.securityDefinitions : components.securitySchemes
  return new Set(Object.values(isJsonObject(schemes) ? schemes : {}).flatMap((scheme) => (isJsonObject(scheme) && scheme.type === "apiKey" ? [`${String(scheme.in)} ${String(scheme.name).toLowerCase()}`] : [])))
}

/** Le document dont chaque opération gardée est développée et allégée de ce que rien ne lit (réponses, extensions), et celles écartées. */
export function expandedOperations(document: Record<string, unknown>): { document: Record<string, unknown>; heavy: HeavyOperation[]; parameters: unknown[] } {
  const work = expander(document)
  const keys = keyParameters(document)
  const heavy: HeavyOperation[] = []
  const parameters: unknown[] = []
  let spent = 0
  let kept = 0

  const argumentsOf = (list: unknown): unknown => {
    const expanded = work.expand(list)
    if (!Array.isArray(expanded)) return expanded
    return expanded.filter((item) => !isJsonObject(item) || !keys.has(`${String(item.in)} ${String(item.name).toLowerCase()}`))
  }
  /** Le corps, réduit à son type de média JSON : les autres ne se lisent pas, la lib les écarte par leur nom. */
  const bodyOf = (node: unknown): unknown => {
    const body = work.follow(node).node
    if (!isJsonObject(body) || !isJsonObject(body.content)) return body
    work.open(body.content)
    const medias = Object.keys(body.content)
    const chosen = medias.find(isJsonMedia)
    return { content: chosen === undefined ? Object.fromEntries(medias.slice(0, 1).map((media) => [media, {}])) : { [chosen]: work.expand(body.content[chosen]) } }
  }
  const operationOf = (item: Record<string, unknown>, operation: Record<string, unknown>) => ({
    operationId: operation.operationId,
    summary: operation.summary,
    description: operation.description,
    // Celles du chemin d'abord : à même place et même nom, la lib garde la dernière, celle de l'opération.
    parameters: [item.parameters, operation.parameters].flatMap((list) => (list === undefined ? [] : argumentsOf(list))),
    requestBody: operation.requestBody === undefined ? undefined : bodyOf(operation.requestBody),
  })

  const pathOf = (path: string, node: unknown): [string, unknown] => {
    const item = work.operation(OPERATION_VALUES_MAX, () => {
      work.spend(1)
      return work.follow(node).node
    })?.value
    if (!isJsonObject(item) || typeof item.$ref === "string") return [path, item]
    const out: Record<string, unknown> = {}
    for (const method of [...METHODS, ...OTHER_METHODS]) {
      if (!Object.hasOwn(item, method)) continue
      const operation = item[method]
      if (!METHODS.has(method) || !isJsonObject(operation)) {
        out[method] = {}
        continue
      }
      const full = spent >= OPERATIONS_VALUES_MAX || kept >= OPERATIONS_MAX
      const built = full ? null : work.operation(OPERATION_VALUES_MAX, () => operationOf(item, operation))
      if (built === null) {
        heavy.push({ path, method: method.toUpperCase(), code: full ? "openapi_too_many_operations" : "openapi_operation_too_large" })
        continue
      }
      spent += built.size
      kept += 1
      parameters.push(...built.value.parameters)
      out[method] = built.value
    }
    return [path, out]
  }
  const paths = Object.entries(isJsonObject(document.paths) ? document.paths : {}).map(([path, node]) => pathOf(path, node))
  return { document: { ...document, paths: Object.fromEntries(paths) }, heavy, parameters }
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
  // `schemaCompiler` garde ce qui se compile ; un échec se garde ici, pour ne pas être recommencé.
  const failed = new WeakSet<object>()
  const unreadable = () => [{ instancePath: "", keyword: "schema", message: "the input is not a valid JSON Schema" }]
  return (schema) => {
    if (isJsonObject(schema) && failed.has(schema)) return unreadable
    try {
      return compile(schema)
    } catch {
      if (isJsonObject(schema)) failed.add(schema)
      return unreadable
    }
  }
}
