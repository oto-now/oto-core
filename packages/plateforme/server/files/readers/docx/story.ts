// Un texte d'un document Word, le corps ou les notes (ECMA-376 partie 1 § 17.3, 17.4, 17.13), lu au fil de son XML : chaque
// paragraphe devient un titre, un élément de liste, une rangée ou du texte. Les révisions se lisent acceptées : ce qui est
// supprimé ou déplacé ailleurs part, un paragraphe dont la marque est supprimée rejoint le suivant. Le texte masqué
// (directement, par un style, un tableau, une rangée ou un dessin) part et se compte. Rien n'est suivi ni exécuté : ni lien,
// ni champ, ni objet inséré. Sans lui, le document n'aurait pas de texte.
import type { XmlAttributes } from "../xml"
import { ReaderStatusError } from "../status"
import { BULLET, type Numbering } from "./numbering"
import type { TextParts } from "./parts"
import { BODY_LEVEL, type ListPlace, type Styles } from "./styles"
import { Table } from "./table"
import { LINE_BREAK, oneLine, visible } from "./visible"
import { integer, isOn, walkPart, type PartSource } from "./walk"

/** Tableaux imbriqués au plus. */
const TABLES_MAX = 20
/** Le texte d'un titre gardé, et celui d'une description d'image. */
const HEADING_MAX = 500
const ALT_MAX = 300

type Paragraph = { text: string; lost: number; passages: number; inHidden: boolean; style?: string; outline?: number; list: ListPlace; merged: boolean; ghost: boolean; tables: number }
type TextRun = { style?: string; hidden?: boolean }
type Drawing = { alt: string; image: boolean; hidden: boolean }

/** Ce que partagent le corps et les notes d'un document. */
export type StoryContext = { styles: Styles; numbering: Numbering; parts: TextParts; maxChars: number; notes: Map<string, number>; tables: number; images: number; comments: number; deletions: number }

/** Les éléments dont rien ne se lit : code d'un champ, texte supprimé, lecture phonétique, réglages. */
const SKIPPED: ReadonlySet<string> = new Set(["rt", "sdtPr", "sdtEndPr", "sectPr", "tblGrid", "delText", "instrText", "delInstrText"])
const DRAWINGS: ReadonlySet<string> = new Set(["drawing", "pict", "object"])
/** Ce qu'un élément vide d'un passage écrit. */
const MARKS: Readonly<Record<string, string>> = { tab: "\t", ptab: "\t", br: LINE_BREAK, cr: LINE_BREAK, noBreakHyphen: "-" }

export class Story {
  private readonly paragraphs: Paragraph[] = []
  private readonly runs: TextRun[] = []
  private readonly tables: Table[] = []
  private readonly drawings: Drawing[] = []
  /** Pour chaque `AlternateContent` ouvert : une variante a-t-elle été lue ? */
  private readonly alternatives: boolean[] = []
  private carried: Paragraph | null = null
  private prefix = ""
  /** Une suppression suivie est ouverte, dont aucun texte n'a encore été vu. */
  private deleting = false

  /** `note` : l'élément d'une note (`footnote`, `endnote`), dont seules celles que le corps cite se lisent. */
  constructor(
    private readonly context: StoryContext,
    private readonly note: "footnote" | "endnote" | null = null,
  ) {}

  read(source: PartSource, root: string): void {
    walkPart(source, root, {
      open: (name, attributes, path) => this.open(name, attributes, path),
      text: (text, path) => {
        if (path.at(-1) === "t") this.write(text)
      },
      close: (name) => this.close(name),
      seen: (name) => {
        if (name === "commentReference") this.context.comments++
        if (name === "delText" && this.deleting) {
          this.context.deletions++
          this.deleting = false
        }
      },
    })
    this.flush()
  }

  private open(name: string, attributes: XmlAttributes, path: readonly string[]): boolean {
    if (path.length === 2 && name !== (this.note ?? "body")) return false
    if (SKIPPED.has(name) || name.endsWith("Change")) return false
    const parent = path.at(-2) ?? ""
    if (parent === "rPr" || parent === "pPr" || parent === "numPr") return this.property(name, attributes, path)
    if (parent === "trPr" || parent === "tcPr" || parent === "tblPr") return this.tableProperty(name, attributes)
    // Hors des propriétés, une suppression ou un départ de déplacement enveloppe ce qui part.
    if (name === "del" || name === "moveFrom") {
      this.deleting = name === "del"
      return false
    }
    if (name === this.note) return this.startNote(attributes)
    if (name === "p") this.paragraphs.push(this.newParagraph())
    else if (name === "r") this.runs.push({})
    else if (name === "tbl") this.startTable()
    else if (name === "tr") this.tables.at(-1)?.startRow()
    else if (name === "tc") {
      if (this.tables.at(-1)?.rowDeleted) return false
      this.tables.at(-1)?.startCell()
    } else if (name === "AlternateContent") this.alternatives.push(false)
    else if (name === "Choice" || name === "Fallback") return this.chosen()
    else if (DRAWINGS.has(name)) return this.startDrawing()
    else if (Object.hasOwn(MARKS, name) && parent === "r") this.write(MARKS[name])
    else if (name === "sym") this.write(symbol(attributes.char))
    else if (name === "footnoteReference" || name === "endnoteReference") this.cite(name === "footnoteReference" ? "footnote" : "endnote", attributes.id ?? "")
    else return this.drawn(name, attributes)
    return true
  }

