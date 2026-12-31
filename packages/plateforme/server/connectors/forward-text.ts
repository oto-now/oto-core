// Le corps d'un message transféré (`connecteurs-et-comptes.md` § Transférer un message) : le texte de l'appelant d'abord,
// puis l'en-tête du message d'origine (De, Date, Objet, À, Cc), puis son contenu, dans la version texte et dans la version
// HTML. Une partie qui n'a qu'une version est écrite dans les deux : aucun lecteur n'en perd. Chaque HTML est relu puis récrit
// par parse5, donc refermé : une balise ou un commentaire ouvert d'un côté n'avale pas l'autre. Sans ce module, le texte
// d'origine pourrait passer pour celui de l'appelant, ou disparaître derrière lui.
import { defaultTreeAdapter, serialize, type DefaultTreeAdapterTypes } from "parse5"
import { withoutInvisible } from "../files/readers/invisible"
import { htmlText } from "./confirm-html"
import { HtmlBudget, parsedPage } from "./confirm-html-page"
import { Unreadable } from "./confirm-lines"

/** Les deux versions d'un contenu ; `null` : il n'a pas celle-là. */
export type Versions = { text: string | null; html: string | null }

const RULE = "---------- Forwarded message ----------"
const FORWARDED = /^\s*(?:fwd?|tr)\s*:/i
/** L'objet le plus long repris de l'original : au-delà, l'appelant donne le sien. */
const SUBJECT_MAX = 900

/** Une valeur d'en-tête de l'original sur une seule ligne, sans caractère invisible ni de contrôle. */
export const cleanLine = (value: string): string => withoutInvisible(value).text.replace(/[\s\u0085\u2028\u2029]+/g, " ").trim()

const escaped = (text: string): string => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`)
const asHtml = (text: string): string => `<div>${escaped(text.replace(/\r\n?/g, "\n")).replace(/\n/g, "<br>\n")}</div>`

/** Le HTML d'un bloc, refermé : ses styles, puis son contenu, sous un `div` qui garde le style de sa page. */
function closed(html: string, budget: HtmlBudget): string {
  const page = parsedPage(html, budget)
  const root = page.childNodes.find((node): node is DefaultTreeAdapterTypes.Element => "tagName" in node && node.tagName === "html")
  const [head, body] = ["head", "body"].map((name) => root?.childNodes.find((node): node is DefaultTreeAdapterTypes.Element => "tagName" in node && node.tagName === name))
  // Un jeu de cadres n'a pas de corps, et rien ne referme `plaintext` : l'un et l'autre avaleraient la suite.
  if (!root || !head || !body) throw new Unreadable("its HTML text is made of frames")
  const waiting: DefaultTreeAdapterTypes.ParentNode[] = [root]
  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    for (const child of node.childNodes) {
      if (!("childNodes" in child)) continue
      if (child.tagName === "plaintext") throw new Unreadable("its HTML text has a block that nothing closes")
      waiting.push(child)
      if ("content" in child) waiting.push(child.content)
    }
  }
  const block = defaultTreeAdapter.createElement("div", body.namespaceURI, body.attrs.filter(({ name }) => name === "style" || name === "dir" || name === "lang"))
  const holder = defaultTreeAdapter.createDocumentFragment()
  defaultTreeAdapter.appendChild(holder, block)
  // Hors du corps et de l'en-tête, il ne reste que des commentaires : ils partent avec le reste.
  const outside = [...page.childNodes, ...root.childNodes].filter((node) => node.nodeName === "#comment")
  for (const node of [...outside, ...head.childNodes, ...body.childNodes]) defaultTreeAdapter.appendChild(block, node)
  return serialize(holder)
}

/** Des contenus à la suite, en deux versions : celle qui manque à l'un se tire de l'autre dès qu'un voisin l'a. */
export function joined(parts: readonly Versions[]): Versions {
  const html = parts.some((part) => part.html !== null)
  const budget = new HtmlBudget()
  const texts = parts.map(({ text, html: page }) => text ?? (page === null ? "" : htmlText(page, budget)))
  return {
    text: parts.length === 0 ? null : texts.join("\n"),
    html: html ? parts.map(({ text, html: page }) => page ?? asHtml(text ?? "")).join("\n") : null,
  }
}

/** Les en-têtes montrés de l'original, dans cet ordre ; jamais `Bcc`. Un en-tête répété l'est en entier. */
function headerBlock(headers: ReadonlyMap<string, readonly string[]>): string[] {
  return ["From", "Date", "Subject", "To", "Cc"].flatMap((name) => {
    const value = (headers.get(name.toLowerCase()) ?? []).map(cleanLine).filter((one) => one !== "").join(", ")
    return value === "" ? [] : [`${name}: ${value}`]
  })
}

/** L'objet du transfert quand l'appelant n'en donne pas : celui de l'original, précédé de « Fwd: ». */
export function forwardedSubject(headers: ReadonlyMap<string, readonly string[]>): string {
  const subject = cleanLine(headers.get("subject")?.[0] ?? "")
  if (subject.length > SUBJECT_MAX) throw new Unreadable("its subject is too long to be taken: give a subject")
  return FORWARDED.test(subject) ? subject : `Fwd: ${subject}`.trim()
}

/**
 * Le corps du transfert, dans ses deux versions : le texte de l'appelant (`own`), puis l'en-tête et le contenu de l'original.
 * Le HTML n'est écrit que si l'un des deux en a.
 */
export function forwardedBody(own: Versions, headers: ReadonlyMap<string, readonly string[]>, original: Versions): { text: string; html?: string } {
  const lines = [RULE, ...headerBlock(headers)]
  const budget = new HtmlBudget()
  const intro: Versions = own.text === null && own.html === null ? { text: "", html: null } : joined([own])
  const text = [...(intro.text ? [intro.text, ""] : []), ...lines, "", original.text ?? ""].join("\n")
  if (intro.html === null && original.html === null) return { text }
  const first = intro.html === null ? (intro.text ? asHtml(intro.text) : "") : closed(intro.html, budget)
  const last = original.html === null ? asHtml(original.text ?? "") : closed(original.html, budget)
  return { text, html: [first, `<br>${asHtml(lines.join("\n"))}<br>`, last].join("\n") }
}
