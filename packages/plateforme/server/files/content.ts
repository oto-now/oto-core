// Le contrôle du contenu d'un fichier déposé (`fichiers-et-stockage.md` § Type, taille et quota) : le début des octets
// comparé au type que dit l'extension, à chaque entrée d'un fichier (`service.ts`, `transit.ts`, `uploads-write.ts`).
// Une image ou un son se juge par famille : un JPEG enregistré en `.png`, un WAV en `.mp3`, se lisent partout, et sont
// courants. Un texte ne se reconnaît pas à une signature : il est refusé s'il est binaire. Le type d'un téléchargement reste
// celui de l'extension ; une image montrée à un assistant prend celui de son contenu. Sans lui, un fichier porterait un type que rien ne vérifie.
import type { FileType } from "../../schemas"
import { fileTypeOf } from "../../schemas"
import { PlatformError } from "../errors"

/** Les octets lus au début d'un fichier : assez pour toute signature, et pour l'en-tête d'un PDF, admis à 1 024 octets. */
export const CONTENT_START_BYTES = 4_096

/** La raison d'un refus de `checkContent`. */
export const CONTENT_MISMATCH = "content_mismatch"

/** Où l'en-tête `%PDF-` peut commencer : des lecteurs admettent des octets avant lui. */
const PDF_HEADER_WITHIN = 1_024

/** Les octets `from..to` en caractères d'un octet, pour les comparer à une signature. */
const ascii = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to))

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean => signature.every((byte, at) => bytes[at] === byte)

/** Un format reconnu à sa signature. */
type Format = "png" | "jpeg" | "gif" | "webp" | "heif" | "pdf" | "zip" | "ole" | "mp3" | "wav" | "m4a" | "ogg"

/** Ce que dit un refus du format reconnu. */
const FORMAT_NAMES: Readonly<Record<Format, string>> = {
  png: "a PNG image",
  jpeg: "a JPEG image",
  gif: "a GIF image",
  webp: "a WebP image",
  heif: "a HEIC or AVIF image",
  pdf: "a PDF",
  zip: "a ZIP archive or an Office document",
  ole: "an older or a password-protected Office document",
  mp3: "MP3 audio",
  wav: "WAV audio",
  m4a: "MP4 audio or video",
  ogg: "Ogg audio",
}

/** Les marques ISO d'une image HEIC ou AVIF : le même conteneur qu'un `m4a`. */
const HEIF_BRANDS: ReadonlySet<string> = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1", "avif", "avis"])

/** Le format dont `bytes` porte la signature en tête ; `null` : aucune connue (un texte, le plus souvent). */
function formatOf(bytes: Uint8Array): Format | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png"
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg"
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "ole"
  const head = ascii(bytes, 0, 12)
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "gif"
  if (head.startsWith("%PDF-")) return "pdf"
  // Une archive : son premier fichier, son annuaire si elle est vide, ou la marque d'une archive en volumes.
  if (/^PK(?:\x03\x04|\x05\x06|\x07\x08)/.test(head)) return "zip"
  if (head.startsWith("OggS")) return "ogg"
  // `ID3` suivi de sa version : un CSV peut commencer par une colonne « ID3 ».
  if (/^ID3[\x02-\x04]/.test(head)) return "mp3"
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "webp"
  if (/^(?:RIFF|RIFX|RF64|BW64)/.test(head) && head.slice(8) === "WAVE") return "wav"
  // La taille de cette première boîte précède `ftyp`, sur quatre octets : le premier est nul, jamais dans un texte.
  if (bytes[0] === 0 && head.slice(4, 8) === "ftyp") return HEIF_BRANDS.has(head.slice(8)) ? "heif" : "m4a"
  return null
}

/**
 * Une trame audio MPEG en tête, après d'éventuels zéros de remplissage : la synchronisation (11 bits à 1) d'une couche II
 * ou III, ou d'un AAC (ADTS). La couche I est écartée : ses deux octets sont aussi la marque d'un texte UTF-16.
 */
function startsWithAudioFrame(bytes: Uint8Array): boolean {
  const at = bytes.findIndex((byte) => byte !== 0)
  if (at < 0 || bytes[at] !== 0xff || at + 1 >= bytes.length) return false
  const second = bytes[at + 1]
  return (second & 0xe0) === 0xe0 && (second & 0x06) !== 0x06
}

/** L'encodage que dit la marque de tête d'un texte UTF-16 ; `null` sans elle. Un tableur exporte son « texte Unicode » ainsi. */
function utf16Of(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (startsWith(bytes, [0xff, 0xfe])) return "utf-16le"
  return startsWith(bytes, [0xfe, 0xff]) ? "utf-16be" : null
}

/** Un texte, quel que soit son encodage : aucune signature, et aucun octet nul hors d'un UTF-16 marqué. */
const isText = (bytes: Uint8Array, format: Format | null): boolean => format === null && (utf16Of(bytes) !== null || !bytes.includes(0))