  private close(name: string): void {
    if (name === "p") this.endParagraph()
    else if (name === "r") this.runs.pop()
    else if (name === "tc") {
      this.flush()
      if (this.tables.at(-1)?.endCell() === false) this.context.parts.remove(1, 0)
    } else if (name === "tr") this.endRow()
    else if (name === "tbl") this.tables.pop()
    else if (DRAWINGS.has(name)) this.endDrawing()
    else if (name === "AlternateContent") this.alternatives.pop()
    else if (name === this.note) this.flush()
  }

  /** Les variantes d'un même contenu : la première seule se lit. */
  private chosen(): boolean {
    const taken = this.alternatives.at(-1) === true
    if (this.alternatives.length > 0) this.alternatives[this.alternatives.length - 1] = true
    return !taken
  }

  // Propriétés

  private property(name: string, attributes: XmlAttributes, path: readonly string[]): boolean {
    const paragraph = this.paragraphs.at(-1)
    const run = this.runs.at(-1)
    const owner = path.at(-3)
    if (name === "vanish" && owner === "r" && run) run.hidden = isOn(attributes)
    else if (name === "rStyle" && owner === "r" && run) run.style = attributes.val
    else if (!paragraph) return true
    else if (name === "vanish" && owner === "pPr") paragraph.ghost = isOn(attributes)
    else if ((name === "del" || name === "moveFrom") && owner === "pPr") paragraph.merged = true
    else if (name === "pStyle") paragraph.style = attributes.val
    else if (name === "outlineLvl") paragraph.outline = integer(attributes.val, BODY_LEVEL) ?? undefined
    else if (name === "numId") paragraph.list.numId = attributes.val
    else if (name === "ilvl") paragraph.list.level = integer(attributes.val, 8) ?? undefined
    return true
  }

  private tableProperty(name: string, attributes: XmlAttributes): boolean {
    const table = this.tables.at(-1)
    if (name === "tblStyle") {
      if (table) table.hidden = this.context.styles.of(attributes.val).hidden
    } else if (name === "gridSpan") table?.spans(integer(attributes.val, 1_000) ?? 1)
    else if (name === "vMerge") {
      if (attributes.val !== "restart") table?.continues()
    } else if (name === "cellDel" && table) table.cellDeleted = true
    else if ((name === "del" || name === "moveFrom") && table) {
      table.rowDeleted = true
      this.deleting = name === "del"
    }
    else if (name === "hidden" && table) table.rowHidden = isOn(attributes)
    return true
  }

  // Passages

  /** Le passage en cours est-il masqué ? Deux styles qui masquent s'annulent, comme dans Word ; le passage l'emporte. */
  private masked(): boolean {
    const { styles } = this.context
    const run = this.runs.at(-1)
    if (this.tables.some((table) => table.rowHidden)) return true
    if (run?.hidden !== undefined) return run.hidden
    const byStyles = styles.paragraph(this.paragraphs.at(-1)?.style).hidden !== styles.of(run?.style).hidden
    return byStyles || styles.hiddenByDefault || this.tables.some((table) => table.hidden)
  }

  private write(text: string): void {
    const paragraph = this.paragraphs.at(-1)
    if (!paragraph || text === "") return
    if (this.masked()) return this.hide(paragraph)
    paragraph.inHidden = false
    if (paragraph.text.length < this.context.maxChars) paragraph.text += text
    else paragraph.lost += text.length
  }

  /** Compte un passage masqué, une fois pour les morceaux qui se suivent. */
  private hide(paragraph: Paragraph): void {
    if (!paragraph.inHidden) paragraph.passages++
    paragraph.inHidden = true
  }

  private cite(kind: "footnote" | "endnote", id: string): void {
    if (this.note !== null) return
    const { notes } = this.context
    const key = `${kind} ${id}`
    if (!this.masked() && !notes.has(key)) notes.set(key, notes.size + 1)
    this.write(`[^${notes.get(key) ?? "?"}]`)
  }

  private startNote(attributes: XmlAttributes): boolean {
    const number = this.context.notes.get(`${this.note} ${attributes.id ?? ""}`)
    if (number === undefined) return false
    this.prefix = `[^${number}]: `
    return true
  }

  // Dessins et images

  private startDrawing(): boolean {
    const paragraph = this.paragraphs.at(-1)
    if (paragraph && this.masked()) {
      this.hide(paragraph)
      return false
    }
    this.drawings.push({ alt: "", image: false, hidden: false })
    return true
  }

