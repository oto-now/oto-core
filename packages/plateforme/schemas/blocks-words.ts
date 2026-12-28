// Les deux mots libres d'un bloc que son markdown écrit hors de son texte : le langage d'un code, le ton d'un encart. Lus
// par le rendu (`blocks-render.ts`) et par le collage de l'éditeur riche : le mot écrit est celui que l'analyse relit.
import { chars } from "./blocks"

/** Les clôtures que l'analyse ne lit pas en code (`SPECIAL_FENCES` de `markdown-parse.ts`) ; `mermaid` reste un langage affichable. */
const RESERVED_LANGUAGES: ReadonlySet<string> = new Set(["call", "reference", "embed"])
const LANGUAGE_MAX = 50

/** Le langage d'un bloc de code : un seul mot, jamais une clôture réservée ; sinon vide. */
export function fenceLanguage(value: unknown): string {
  const word = typeof value === "string" ? (value.trim().split(/\s+/)[0] ?? "") : ""
  return chars(word) > LANGUAGE_MAX || /[`\p{Cc}\p{Cf}]/u.test(word) || RESERVED_LANGUAGES.has(word.toLowerCase()) ? "" : word
}

/** Le ton d'un encart (`> [!NOTE]`) : un mot de lettres, comme l'analyse le lit ; sinon vide. */
export function calloutTone(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z]{1,30}$/.test(value) ? value : ""
}

/** La première ligne d'un encart qui a un ton, sinon aucune. */
export const toneLine = (value: unknown): string[] => (calloutTone(value) ? [`> [!${calloutTone(value).toUpperCase()}]`] : [])
