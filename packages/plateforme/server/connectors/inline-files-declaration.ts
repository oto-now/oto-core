// La déclaration d'un fichier encodé dans un corps JSON (`connecteurs-et-comptes.md` § Fichiers dans un corps JSON ;
// `connectors : docs/conception/fichiers.md` § Un fichier dans un corps JSON) : `request.inlineFiles` contrôlé comme la
// règle 29 de la fabrique, avec ses codes et dans leur ordre, puis la place de ses arguments. Sans ce module, une fonction
// mal décrite enverrait au tiers l'identifiant d'un fichier à la place du fichier.
import { isJsonObject } from "../json"
import { bodyArgument } from "./body-argument"
import { bodyArguments } from "./body-table"
import type { ConnectorFunctionDefinition } from "./definition"
import type { ConnectorInlineFiles, InlineItem } from "./inline-files-type"

/** Les marqueurs d'un fichier : son nom et son type chez l'hôte, ses octets en base64 standard. */
const FILE_MARKERS = ["{name}", "{type}", "{base64}"]
/** Le plafond du total des octets décodés des fichiers d'un argument, et de tous ceux d'un appel : 25 Mio. */
const INLINE_MAX_BYTES = 26_214_400
const METHODS = ["POST", "PUT", "PATCH"]
const MIME = /^[a-z0-9]+\/[a-z0-9.+-]+$/
const MARKER = /\{[^{}]*\}/

const itemShaped = (item: unknown): item is InlineItem => isJsonObject(item) && Object.values(item).every((value) => ["string", "number", "boolean"].includes(typeof value))

/** Un gabarit qui porte `marker` une fois, chaque texte une constante sans marqueur ou exactement l'un de `markers`. */
function templated(item: InlineItem, marker: string, markers: readonly string[]): boolean {
  const values = Object.values(item)
  return values.filter((value) => value === marker).length === 1 && values.every((value) => typeof value !== "string" || markers.includes(value) || !MARKER.test(value))
}

/** La forme : une table non vide d'arguments, chacun aux seuls champs connus ; une clé inconnue refuse la fonction. */
function shapeProblem(fn: ConnectorFunctionDefinition, declared: unknown): string | null {
  const where = `${fn.name}: request.inlineFiles`
  if (!isJsonObject(declared) || Object.keys(declared).length === 0) return `${where} must map at least one argument to its item.`
  for (const [argument, spec] of Object.entries(declared)) {
    if (!isJsonObject(spec)) return `${where} ${argument} must be an object.`
    const unknown = Object.keys(spec).find((key) => !["item", "first", "types", "maxBytes"].includes(key))
    if (unknown !== undefined) return `${where} ${argument}: unknown field ${unknown}: this package does not execute it, so the function is refused.`
    const { first } = spec
    const firstShaped = first === undefined || (isJsonObject(first) && Object.keys(first).length === 2 && typeof first.argument === "string" && itemShaped(first.item))
    const { types } = spec
    const typesShaped = types === undefined || (Array.isArray(types) && types.length > 0 && types.every((type) => typeof type === "string" && MIME.test(type)))
    if (!itemShaped(spec.item) || !firstShaped || !typesShaped || !Number.isInteger(spec.maxBytes)) {
      return `${where} ${argument} needs item (constants and markers), an integer maxBytes, first, when given, as { argument, item }, and types, when given, as a list of MIME types.`
    }
  }
  return null
}

const propertyOf = (fn: ConnectorFunctionDefinition, argument: string): Record<string, unknown> => {
  const property = isJsonObject(fn.schema.properties) ? fn.schema.properties[argument] : undefined
  return isJsonObject(property) ? property : {}
}

/** Un identifiant de fichier, ou une liste d'identifiants bornée. */
function fileTyped(property: Record<string, unknown>): boolean {
  return property.type === "string" || (property.type === "array" && isJsonObject(property.items) && property.items.type === "string" && Number.isInteger(property.maxItems))
}

