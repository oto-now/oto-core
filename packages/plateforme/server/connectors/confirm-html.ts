// Un corps HTML lu avant l'accord (`confirm-read.ts`), mis en lignes pour la personne qui approuve : son texte sans balises,
// toutes ses adresses, celles de ses styles comprises, et les textes que ses images, ses liens et ses champs portent en
// attribut. Lu par parse5, l'analyseur de la norme HTML, comme un navigateur le lirait sans script, dans les bornes de
// `confirm-html-page.ts`. Un texte que le style cacherait est montré, comme celui des commentaires conditionnels, que
// certaines versions d'Outlook affichent. Sans ce module, la personne approuverait un texte dont elle ne verrait pas où
// mènent les liens.
import type { DefaultTreeAdapterTypes } from "parse5"
import { withoutInvisible } from "../files/readers/invisible"
import { srcsetAddresses, styleAddresses } from "./confirm-html-addresses"
import { parsedPage, type HtmlBudget } from "./confirm-html-page"
import { block, oneLine } from "./confirm-lines"

type Node = DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.ParentNode

const HTML = "http://www.w3.org/1999/xhtml"
/** Ce que ces éléments contiennent ne s'affiche pas dans la page ; un style garde ses adresses. */
const NOT_DISPLAYED = new Set(["style", "script", "title"])
const LINES = new Set(["br", "p", "div", "tr", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "table", "blockquote", "hr", "pre", "option", "section", "article", "header", "footer"])
const CELLS = new Set(["td", "th"])
const ADDRESSES = new Set(["href", "src", "action", "formaction", "background", "poster", "data", "cite", "longdesc", "xlink:href"])
const ADDRESS_LISTS = new Set(["srcset", "imagesrcset"])
const LABELS = new Set(["alt", "value", "placeholder", "label", "title"])

/** Ce qui se lit d'une page : son texte, ses adresses, les textes de ses attributs, et combien de commentaires elle porte. */
type Seen = { text: string[]; addresses: Set<string>; labels: Set<string>; comments: number }
const nothing = (): Seen => ({ text: [], addresses: new Set(), labels: new Set(), comments: 0 })
/** Une page à lire, et ce qu'elle complète : la page, ou ce que montrent certaines versions d'Outlook. */
type Page = { html: string; seen: Seen }

function readAttributes({ attrs }: DefaultTreeAdapterTypes.Element, { addresses, labels }: Seen): void {
  const given = new Map(attrs.map(({ prefix, name, value }) => [prefix ? `${prefix}:${name}` : name, value]))
  for (const [name, value] of given) {
    if (ADDRESSES.has(name)) addresses.add(value)
    else if (ADDRESS_LISTS.has(name)) for (const one of srcsetAddresses(value)) addresses.add(one)
    else if (name === "ping") for (const one of value.split(/\s+/)) addresses.add(one)
    else if (name === "content" && given.get("http-equiv")?.trim().toLowerCase() === "refresh") addresses.add(value)
    else if (LABELS.has(name)) labels.add(value)
    // Tout autre attribut : `style`, et ceux d'une image vectorielle (`fill`, `mask`), qui portent aussi `url(…)`.
    else if (name !== "srcdoc") for (const one of styleAddresses(value)) addresses.add(one)
  }
}

/** Un élément : ses attributs et, d'un style, ses adresses ; rend le blanc qui le borde, et si son contenu est montré. */
function readElement(element: DefaultTreeAdapterTypes.Element, seen: Seen): { space: string; shown: boolean } {
  const { tagName, namespaceURI, childNodes, sourceCodeLocation } = element
  readAttributes(element, seen)
  if (tagName === "style") for (const one of styleAddresses(childNodes.map((child) => ("value" in child ? child.value : "")).join(""))) seen.addresses.add(one)
  // Un bloc qui ne se ferme pas prend toute la suite du message : elle est montrée. Le titre d'une image vectorielle aussi.
  return { space: LINES.has(tagName) ? "\n" : CELLS.has(tagName) ? " " : "", shown: !NOT_DISPLAYED.has(tagName) || namespaceURI !== HTML || !sourceCodeLocation?.endTag }
}

/** Un commentaire vide, ou la fin d'une condition d'Outlook : il ne porte rien. */
const MARK = /^\s*(?:(?:<!)?\[endif\]\s*)?$/i

