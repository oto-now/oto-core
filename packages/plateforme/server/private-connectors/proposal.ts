// Ce que l'écran propose d'après un document OpenAPI (`connecteurs-prives.md` § Création à l'écran) : le nom, l'adresse et
// l'authentification, puis chaque fonction, jugée seule, et ce qui a été écarté. La conversion est celle de la lib
// (`fromOpenApi`) ; ce module la borne (`openapi-bounds.ts`), compose l'exemple qui manque et rapproche les fonctions déjà
// servies. Défaut prudent : une lecture sans problème est cochée, une écriture jamais. Sans ce module, une personne
// relirait la définition à la main. Rien n'est écrit, et rien de ce qui est rendu ici ne fait foi : l'enregistrement
// rejuge tout.
import { isDeepStrictEqual } from "node:util"
import { fromOpenApi, OpenAPIRefused, validate, type SchemaCompiler } from "@otomata_tech/connectors/custom-api"
import { privateConnectorDraftSchema, type ConnectorProblem, type PrivateConnectorDraft, type PrivateConnectorProposal, type ProposedFunction, type SkippedOperation } from "../../schemas/private-connectors"
import { hostAgreement } from "../catalog/connector-source"
import { termsDomain } from "../connectors/connector-terms"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import { classed } from "./draft"
import { callKey, callOf, classProblem } from "./function-classes"
import { boundedDocument, expandedOperations, importCompiler, plainSchema, TooMuchWork } from "./openapi-bounds"
import { queryArraysOf, withServerAddress } from "./openapi-reading"
import { workBudget, type WorkBudget } from "./work-budget"

type Json = Record<string, unknown>

/** La longueur d'un espace servi (`custom_…`) proposé d'après un titre. */
const NAMESPACE_MAX = 40
/** Au plus, les opérations écartées rendues à l'écran, et les problèmes d'une fonction. */
const SKIPPED_SHOWN = 200
const PROBLEMS_SHOWN = 10
/** Au plus, en caractères, un nom servi (`custom_….<nom>`). */
const SERVED_NAME_MAX = 64
/** Au plus, les fonctions proposées, et celles que porte un connecteur : au-delà, une lecture n'est plus cochée d'office. */
const PROPOSED_MAX = 300
const CONNECTOR_FUNCTIONS_MAX = 100
/** Le code d'une opération au-delà de ce qui se propose, celui de la lib. */
const TOO_MANY = "openapi_too_many_operations"
/** Un connecteur sans rien à juger, au nom le plus court : une fonction se juge seule, le connecteur au contrôle à blanc. */
const WITNESS = {
  name: "custom_w", label: "Witness", namespace: "custom_w", version: "1.0.0", api_version: "1", base_url: "https://example.com",
  auth: { kind: "none" }, modes: ["byo_user"], query_arrays: "repeat", errors: [{ status: 404, code: "not_found", retryable: false, message: "Not found." }],
}

/** Le connecteur servi dont une nouvelle version part : sa définition et sa version. */
export type ServedDefinition = { document: Json; version: number }

const refusal = (reason: string, message: string) => new PlatformError("invalid_arguments", `${message} Nothing was saved.`, { reason })

const asObject = (value: unknown): Json => (isJsonObject(value) ? value : {})
const textOf = (value: unknown): string => (typeof value === "string" ? value : "")

/** Les problèmes d'une fonction : le profil, puis sa classe ; le reste se juge au contrôle à blanc, sur le connecteur entier. */
function problemsOf(fn: Json, compile: SchemaCompiler): ConnectorProblem[] {
  const profile: ConnectorProblem[] = validate({ connector: WITNESS, functions: [fn] }, compile).map(({ code, path, message, rule }) => ({ code, path, message, ...(rule ? { rule } : {}) }))
  const ofClass = classProblem(fn)
  return [...profile, ...(ofClass ? [ofClass] : [])]
    .slice(0, PROBLEMS_SHOWN)
    .map((found) => ({ ...found, path: found.path.replace(/^functions(?:\.0)?\.?/, "") }))
}

