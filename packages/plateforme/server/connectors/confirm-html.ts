// Un corps HTML lu avant l'accord (`confirm-read.ts`), mis en lignes pour la personne qui approuve : son texte sans balises,
// toutes ses adresses, celles de ses styles comprises, et les textes que ses images et ses champs portent en attribut. Lu par
// parse5, l'analyseur de la norme HTML, comme un navigateur le lirait sans script. Un texte que le style cacherait est
// montré. Sans ce module, la personne approuverait un texte dont elle ne verrait pas où mènent les liens.
import { parse, type DefaultTreeAdapterTypes } from "parse5"
import { withoutInvisible } from "../files/readers/invisible"
import { block, oneLine, Unreadable } from "./confirm-lines"

type Node = DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.ParentNode

/** Ce que ces éléments contiennent ne s'affiche pas dans la page ; un style garde ses adresses. */
const NOT_DISPLAYED = new Set(["style", "script", "title"])
const LINES = new Set(["br", "p", "div", "tr", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "table", "blockquote", "hr", "pre", "option", "section", "article", "header", "footer"])
const CELLS = new Set(["td", "th"])
const ADDRESSES = new Set(["href", "src", "action", "formaction", "background", "poster", "data", "cite", "longdesc", "xlink:href"])
const ADDRESS_LISTS = new Set(["srcset", "imagesrcset"])

/** Les adresses d'un `srcset`, découpées comme la norme : une virgule dans une adresse en fait partie, en fin elle la sépare. */
function candidates(srcset: string): string[] {
  const found: string[] = []
  let rest = srcset
  for (;;) {
    const [whole, address] = /^[\s,]*(\S*)/.exec(rest) ?? ["", ""]
    if (!address) return found
    found.push(address.replace(/,+$/, ""))
    rest = rest.slice(whole.length)
    if (!address.endsWith(",")) rest = rest.replace(/^(?:\([^)]*\)?|[^,(])*/, "")
  }
}

/** Le nom `url` d'un style, une lettre pouvant y être écrite par son code (`\75 rl`). */
const URL_NAME = String.raw`(?:\\?u|\\0{0,4}[57]5\s?)(?:\\?r|\\0{0,4}[57]2\s?)(?:\\?l|\\0{0,4}[46]c\s?)`
const QUOTED = String.raw`"((?:\\[\s\S]|[^"\\])*)"?|'((?:\\[\s\S]|[^'\\])*)'?`
/** De gauche à droite, pour qu'un commentaire ou une chaîne se lise d'un bloc : commentaire, `url(…)`, chaîne seule. */
const STYLE_PARTS = new RegExp(String.raw`/\*[\s\S]*?(?:\*/|$)|${URL_NAME}\(\s*(?:${QUOTED}|((?:\\[\s\S]|[^)\\])*))|${QUOTED}`, "gi")
const unescaped = (value: string): string =>
  value.replace(/\\(?:([0-9a-f]{1,6})\s?|\r?\n|([\s\S]))/gi, (_whole, code?: string, plain?: string) => {
    if (code === undefined) return plain ?? ""
    const point = Number.parseInt(code, 16)
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "\uFFFD"
  })

/** Les adresses d'un style : chaque `url(…)`, et une chaîne seule qui a la forme d'une adresse (`@import`, `image-set`). */
function styleAddresses(css: string): string[] {
  return [...css.matchAll(STYLE_PARTS)].flatMap(([, double, single, bare, aloneDouble, aloneSingle]) => {
    const address = double ?? single ?? bare
    if (address !== undefined) return [unescaped(address)]
    const alone = unescaped(aloneDouble ?? aloneSingle ?? "")
    return /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(alone) ? [alone] : []
  })
}

type Seen = { text: string[]; addresses: Set<string>; labels: Set<string> }

