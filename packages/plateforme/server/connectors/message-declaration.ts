// La déclaration d'un message construit (`connecteurs-et-comptes.md` § Message construit ; `connectors :
// docs/conception/corps-de-requete.md` § Un message construit) : `request.message` contrôlé comme la règle 31 de la
// fabrique, avec ses six codes et dans leur ordre, puis la place de ses arguments (règle 1 : un argument du message ne va
// nulle part ailleurs). Sans ce module, une fonction au message mal décrit partirait sans lui, ou avec un en-tête
// qu'aucun argument ne borne.
import { isJsonObject } from "../json"
import { bodyArgument, bodyTable } from "./body-argument"
import { bodyArguments } from "./body-table"
import type { ConnectorBuiltMessage, ConnectorFunctionDefinition } from "./definition"
import { DOTTED_PATH } from "./probe-declaration"

/** Les champs d'un message qui nomment un argument, dans l'ordre de la description. */
const MESSAGE_FIELDS = ["to", "cc", "bcc", "subject", "inReplyTo", "references", "text", "html", "attachments"] as const
export type MessageField = (typeof MESSAGE_FIELDS)[number]
/** Les champs qui prennent une liste d'adresses. */
export const ADDRESS_FIELDS: readonly MessageField[] = ["to", "cc", "bcc"]
/** Le plafond du total des octets décodés des pièces jointes d'un appel : 25 Mio. */
const MESSAGE_MAX_BYTES = 26_214_400
const METHODS = ["POST", "PUT", "PATCH"]

/** Les champs donnés d'un message et leurs arguments, dans l'ordre de `MESSAGE_FIELDS`. */
export function messageArguments(message: ConnectorBuiltMessage): [MessageField, string][] {
  return MESSAGE_FIELDS.flatMap((field): [MessageField, string][] => (typeof message[field] === "string" ? [[field, message[field]]] : []))
}

/** Le chemin `keys` rencontre `tree` (la table du corps ou sa constante) autrement que par des objets. */
function taken(tree: unknown, keys: readonly string[]): boolean {
  let node = tree
  for (const key of keys) {
    if (!isJsonObject(node)) return true
    if (!Object.hasOwn(node, key)) return false
    node = node[key]
  }
  return true
}

/** L'argument a le type de son champ : une liste de textes pour une adresse, bornée pour les pièces jointes, un texte sinon. */
function typed(field: MessageField, property: unknown): boolean {
  if (!isJsonObject(property)) return false
  if (!ADDRESS_FIELDS.includes(field) && field !== "attachments") return property.type === "string"
  const listed = property.type === "array" && isJsonObject(property.items) && property.items.type === "string"
  return listed && (field !== "attachments" || Number.isInteger(property.maxItems))
}

/** La forme du message : un objet aux seuls champs connus, `at` un chemin pointé, chaque champ un nom d'argument, un au moins. */
function shapeProblem(fn: ConnectorFunctionDefinition, message: unknown): string | null {
  const known = ["at", "maxBytes", "forward", ...MESSAGE_FIELDS]
  const where = `${fn.name}: request.message`
  if (!isJsonObject(message)) return `${where} must be an object.`
  const unknown = Object.keys(message).find((key) => !known.includes(key))
  if (unknown !== undefined) return `${where}: unknown field ${unknown}: this package does not compose it, so the function is refused.`
  if (typeof message.at !== "string" || !DOTTED_PATH.test(message.at)) return `${where}.at must be a dotted path of the body.`
  const field = MESSAGE_FIELDS.find((name) => message[name] !== undefined && typeof message[name] !== "string")
  if (field !== undefined) return `${where}.${field} must name an argument.`
  // Le schéma de la description l'exige aussi (`minProperties`), sans code de la règle 31 : un message sans champ.
  if (!MESSAGE_FIELDS.some((name) => message[name] !== undefined)) return `${where} names no field: give at least one argument of the message.`
  if (message.maxBytes !== undefined && !Number.isInteger(message.maxBytes)) return `${where}.maxBytes must be an integer.`
  return null
}

/** Les six refus de la règle 31, dans son ordre, le message finissant par son code. */
function ruleProblem(fn: ConnectorFunctionDefinition, message: ConnectorBuiltMessage): string | null {
  const spec = fn.request
  const where = `${fn.name}: request.message`
  if (bodyArgument(spec) !== null || spec.files !== undefined || spec.bodyList !== undefined) {
    return `${where}: a built message goes in a JSON body map, never beside a whole-body argument, file parts (files) or a list body (bodyList): its attachments are its own (message_body_form).`
  }
  const keys = message.at.split(".")
  if (taken(bodyTable(spec), keys) || taken(spec.constants?.body ?? {}, keys)) {
    return `${where}: at ${message.at} meets the body map or a body constant: they meet only through objects (message_place).`
  }
  if (!METHODS.includes(spec.method)) return `${where} needs a method that sends a body (${METHODS.join(", ")}), not ${spec.method} (message_method).`
  if (fn.pagination !== undefined) return `${where}: a function that sends a message is not paginated: a message is sent once (message_paginated).`
  const properties = isJsonObject(fn.schema.properties) ? fn.schema.properties : {}
  const mistyped = messageArguments(message).find(([field, argument]) => !typed(field, properties[argument]))
  if (mistyped !== undefined) {
    return `${where}: ${mistyped[0]} ${mistyped[1]} must be a list of texts (to, cc, bcc), a list of file ids bounded by maxItems (attachments) or a text (the others) (message_argument_type).`
  }
  const bound = message.maxBytes
  if (bound !== undefined && (message.attachments === undefined || bound < 1 || bound > MESSAGE_MAX_BYTES)) {
    return `${where}: maxBytes bounds the attachments, from 1 to ${MESSAGE_MAX_BYTES} (25 MiB) (message_max_bytes).`
  }
  return null
}

/**
 * Le problème du message construit d'une fonction ; `null` : aucun, ou pas de message. Sa forme, les six refus de la
 * règle 31, puis : `maxBytes` dit avec `attachments` (la sortie de la fabrique résout le défaut), et chaque argument du
 * message placé nulle part ailleurs ni encodé.
 */
export function messageProblem(fn: ConnectorFunctionDefinition): string | null {
  const message = fn.request.message
  if (message === undefined) return null
  const shape = shapeProblem(fn, message) ?? ruleProblem(fn, message)
  if (shape) return shape
  if (message.attachments !== undefined && message.maxBytes === undefined) return `${fn.name}: request.message.maxBytes must be given with attachments.`
  const spec = fn.request
  const elsewhere = [...spec.pathParams, ...Object.values(spec.query), ...bodyArguments(spec), ...Object.values(spec.headers), ...Object.values(spec.files ?? {})]
  const twice = messageArguments(message).find(([, argument]) => elsewhere.includes(argument) || spec.encode?.[argument] !== undefined)
  return twice === undefined ? null : `${fn.name}: message argument ${twice[1]} is placed elsewhere or encoded: its place is the message.`
}
