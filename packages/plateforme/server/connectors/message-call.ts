// Un message construit à l'appel (`connecteurs-et-comptes.md` § Message construit) : avant tout envoi et dans cet ordre,
// un en-tête qui porte un caractère de contrôle (`message_header_control`), une entrée d'adresse qui en ferait plusieurs
// (`message_address`), une pièce jointe que l'appelant ne peut pas envoyer (`not_found`), un total au-delà de `maxBytes`
// (`file_too_large`) ; puis le message composé (`message-compose.ts`), encodé en base64url sans remplissage et posé au
// corps à `at`. Les fichiers en transit joints se consomment après un envoi réussi seulement (`consumeSent`), jamais un
// fichier de page. Le contenu d'un fichier ou du message n'est jamais rendu, journalisé ni cité dans une erreur.
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { CallerBytes } from "../files/caller-file"
import type { ConnectorFunctionDefinition } from "./definition"
import { drawBoundary } from "./message-boundary"
import { composeMessage, splitAddress, type MessageValues } from "./message-compose"
import { ADDRESS_FIELDS, messageArguments, type MessageField } from "./message-declaration"
import type { TransitFiles } from "./multipart"

/** Le message prêt à partir, et les fichiers en transit qu'un envoi réussi consommera (jamais un fichier de page). */
export type SentMessage = { raw: string; sent: string[] }

const HEADER_FIELDS: readonly MessageField[] = ["to", "cc", "bcc", "subject", "inReplyTo", "references"]
const CONTROL = /[\u0000-\u001f\u007f]/
/** Ce qu'une addr-spec ne porte jamais : un blanc, ou ce qui ferait d'une entrée deux adresses. */
const NOT_IN_ADDRESS = /[ ,;<>"]/

/** Les valeurs données, champ par champ ; un argument absent, nul ou une liste vide n'en donne aucune. */
function givenValues(fn: ConnectorFunctionDefinition, args: Record<string, unknown>): [MessageField, string, string | string[]][] {
  const message = fn.request.message
  if (message === undefined) return []
  return messageArguments(message).flatMap(([field, argument]): [MessageField, string, string | string[]][] => {
    const value = args[argument]
    if (typeof value === "string") return [[field, argument, value]]
    return Array.isArray(value) && value.length > 0 ? [[field, argument, value.map(String)]] : []
  })
}

/** Le premier refus d'en-tête : un caractère de contrôle, puis une entrée d'adresse qui ferait plus d'un destinataire. */
function headerRefusal(fn: ConnectorFunctionDefinition, given: readonly [MessageField, string, string | string[]][]): PlatformError | null {
  const items = (value: string | string[]) => (typeof value === "string" ? [value] : value)
  const controlled = given.find(([field, , value]) => HEADER_FIELDS.includes(field) && items(value).some((item) => CONTROL.test(item)))
  if (controlled) {
    const message = `${fn.name}: ${controlled[1]} holds a control character (a line break, for one), which would write another header. Nothing was sent.`
    return new PlatformError("invalid_arguments", message, { refusal: "message_header_control" })
  }
  const crowded = given.find(([field, , value]) => ADDRESS_FIELDS.includes(field) && items(value).some((item) => NOT_IN_ADDRESS.test(splitAddress(item).mailbox)))
  if (!crowded) return null
  const message = `${fn.name}: each entry of ${crowded[1]} is one address, "Name <address>" or "address", without a blank, comma, semicolon, angle bracket or quote in the address. Nothing was sent.`
  return new PlatformError("invalid_arguments", message, { refusal: "message_address" })
}

/** Les pièces jointes, lues sous l'identité de l'appelant ; un fichier qu'il ne peut pas envoyer refuse l'appel. */
async function attachedFiles(fn: ConnectorFunctionDefinition, ids: readonly string[], files: TransitFiles | undefined): Promise<CallerBytes[]> {
  if (ids.length === 0) return []
  if (!files) {
    console.error(`[platform] connector ${fn.connector}: ${fn.name} called without the transit files of the caller`)
    throw new PlatformError("internal", "Internal error.")
  }
  const read: CallerBytes[] = []
  for (const id of ids) {
    try {
      read.push(await files.read(id))
    } catch (error) {
      if (!(error instanceof PlatformError) || error.code !== "not_found") throw error
      const argument = fn.request.message?.attachments ?? "attachments"
      throw new PlatformError("not_found", `${fn.name}: ${argument} names no file you can send: neither a transit file of yours (unknown, expired or already sent) nor a file on a page you read. Nothing was sent.`)
    }
  }
  return read
}

/**
 * Le message d'une fonction qui en compose un (`request.message`), refusé ou composé avant tout envoi ; `null` pour une
 * autre. `draw` : le tirage des frontières, injecté par les tests.
 */
export async function messageFor(
  fn: ConnectorFunctionDefinition,
  files: TransitFiles | undefined,
  args: Record<string, unknown>,
  draw: () => string = drawBoundary,
): Promise<SentMessage | null> {
  const message = fn.request.message
  if (message === undefined) return null
  const given = givenValues(fn, args)
  const refused = headerRefusal(fn, given)
  if (refused) throw refused
  const value = (field: MessageField) => given.find(([one]) => one === field)?.[2]
  const list = (field: MessageField) => {
    const found = value(field)
    return Array.isArray(found) ? found : undefined
  }
  const text = (field: MessageField) => {
    const found = value(field)
    return typeof found === "string" ? found : undefined
  }
  const read = await attachedFiles(fn, list("attachments") ?? [], files)
  const bound = message.maxBytes ?? 0
  if (read.length > 0 && read.reduce((total, file) => total + file.bytes.length, 0) > bound) {
    throw new PlatformError("too_large", `${fn.name}: the attachments are over ${bound} bytes in all. Nothing was sent.`, { refusal: "file_too_large" })
  }
  const values: MessageValues = {
    to: list("to"),
    cc: list("cc"),
    bcc: list("bcc"),
    subject: text("subject"),
    inReplyTo: text("inReplyTo"),
    references: text("references"),
    text: text("text"),
    html: text("html"),
  }
  const composed = composeMessage(values, read, draw)
  const raw = Buffer.from(composed, "utf8").toString("base64url")
  return { raw, sent: [...new Set(read.filter((file) => !file.attached).map((file) => file.id))] }
}

/**
 * Le corps où le message est posé à `at`, les objets parents créés au besoin : un corps absent devient un objet. La
 * déclaration garantit que `at` ne rencontre la table et la constante que par des objets (`message_place`) : le contraire
 * est un câblage fautif, jamais une valeur remplacée en silence.
 */
export function withMessage(body: unknown, at: string, raw: string): Record<string, unknown> {
  const root: Record<string, unknown> = body === undefined ? {} : isJsonObject(body) ? body : wiring(at)
  const keys = at.split(".")
  let parent = root
  for (const key of keys.slice(0, -1)) {
    parent[key] ??= {}
    const next = parent[key]
    parent = isJsonObject(next) ? next : wiring(at)
  }
  if (parent[keys[keys.length - 1]] !== undefined) wiring(at)
  parent[keys[keys.length - 1]] = raw
  return root
}

function wiring(at: string): never {
  console.error(`[platform] request body: the built message at ${at} meets a value that is not an object`)
  throw new PlatformError("internal", "Internal error.")
}
