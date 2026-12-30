// Ce que l'écran propose d'après un document OpenAPI (`connecteurs-prives.md` § Création à l'écran) : le nom, l'adresse et
// l'authentification, puis chaque fonction, jugée seule, et ce qui a été écarté. La conversion est celle de la lib
// (`fromOpenApi`) ; ce module la borne (`openapi-bounds.ts`), compose l'exemple qui manque et rapproche les fonctions déjà
// servies. Défaut prudent : une lecture sans problème est cochée, une écriture jamais. Sans ce module, une personne
// relirait la définition à la main. Rien n'est écrit, et rien de ce qui est rendu ici ne fait foi : l'enregistrement
// rejuge tout.
import { isDeepStrictEqual } from "node:util"
import { fromOpenApi, OpenAPIRefused, validate, type SchemaCompiler } from "@otomata_tech/connectors/custom-api"
import type { ConnectorProblem, PrivateConnectorProposal, ProposedFunction, SkippedOperation } from "../../schemas/private-connectors"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import { boundedDocument, importCompiler, plainSchema, withoutHeavyOperations } from "./openapi-bounds"

type Json = Record<string, unknown>

/** La longueur d'un espace servi (`custom_…`) proposé d'après un titre. */
const NAMESPACE_MAX = 40
/** Au plus, les opérations écartées rendues à l'écran, et les problèmes d'une fonction. */
const SKIPPED_SHOWN = 200
const PROBLEMS_SHOWN = 10
/** Un connecteur sans rien à juger : une fonction se juge seule, le connecteur au contrôle à blanc. */
const WITNESS = {
  name: "custom_witness", label: "Witness", namespace: "custom_witness", version: "1.0.0", api_version: "1", base_url: "https://example.com",
  auth: { kind: "none" }, modes: ["byo_user"], errors: [{ status: 404, code: "not_found", retryable: false, message: "Not found." }],
}

/** Le connecteur servi dont une nouvelle version part : sa définition et sa version. */
export type ServedDefinition = { document: Json; version: number }

const refusal = (reason: string, message: string) => new PlatformError("invalid_arguments", `${message} Nothing was saved.`, { reason })

const asObject = (value: unknown): Json => (isJsonObject(value) ? value : {})
const textOf = (value: unknown): string => (typeof value === "string" ? value : "")

function problemsOf(fn: Json, compile: SchemaCompiler): ConnectorProblem[] {
  return validate({ connector: WITNESS, functions: [fn] }, compile)
    .slice(0, PROBLEMS_SHOWN)
    .map(({ code, path, message, rule }) => ({ code, path: path.replace(/^functions(?:\.0)?\.?/, ""), message, ...(rule ? { rule } : {}) }))
}

const FORMATS: Readonly<Record<string, string>> = { date: "2026-01-31", "date-time": "2026-01-31T09:00:00Z", email: "name@example.com", uri: "https://example.com", uuid: "3f2b8c1e-5a47-4d0b-9c36-1e7a90d4b2f8" }

/** Une valeur plausible d'un schéma : son exemple, sa première valeur admise, sinon la plus simple de son type ; les seuls champs obligatoires d'un objet. */
function sampleOf(schema: unknown): unknown {
  const node = asObject(schema)
  if (Array.isArray(node.examples) && node.examples.length > 0) return node.examples[0]
  for (const key of ["default", "const"]) if (Object.hasOwn(node, key)) return node[key]
  if (Array.isArray(node.enum) && node.enum.length > 0) return node.enum[0]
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

const callKey = (fn: Json): string => {
  const call = asObject(fn.call)
  // Le nom d'un argument de chemin peut différer d'une version à l'autre, sa place non.
  return `${textOf(call.method)} ${textOf(call.path).replace(/\{[^{}]*\}/g, "{}")}`
}

/** `name`, ou le premier `name_2`, `name_3`… que `taken` n'a pas. */
function freeName(name: string, taken: ReadonlySet<string>): string {
  let free = name
  for (let n = 2; taken.has(free); n++) free = `${name.slice(0, 58)}_${n}`
  return free
}

/**
 * Les fonctions proposées : celles du connecteur servi d'abord, à leur nom, leur texte et leur classe, leur appel repris du
 * document quand il décrit encore la même opération ; puis celles que le document ajoute.
 */
function proposedFunctions(candidates: Json[], served: Json[], compile: SchemaCompiler): ProposedFunction[] {
  const left = new Map(candidates.map((fn) => [callKey(fn), fn]))
  const kept = served.map((fn): ProposedFunction => {
    const found = left.get(callKey(fn))
    if (!found) return { definition: fn, state: "absent", checked: true, exampleComposed: false, problems: problemsOf(fn, compile) }
    left.delete(callKey(fn))
    const next = { ...fn, input: found.input, call: { ...asObject(fn.call), ...asObject(found.call) } }
    if (isDeepStrictEqual(next, fn)) return { definition: fn, state: "served", checked: true, exampleComposed: false, problems: [] }
    const { fn: exemplified, composed } = withExample(next, compile)
    const definition = compact(exemplified)
    return { definition, state: "changed", checked: true, exampleComposed: composed, problems: problemsOf(definition, compile) }
  })
  const names = new Set(served.map((fn) => textOf(fn.name)))
  const added = [...left.values()].map((fn): ProposedFunction => {
    const name = freeName(textOf(fn.name), names)
    names.add(name)
    const { fn: exemplified, composed } = withExample({ ...fn, name }, compile)
    const definition = compact(exemplified)
    const problems = problemsOf(definition, compile)
    return { definition, state: "new", checked: fn.class === "read" && problems.length === 0, exampleComposed: composed, problems }
  })
  return [...kept, ...added]
}

/** La conversion de la lib sur un document borné ; tout échec est un refus qui n'en dit pas le contenu. */
function converted(document: Json, compile: SchemaCompiler) {
  try {
    // Un schéma n'est compilé que réduit à ses mots connus.
    return fromOpenApi(document, { compile: (schema) => compile(plainSchema(schema) as Json) })
  } catch (error) {
    if (error instanceof OpenAPIRefused) throw refusal("document_not_openapi", "The document is neither OpenAPI 3 nor Swagger 2.0.")
    console.error(`[platform] private connectors: an OpenAPI document could not be converted (${error instanceof Error ? error.name : "error"})`)
    throw refusal("document_unreadable", "The document could not be converted.")
  }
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

/** Ce que l'écran propose de `raw`, un document de profondeur bornée ; `served` : le connecteur dont c'est une nouvelle version. */
export function proposalOf(raw: Json, served: ServedDefinition | null): PrivateConnectorProposal {
  const bounded = boundedDocument(raw)
  if (!bounded) throw refusal("document_too_complex", "The document has too many values.")
  const { document, heavy } = withoutHeavyOperations(bounded)
  const compile = importCompiler()
  const { connector, problems, candidates, skipped } = converted(document, compile)
  const plain = candidates.map(({ function: fn }: { function: Json }) => ({ ...fn, input: plainSchema(fn.input) }))
  const servedFunctions = served && Array.isArray(served.document.functions) ? served.document.functions.filter(isJsonObject) : []
  const left: SkippedOperation[] = [...heavy, ...skipped.map(({ path, method, code }: SkippedOperation) => ({ path, method, code }))]
  return {
    draft: draftOf(connector, served),
    base: served?.version ?? null,
    problems: served ? [] : problems.map(({ code, path, message }: ConnectorProblem) => ({ code, path, message })),
    functions: proposedFunctions(plain, servedFunctions, compile),
    skipped: left.slice(0, SKIPPED_SHOWN),
    skippedTotal: left.length,
  }
}
