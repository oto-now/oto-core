// Les mots d'un bloc que son markdown écrit hors de son texte : le langage d'un code, le ton d'un encart, la clé d'un bloc,
// le type d'un fichier. Lus par le rendu (`blocks-render.ts`, `files.ts`), les références affichées (`displayRefs`, `find`)
// et le collage de l'éditeur riche : le mot écrit est celui que l'analyse relit.

/** Les clôtures que l'analyse ne lit pas en code (`SPECIAL_FENCES` de `markdown-parse.ts`) ; `mermaid` reste un langage affichable. */
const RESERVED_LANGUAGES: ReadonlySet<string> = new Set(["call", "reference", "embed"])
const LANGUAGE_MAX = 50

/** Le langage d'un bloc de code : un seul mot, jamais une clôture réservée ; sinon vide. */
export function fenceLanguage(value: unknown): string {
  const word = typeof value === "string" ? (value.trim().split(/\s+/)[0] ?? "") : ""
  return word.length > LANGUAGE_MAX || /[`\p{Cc}\p{Cf}]/u.test(word) || RESERVED_LANGUAGES.has(word.toLowerCase()) ? "" : word
}

/** Le ton d'un encart (`> [!NOTE]`) : un mot de lettres, comme l'analyse le lit ; sinon vide. */
export function calloutTone(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z]{1,30}$/.test(value) ? value : ""
}

/** La première ligne d'un encart qui a un ton, sinon aucune. */
export const toneLine = (value: unknown): string[] => (calloutTone(value) ? [`> [!${calloutTone(value).toUpperCase()}]`] : [])

/**
 * La clé d'un bloc quand elle s'affiche en référence : un mot de 80 signes au plus (lettres, chiffres, `.`, `_`, `:`, `-`) ;
 * sinon `null`, et l'identifiant court la remplace. Un lien ou une opération par clé la lit toujours telle quelle.
 */
export const shownKey = (key: string | null | undefined): string | null => (key && /^[\p{L}\p{N}._:-]{1,80}$/u.test(key.normalize("NFC")) ? key : null)

/** Le type d'un fichier, `type/sous-type`, 100 signes au plus ; sinon le type d'un fichier inconnu. */
export const shownMime = (mime: string): string => (mime.length <= 100 && /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : "application/octet-stream")
