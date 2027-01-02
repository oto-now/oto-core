// Le texte d'une chaîne d'un tableur (ECMA-376 partie 1 § 22.9.2.19, `ST_Xstring`) : un caractère écrit `_xHHHH_` se lit,
// `_x005F_` rend le tiret bas d'un texte qui ressemble à cette écriture, puis ce qui ne se voit pas part (`invisible.ts`). Une
// passe de chaque, en temps linéaire. Sans lui, le texte rendu ne serait pas celui que montre le tableur.
import { withoutInvisible } from "../invisible"

const ESCAPED = /_x([0-9A-Fa-f]{4})_/gu
/** La moitié seule d'une paire : `_xD83D_` sans sa suite n'est pas un caractère. */
const HALF = /\p{Surrogate}/gu

/** Le texte avec ses caractères `_xHHHH_` lus, chacun une fois : ce que rend `_x005F_` n'ouvre pas un autre caractère. */
export function unescaped(text: string): string {
  if (!text.includes("_x")) return text
  return text.replace(ESCAPED, (_whole, code: string) => String.fromCharCode(Number.parseInt(code, 16))).replace(HALF, "\uFFFD")
}

/** Ce que le tableur montre d'une chaîne, et le nombre de caractères invisibles retirés. */
export const shownText = (text: string) => withoutInvisible(unescaped(text))