const FORMATS: Readonly<Record<string, string>> = { date: "2026-01-31", "date-time": "2026-01-31T09:00:00Z", email: "name@example.com", uri: "https://example.com", uuid: "3f2b8c1e-5a47-4d0b-9c36-1e7a90d4b2f8" }

/** Une valeur plausible d'un schéma : son exemple, sa première valeur admise, sinon la plus simple de son type ; les seuls champs obligatoires d'un objet. */
function sampleOf(schema: unknown): unknown {
  const node = asObject(schema)
  if (Array.isArray(node.examples) && node.examples.length > 0) return node.examples[0]
  for (const key of ["default", "const"]) if (Object.hasOwn(node, key)) return node[key]
  if (Array.isArray(node.enum) && node.enum.length > 0) return node.enum[0]
  if (Array.isArray(node.allOf) && node.allOf.length > 0) {
    const parts = node.allOf.map(sampleOf)
    return parts.every(isJsonObject) ? Object.assign({}, ...parts) : parts[0]
  }
  const branch = [node.oneOf, node.anyOf].find((list) => Array.isArray(list) && list.length > 0)
  if (Array.isArray(branch)) return sampleOf(branch[0])
  const type = Array.isArray(node.type) ? node.type[0] : node.type
  if (type === "integer" || type === "number") return typeof node.minimum === "number" ? node.minimum : 1
  if (type === "boolean") return true
  if (type === "array") return node.minItems ? [sampleOf(node.items)] : []
  if (type === "object" || isJsonObject(node.properties)) {
    const properties = asObject(node.properties)
    return Object.fromEntries((Array.isArray(node.required) ? node.required : []).map((name: string) => [name, sampleOf(properties[name])]))
  }
  return FORMATS[textOf(node.format)] ?? "example"
}

const accepts = (compile: SchemaCompiler, input: Json, value: unknown) => compile(input)(value).length === 0

/** Les exemples que l'entrée accepte ; aucun : un exemple composé d'après elle, s'il est accepté. */
function withExample(fn: Json, compile: SchemaCompiler): { fn: Json; composed: boolean } {
  const input = asObject(fn.input)
  const kept = (Array.isArray(fn.examples) ? fn.examples : []).filter((example) => accepts(compile, input, asObject(example).input))
  if (kept.length > 0) return { fn: { ...fn, examples: kept }, composed: false }
  const sample = sampleOf(input)
  if (!accepts(compile, input, sample)) return { fn: { ...fn, examples: undefined }, composed: false }
  return { fn: { ...fn, examples: [{ title: "Example", input: sample }] }, composed: true }
}

/** Les clés sans valeur retirées, comme le JSON que le navigateur renverra. */
const compact = (fn: Json): Json => Object.fromEntries(Object.entries(fn).filter(([, value]) => value !== undefined))

/** `name` en `max` caractères au plus, ou le premier `name_2`, `name_3`… que `taken` n'a pas. */
function freeName(name: string, taken: ReadonlySet<string>, max: number): string {
  const cut = (length: number) => name.slice(0, length).replace(/_+$/, "")
  let free = cut(max)
  for (let n = 2; taken.has(free); n++) free = `${cut(max - 4)}_${n}`
  return free
}

/** Le problème de classe d'une fonction servie : le reste de sa définition a déjà été accepté. */
const servedProblems = (fn: Json): ConnectorProblem[] => [classProblem(fn)].filter((found) => found !== null)

/** Ce que la proposition emploie d'une fonction à l'autre. */
type Work = { compile: SchemaCompiler; budget: WorkBudget }

/** Une fonction complétée de son exemple, et jugée ; son entrée n'est compilée qu'une fois, gardée par `compile`. */
function judged(fn: Json, compile: SchemaCompiler) {
  const { fn: exemplified, composed } = withExample(fn, compile)
  const definition = compact(exemplified)
  return { definition, exampleComposed: composed, problems: problemsOf(definition, compile) }
}

/** Une fonction du document que le temps ne laisse pas juger. */
function leftOut(fn: Json): SkippedOperation {
  return { path: textOf(asObject(fn.call).path), method: callOf(fn).method, code: TOO_MANY }
}

