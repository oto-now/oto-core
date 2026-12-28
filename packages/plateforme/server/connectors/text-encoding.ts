// L'encodage d'un texte qu'un tiers rend en fichier (`output.file`, `from: body`, `connecteurs-et-comptes.md` § Fichiers rendus
// par un tiers) : un corps qui n'est pas de l'UTF-8 se convertit avant d'être rangé, quand sa description nomme l'encodage
// de repli (`fallbackEncoding`). Sans ce module, un texte en Windows-1252 serait gardé mais illisible (`files/readers/text.ts`).
import { decodeUtf8 } from "../files/readers/text"

/** Le seul encodage de repli admis. */
const FALLBACK_ENCODING = "windows-1252"
/** Les extensions qu'un repli admet : du texte, que lit le lecteur UTF-8 du paquet. */
const TEXT_EXTENSIONS = ["txt", "csv", "md"]

/**
 * Les octets 0x80 à 0x9F de la table WHATWG de Windows-1252 ; les cinq sans signe (81, 8D, 8F, 90, 9D) valent le caractère de
 * contrôle de même numéro. Les autres octets valent leur numéro. Écrite ici : elle ne dépend ni d'une version de Node ni d'ICU.
 */
const HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
]
/** Les octets en UTF-8 de chaque octet de Windows-1252. */
const TO_UTF8 = Array.from({ length: 256 }, (_, byte) => new TextEncoder().encode(String.fromCodePoint(HIGH[byte - 0x80] ?? byte)))

/** Le problème de `fallbackEncoding` d'un fichier rendu ; `null` : aucun. */
export function fallbackEncodingProblem(at: string, file: Record<string, unknown>): string | null {
  if (file.fallbackEncoding === undefined) return null
  if (file.fallbackEncoding !== FALLBACK_ENCODING) return `${at} fallbackEncoding must be ${FALLBACK_ENCODING}.`
  if (file.from !== "body") return `${at} fallbackEncoding is for body only.`
  const other = Object.keys(file.types ?? {}).find((extension) => !TEXT_EXTENSIONS.includes(extension))
  return other === undefined ? null : `${at} fallbackEncoding is for text only (${TEXT_EXTENSIONS.join(", ")}), not ${other}.`
}

/** Vrai pour un corps qui n'est pas du Windows-1252 : un octet nul, ou la marque d'ordre d'un texte en UTF-16. */
const notSingleByte = (bytes: Uint8Array): boolean => bytes.includes(0) || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)

/**
 * Le texte reçu, en UTF-8 : les octets eux-mêmes s'ils en sont déjà, ou s'ils ne sont pas du Windows-1252 (le lecteur du fichier
 * les refusera, comme sans repli) ; sinon convertis. `null` : le texte converti passe `maxBytes`, compté avant de l'écrire.
 */
export function asUtf8(bytes: Uint8Array, maxBytes: number): Uint8Array | null {
  if (notSingleByte(bytes) || decodeUtf8(bytes) !== null) return bytes
  let size = 0
  for (const byte of bytes) size += TO_UTF8[byte].byteLength
  if (size > maxBytes) return null
  const text = new Uint8Array(size)
  let at = 0
  for (const byte of bytes) {
    text.set(TO_UTF8[byte], at)
    at += TO_UTF8[byte].byteLength
  }
  return text
}