/** Le contenu d'un commentaire conditionnel (`[if mso]>…`), quelle que soit sa condition ; `null` pour tout autre. */
function conditional(data: string): string | null {
  if (!/^\s*\[if/i.test(data)) return null
  const opened = data.indexOf("]>")
  return opened < 0 ? data : data.slice(opened + 2)
}

/** Une page, dans l'ordre ; rend les pages qu'elle contient : le document d'un cadre, les commentaires conditionnels. */
function readPage({ html, seen }: Page, outlook: Seen, budget: HtmlBudget): Page[] {
  const inside: Page[] = []
  // Une chaîne en attente est le blanc à poser à la fin d'un élément.
  const waiting: (Node | string)[] = [parsedPage(html, budget)]
  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    if (typeof node === "string") seen.text.push(node)
    else if ("value" in node) seen.text.push(node.value)
    else if ("data" in node) {
      const content = conditional(node.data)
      if (content !== null) inside.push({ html: content, seen: outlook })
      else if (!MARK.test(node.data)) seen.comments += 1
    }
    if (typeof node === "string" || !("childNodes" in node)) continue
    const { space, shown } = "tagName" in node ? readElement(node, seen) : { space: "", shown: true }
    if ("tagName" in node && node.tagName === "iframe") for (const { name, value } of node.attrs) if (name === "srcdoc") inside.push({ html: value, seen })
    seen.text.push(space)
    waiting.push(space)
    if ("content" in node) waiting.push(node.content)
    if (shown) for (let index = node.childNodes.length - 1; index >= 0; index -= 1) waiting.push(node.childNodes[index])
  }
  return inside
}

/** Un corps et tout ce qu'il contient, chaque page lue une fois, sans récursion. */
function read(html: string, budget: HtmlBudget): { page: Seen; outlook: Seen } {
  const [page, outlook] = [nothing(), nothing()]
  const waiting: Page[] = [{ html, seen: page }]
  for (let at = 0; at < waiting.length; at += 1) {
    if (at > 0) waiting[at].seen.text.push("\n")
    for (const one of readPage(waiting[at], outlook, budget)) waiting.push(one)
  }
  return { page, outlook }
}

/** Une adresse comme un navigateur la prend : sans tabulation ni saut de ligne, ni blanc aux bords. */
const address = (value: string): string => value.replace(/[\t\n\r]+/g, "").trim()
const listed = (values: Iterable<string>): string[] => [...new Set([...values].map(oneLine))].filter((value) => value !== "")
const written = ({ text }: Seen): string => text.join("").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
const attributes = ({ addresses, labels, comments }: Seen, where: string): string[] => {
  const [links, texts] = [listed([...addresses].map(address)), listed(labels)]
  return [
    ...(links.length > 0 ? block(`Addresses in ${where}`, links.join("\n")) : []),
    ...(texts.length > 0 ? block(`Texts of images, links and fields in ${where}`, texts.join("\n")) : []),
    ...(comments > 0 ? [`Comments in ${where}, sent but never displayed: ${comments}`] : []),
  ]
}

/** Le texte d'un corps HTML, sans ses adresses ni ce que seul Outlook montre : la version texte d'un message qui n'en a pas. */
export const htmlText = (html: string, budget: HtmlBudget): string => written(read(html, budget).page)

/** Un texte sans blancs ni caractères invisibles, pour dire que deux versions disent la même chose. */
export const squeezed = (text: string): string => withoutInvisible(text).text.replace(/\s+/g, "")

/**
 * Un corps HTML en lignes : son texte sous `title`, ou une ligne quand `plain`, les textes resserrés (`squeezed`) des autres
 * versions, dit la même chose, ou « none » s'il n'en a pas ; toutes ses adresses, même celles que le texte affiche ; les
 * textes de ses images, liens et champs ; puis ce que seules certaines versions d'Outlook montrent.
 */
export function htmlLines(html: string, title: string, budget: HtmlBudget, plain: ReadonlySet<string> = new Set()): string[] {
  const { page, outlook } = read(html, budget)
  const [text, only] = [written(page), written(outlook)]
  return [
    ...(text === "" ? [`${title}: none`] : plain.has(squeezed(text)) ? ["HTML version: the same text."] : block(title, text)),
    ...attributes(page, "the HTML version"),
    ...(only === "" ? [] : block("Shown by some versions of Outlook only", only)),
    ...attributes(outlook, "what some versions of Outlook only show"),
  ]
}