/** Un `svg` : un texte qui s'ouvre par une balise, un prologue ou un commentaire, et n'est pas une page HTML. */
function isSvg(bytes: Uint8Array, format: Format | null): boolean {
  if (!isText(bytes, format)) return false
  const start = new TextDecoder(utf16Of(bytes) ?? "utf-8").decode(bytes).trimStart()
  return start.startsWith("<") && !/^<(?:!doctype\s+html|html)[\s>]/i.test(start)
}

type Rule = { expected: string; admits: (bytes: Uint8Array, format: Format | null) => boolean }

const oneOf = (...formats: Format[]) => (_bytes: Uint8Array, format: Format | null): boolean => format !== null && formats.includes(format)

const IMAGE: Rule = { expected: "a PNG, JPEG, GIF or WebP image", admits: oneOf("png", "jpeg", "gif", "webp") }
const AUDIO: Rule = { expected: "MP3, WAV, M4A or Ogg audio", admits: (bytes, format) => oneOf("mp3", "wav", "m4a", "ogg")(bytes, format) || startsWithAudioFrame(bytes) }
const TEXT: Rule = { expected: "text", admits: isText }
/** Protégé par un mot de passe, un document Office est rangé dans l'ancien conteneur (`ole`). */
const OFFICE: Rule = { expected: "an Office document", admits: oneOf("zip", "ole") }
const OPEN_DOCUMENT: Rule = { expected: "an OpenDocument file", admits: oneOf("zip") }

/** La règle de chaque type du paquet : un type ajouté à `FILE_TYPES` sans la sienne ne compile pas. */
const RULES: Readonly<Record<FileType, Rule>> = {
  png: IMAGE,
  jpeg: IMAGE,
  jpg: IMAGE,
  gif: IMAGE,
  webp: IMAGE,
  svg: { expected: "an SVG image", admits: isSvg },
  pdf: { expected: "a PDF", admits: (bytes) => ascii(bytes, 0, PDF_HEADER_WITHIN).includes("%PDF-") },
  csv: TEXT,
  txt: TEXT,
  md: TEXT,
  html: TEXT,
  json: TEXT,
  docx: OFFICE,
  xlsx: OFFICE,
  pptx: OFFICE,
  odt: OPEN_DOCUMENT,
  ods: OPEN_DOCUMENT,
  zip: { expected: "a ZIP archive", admits: oneOf("zip") },
  mp3: AUDIO,
  wav: AUDIO,
  m4a: AUDIO,
  ogg: AUDIO,
}

/** `name` a-t-il une règle ici : un type d'hôte n'en a pas, et son contenu n'est pas à lire. */
export const contentChecked = (name: string): boolean => fileTypeOf(name) !== null

/** Les quatre images qu'un assistant voit (`read-file-media.ts`). */
type ShownImage = "png" | "jpeg" | "gif" | "webp"

/** L'image que `bytes` est, d'après sa signature, quel que soit le nom du fichier ; `null` : aucune des quatre. */
export function shownImageOf(bytes: Uint8Array): ShownImage | null {
  const format = formatOf(bytes)
  return format === "png" || format === "jpeg" || format === "gif" || format === "webp" ? format : null
}

/**
 * Un PDF à montrer à un assistant : son en-tête en tête, ou précédé d'octets comme au dépôt, hors la signature d'un
 * autre format et hors un texte qui s'ouvre par une balise (une page qui cite `%PDF-`).
 */
export function holdsPdf(bytes: Uint8Array): boolean {
  const format = formatOf(bytes)
  if (format !== null) return format === "pdf"
  return RULES.pdf.admits(bytes, format) && !new TextDecoder().decode(bytes.subarray(0, PDF_HEADER_WITHIN)).trimStart().startsWith("<")
}

/**
 * Refuse un fichier dont le début (`CONTENT_START_BYTES` octets, ou plus) ne tient pas le type de son nom :
 * `invalid_arguments`, raison `content_mismatch`, qui dit le format attendu, celui reconnu, et quoi faire. Un type
 * d'hôte passe sans contrôle : son format n'est connu que de son lecteur, et il ne se sert qu'en téléchargement.
 */
export function checkContent(name: string, bytes: Uint8Array): void {
  const type = fileTypeOf(name)
  if (!type) return
  const start = bytes.subarray(0, CONTENT_START_BYTES)
  const format = formatOf(start)
  const rule = RULES[type]
  if (rule.admits(start, format)) return
  const found = format ? `it looks like ${FORMAT_NAMES[format]}` : "its format is not recognized"
  throw new PlatformError(
    "invalid_arguments",
    `${name}: a .${type} file must hold ${rule.expected}, and ${found}. The file was not kept: give it the extension of its real format, or save it again as .${type}, then send it again.`,
    { reason: CONTENT_MISMATCH },
  )
}