/** Une fonction servie, son appel repris de `found` quand le document décrit encore la même opération. */
async function servedFunction(stored: Json, found: Json | undefined, { compile, budget }: Work): Promise<{ proposed: ProposedFunction; skipped: SkippedOperation[] }> {
  // Une version enregistrée avant la règle des classes : une suppression prend ici la sienne, comme à l'enregistrement.
  const fn = callOf(stored).method === "DELETE" ? classed(stored) : stored
  const asServed = { definition: fn, checked: true, exampleComposed: false, problems: servedProblems(fn) }
  if (!found) return { proposed: { ...asServed, state: "absent" }, skipped: [] }
  const next = { ...fn, input: found.input, call: { ...asObject(fn.call), ...asObject(found.call) } }
  if (isDeepStrictEqual(next, fn)) return { proposed: { ...asServed, state: "served" }, skipped: [] }
  // Sans temps pour la juger, elle reste telle qu'elle est servie : l'écarter la retirerait du connecteur.
  if (!(await budget.next())) return { proposed: { ...asServed, state: "served" }, skipped: [leftOut(found)] }
  return { proposed: { ...judged(next, compile), servedInput: asObject(fn.input), state: "changed", checked: true }, skipped: [] }
}

/**
 * Les fonctions proposées : celles du connecteur servi d'abord, à leur nom, leur texte et leur classe, leur appel repris du
 * document quand il décrit encore la même opération ; puis celles que le document ajoute, tant qu'il reste du temps.
 */
async function proposedFunctions(candidates: Json[], { served, namespace }: { served: Json[]; namespace: string }, work: Work): Promise<{ functions: ProposedFunction[]; skipped: SkippedOperation[] }> {
  const left = new Map(candidates.map((fn) => [callKey(fn), fn]))
  const functions: ProposedFunction[] = []
  const skipped: SkippedOperation[] = []
  for (const stored of served) {
    const found = await servedFunction(stored, left.get(callKey(stored)), work)
    left.delete(callKey(stored))
    functions.push(found.proposed)
    skipped.push(...found.skipped)
  }
  const names = new Set(served.map((fn) => textOf(fn.name)))
  let checked = functions.length
  for (const fn of left.values()) {
    if (!(await work.budget.next())) {
      skipped.push(leftOut(fn))
      continue
    }
    const name = freeName(textOf(fn.name), names, SERVED_NAME_MAX - namespace.length - 1)
    names.add(name)
    const found = judged({ ...fn, name }, work.compile)
    const offered = fn.class === "read" && found.problems.length === 0 && checked < CONNECTOR_FUNCTIONS_MAX
    if (offered) checked += 1
    functions.push({ ...found, state: "new", checked: offered })
  }
  return { functions, skipped }
}

/** Le document par parts de 100 opérations, ce que la lib convertit en une fois ; au moins une part. */
function partsOf(document: Json): [Json, ...Json[]] {
  const parts: Json[] = []
  let paths: [string, unknown][] = []
  let count = 0
  for (const [path, item] of Object.entries(asObject(document.paths))) {
    const size = Object.keys(asObject(item)).length
    if (count + size > CONNECTOR_FUNCTIONS_MAX) {
      parts.push({ ...document, paths: Object.fromEntries(paths) })
      paths = []
      count = 0
    }
    paths.push([path, item])
    count += size
  }
  const [first, ...others] = [...parts, { ...document, paths: Object.fromEntries(paths) }]
  return [first, ...others]
}

type Converted = { connector: Json; problems: ConnectorProblem[]; candidates: { function: Json }[]; skipped: SkippedOperation[] }

/** Les opérations d'une part qui n'est plus convertie. */
const beyond = (part: Json): SkippedOperation[] =>
  Object.entries(asObject(part.paths)).flatMap(([path, item]) => Object.keys(asObject(item)).map((method) => ({ path, method: method.toUpperCase(), code: TOO_MANY })))

