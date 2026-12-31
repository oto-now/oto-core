// La composition d'un message construit (`connecteurs-et-comptes.md` § Message construit ; `connectors :
// docs/conception/corps-de-requete.md` § Un message construit) : RFC 5322, MIME et UTF-8, chaque ligne finie par CRLF, la
// dernière aussi. En-têtes `To`, `Cc`, `Bcc`, `Subject`, `In-Reply-To`, `References`, `MIME-Version`, jamais `From` ;
// textes et fichiers en base64 ; frontières tirées après le contenu, pour n'y jamais paraître. Les valeurs arrivent
// contrôlées (`message-call.ts`) : aucun caractère de contrôle dans un en-tête, une adresse par entrée. Sans ce module,
// l'agent écrirait lui-même le MIME d'un brouillon, en-têtes compris.

/** Ce que l'appel donne au message : des listes d'adresses, des textes ; un champ absent n'écrit rien. */
export type MessageValues = {
  readonly to?: readonly string[]
  readonly cc?: readonly string[]
  readonly bcc?: readonly string[]
  readonly subject?: string
  readonly inReplyTo?: string
  readonly references?: string
  readonly text?: string
  readonly html?: string
}

/**
 * Un fichier joint : lu sous l'identité de l'appelant, ou repris d'un message transféré (`forward-read.ts`). `cid` : son
 * identifiant, sans chevrons, quand le HTML l'affiche ; il part alors à côté de lui, et non en pièce jointe.
 */
export type MessageFile = { readonly name: string; readonly mime: string; readonly bytes: Uint8Array; readonly cid?: string }

const CRLF = "\r\n"
const FOLD = `${CRLF} `
/** Les octets UTF-8 d'un mot encodé (RFC 2047) : 45 octets donnent 60 caractères de base64, sous les 75 de la RFC. */
const WORD_BYTES = 45
const LINE = 76
/** Un segment d'un nom de fichier en RFC 2231. */
const SEGMENT = 60
const ATTR_CHAR = /^[A-Za-z0-9!#$&+\-.^_`|~]$/
/** Les caractères spéciaux de la RFC 5322 (§ 3.2.3) : un nom qui en porte un s'écrit entre guillemets. */
const SPECIALS = /[()<>[\]:;@\\,."]/
const QUOTED = /^"(?:[^"\\]|\\.)*"$/
const HEADERS = [
  ["to", "To"],
  ["cc", "Cc"],
  ["bcc", "Bcc"],
  ["subject", "Subject"],
  ["inReplyTo", "In-Reply-To"],
  ["references", "References"],
] as const

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)
const printable = (text: string): boolean => [...text].every((char) => char >= " " && char <= "~")

/** Le texte en mots encodés `=?UTF-8?B?…?=`, chacun d'au plus 45 octets de caractères entiers, joints par CRLF espace. */
function encodedWords(text: string): string {
  const words: number[][] = [[]]
  for (const char of text) {
    const octets = [...utf8(char)]
    const last = words[words.length - 1]
    if (last.length > 0 && last.length + octets.length > WORD_BYTES) words.push(octets)
    else last.push(...octets)
  }
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString("base64")}?=`).join(FOLD)
}

/**
 * Le texte sans ses espaces de bout (U+0020), par deux indices : linéaire quelle que soit sa longueur, quand ` +$` sous
 * `g` reprend sa recherche à chaque espace d'une suite qui ne finit pas le texte (`security-patterns.md` § Validation
 * des inputs ; une adresse de l'agent n'a de borne que celle de sa description).
 */
function trimSpaces(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && text.charCodeAt(start) === 32) start += 1
  while (end > start && text.charCodeAt(end - 1) === 32) end -= 1
  return text.slice(start, end)
}

/** Le nom (`null` sans `<…>` final) et l'addr-spec d'une entrée, espaces de bout retirés. */
export function splitAddress(item: string): { name: string | null; mailbox: string } {
  const text = trimSpaces(item)
  if (text.endsWith(">") && text.includes("<")) {
    const cut = text.lastIndexOf("<")
    return { name: trimSpaces(text.slice(0, cut)), mailbox: text.slice(cut + 1, -1) }
  }
  return { name: null, mailbox: text }
}

/** Une adresse : le nom en mots encodés hors de U+0020 à U+007E, entre guillemets s'il porte un spécial, sinon tel quel. */
function address(item: string): string {
  const { name, mailbox } = splitAddress(item)
  if (name === null) return mailbox
  if (!printable(name)) {
    const bare = name.length >= 2 && name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1) : name
    return `${encodedWords(bare)} <${mailbox}>`
  }
  const written = !QUOTED.test(name) && SPECIALS.test(name) ? `"${name.replace(/[\\"]/g, "\\$&")}"` : name
  return written ? `${written} <${mailbox}>` : `<${mailbox}>`
}

/** Les lignes d'en-tête du message, dans l'ordre ; un champ absent n'écrit rien. */
function headerLines(values: MessageValues): string[] {
  return HEADERS.flatMap(([field, header]) => {
    const value = values[field]
    if (value === undefined) return []
    const written =
      typeof value !== "string" ? value.map(address).join(`,${FOLD}`) : field === "subject" ? (printable(value) ? value : encodedWords(value)) : value.split(" ").filter(Boolean).join(FOLD)
    return `${header}: ${written}`.split(CRLF)
  })
}