  /** Un élément d'un dessin : sa description, son image ; `false` pour le texte d'un dessin masqué. */
  private drawn(name: string, attributes: XmlAttributes): boolean {
    const drawing = this.drawings.at(-1)
    if (!drawing) return true
    if (name === "docPr") {
      drawing.alt ||= attributes.descr || attributes.title || ""
      drawing.hidden ||= attributes.hidden !== undefined && isOn({ val: attributes.hidden })
    } else if (name === "shape") drawing.alt ||= attributes.alt || ""
    else if (name === "blip" || name === "imagedata") drawing.image = true
    if (/visibility\s*:\s*hidden/iu.test(attributes.style?.slice(0, 1_000) ?? "")) drawing.hidden = true
    if (name !== "txbxContent" || !drawing.hidden) return true
    const paragraph = this.paragraphs.at(-1)
    if (paragraph) this.hide(paragraph)
    return false
  }

  private endDrawing(): void {
    const drawing = this.drawings.pop()
    if (!drawing?.image || drawing.hidden) return
    this.context.images++
    const { text, removed } = visible(drawing.alt)
    this.context.parts.remove(0, removed)
    const alt = oneLine(text, ALT_MAX)
    this.write(alt === "" ? "[image]" : `[image: ${alt}]`)
  }

  // Tableaux

  private startTable(): void {
    if (this.tables.length >= TABLES_MAX) throw new ReaderStatusError({ status: "too_large", detail: `its tables are nested more than ${TABLES_MAX} deep` })
    this.flush()
    this.context.tables++
    this.tables.push(new Table())
  }

  private endRow(): void {
    const table = this.tables.at(-1)
    if (!table) return
    const cells = table.endRow()
    if (cells === null) return
    const outer = this.tables.at(-2)
    if (outer) return outer.add(cells.filter((cell) => cell !== "").join(" / "))
    this.output("row", table.markdown(cells))
  }

  // Paragraphes

  /** Un paragraphe neuf ; un précédent dont la marque est supprimée lui donne son texte. */
  private newParagraph(): Paragraph {
    const carried = this.carried
    this.carried = null
    return { text: carried?.text ?? "", lost: carried?.lost ?? 0, passages: carried?.passages ?? 0, inHidden: false, list: {}, merged: false, ghost: false, tables: this.tables.length }
  }

  private endParagraph(): void {
    const paragraph = this.paragraphs.pop()
    if (!paragraph) return
    if (paragraph.merged) this.carried = paragraph
    else this.finish(paragraph)
  }

  /** Rend le texte d'un paragraphe que rien ne suit pour le recevoir. */
  private flush(): void {
    const carried = this.carried
    this.carried = null
    if (carried) this.finish(carried)
  }

  private finish(paragraph: Paragraph): void {
    const { styles, numbering, parts } = this.context
    const { text: shown, removed } = visible(paragraph.text)
    const text = shown.trim()
    const style = styles.paragraph(paragraph.style)
    const level = paragraph.outline === undefined ? style.heading : paragraph.outline === BODY_LEVEL ? null : paragraph.outline
    const numId = paragraph.list.numId ?? style.list.numId ?? "0"
    const depth = paragraph.list.level ?? style.list.level ?? 0
    // Un paragraphe vide compte dans sa liste, comme dans Word ; tout entier masqué, non.
    const label = numId === "0" || (text === "" && paragraph.ghost) ? "" : visible(numbering.next(numId, depth)).text.trim()
    if (text !== "") {
      const top = paragraph.tables === 0 && this.paragraphs.length === 0 && this.note === null
      if (level !== null && top) parts.heading(level, oneLine(label === "" || label === BULLET ? text : `${label} ${text}`, HEADING_MAX))
      else if (label !== "") this.output("item", `${"  ".repeat(depth)}${label} ${text}`)
      else this.output("text", text)
    }
    if (paragraph.lost > 0) parts.lost(paragraph.lost)
    parts.remove(paragraph.passages, removed)
  }

  /** Un bloc vers la cellule en cours, sinon vers le texte ; le numéro d'une note devant son premier bloc. */
  private output(kind: "text" | "item" | "row", text: string): void {
    const table = this.tables.at(-1)
    if (table && kind !== "row") return table.add(text.trim())
    const prefix = this.prefix
    this.prefix = ""
    if (prefix !== "" && kind === "row") this.context.parts.block("text", prefix.trim())
    this.context.parts.block(kind, kind === "row" ? text : `${prefix}${text}`)
  }
}

/** Un signe d'une police de symboles : le caractère s'il est d'Unicode, sinon U+FFFD (le dessin dépend de la police). */
function symbol(char: string | undefined): string {
  const code = Number.parseInt(char ?? "", 16)
  return Number.isInteger(code) && code > 0x20 && code < 0xd800 ? String.fromCodePoint(code) : String.fromCodePoint(0xfffd)
}
