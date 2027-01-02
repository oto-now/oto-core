// Le classeur d'un xlsx (ECMA-376 partie 1 § 18.2, 18.4, 18.8 ; OPC, partie 2) : ce qu'il faut lire avant toute feuille,
// et rien d'autre. Les relations du paquet mènent au classeur et à ses propriétés ; le classeur donne ses feuilles
// (nom, état caché, partie) et son calendrier (`date1904`) ; ses relations, les chaînes partagées et les styles, dont on
// ne garde que ce qu'un format de date dit de chaque style de cellule. Chaque partie se lit par `opc.ts`, sous la borne
// de décompression du passage. Sans lui, une feuille ne saurait ni ses chaînes ni ses dates.
import { type InflateBudget, type ZipArchive } from "../archive"
import { coreTitle, relationships, scanPart, targetOf } from "../opc"
import { ReaderStatusError } from "../status"
import { formatKind, NOT_DATE, type DateKind } from "./dates"
import { shownText } from "./visible"

/** Une feuille de calcul du classeur, dans son ordre. */
export type SheetEntry = { name: string; hidden: boolean; part: string }

export type Workbook = {
  sheets: SheetEntry[]
  /** Les feuilles sans cellules (graphique, boîte de dialogue, macros) : dites dans le résumé, jamais lues. */
  otherSheets: number
  date1904: boolean
  title: string | null
  /** Les caractères invisibles retirés du titre et des noms de feuilles. */
  removed: number
  sharedStrings: string | null
  styles: string | null
}

/** Le nom d'une feuille dont le nom n'a rien de visible. */
const UNNAMED = "(unnamed)"

const notWorkbook = (why: string) => new ReaderStatusError({ status: "unsupported", detail: `it is not a spreadsheet: ${why}` })

/** Le classeur : ses feuilles de calcul, son calendrier, son titre, et ses parties de chaînes partagées et de styles. */
export function openWorkbook(zip: ZipArchive, budget: InflateBudget): Workbook {
  const root = relationships(zip, "", budget)
  const part = targetOf(root, "officeDocument")
  if (part === null || !zip.has(part)) throw notWorkbook("no workbook part")
  const rels = relationships(zip, part, budget)
  const title = shownText(coreTitle(zip, targetOf(root, "core-properties"), budget) ?? "")
  const workbook: Workbook = { sheets: [], otherSheets: 0, date1904: false, title: title.text.trim() || null, removed: title.removed, sharedStrings: null, styles: null }
  let rootSeen = false
  scanPart(zip, part, budget, (stop) => ({
    open: (name, attributes) => {
      if (!rootSeen) {
        if (name !== "workbook") throw notWorkbook("its main part is not a workbook")
        rootSeen = true
      } else if (name === "workbookPr") {
        workbook.date1904 = attributes.date1904 === "1" || attributes.date1904 === "true"
      } else if (name === "sheet") {
        const rel = rels.get(attributes.id ?? "")
        if (rel?.type.endsWith("/worksheet") && attributes.name) {
          const shown = shownText(attributes.name)
          workbook.removed += shown.removed
          workbook.sheets.push({ name: shown.text.trim() === "" ? UNNAMED : shown.text, hidden: attributes.state === "hidden" || attributes.state === "veryHidden", part: rel.target })
        } else {
          workbook.otherSheets++
        }
      }
    },
    close: (name) => {
      if (name === "sheets") stop()
    },
  }))
  workbook.sharedStrings = targetOf(rels, "sharedStrings")
  workbook.styles = targetOf(rels, "styles")
  return workbook
}

/** Les chaînes partagées, et pour chaque index les caractères invisibles qui en ont été retirés, s'il y en a. */
export type SharedStrings = { strings: string[]; removed: Map<number, number> }

/**
 * Les chaînes partagées (`<si>`), dans l'ordre : le texte de leurs `<t>`, runs enrichis compris, sans leur lecture
 * phonétique (`<rPh>`), ni caractères invisibles ; chacune coupée à `maxChars`, une partie ne servant jamais plus.
 */
export function readSharedStrings(zip: ZipArchive, part: string | null, budget: InflateBudget, maxChars: number): SharedStrings {
  const strings: string[] = []
  const removed = new Map<number, number>()
  if (part === null || !zip.has(part)) return { strings, removed }
  let current = ""
  let inText = false
  let phonetic = 0
  scanPart(zip, part, budget, () => ({
    open: (name, _attributes, empty) => {
      if (name === "si") current = ""
      else if (name === "rPh" && !empty) phonetic++
      else if (name === "t" && phonetic === 0) inText = !empty
    },
    text: (text) => {
      if (inText && current.length < maxChars) current += text
    },
    close: (name) => {
      if (name === "t") inText = false
      else if (name === "rPh") phonetic = Math.max(0, phonetic - 1)
      else if (name === "si") {
        const shown = shownText(current.length > maxChars ? current.slice(0, maxChars) : current)
        if (shown.removed > 0) removed.set(strings.length, shown.removed)
        strings.push(shown.text)
      }
    },
  }))
  return { strings, removed }
}

/** Ce que montre le format de chaque style de cellule (`cellXfs`), par index de style : une date, une heure, ou rien. */
export function readDateStyles(zip: ZipArchive, part: string | null, budget: InflateBudget): DateKind[] {
  if (part === null || !zip.has(part)) return []
  const custom = new Map<number, string>()
  const formats: number[] = []
  let inCellXfs = false
  scanPart(zip, part, budget, (stop) => ({
    open: (name, attributes) => {
      if (name === "numFmt" && attributes.formatCode !== undefined) custom.set(Number(attributes.numFmtId), attributes.formatCode)
      else if (name === "cellXfs") inCellXfs = true
      else if (name === "xf" && inCellXfs) formats.push(Number(attributes.numFmtId ?? 0))
    },
    close: (name) => {
      if (name !== "cellXfs") return
      inCellXfs = false
      stop()
    },
  }))
  // Un format sert à beaucoup de styles : il se classe une seule fois.
  const kinds = new Map<number, DateKind>()
  for (const id of formats) if (!kinds.has(id)) kinds.set(id, formatKind(id, custom))
  return formats.map((id) => kinds.get(id) ?? NOT_DATE)
}
