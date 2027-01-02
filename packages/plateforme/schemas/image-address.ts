// L'adresse extérieure d'une image (bloc `image`, `data.src`) : `https`, sans caractère qui la couperait dans un lien
// markdown. Le schéma du bloc garde sa forme (1 à 2 000 caractères) : une page écrite avant cette règle se lit toujours.
// L'écriture (`server/nodes/write-images.ts`) et le rendu en texte (`blocks-render.ts`) la partagent. Sans elle, chacun
// aurait la sienne.
import { chars } from "./blocks"

const IMAGE_ADDRESS_MAX = 2000

/** Ce qui couperait l'adresse dans `![alt](adresse "légende")` : un blanc, un invisible, un guillemet, un chevron, une parenthèse. */
const CUTS = /[\s\p{C}"'<>()\\`]/gu

/** Ce que le rendu en texte écrit à la place d'une adresse que la règle n'admet pas : sans blanc, `parseMarkdown` y relit une image. */
export const IMAGE_ADDRESS_HIDDEN = "not-an-https-address"

/** Un caractère en UTF-8, chaque octet écrit `%XX` (`encodeURIComponent` laisse `'`, `(` et `)` tels quels). */
const percent = (char: string) => [...new TextEncoder().encode(char)].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("")

/**
 * L'adresse prête à écrire : la même, ses caractères de `CUTS` écrits `%XX` (`plan_(1).png` mène au même fichier) ; `null`
 * quand elle n'est pas `https`, ou trop longue une fois écrite ainsi.
 */
export function imageAddress(src: string): string | null {
  if (!/^https:\/\/[^/?#\s]/i.test(src)) return null
  const written = src.replace(CUTS, percent)
  return chars(written) <= IMAGE_ADDRESS_MAX ? written : null
}

/**
 * L'image en markdown, sa légende en titre du lien : `file`, l'adresse du fichier joint, quand elle n'a pas d'adresse
 * extérieure ; `stored` : celle-ci telle que stockée, sinon selon `imageAddress`.
 */
export function imageLink(caption: string | null | undefined, { src, alt = "" }: { src?: string; alt?: string }, file: string, stored = false): string {
  const address = src === undefined ? file : stored ? src : (imageAddress(src) ?? IMAGE_ADDRESS_HIDDEN)
  return `![${alt}](${address}${caption === null || caption === undefined ? "" : ` "${caption}"`})`
}