/** La conversion de la lib sur un document borné ; tout échec est un refus qui n'en dit pas le contenu. */
async function converted(document: Json, budget: WorkBudget): Promise<Converted> {
  try {
    const [first, ...others] = partsOf(document)
    // Rien ne se compile ici : l'exemple du document est gardé tel quel, puis jugé avec sa fonction (`withExample`).
    const convert = (part: Json): Converted => fromOpenApi(part, { compile: () => () => [] })
    const out = convert(first)
    for (const part of others) {
      const found = out.candidates.length < PROPOSED_MAX && (await budget.next()) ? convert(part) : { candidates: [], skipped: beyond(part) }
      out.candidates.push(...found.candidates)
      out.skipped.push(...found.skipped)
    }
    return out
  } catch (error) {
    if (error instanceof OpenAPIRefused) throw refusal("document_not_openapi", "The document is neither OpenAPI 3 nor Swagger 2.0.")
    console.error(`[platform] private connectors: an OpenAPI document could not be converted (${error instanceof Error ? error.name : "error"})`)
    throw refusal("document_unreadable", "The document could not be converted.")
  }
}

function expanded(document: Json) {
  try {
    return expandedOperations(document)
  } catch (error) {
    if (error instanceof TooMuchWork) throw refusal("document_too_complex", "The document has too many references to follow.")
    throw error
  }
}

/** Les conditions du service : celles de la version servie, sinon l'adresse que donne le document, si elle est admise. */
function termsOf(document: Json, served: ServedDefinition | null): PrivateConnectorDraft["terms"] {
  const kept = served ? asObject(asObject(served.document.connector).terms) : {}
  const address = served ? kept.url : asObject(document.info).termsOfService
  const { data } = privateConnectorDraftSchema.shape.terms.safeParse("none" in kept ? { none: kept.none } : { url: address })
  return data && "url" in data && termsDomain(data.url) === null ? undefined : data
}

/** Le nom, l'adresse et l'authentification proposés ; ceux du connecteur servi pour une nouvelle version. */
function draftOf(connector: Json, served: ServedDefinition | null): PrivateConnectorProposal["draft"] {
  const from = served ? asObject(served.document.connector) : connector
  return {
    namespace: served ? textOf(from.name) : textOf(from.name).slice(0, NAMESPACE_MAX).replace(/_+$/, ""),
    label: textOf(from.label),
    base_url: textOf(from.base_url),
    api_version: textOf(connector.api_version) || textOf(from.api_version),
    auth: asObject(from.auth),
  }
}

/** Ce que l'écran propose de `raw`, un document de profondeur bornée ; `served` : le connecteur dont c'est une nouvelle version ; `address` : où il a été lu ; `budget` : le temps de travail permis. */
export async function proposalOf(raw: Json, served: ServedDefinition | null, address: string | null = null, budget: WorkBudget = workBudget()): Promise<PrivateConnectorProposal> {
  const bounded = boundedDocument(raw)
  if (!bounded) throw refusal("document_too_complex", "The document has too many values.")
  const { document, heavy, parameters } = expanded(withServerAddress(bounded, address))
  const { connector, problems, candidates, skipped } = await converted(document, budget)
  const plain = candidates.map(({ function: fn }) => ({ ...fn, input: plainSchema(fn.input) }))
  const servedFunctions = served && Array.isArray(served.document.functions) ? served.document.functions.filter(isJsonObject) : []
  const servedArrays = served ? privateConnectorDraftSchema.shape.query_arrays.safeParse(asObject(served.document.connector).query_arrays).data : undefined
  const arrays = servedArrays ?? queryArraysOf(parameters, "swagger" in document)
  const draft = draftOf(connector, served)
  const terms = termsOf(document, served)
  const proposed = await proposedFunctions(plain, { served: servedFunctions, namespace: draft.namespace }, { compile: importCompiler(), budget })
  const left: SkippedOperation[] = [...heavy, ...skipped.map(({ path, method, code }) => ({ path, method, code })), ...proposed.skipped]
  return {
    draft: { ...draft, ...(terms === undefined ? {} : { terms }), ...(arrays === undefined ? {} : { query_arrays: arrays }) },
    termsAsked: hostAgreement() !== null,
    base: served?.version ?? null,
    problems: served ? [] : problems.map(({ code, path, message }) => ({ code, path, message })),
    functions: proposed.functions,
    skipped: left.slice(0, SKIPPED_SHOWN),
    skippedTotal: left.length,
  }
}
