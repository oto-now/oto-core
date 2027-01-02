// Des documents Word construits dans le test, pas de binaire commité : les parties qu'écrit un traitement de texte (types
// de contenu, relations, propriétés, styles, listes, corps, notes), zippées par `fflate`, ou entrée par entrée (`rawZip`)
// pour un document piégé. Sans lui, chaque cas du lecteur Word demanderait un fichier fait à la main.
import { strToU8, zipSync } from "fflate"
import { deflated, type RawEntry } from "./xlsx"

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

const escapeXml = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;")

/** Un passage, ses propriétés (`<w:vanish/>`) devant. */
export const r = (text: string, properties = "") => `<w:r>${properties === "" ? "" : `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`

/** Un paragraphe : un texte, ou des passages en XML, et ses propriétés. */
export const p = (content: string, properties = "") => `<w:p>${properties === "" ? "" : `<w:pPr>${properties}</w:pPr>`}${content.startsWith("<") ? content : content === "" ? "" : r(content)}</w:p>`

/** Un titre de niveau 1 à 9, par son style. */
export const h = (level: number, text: string) => p(text, `<w:pStyle w:val="Titre${level}"/>`)

/** Un élément de la liste `list` (1 : puces, 2 : numéros), au niveau `level`. */
export const li = (list: number, text: string, level = 0) => p(text, `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr>`)

/** Une cellule : un texte, ou des blocs en XML. */
export const tc = (content: string, properties = "") => `<w:tc>${properties === "" ? "" : `<w:tcPr>${properties}</w:tcPr>`}${content.startsWith("<") ? content : p(content)}</w:tc>`
export const tr = (cells: readonly string[], properties = "") => `<w:tr>${properties === "" ? "" : `<w:trPr>${properties}</w:trPr>`}${cells.map((cell) => (cell.startsWith("<w:tc>") ? cell : tc(cell))).join("")}</w:tr>`
export const tbl = (...rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid>${rows.join("")}</w:tbl>`

/** `depth` tableaux l'un dans l'autre autour d'un bloc. */
export const nestedTables = (depth: number, inner: string) => Array.from({ length: depth }).reduce<string>((block) => tbl(tr([tc(block)])), inner)

/** Une image et sa description. */
export const image = (alt: string, properties = "") =>
  `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Image 1"${alt === "" ? "" : ` descr="${escapeXml(alt)}"`}${properties}/><a:graphic><pic:pic><a:blip r:embed="rId9"/></pic:pic></a:graphic></wp:inline></w:drawing></w:r>`

const heading = (level: number) => `<w:style w:type="paragraph" w:styleId="Titre${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/></w:style>`

/** Les styles d'un Word français : le nom affiché change, le nom invariant (`heading 1`) reste. */
const STYLES = `<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="fr-FR"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[1, 2, 3].map(heading).join("")}<w:style w:type="paragraph" w:styleId="Annexe"><w:name w:val="Annexe"/><w:basedOn w:val="Titre2"/></w:style><w:style w:type="paragraph" w:styleId="Article"><w:name w:val="Article"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="character" w:styleId="Masque"><w:name w:val="Masque"/><w:rPr><w:vanish/></w:rPr></w:style>`

const level = (at: number, format: string, text: string) => `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`

/** Les listes : 1 à puces, 2 numérotée (`1.`, `a)`), 3 « Article 1 ». */
const NUMBERING = [
  `<w:abstractNum w:abstractNumId="0">${level(0, "bullet", "\uf0b7")}${level(1, "bullet", "o")}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="1">${level(0, "decimal", "%1.")}${level(1, "lowerLetter", "%2)")}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="2">${level(0, "decimal", "Article %1 –")}</w:abstractNum>`,
  ...[1, 2, 3].map((id) => `<w:num w:numId="${id}"><w:abstractNumId w:val="${id - 1}"/></w:num>`),
].join("")

export type DocxSpec = {
  body: string
  title?: string
  styles?: string
  footnotes?: Record<number, string>
  endnotes?: Record<number, string>
  /** Des relations du corps en plus, en XML. */
  relations?: string
  /** Des parties remplacées ou ajoutées, par nom. */
  parts?: Record<string, string | Uint8Array>
}

const notes = (kind: "footnote" | "endnote", texts: Record<number, string>) =>
  `${DECL}<w:${kind}s ${W}><w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>${Object.entries(texts)
    .map(([id, text]) => `<w:${kind} w:id="${id}">${text.startsWith("<") ? text : p(`<w:r><w:${kind}Ref/></w:r>${r(` ${text}`)}`)}</w:${kind}>`)
    .join("")}</w:${kind}s>`

