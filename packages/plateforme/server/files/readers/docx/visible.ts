// Le texte d'un document Word sans ce qui ne se voit pas (`invisible.ts`), ses fins de ligne remises à leur place : écrite
// dans le XML, une fin de ligne est un blanc, Word n'en fait pas un saut ; un saut du document en est un. Sans lui, un
// paragraphe se couperait où l'écrivain du fichier a passé à la ligne.
import { withoutInvisible } from "../invisible"

/** Les fins de ligne du XML et les séparateurs de ligne et de paragraphe d'Unicode. */
const BREAKS = /[\r\n\u0085\p{Zl}\p{Zp}]+/gu

/** Le saut de ligne d'un document (`<w:br/>`) pendant la lecture d'un paragraphe : `visible` le rend en fin de ligne. */
export const LINE_BREAK = "\uE00A"

/** Le texte visible, et le nombre de caractères invisibles retirés. */
export function visible(text: string): { text: string; removed: number } {
  const { text: kept, removed } = withoutInvisible(text)
  return { text: kept.replace(BREAKS, " ").replaceAll(LINE_BREAK, "\n"), removed }
}

/** Sur une seule ligne, blancs resserrés, coupé à `max` sans laisser une moitié de caractère. */
export function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/gu, " ").trim().slice(0, max)
  return line.isWellFormed() ? line : line.slice(0, -1)
}
