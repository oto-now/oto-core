// Le nom de qui a consenti, tel que le tiers l'a rendu, et le libellé du compte qu'il donne (`consent.ts`). Sans ce module,
// un nom à plusieurs lignes ou à marques invisibles se lirait autrement à l'écran, au journal et par l'assistant.
import { cut } from "../journal"

/**
 * Ce qui ne s'écrit pas dans un nom d'une ligne : les blancs, les sauts de ligne et les caractères de contrôle, et les
 * marques invisibles de sens d'écriture ou de largeur nulle ; les deux liants (U+200C, U+200D) servent à des noms et restent.
 */
const NOT_IN_A_NAME = /(?:(?![\u200c\u200d])[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}])+/gu

/** Le nom qu'a rendu le tiers, sur une ligne et sans caractère de contrôle : il se lit à l'écran, au journal et par l'assistant. */
export const plainName = (name: string): string => name.replace(NOT_IN_A_NAME, " ").trim()

/** Le libellé du compte d'un consentement : qui a consenti (`plainName`), puis le connecteur ; 80 caractères au plus. */
export function consentLabel(who: string, connector: string): string {
  const suffix = ` (${connector})`
  return `${cut(plainName(who), 80 - suffix.length)}${suffix}`.toWellFormed()
}

/**
 * L'inverse de `consentLabel` quand le tiers a rendu une adresse électronique : l'adresse sous laquelle la personne a
 * consenti, ou `null` (libellé changé, coupé, ou un nom qui n'est pas une adresse). Une aide à l'écran, jamais une preuve :
 * le titulaire peut récrire son libellé.
 */
export function consentedAs(label: string, connector: string): string | null {
  const suffix = ` (${connector})`
  const who = label.endsWith(suffix) ? label.slice(0, -suffix.length) : ""
  return /^[^\s@…]+@[^\s@…]+\.[^\s@…]+$/.test(who) ? who : null
}
