// Ce qui ne se voit pas dans un texte : les caractères « tag » (U+E0000 à U+E007F), les variantes de glyphe (U+E0100 à
// U+E01EF), ceux de sens d'écriture, les espaces de largeur nulle et les caractères de contrôle sont retirés et comptés ;
// les liants (U+200C, U+200D) restent. Une passe par caractère, en temps linéaire. Sans lui, l'assistant lirait un texte
// que la personne ne voit pas, et un nom coupé par un caractère invisible échapperait à la pseudonymisation.

/** Le trait d'union conditionnel : une aide à la coupe, retirée sans être comptée. */
const SOFT_HYPHEN = /\u00AD/gu

/** Ce qui ne se voit pas : contrôles (sauf tabulation et fins de ligne), sens d'écriture, largeur nulle, « tag », variantes de glyphe. */
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u0084\u0086-\u009F\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu

/** Le texte sans ses caractères invisibles, et leur nombre ; ses fins de ligne restent. */
export function withoutInvisible(text: string): { text: string; removed: number } {
  let removed = 0
  const kept = text.replace(SOFT_HYPHEN, "").replace(INVISIBLE, () => {
    removed++
    return ""
  })
  return { text: kept, removed }
}