/** Les refus de la règle 29, dans son ordre : le premier argument en faute, le code, la raison. */
function ruleProblem(fn: ConnectorFunctionDefinition, declared: ConnectorInlineFiles): string | null {
  const spec = fn.request
  const entries = Object.entries(declared)
  const required = Array.isArray(fn.schema.required) ? fn.schema.required : []
  const refused = (argument: string, reason: string, code: string) => `${fn.name}: request.inlineFiles ${argument} ${reason} (${code}).`
  const placed = [...bodyArguments(spec), bodyArgument(spec)]
  const [first] = entries[0]
  const out = entries.find(([argument]) => !placed.includes(argument))
  if (out) return refused(out[0], "is placed neither in the body map nor as the whole body: a file encoded in JSON goes in the body", "inline_file_not_placed")
  if (spec.files !== undefined) return refused(first, "goes in a JSON body, never beside file parts (files)", "inline_file_multipart")
  if (!METHODS.includes(spec.method)) return refused(first, `needs a method that sends a body (${METHODS.join(", ")}), not ${spec.method}`, "inline_file_method")
  if (fn.pagination !== undefined) return refused(first, "is sent once: a function that sends files is not paginated", "inline_file_paginated")
  const mistyped = entries.find(([argument]) => !fileTyped(propertyOf(fn, argument)) || spec.encode?.[argument] !== undefined)
  if (mistyped) return refused(mistyped[0], "must be the id of a file (type string) or a list of ids bounded by maxItems, never encoded", "inline_file_argument_type")
  const untemplated = entries.find(([, one]) => !templated(one.item, "{base64}", FILE_MARKERS))
  if (untemplated) return refused(untemplated[0], `needs an item that holds {base64} exactly once, each other text a constant or exactly one of ${FILE_MARKERS.join(", ")}`, "inline_file_template")
  const headless = entries.find(([argument, one]) => {
    if (one.first === undefined) return false
    const text = one.first.argument
    const typed = propertyOf(fn, text).type === "string" && propertyOf(fn, argument).type === "array"
    return !typed || !required.includes(text) || !required.includes(argument) || !templated(one.first.item, "{value}", ["{value}"])
  })
  if (headless) return refused(headless[0], "needs, with first, a required text before a required list of files, and an item that holds {value} exactly once", "inline_file_first")
  const unbounded = entries.find(([, one]) => one.maxBytes < 1 || one.maxBytes > INLINE_MAX_BYTES)
  if (unbounded) return refused(unbounded[0], `needs maxBytes from 1 to ${INLINE_MAX_BYTES} (25 MiB)`, "inline_file_max_bytes")
  const total = entries.reduce((sum, [, one]) => sum + one.maxBytes, 0)
  return total > INLINE_MAX_BYTES ? refused(first, `needs the maxBytes of all the arguments to total ${INLINE_MAX_BYTES} (25 MiB) at most`, "inline_file_max_bytes") : null
}

/**
 * Le problème des fichiers encodés dans le corps d'une fonction ; `null` : aucun, ou pas de fichier. Leur forme, les refus
 * de la règle 29, puis la place de chaque argument (règle 1) : un fichier ne va que dans le corps, une fois ; le texte
 * placé devant ne va nulle part ailleurs et n'est pas encodé.
 */
export function inlineFilesProblem(fn: ConnectorFunctionDefinition): string | null {
  const declared = fn.request.inlineFiles
  if (declared === undefined) return null
  const problem = shapeProblem(fn, declared) ?? ruleProblem(fn, declared)
  if (problem) return problem
  const spec = fn.request
  const texts = Object.values(declared).flatMap((one) => (one.first ? [one.first.argument] : []))
  const places = [...spec.pathParams, ...Object.values(spec.query), ...Object.values(spec.headers), ...bodyArguments(spec), bodyArgument(spec), ...texts]
  const twice = [...Object.keys(declared), ...texts].find((argument) => places.filter((one) => one === argument).length !== 1 || spec.encode?.[argument] !== undefined)
  return twice === undefined ? null : `${fn.name}: argument ${twice} of request.inlineFiles is placed elsewhere or encoded: its only place is the body.`
}
