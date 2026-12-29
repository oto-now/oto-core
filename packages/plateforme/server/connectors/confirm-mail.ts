// Un message de courrier lu avant l'accord (`confirm-read.ts`, champ `kind: mail`) : l'arbre des parties d'un message
// (`headers`, `parts`, `body.data` en base64url), mis en lignes pour la personne qui approuve : l'expéditeur, tous les
// destinataires, copie et copie cachée comprises, l'objet, les pièces jointes, puis le texte entier. Rien n'est omis en
// silence : une partie qui ne se lit pas refuse le tout. Sans lui, la personne approuverait un identifiant de brouillon.
import { fenceFor } from "../../schemas/blocks-render"
import { asText, isJsonObject } from "../json"
import { withoutInvisible } from "../files/readers/invisible"

/** Un contenu qui ne peut pas être montré : ce qui manque, dit après « could not be shown whole: ». */
export class Unreadable extends Error {}

/** Au plus, les parties d'un message : au-delà, refusé, jamais montré en partie. */
const PARTS_MAX = 200
/** Les en-têtes montrés, toujours ; les autres seulement quand le message les porte. */
const ALWAYS = ["To", "Cc", "Bcc", "Subject"]
const WHEN_PRESENT = ["From", "Sender", "Reply-To"]

/** Une valeur du service sur une seule ligne : un saut de ligne ne peut pas imiter une ligne du récapitulatif. */
export function oneLine(value: string): string {
  const { text, removed } = withoutInvisible(value)
  return `${text.replace(/\s*[\n\r\u0085\u2028\u2029]+\s*/g, " / ").trim()}${removed > 0 ? ` (${removed} invisible characters not shown)` : ""}`
}

/** Un texte entier dans sa clôture, que son contenu ne peut pas fermer. */
function block(title: string, text: string): string[] {
  const { text: visible, removed } = withoutInvisible(text.replace(/\r\n?/g, "\n"))
  const fence = fenceFor(visible)
  return [`${title}${removed > 0 ? `, ${removed} invisible characters not shown` : ""}:`, `${fence}text`, visible, fence]
}

type Part = { type: string; name: string; headers: ReadonlyMap<string, string[]>; body: Record<string, unknown> }

function headersOf(part: Record<string, unknown>): Map<string, string[]> {
  const headers = new Map<string, string[]>()
  for (const header of Array.isArray(part.headers) ? part.headers : []) {
    if (!isJsonObject(header) || typeof header.name !== "string" || typeof header.value !== "string") throw new Unreadable("a header has no name or value")
    const name = header.name.toLowerCase()
    headers.set(name, [...(headers.get(name) ?? []), header.value])
  }
  return headers
}

/** Les feuilles de l'arbre, dans l'ordre. Un message joint est une pièce jointe : son contenu n'est pas celui du message. */
function leaves(root: Record<string, unknown>): Part[] {
  const found: Part[] = []
  const waiting: unknown[] = [root]
  for (let seen = 0; waiting.length > 0; seen += 1) {
    if (seen >= PARTS_MAX) throw new Unreadable(`it has more than ${PARTS_MAX} parts`)
    const part = waiting.pop()
    if (!isJsonObject(part) || typeof part.mimeType !== "string") throw new Unreadable("a part has no type")
    const type = part.mimeType.toLowerCase()
    const parts = Array.isArray(part.parts) ? part.parts : []
    if (type.startsWith("multipart/") || (parts.length > 0 && !type.startsWith("message/"))) waiting.push(...[...parts].reverse())
    else found.push({ type, name: typeof part.filename === "string" ? part.filename : "", headers: headersOf(part), body: isJsonObject(part.body) ? part.body : {} })
  }
  return found
}

/** Le texte d'une partie : UTF-8, sinon le jeu de caractères qu'elle déclare ; jamais un caractère de remplacement. */
function textOf({ type, headers, body }: Part): string {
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

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }
const HIDDEN = ["style", "script", "title"]
const BREAKS = /^\/?(?:br|p|div|tr|li|ul|ol|h[1-6]|table|blockquote|hr)$/

