// Les styles d'un document Word (ECMA-376 partie 1 § 17.7), réduits à ce que le texte en garde : le niveau de titre, la
// numérotation et le texte masqué, hérités du style parent (`basedOn`). Un titre se reconnaît à son niveau de plan, sinon
// au nom invariant de son style (`heading 1`, quelle que soit la langue de Word). Sans lui, aucun titre ne serait vu, et un
// texte masqué par un style passerait pour visible.
import { integer, isOn, walkPart, type PartSource } from "./walk"

/** Une place dans une liste : la liste et le niveau, l'un ou l'autre absent tant qu'un parent peut le donner. */
export type ListPlace = { numId?: string; level?: number }

/** Ce qu'un style donne à un paragraphe ou à un passage. */
export type Style = { heading: number | null; list: ListPlace; hidden: boolean }

type RawStyle = { basedOn?: string; outline?: number; named?: number; list: ListPlace; hidden?: boolean }

/** Le corps de texte parmi les niveaux de plan (0 à 8 pour un titre). */
export const BODY_LEVEL = 9

/** Styles parents remontés au plus : une suite qui se cite elle-même s'arrête là. */
const PARENTS_MAX = 50

const HEADING_NAME = /^heading ([1-9])$/iu

const NONE: Style = { heading: null, list: {}, hidden: false }

export class Styles {
  private readonly raw = new Map<string, RawStyle>()
  private readonly resolved = new Map<string, Style>()
  private defaultParagraph: string | undefined
  /** Le texte masqué par défaut dans tout le document (`docDefaults`). */
  hiddenByDefault = false

  constructor(source: PartSource | null) {
    if (source === null) return
    let style: RawStyle | null = null
    walkPart(source, "styles", {
      open: (name, attributes, path) => {
        const parent = path.at(-2)
        if (name.endsWith("Change") || name === "tblStylePr") return false
        if (name === "vanish" && parent === "rPr") {
          if (path.at(-3) === "rPrDefault") this.hiddenByDefault = isOn(attributes)
          else if (style && path.at(-3) === "style") style.hidden = isOn(attributes)
        } else if (name === "style" && parent === "styles") {
          style = { list: {} }
          const id = attributes.styleId ?? ""
          if (!this.raw.has(id)) this.raw.set(id, style)
          if (attributes.type === "paragraph" && attributes.default !== undefined && isOn({ val: attributes.default })) this.defaultParagraph ??= id
        } else if (style && name === "name" && parent === "style") {
          const named = HEADING_NAME.exec(attributes.val ?? "")
          if (named) style.named = Number(named[1]) - 1
        } else if (style && name === "basedOn" && parent === "style") {
          style.basedOn = attributes.val
        } else if (style && name === "outlineLvl" && parent === "pPr") {
          style.outline = integer(attributes.val, BODY_LEVEL) ?? undefined
        } else if (style && name === "numId" && parent === "numPr") {
          style.list.numId = attributes.val
        } else if (style && name === "ilvl" && parent === "numPr") {
          style.list.level = integer(attributes.val, 8) ?? undefined
        }
        return true
      },
    })
  }

  /** Le style d'un paragraphe, celui par défaut quand il n'en nomme aucun. */
  paragraph(id: string | undefined): Style {
    return this.of(id ?? this.defaultParagraph)
  }

  /** Un style par son identifiant, ses parents compris ; vide pour un style inconnu. */
  of(id: string | undefined): Style {
    if (id === undefined || !this.raw.has(id)) return NONE
    const known = this.resolved.get(id)
    if (known) return known
    let outline: number | undefined
    let hidden: boolean | undefined
    const list: ListPlace = {}
    let at: string | undefined = id
    for (let parents = 0; at !== undefined && parents < PARENTS_MAX; parents++) {
      const raw = this.raw.get(at)
      if (!raw) break
      outline ??= raw.outline ?? raw.named
      hidden ??= raw.hidden
      list.numId ??= raw.list.numId
      list.level ??= raw.list.level
      at = raw.basedOn
    }
    const style: Style = { heading: outline === undefined || outline === BODY_LEVEL ? null : outline, list, hidden: hidden ?? false }
    this.resolved.set(id, style)
    return style
  }
}
