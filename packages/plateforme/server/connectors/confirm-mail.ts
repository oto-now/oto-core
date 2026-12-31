// Un message de courrier lu avant l'accord (`confirm-read.ts`, champ `kind: mail`) : l'arbre des parties d'un message
// (`headers`, `parts`, `body.data` en base64url), mis en lignes pour la personne qui approuve : l'expéditeur, tous les
// destinataires, copie et copie cachée comprises, l'objet, les pièces jointes, puis le texte entier. Rien n'est omis en
// silence : une partie qui ne se lit pas refuse le tout. Sans lui, la personne approuverait un identifiant de brouillon.
import { asText, isJsonObject } from "../json"
import { htmlLines, squeezed } from "./confirm-html"
import type { HtmlBudget } from "./confirm-html-page"
import { block, oneLine, Unreadable } from "./confirm-lines"

/** Au plus, les parties d'un message : au-delà, refusé, jamais montré en partie. */
export const PARTS_MAX = 200
/** Les en-têtes montrés, toujours ; les autres seulement quand le message les porte. */
const ALWAYS = ["To", "Cc", "Bcc", "Subject"]
const WHEN_PRESENT = ["From", "Sender", "Reply-To"]

export type MailPart = { type: string; name: string; headers: ReadonlyMap<string, string[]>; body: Record<string, unknown> }

export function headersOf(part: Record<string, unknown>): Map<string, string[]> {
  const headers = new Map<string, string[]>()
  for (const header of Array.isArray(part.headers) ? part.headers : []) {
    if (!isJsonObject(header) || typeof header.name !== "string" || typeof header.value !== "string") throw new Unreadable("a header has no name or value")
    const name = header.name.toLowerCase()
    const values = headers.get(name)
    if (values) values.push(header.value)
    else headers.set(name, [header.value])
  }
  return headers
}

/** Les feuilles de l'arbre, dans l'ordre. Un message joint est une pièce jointe : son contenu n'est pas celui du message. */
function leaves(root: Record<string, unknown>): MailPart[] {
  const found: MailPart[] = []
  const waiting: unknown[] = [root]
  for (let seen = 0; waiting.length > 0; seen += 1) {
    if (seen >= PARTS_MAX) throw new Unreadable(`it has more than ${PARTS_MAX} parts`)
    const part = waiting.pop()
    if (!isJsonObject(part) || typeof part.mimeType !== "string") throw new Unreadable("a part has no type")
    const type = part.mimeType.toLowerCase()
    const parts = Array.isArray(part.parts) ? part.parts : []
    if (parts.length > PARTS_MAX) throw new Unreadable(`it has more than ${PARTS_MAX} parts`)
    if (type.startsWith("multipart/") || (parts.length > 0 && !type.startsWith("message/"))) waiting.push(...[...parts].reverse())
    else found.push({ type, name: typeof part.filename === "string" ? part.filename : "", headers: headersOf(part), body: isJsonObject(part.body) ? part.body : {} })
  }
  return found
}

/** Vrai pour une partie que son en-tête dit jointe, qu'elle ait un nom ou non. */
export const isAttached = ({ headers }: MailPart): boolean => headers.get("content-disposition")?.[0]?.trim().toLowerCase().startsWith("attachment") === true

/** Le texte d'une partie : UTF-8, sinon le jeu de caractères qu'elle déclare ; jamais un caractère de remplacement. */
export function textOf({ type, headers, body }: MailPart): string {
  if (body.data === undefined && !body.attachmentId && !Number(body.size)) return ""
  if (typeof body.data !== "string" || !/^[\w-]*={0,2}$/.test(body.data)) throw new Unreadable(`its ${type} text was not given`)
  const bytes = Buffer.from(body.data, "base64url")
  const charset = /charset\s*=\s*"?([^\s";]+)/i.exec(headers.get("content-type")?.[0] ?? "")?.[1]
  for (const encoding of ["utf-8", ...(charset ? [charset] : [])]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes)
    } catch {
      // Le jeu de caractères suivant ; aucun ne convient : refusé ci-dessous.
    }
  }
  throw new Unreadable(`its ${type} text is in an encoding that cannot be read`)
}

/** Le corps : chaque texte entier, puis chaque version HTML (`confirm-html.ts`). */
function bodyLines(texts: readonly MailPart[], budget: HtmlBudget): string[] {
  const plain = texts.filter((part) => part.type !== "text/html").map(textOf)
  const said = new Set(plain.map(squeezed))
  const lines = plain.flatMap((text) => (text.trim() === "" ? [] : block("Text", text)))
  for (const part of texts.filter((one) => one.type === "text/html")) for (const line of htmlLines(textOf(part), "Text of the HTML version, which most readers display", budget, said)) lines.push(line)
  return lines.length > 0 ? lines : ["Text: none"]
}

/** Un message mis en lignes, entier ; lève `Unreadable` dès qu'une partie ne peut pas être montrée. */
export function mailLines(message: unknown, budget: HtmlBudget): string[] {
  if (!isJsonObject(message) || typeof message.mimeType !== "string") throw new Unreadable("it is not a message with its parts")
  const headers = headersOf(message)
  if (headers.size === 0) throw new Unreadable("its headers were not given")
  const named = (name: string) => headers.get(name.toLowerCase())?.map(oneLine).filter((value) => value !== "") ?? []
  const parts = leaves(message)
  const texts = parts.filter((part) => part.name === "" && part.type.startsWith("text/") && !isAttached(part))
  const attached = parts.filter((part) => !texts.includes(part))
  return [
    ...WHEN_PRESENT.filter((name) => named(name).length > 0).map((name) => `${name}: ${named(name).join(", ")}`),
    ...ALWAYS.map((name) => `${name}: ${named(name).join(", ") || "none"}`),
    ...(attached.length === 0 ? ["Attachments: none"] : [`Attachments (${attached.length}):`]),
    ...attached.map(({ name, type, body }) => `- ${oneLine(name) || "(no name)"}, ${oneLine(type)}, ${typeof body.size === "number" ? `${asText(body.size)} bytes` : "size not given"}`),
    ...bodyLines(texts, budget),
  ]
}

/** L'objet d'un message, sur une ligne ; `undefined` : aucun. */
export function mailSubject(message: unknown): string | undefined {
  return isJsonObject(message) ? headersOf(message).get("subject")?.map(oneLine).find((value) => value !== "") : undefined
}
