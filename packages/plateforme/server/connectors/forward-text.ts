// Le corps d'un message transféré (`connecteurs-et-comptes.md` § Transférer un message) : le texte de l'appelant d'abord,
// puis l'en-tête du message d'origine (De, Date, Objet, À, Cc), puis son contenu, dans la version texte et dans la version
// HTML. Une partie qui n'a qu'une version est écrite dans les deux : aucun lecteur n'en perd. Chaque HTML est relu puis récrit
// par parse5, donc refermé, et gardé dans son bloc : ni une balise ouverte ni un style de l'un ne cache l'autre. Sans ce module, le texte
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

/** Ce qui vaut pour toute la page, et non pour le bloc qui le porte : retiré. */
const PAGE_WIDE = new Set(["style", "link", "base", "meta", "script"])
/** Les propriétés qui sortent un élément de sa place : retirées des styles écrits sur les éléments. */
const MOVING = /^(?:-(?:webkit|moz|ms|o)-)?(?:position|z-index|inset.*|top|right|bottom|left|transform|translate|rotate|scale|zoom|offset.*|all)$/
/** Le bloc de l'un et de l'autre : rien de ce qu'il contient ne s'affiche hors de lui. */
const KEPT_INSIDE = "position:relative;overflow:hidden"

type Element = DefaultTreeAdapterTypes.Element

/** Un style écrit sur un élément, sans ce qui le déplacerait ; écrit avec un échappement ou un commentaire, il est retiré entier. */
function stayingStyle(style: string): string {
  if (/\\|\/\*/.test(style)) return ""
  const stays = (declaration: string): boolean => {
    const colon = declaration.indexOf(":")
    const name = declaration.slice(0, Math.max(colon, 0)).trim().toLowerCase()
    return /^[a-z-]+$/.test(name) && !MOVING.test(name) && !(name.startsWith("margin") && declaration.includes("-", colon))
  }
  const declarations = style.split(";").filter((one) => one.trim() !== "")
  const staying = declarations.filter(stays)
  return staying.length === declarations.length ? style : staying.join(";")
}

/** Retire d'une page ce qui vaudrait hors de son bloc, et ses commentaires ; dit si quelque chose l'a été. */
function kept(root: DefaultTreeAdapterTypes.ParentNode): boolean {
  let changed = false
  const waiting: DefaultTreeAdapterTypes.ParentNode[] = [root]
  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    const stays = (child: DefaultTreeAdapterTypes.ChildNode): boolean => child.nodeName !== "#comment" && !("tagName" in child && PAGE_WIDE.has(child.tagName))
    for (const child of node.childNodes) {
      if (!("tagName" in child)) continue
      // Une feuille de style ou un script jamais refermé a pris la suite du message : la retirer perdrait du texte sans le dire.
      if ((child.tagName === "style" || child.tagName === "script") && !child.sourceCodeLocation?.endTag) throw new Unreadable("its HTML text has a block that is never closed")
      if (child.tagName === "plaintext") throw new Unreadable("its HTML text has a block that nothing closes")
      if (!stays(child)) continue
      const style = child.attrs.find(({ name }) => name === "style")
      const value = stayingStyle(style?.value ?? "")
      changed ||= style !== undefined && value !== style.value
      if (style) style.value = value
      waiting.push(child)
      if ("content" in child) waiting.push((child as DefaultTreeAdapterTypes.Template).content)
    }
    const staying = node.childNodes.filter(stays)
    changed ||= staying.length !== node.childNodes.length
    node.childNodes = staying
  }
  return changed
}

/**
 * Le HTML de l'un ou de l'autre, refermé, dans un bloc à lui : ni ses feuilles de style, ni un élément déplacé ne changent ce
 * qui s'affiche hors du bloc. `trimmed` : quelque chose en a été retiré.
 */
function closed(html: string, budget: HtmlBudget): { html: string; trimmed: boolean } {
  const page = parsedPage(html, budget)
  const trimmed = kept(page)
  const named = (parent: DefaultTreeAdapterTypes.ParentNode | undefined, name: string) => parent?.childNodes.find((node): node is Element => "tagName" in node && node.tagName === name)
  const root = named(page, "html")
  const [head, body] = [named(root, "head"), named(root, "body")]
  // Un jeu de cadres n'a pas de corps.
  if (!head || !body) throw new Unreadable("its HTML text is made of frames")
  const { createElement, createDocumentFragment, appendChild } = defaultTreeAdapter
  const inner = createElement("div", body.namespaceURI, body.attrs.filter(({ name }) => name === "style" || name === "dir" || name === "lang"))
  for (const node of [...head.childNodes, ...body.childNodes]) appendChild(inner, node)
  const outer = createElement("div", body.namespaceURI, [{ name: "style", value: KEPT_INSIDE }])
  appendChild(outer, inner)
  const holder = createDocumentFragment()
  appendChild(holder, outer)
  return { html: serialize(holder), trimmed }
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
 * Le HTML n'est écrit que si l'un des deux en a. `trimmed` : une mise en page qui valait pour tout le message en a été retirée.
 */
export function forwardedBody(own: Versions, headers: ReadonlyMap<string, readonly string[]>, original: Versions): { text: string; html?: string; trimmed: boolean } {
  const lines = [RULE, ...headerBlock(headers)]
  const budget = new HtmlBudget()
  const intro: Versions = own.text === null && own.html === null ? { text: "", html: null } : joined([own])
  const text = [...(intro.text ? [intro.text, ""] : []), ...lines, "", original.text ?? ""].join("\n")
  if (intro.html === null && original.html === null) return { text, trimmed: false }
  const first = intro.html === null ? { html: intro.text ? asHtml(intro.text) : "", trimmed: false } : closed(intro.html, budget)
  const last = original.html === null ? { html: asHtml(original.text ?? ""), trimmed: false } : closed(original.html, budget)
  return { text, html: [first.html, `<br>${asHtml(lines.join("\n"))}<br>`, last.html].join("\n"), trimmed: first.trimmed || last.trimmed }
}
