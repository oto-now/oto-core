// Les listes d'un document Word (ECMA-376 partie 1 § 17.9) : le numéro que Word calcule et n'écrit pas dans le texte,
// « 2. », « b) » ou « Article 3 », rendu devant l'élément de liste ou le titre ; un tiret pour une puce. Un renvoi
// (« voir l'article 3.2 ») resterait sinon sans cible. Une numérotation inconnue se lit en chiffres.
import { integer, walkPart, type PartSource } from "./walk"

type Level = { start: number; format: string; text: string }
type Levels = Map<number, Level>
type List = { abstract: string; own: Levels; restarts: Map<number, number> }

/** Le niveau le plus profond d'une liste (neuf niveaux). */
const LEVEL_MAX = 8
/** Le modèle d'un numéro (« %1.%2. ») : quelques signes, coupé au-delà. */
const TEXT_MAX = 50
/** Le premier numéro d'une liste, au plus. */
const START_MAX = 1_000_000

/** Le marqueur d'une puce, quel que soit son dessin. */
export const BULLET = "-"

const ROMAN = [["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]] as const

/** Un nombre romain, en chiffres au-delà de 3 999. */
function roman(value: number): string {
  if (value < 1 || value > 3_999) return String(value)
  let left = value
  let out = ""
  for (const [sign, worth] of ROMAN) {
    while (left >= worth) {
      out += sign
      left -= worth
    }
  }
  return out
}

/** Une lettre, redoublée après `z` comme Word le fait (`aa`, `bb`), en chiffres au-delà de dix fois. */
function letter(value: number): string {
  if (value < 1 || value > 260) return String(value)
  return String.fromCharCode(97 + ((value - 1) % 26)).repeat(Math.ceil(value / 26))
}

function formatted(value: number, format: string): string {
  switch (format) {
    case "lowerRoman":
      return roman(value)
    case "upperRoman":
      return roman(value).toUpperCase()
    case "lowerLetter":
      return letter(value)
    case "upperLetter":
      return letter(value).toUpperCase()
    case "decimalZero":
      return String(value).padStart(2, "0")
    case "none":
      return ""
    default:
      return String(value)
  }
}

export class Numbering {
  private readonly abstracts = new Map<string, Levels>()
  private readonly lists = new Map<string, List>()
  /** Le dernier numéro de chaque niveau, par liste abstraite : deux listes du même modèle se suivent. */
  private readonly counters = new Map<string, number[]>()
  private readonly started = new Set<string>()

  constructor(source: PartSource | null) {
    if (source === null) return
    let levels: Levels | null = null
    let list: List | null = null
    let level: Level | null = null
    let overridden = 0
    walkPart(source, "numbering", {
      open: (name, attributes, path) => {
        if (name === "abstractNum") {
          levels = new Map()
          this.abstracts.set(attributes.abstractNumId ?? "", levels)
        } else if (name === "num" && path.length === 2) {
          list = { abstract: "", own: new Map(), restarts: new Map() }
          levels = list.own
          this.lists.set(attributes.numId ?? "", list)
        } else if (name === "abstractNumId" && list) {
          list.abstract = attributes.val ?? ""
        } else if (name === "lvlOverride") {
          overridden = integer(attributes.ilvl, LEVEL_MAX) ?? 0
        } else if (name === "startOverride" && list) {
          list.restarts.set(overridden, integer(attributes.val, START_MAX) ?? 1)
        } else if (name === "lvl" && levels) {
          level = { start: 1, format: "decimal", text: "" }
          levels.set(integer(attributes.ilvl, LEVEL_MAX) ?? 0, level)
        } else if (level && path.at(-2) === "lvl") {
          if (name === "start") level.start = integer(attributes.val, START_MAX) ?? 1
          else if (name === "numFmt") level.format = attributes.val ?? "decimal"
          else if (name === "lvlText") level.text = (attributes.val ?? "").slice(0, TEXT_MAX)
        }
      },
    })
  }

  /** Compte un paragraphe de la liste et rend son numéro, `BULLET` pour une puce, `""` sans marque. */
  next(numId: string, level: number): string {
    const list = this.lists.get(numId)
    const own = this.levelOf(list, level)
    if (!list || !own) return ""
    const counters = this.counters.get(list.abstract) ?? []
    this.counters.set(list.abstract, counters)
    if (!this.started.has(numId)) {
      this.started.add(numId)
      for (const [at, start] of list.restarts) counters[at] = start - 1
    }
    counters[level] = (counters[level] ?? (list.restarts.get(level) ?? own.start) - 1) + 1
    counters.length = level + 1
    if (own.format === "bullet") return BULLET
    return own.text.replace(/%([1-9])/gu, (_, digit: string) => {
      const at = Number(digit) - 1
      const shown = this.levelOf(list, at)
      return shown ? formatted(counters[at] ?? shown.start, shown.format) : ""
    })
  }

  private levelOf(list: List | undefined, level: number): Level | undefined {
    return list && (list.own.get(level) ?? this.abstracts.get(list.abstract)?.get(level))
  }
}