const base64Lines = (bytes: Uint8Array): string[] => Buffer.from(bytes).toString("base64").match(new RegExp(`.{1,${LINE}}`, "g")) ?? []

/** `Content-Disposition` d'une pièce jointe : le nom entre guillemets, ou en RFC 2231, coupé en segments de 60 caractères. */
function disposition(name: string, kind: "attachment" | "inline" = "attachment"): string[] {
  if (printable(name) && !/["\\]/.test(name)) return [`Content-Disposition: ${kind}; filename="${name}"`]
  const segments = [""]
  for (const char of name) {
    const token = ATTR_CHAR.test(char) ? char : [...utf8(char)].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("")
    if (segments[segments.length - 1].length + token.length > SEGMENT) segments.push("")
    segments[segments.length - 1] += token
  }
  if (segments.length === 1) return [`Content-Disposition: ${kind}; filename*=UTF-8''${segments[0]}`]
  const last = segments.length - 1
  return [`Content-Disposition: ${kind};`, ...segments.map((segment, i) => ` filename*${i}*=${i === 0 ? "UTF-8''" : ""}${segment}${i < last ? ";" : ""}`)]
}

/** Une partie : ses en-têtes et son contenu ; ou un multipart, dont la frontière se tire après tout le contenu. */
type Part = { readonly headers: readonly string[]; readonly lines: readonly string[] } | { readonly kind: "mixed" | "alternative" | "related"; readonly parts: readonly Part[] }

const textPart = (subtype: "plain" | "html", text: string): Part => ({
  headers: [`Content-Type: text/${subtype}; charset=UTF-8`, "Content-Transfer-Encoding: base64"],
  lines: base64Lines(utf8(text)),
})

const filePart = ({ name, mime, bytes, cid }: MessageFile): Part => ({
  headers: [`Content-Type: ${mime}`, ...disposition(name, cid === undefined ? "attachment" : "inline"), ...(cid === undefined ? [] : [`Content-ID: <${cid}>`]), "Content-Transfer-Encoding: base64"],
  lines: base64Lines(bytes),
})

/**
 * L'arbre du message : le corps (texte, HTML, les deux en alternative), le HTML dans un `multipart/related` avec les
 * fichiers qu'il affiche (`cid`), le tout sous un `multipart/mixed` avec les autres.
 */
function bodyOf(values: MessageValues, files: readonly MessageFile[]): Part {
  const { text, html } = values
  const shown = html === undefined ? [] : files.filter(({ cid }) => cid !== undefined)
  const page = (markup: string): Part => (shown.length === 0 ? textPart("html", markup) : { kind: "related", parts: [textPart("html", markup), ...shown.map(filePart)] })
  const body: Part =
    text !== undefined && html !== undefined
      ? { kind: "alternative", parts: [textPart("plain", text), page(html)] }
      : html !== undefined
        ? page(html)
        : textPart("plain", text ?? "")
  const attached = files.filter((file) => !shown.includes(file))
  return attached.length === 0 ? body : { kind: "mixed", parts: [body, ...attached.map(filePart)] }
}

/** Les multiparts de l'arbre, le plus extérieur d'abord, et tout le contenu hors frontières. */
function walk(part: Part, multiparts: Part[], content: string[]): void {
  if ("lines" in part) {
    content.push(...part.headers, ...part.lines)
    return
  }
  multiparts.push(part)
  for (const inner of part.parts) walk(inner, multiparts, content)
}

/** Les lignes d'une partie sous ses frontières : en-têtes, puis contenu. */
function rendered(part: Part, boundaries: ReadonlyMap<Part, string>): { headers: string[]; lines: string[] } {
  if ("lines" in part) return { headers: [...part.headers], lines: [...part.lines] }
  const boundary = boundaries.get(part) ?? ""
  const lines = part.parts.flatMap((inner) => {
    const { headers, lines: innerLines } = rendered(inner, boundaries)
    return [`--${boundary}`, ...headers, "", ...innerLines]
  })
  return { headers: [`Content-Type: multipart/${part.kind}; boundary="${boundary}"`], lines: [...lines, `--${boundary}--`] }
}

/**
 * Le message composé, chaque ligne finie par CRLF. `draw` tire une frontière (`boundary.ts`), la plus extérieure
 * d'abord, tirée de nouveau quand elle paraît dans le contenu ou dans une autre, ou l'inverse.
 */
export function composeMessage(values: MessageValues, files: readonly MessageFile[], draw: () => string): string {
  const top = [...headerLines(values), "MIME-Version: 1.0"]
  const body = bodyOf(values, files)
  const multiparts: Part[] = []
  const content = [...top]
  walk(body, multiparts, content)
  const text = content.join(CRLF)
  const boundaries = new Map<Part, string>()
  for (const part of multiparts) {
    let boundary = draw()
    while (text.includes(boundary) || [...boundaries.values()].some((other) => other.includes(boundary) || boundary.includes(other))) boundary = draw()
    boundaries.set(part, boundary)
  }
  const { headers, lines } = rendered(body, boundaries)
  return [...top, ...headers, "", ...lines].map((line) => `${line}${CRLF}`).join("")
}
