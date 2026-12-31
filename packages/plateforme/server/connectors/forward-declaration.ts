// La déclaration d'un transfert (`connecteurs-et-comptes.md` § Transférer un message) : `request.message.forward` nomme deux
// lectures du même connecteur, que le moteur fait lui-même avant de composer (`forward-read.ts`). Un transfert n'écrit
// qu'un brouillon : l'envoi garde son récapitulatif et son accord. Sans ce module, une description pourrait lire par une
// fonction qui agit, envoyer sans rien montrer, ou reprendre ses destinataires on ne sait d'où.
import { isJsonObject } from "../json"
import { countsCallOnly } from "./cost"
import type { ConnectorDefinition, ConnectorForward, ConnectorFunctionDefinition } from "./definition"
import { DOTTED_PATH } from "./probe-declaration"

/** Pièces reprises d'un message, au plus. */
export const FORWARD_FILES_MAX = 20

const onlyKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => isJsonObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
const isPath = (value: unknown): boolean => typeof value === "string" && DOTTED_PATH.test(value)
const requiredOf = (fn: ConnectorFunctionDefinition): readonly unknown[] => (Array.isArray(fn.schema.required) ? fn.schema.required : [])

/** Une lecture que le moteur peut faire seul : `GET`, sans effet, sans coût au-delà de l'appel, ni travail long. */
const readable = (fn: ConnectorFunctionDefinition): boolean =>
  fn.class === "read" && !fn.act && fn.request?.method === "GET" && countsCallOnly(fn) && fn.pagination === undefined && fn.background === undefined && fn.async === undefined

/** Le problème de la source d'un argument ; `null` : bonne. */
function sourceProblem(fn: ConnectorFunctionDefinition, from: unknown, ofPart: boolean): string | null {
  const forms = `comes from {argument}${ofPart ? ", {part}" : ""} or {value}`
  if (!isJsonObject(from) || Object.keys(from).length !== 1) return forms
  if ("argument" in from) return requiredOf(fn).includes(from.argument) ? null : "names an argument the function does not require"
  if ("part" in from) return ofPart && isPath(from.part) ? null : forms
  return ["string", "number", "boolean"].includes(typeof from.value) ? null : forms
}

/** Une des deux lectures à juger : où elle est écrite, et si elle rend les octets d'une partie. */
type Declared = { at: string; read: Record<string, unknown>; ofPart: boolean }

/** Le problème d'une des deux lectures ; `null` : bonne. */
function readProblem(definition: Pick<ConnectorDefinition, "functions">, fn: ConnectorFunctionDefinition, { at, read, ofPart }: Declared): string | null {
  const target = definition.functions.find(({ name }) => name === read.function)
  if (!target || !readable(target)) return `${at}: ${String(read.function)} is not a read of this connector sent by GET, without billed cost, pages, background or async (message_forward_read).`
  const file = target.output?.file
  const encoded = (file?.from === "base64" || file?.from === "base64url") && file.within === undefined && file.path !== undefined
  if (ofPart ? !encoded : file !== undefined) return `${at}: ${target.name} must give ${ofPart ? "a file encoded in its answer (output.file, base64 or base64url)" : "its answer, not a file"} (message_forward_read).`
  if (!isJsonObject(read.arguments)) return `${at}.arguments must be an object.`
  const properties = isJsonObject(target.schema.properties) ? target.schema.properties : {}
  for (const [name, from] of Object.entries(read.arguments)) {
    const problem = Object.hasOwn(properties, name) ? sourceProblem(fn, from, ofPart) : "is not an argument of the read"
    if (problem) return `${at}: argument ${name} ${problem} (message_forward_argument).`
  }
  const given = read.arguments
  const missing = requiredOf(target).find((name) => !Object.hasOwn(given, String(name)))
  return missing === undefined ? null : `${at}: argument ${String(missing)} of ${target.name} is required (message_forward_argument).`
}

/** Le problème du transfert d'une fonction, à la déclaration ; `null` : aucun, ou pas de transfert. `shared` : un connecteur du catalogue, pas celui d'une organisation. */
export function forwardProblem(definition: Pick<ConnectorDefinition, "functions">, fn: ConnectorFunctionDefinition, shared: boolean): string | null {
  const message = fn.request.message
  const forward: ConnectorForward | undefined = message?.forward
  if (message === undefined || forward === undefined) return null
  const at = `${fn.name}: request.message.forward`
  if (!shared) return `${at} is for the connectors of the catalogue only (message_forward_private).`
  if (fn.class !== "write" || fn.act || fn.send !== undefined || fn.sends !== undefined) return `${at} writes a draft: it is refused on a function that sends or commits (message_forward_sends).`
  if (message.to === undefined || !requiredOf(fn).includes(message.to)) return `${at}: to is a required argument: a recipient never comes from the message forwarded (message_forward_to).`
  if (message.inReplyTo !== undefined || message.references !== undefined) return `${at}: a message forwarded is not a reply: inReplyTo and references are refused (message_forward_reply).`
  if (message.maxBytes === undefined) return `${at} needs attachments and maxBytes, which bounds the texts and every file together (message_max_bytes).`
  if (!onlyKeys(forward, ["message", "files"])) return `${at} needs message and files, and nothing else.`
  if (!onlyKeys(forward.message, ["function", "arguments", "mail"]) || !isPath(forward.message.mail)) return `${at}.message needs function, arguments and mail, a dotted path.`
  if (!onlyKeys(forward.files, ["function", "arguments", "max"])) return `${at}.files needs function, arguments and max.`
  const { max } = forward.files
  if (!Number.isInteger(max) || max < 1 || max > FORWARD_FILES_MAX) return `${at}.files.max is from 1 to ${FORWARD_FILES_MAX} (message_forward_files).`
  return readProblem(definition, fn, { at: `${at}.message`, read: forward.message, ofPart: false }) ?? readProblem(definition, fn, { at: `${at}.files`, read: forward.files, ofPart: true })
}