function decoded(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, decimal?: string, hexa?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole
    const code = decimal ? Number(decimal) : Number.parseInt(hexa ?? "", 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

/**
 * Le texte d'un corps HTML, balises retirées, et ses adresses (`href`, `src`). Un texte que le style cacherait est montré.
 * Une balise ou un bloc qui ne se ferme pas reste dans le texte : rien ne disparaît.
 */
function htmlText(html: string): { text: string; links: string[] } {
  const lower = html.toLowerCase()
  const out: string[] = []
  const links = new Set<string>()
  let at = 0
  while (at < html.length) {
    const open = html.indexOf("<", at)
    const comment = open >= 0 && html.startsWith("<!--", open)
    const close = open < 0 ? -1 : html.indexOf(comment ? "-->" : ">", open)
    if (close < 0) break
    out.push(html.slice(at, open))
    at = close + (comment ? 3 : 1)
    if (comment) continue
    const tag = html.slice(open + 1, close)
    const name = /^\/?[a-z0-9]+/i.exec(tag)?.[0].toLowerCase() ?? ""
    if (name === "") out.push(tag.startsWith("!") || tag.startsWith("?") ? "" : `<${tag}>`)
    if (BREAKS.test(name)) out.push("\n")
    for (const [, double, single, bare] of tag.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) links.add(decoded(double ?? single ?? bare ?? ""))
    if (!HIDDEN.includes(name)) continue
    const end = lower.indexOf(`</${name}`, at)
    if (end < 0) break
    at = end
  }
  out.push(html.slice(at))
  const text = decoded(out.join("")).replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
  return { text, links: [...links].filter((link) => link !== "") }
}

const squeezed = (text: string): string => withoutInvisible(text).text.replace(/\s+/g, "")

/** Le corps : chaque texte entier ; une version HTML qui dit la même chose que le texte se dit en une ligne. */
function bodyLines(texts: readonly Part[]): string[] {
  const plain = texts.filter((part) => part.type !== "text/html").map(textOf)
  const lines = plain.flatMap((text) => (text.trim() === "" ? [] : block("Text", text)))
  for (const part of texts.filter((one) => one.type === "text/html")) {
    const { text, links } = htmlText(textOf(part))
    const same = plain.some((one) => squeezed(one) === squeezed(text))
    if (same && text !== "") lines.push("HTML version: the same text.")
    else if (text !== "") lines.push(...block("Text of the HTML version, which most readers display", text))
    const unseen = links.filter((link) => !text.includes(link))
    if (unseen.length > 0) lines.push(...block("Addresses in the HTML version", unseen.map(oneLine).join("\n")))
  }
  return lines.length > 0 ? lines : ["Text: none"]
}

/** Un message mis en lignes, entier ; lève `Unreadable` dès qu'une partie ne peut pas être montrée. */
export function mailLines(message: unknown): string[] {
  if (!isJsonObject(message) || typeof message.mimeType !== "string") throw new Unreadable("it is not a message with its parts")
  const headers = headersOf(message)
  if (headers.size === 0) throw new Unreadable("its headers were not given")
  const named = (name: string) => headers.get(name.toLowerCase())?.map(oneLine).filter((value) => value !== "") ?? []
  const parts = leaves(message)
  const texts = parts.filter((part) => part.name === "" && part.type.startsWith("text/") && !part.headers.get("content-disposition")?.[0]?.trim().toLowerCase().startsWith("attachment"))
  const attached = parts.filter((part) => !texts.includes(part))
  return [
    ...WHEN_PRESENT.filter((name) => named(name).length > 0).map((name) => `${name}: ${named(name).join(", ")}`),
    ...ALWAYS.map((name) => `${name}: ${named(name).join(", ") || "none"}`),
    ...(attached.length === 0 ? ["Attachments: none"] : [`Attachments (${attached.length}):`]),
    ...attached.map(({ name, type, body }) => `- ${oneLine(name) || "(no name)"}, ${oneLine(type)}, ${typeof body.size === "number" ? `${asText(body.size)} bytes` : "size not given"}`),
    ...bodyLines(texts),
  ]
}