function readAttributes({ attrs }: DefaultTreeAdapterTypes.Element, { addresses, labels }: Seen): void {
  const given = new Map(attrs.map(({ prefix, name, value }) => [prefix ? `${prefix}:${name}` : name, value]))
  for (const [name, value] of given) {
    if (ADDRESSES.has(name)) addresses.add(value)
    else if (ADDRESS_LISTS.has(name)) for (const one of candidates(value)) addresses.add(one)
    else if (name === "ping") for (const one of value.split(/\s+/)) addresses.add(one)
    else if (name === "content" && given.get("http-equiv")?.trim().toLowerCase() === "refresh") addresses.add(value)
    else if (name === "alt" || name === "value") labels.add(value)
    // Tout autre attribut : `style`, et ceux d'une image vectorielle (`fill`, `mask`), qui portent aussi `url(…)`.
    else for (const one of styleAddresses(value)) addresses.add(one)
  }
}

/** Un élément : ses attributs et, d'un style, ses adresses ; rend le blanc qui le borde, et si son contenu est montré. */
function readElement(element: DefaultTreeAdapterTypes.Element, seen: Seen): { space: string; shown: boolean } {
  const { tagName, childNodes, sourceCodeLocation } = element
  readAttributes(element, seen)
  if (tagName === "style") for (const one of styleAddresses(childNodes.map((child) => ("value" in child ? child.value : "")).join(""))) seen.addresses.add(one)
  // Un bloc qui ne se ferme pas prend toute la suite du message : elle est montrée.
  return { space: LINES.has(tagName) ? "\n" : CELLS.has(tagName) ? " " : "", shown: !NOT_DISPLAYED.has(tagName) || !sourceCodeLocation?.endTag }
}

/** La page analysée ; ce que l'analyseur ne lit pas ne peut pas être montré, donc pas approuvé. */
function parsed(html: string): DefaultTreeAdapterTypes.Document {
  // Un demi-caractère Unicode ne s'affiche pas : il serait remplacé sans le dire.
  if (!html.isWellFormed()) throw new Unreadable("its HTML text has broken characters")
  try {
    return parse(html, { scriptingEnabled: false, sourceCodeLocationInfo: true })
  } catch (error) {
    console.error("[platform] confirm: an HTML text could not be parsed", error instanceof Error ? error.name : "unknown")
    throw new Unreadable("its HTML text cannot be read")
  }
}

/** Tout le corps, dans l'ordre, sans récursion : l'imbrication d'un message n'est pas bornée. */
function read(html: string): Seen {
  const seen: Seen = { text: [], addresses: new Set(), labels: new Set() }
  // Une chaîne en attente est le blanc à poser à la fin d'un élément.
  const waiting: (Node | string)[] = [parsed(html)]
  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    if (typeof node === "string") seen.text.push(node)
    else if ("value" in node) seen.text.push(node.value)
    if (typeof node === "string" || !("childNodes" in node)) continue
    const { space, shown } = "tagName" in node ? readElement(node, seen) : { space: "", shown: true }
    seen.text.push(space)
    waiting.push(space)
    if ("content" in node) waiting.push(node.content)
    if (shown) waiting.push(...node.childNodes.toReversed())
  }
  return seen
}

/** Une adresse comme un navigateur la prend : sans tabulation ni saut de ligne, ni blanc aux bords. */
const address = (value: string): string => value.replace(/[\t\n\r]+/g, "").trim()
const listed = (values: Iterable<string>): string[] => [...new Set([...values].map(oneLine))].filter((value) => value !== "")
const squeezed = (text: string): string => withoutInvisible(text).text.replace(/\s+/g, "")

/**
 * Un corps HTML en lignes : son texte sous `title`, ou une ligne quand l'un des textes `plain` dit la même chose, ou « none » s'il n'en a pas ; toutes ses
 * adresses, même celles que le texte affiche ; les textes de ses images et de ses champs (`alt`, `value`).
 */
export function htmlLines(html: string, title: string, plain: readonly string[] = []): string[] {
  const seen = read(html)
  const text = seen.text.join("").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
  const addresses = listed([...seen.addresses].map(address))
  const labels = listed(seen.labels)
  const same = text !== "" && plain.some((one) => squeezed(one) === squeezed(text))
  return [
    ...(same ? ["HTML version: the same text."] : text !== "" ? block(title, text) : [`${title}: none`]),
    ...(addresses.length > 0 ? block("Addresses in the HTML version", addresses.join("\n")) : []),
    ...(labels.length > 0 ? block("Texts of images and fields in the HTML version", labels.join("\n")) : []),
  ]
}