/** Une partie Word complète autour de son contenu. */
export const wordPart = (root: string, content: string) => `${DECL}<w:${root} ${W}>${content}</w:${root}>`

/** Les parties d'un document, par nom. */
export function docxParts(spec: DocxSpec): Record<string, string | Uint8Array> {
  const relation = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`
  const relations = (content: string) => `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`
  return {
    "[Content_Types].xml": `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "_rels/.rels": relations(`${relation("rId1", "officeDocument", "word/document.xml")}<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`),
    "docProps/core.xml": `${DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">${spec.title === undefined ? "" : `<dc:title>${escapeXml(spec.title)}</dc:title>`}</cp:coreProperties>`,
    "word/_rels/document.xml.rels": relations(`${relation("rId1", "styles", "styles.xml")}${relation("rId2", "numbering", "numbering.xml")}${relation("rId3", "footnotes", "footnotes.xml")}${relation("rId4", "endnotes", "/word/endnotes.xml")}${spec.relations ?? ""}`),
    "word/styles.xml": wordPart("styles", `${STYLES}${spec.styles ?? ""}`),
    "word/numbering.xml": wordPart("numbering", NUMBERING),
    ...(spec.footnotes ? { "word/footnotes.xml": notes("footnote", spec.footnotes) } : {}),
    ...(spec.endnotes ? { "word/endnotes.xml": notes("endnote", spec.endnotes) } : {}),
    "word/document.xml": wordPart("document", `<w:body>${spec.body}<w:sectPr/></w:body>`),
    ...spec.parts,
  }
}

/** Les octets d'un document, zippés comme un traitement de texte les zippe (DEFLATE). */
export function docxBytes(spec: DocxSpec): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(docxParts(spec)).map(([name, content]) => [name, typeof content === "string" ? strToU8(content) : content])))
}

/** Les entrées d'un document pour `rawZip`, chacune remplaçable par une entrée écrite à la main. */
export const rawDocxEntries = (spec: DocxSpec, replaced: Record<string, RawEntry> = {}): RawEntry[] =>
  Object.entries(docxParts(spec)).map(([name, content]) => replaced[name] ?? deflated(name, content))

/** Un contrat comme un traitement de texte l'écrit : titres, listes, tableau, image, révisions, notes. */
export const CONTRACT: DocxSpec = {
  title: "Contrat cadre",
  body: [
    p("Entre les parties soussignées, où l’été s’achève."),
    h(1, "Objet"),
    p(`${r("Le prestataire ")}<w:ins w:id="1" w:author="A">${r("exécute")}</w:ins><w:del w:id="2" w:author="A"><w:r><w:delText>envisage</w:delText></w:r></w:del>${r(" la mission")}<w:r><w:footnoteReference w:id="1"/></w:r>${r(".")}`),
    li(1, "Conseil"),
    li(1, "Dont audit", 1),
    li(1, "Formation"),
    p("Ordre :"),
    li(2, "Commande"),
    li(2, "Accord", 1),
    li(2, "Livraison"),
    h(2, "Prix & délais"),
    tbl(tr(["Poste", "Montant"]), tr(["Audit | conseil", tc(`${p("1 200 €")}${p("hors taxes")}`)]), tr([tc("Total : 1 200 €", '<w:gridSpan w:val="2"/>')])),
    p(image("Courbe des délais")),
    p("Fin.", '<w:pStyle w:val="Normal"/>'),
    p(`${r("Voir")}<w:r><w:br/></w:r>${r("aussi")}<w:r><w:tab/></w:r>${r("l’annexe")}<w:r><w:endnoteReference w:id="1"/></w:r>`),
  ].join(""),
  footnotes: { 1: "Décrite en annexe.", 2: "Jamais citée." },
  endnotes: { 1: "Annexe A." },
}

/** Le texte de chaque partie de `CONTRACT`, tel que le lecteur le rend. */
export const CONTRACT_TEXTS: Record<string, string> = {
  "(start of file)": "Entre les parties soussignées, où l’été s’achève.",
  Objet: "# Objet\n\nLe prestataire exécute la mission[^1].\n\n- Conseil\n  - Dont audit\n- Formation\n\nOrdre :\n\n1. Commande\n  a) Accord\n2. Livraison",
  "Prix & délais":
    "## Prix & délais\n\n| Poste | Montant |\n| --- | --- |\n| Audit \\| conseil | 1 200 € hors taxes |\n| Total : 1 200 € |  |\n\n[image: Courbe des délais]\n\nFin.\n\nVoir\naussi\tl’annexe[^2]",
  "(notes)": "[^1]: Décrite en annexe.\n\n[^2]: Annexe A.\n\n(Not read: 1 tracked deletion.)",
}
