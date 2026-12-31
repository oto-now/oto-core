// Un message construit à l'appel (`connecteurs-et-comptes.md` § Message construit) : avant tout envoi et dans cet ordre,
// un en-tête qui porte un caractère de contrôle (`message_header_control`), une entrée d'adresse qui en ferait plusieurs
// (`message_address`), les tailles connues de toutes les pièces jointes, dans l'ordre de la liste
// (`not_found` pour celle que l'appelant ne peut pas envoyer), puis leur total au-delà de `maxBytes`
// (`file_too_large`) sans lire d'octet ; ensuite seulement les fichiers sont lus et leurs octets réellement lus sont
// encore comptés ; puis le message composé (`message-compose.ts`), encodé en base64url sans remplissage et posé au corps
// à `at`. Les fichiers en transit joints se consomment après un envoi réussi seulement (`consumeSent`), jamais un fichier
// de page. Le contenu d'un fichier ou du message n'est jamais rendu, journalisé ni cité dans une erreur.
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import { boundedFiles, transitIds } from "./bounded-files"
import type { ConnectorFunctionDefinition } from "./definition"
import { drawBoundary } from "./boundary"
import { composeMessage, splitAddress, type MessageFile, type MessageValues } from "./message-compose"
import { ADDRESS_FIELDS, messageArguments, type MessageField } from "./message-declaration"
import { readForwarded, type ForwardReads } from "./forward-read"
import type { TransitFiles } from "./multipart"

/** Le message prêt à partir, et les fichiers en transit qu'un envoi réussi consommera (jamais un fichier de page). */
export type SentMessage = { raw: string; sent: string[]; /** D'un transfert : ce que la réponse dit de l'original et des pièces. */ forwarded?: string[] }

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

/**
 * Le message d'une fonction qui en compose un (`request.message`), refusé ou composé avant tout envoi ; `null` pour une
 * autre. Les frontières se tirent au hasard (`drawBoundary`, que les tests remplacent par module). D'un transfert
 * (`request.message.forward`), l'original se lit ici, par `reads`, une fois les contrôles de l'appel passés.
 */
export async function messageFor(fn: ConnectorFunctionDefinition, files: TransitFiles | undefined, args: Record<string, unknown>, reads?: ForwardReads): Promise<SentMessage | null> {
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
  const read = await boundedFiles(fn, { argument: message.attachments ?? "attachments", named: "the attachments", bound: message.maxBytes ?? 0 }, list("attachments") ?? [], files)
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
  const encoded = (all: MessageValues, joined: readonly MessageFile[]) => Buffer.from(composeMessage(all, joined, drawBoundary), "utf8").toString("base64url")
  if (message.forward === undefined) return { raw: encoded(values, read), sent: transitIds(read) }
  const own = { text: values.text ?? null, html: values.html ?? null, ...(values.subject === undefined ? {} : { subject: values.subject }), files: read, maxBytes: message.maxBytes ?? 0 }
  const { lines, files: joined, ...taken } = await readForwarded({ fn, forward: message.forward, args, own }, reads)
  return { raw: encoded({ ...values, ...taken }, joined), sent: transitIds(read), forwarded: lines }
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
