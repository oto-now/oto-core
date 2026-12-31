// `read {file}` d'une image ou d'un PDF, et `read {file, raw: true}` (`lecture-des-fichiers.md` § Une image ou un PDF,
// § L'original par `raw`) : une image matricielle rendue en contenu `image` d'un résultat MCP, que l'assistant voit ; un
// PDF en ressource intégrée, qu'il lit par sa propre lecture des PDF ; au-delà de 3 Mo, ou sur `raw` d'un format binaire,
// une URL signée de 5 minutes en téléchargement, sans que le serveur lise l'objet ; sur `raw` d'un format texte, le
// source. L'extension dit quels fichiers se montrent ; le type montré est celui que le contenu porte : une image sous son
// vrai type, un PDF sous un nom de PDF, tout autre contenu en URL. Un
// `svg` n'est jamais rendu (il peut porter un script), il sert son source sur `raw`. Sous la pseudonymisation, aucun
// octet ne part : l'image, le PDF et l'URL sont refusés avant toute lecture, le source d'un format texte passe la porte
// comme un texte. Le droit est relu avant (`attachedFile`, `readyTransitFile`). Sans ce module, un assistant ne
// connaîtrait d'une photo ou d'un PDF que son nom. Fichier à part de `read-file.ts` (borne de 300 lignes).
import { FILE_TYPES, filePath, TEXT_FILE_MAX_BYTES, type FileType } from "../../schemas"
import { fenceFor } from "../../schemas/blocks-render"
import { fileExtension } from "../../schemas/csv"
import { fileSizeText, fileTypeOf } from "../../schemas/files"
import { PlatformError } from "../errors"
import { holdsPdf, shownImageOf } from "../files/content"
import { startDeadline, statusError } from "../files/readers/document"
import { decodeUtf8 } from "../files/readers/text"
import { downloadResponse, objectBytes, onStorage } from "../files/service"
import { fileKey } from "../files/store"
import { MAX_RESULT_CHARS, serializedLength, type ToolMedia, type ToolOutput } from "../tool-output"
import type { Decided } from "./read-file"

/**
 * Le plafond d'une image ou d'un PDF servi en place : 3 Mo d'octets, 4 Mo en base64, sous les 4,5 Mo d'une réponse
 * d'hôte serverless (la raison de `TEXT_FILE_MAX_BYTES`) et sous les 5 Mo par image de l'API Claude.
 */
export const MEDIA_FILE_MAX_BYTES = 3_145_728

/** La durée d'une URL de `raw` : le temps qu'un agent la suive, rejouable par qui la détient. */
export const RAW_URL_SECONDS = 300

/** Ce que `read {file}` montre en place, par type : les images matricielles, le PDF ; jamais un `svg`. */
const SHOWN: Partial<Record<FileType, "image" | "pdf">> = { png: "image", jpeg: "image", jpg: "image", gif: "image", webp: "image", pdf: "pdf" }

/** Les formats dont `raw` sert le source, et le mot de tête de sa clôture. */
const SOURCE_FENCE: Partial<Record<FileType, string>> = { html: "html", md: "markdown", txt: "text", csv: "csv", json: "json", svg: "xml" }

/** Marge sous le plafond pour l'en-tête et les données d'un source servi par `raw`. */
const SOURCE_MARGIN = 2_000

/** Comment `read` sert un fichier, dit au contexte du nœud ou du fichier en transit lu. */
export type FileServing = { route: string; pseudonymized: boolean }

/** Le refus des octets d'un fichier sous la pseudonymisation : ils ne se pseudonymisent pas. */
export function pseudonymizedBytes(name: string | null): PlatformError {
  return new PlatformError(
    "forbidden",
    `${name ?? "This file"} is not served to assistants while pseudonymization is on: its bytes cannot be pseudonymized (images, PDF, download links). Ask the user to open the file.`,
    { reason: "pseudonymized_bytes" },
  )
}

/** La ligne de tête : nom, taille et type servi. */
function headLine(file: { name: string; size: number }, mime: string): string {
  return `${file.name} (${fileSizeText(file.size)}, ${mime})`
}

/** Les champs communs : ce que les données de la lecture portaient, et le fichier. */
function fieldsOf({ file, data }: Decided): Record<string, unknown> {
  return { ...data, file: { id: file.id, name: file.name, size: file.size, type: fileExtension(file.name), origin: file.origin } }
}

/** Le résultat d'un fichier servi : la cible du journal (le chemin, ou l'adresse d'un fichier en transit), l'équipe. */
function output(decided: Decided, text: string, data: Record<string, unknown>, media?: ToolMedia): ToolOutput {
  const { subject } = decided.request
  return { text, data, nextActions: [], target: subject.path ?? filePath(subject.id), teamId: decided.teamId, ...(media ? { media } : {}) }
}

/**
 * L'URL signée de 5 minutes, en téléchargement, sans lire l'objet ; `why` : pourquoi le fichier ne vient pas en place.
 * Elle n'entre qu'au texte et aux données, jamais à la cible ni aux arguments d'une ligne de journal.
 */
async function downloadLink(decided: Decided, orgId: string, serving: FileServing, why: string | null): Promise<ToolOutput> {
  const { file, store } = decided
  if (serving.pseudonymized) throw pseudonymizedBytes(file.name)
  const expiresAt = new Date(Date.now() + RAW_URL_SECONDS * 1000).toISOString()
  const response = downloadResponse(file, RAW_URL_SECONDS)
  const url = await onStorage("read url", () => store.readUrl(fileKey(orgId, file), response))
  const text = [
    headLine(file, response.contentType),
    ...(why ? [why] : []),
    `[Download ${file.name}](${url}): the link expires in ${RAW_URL_SECONDS / 60} minutes (${expiresAt}); follow it with a tool that fetches URLs.`,
  ].join("\n\n")
  return output(decided, text, { ...fieldsOf(decided), url, url_expires_at: expiresAt })
}

/** Les octets d'un fichier sous l'échéance de 10 secondes, `max` au plus. */
async function boundedObject(decided: Decided, orgId: string, max: number): Promise<Uint8Array> {
  const deadline = startDeadline()
  try {
    return await objectBytes(decided.store, orgId, decided.file, { max, signal: deadline.signal }).catch((error: unknown) => {
      throw deadline.expired() ? statusError(decided.file.name, { status: "timeout" }) : error
    })
  } finally {
    deadline.clear()
  }
}

/** Le source d'un format texte, en une clôture ; trop long pour un résultat, ou hors UTF-8 : l'URL signée. */
async function sourceOf(decided: Decided, orgId: string, serving: FileServing, info: string): Promise<ToolOutput> {
  const { file } = decided
  const tooLong = `Its source is over the ${MAX_RESULT_CHARS.toLocaleString("en-US")} characters of one result.`
  // Un octet UTF-8 fait au moins un tiers de caractère : au-delà, le source ne tient sûrement pas.
  if (file.size > MAX_RESULT_CHARS * 3) return downloadLink(decided, orgId, serving, tooLong)
  const source = decodeUtf8(await boundedObject(decided, orgId, TEXT_FILE_MAX_BYTES))
  if (source === null) return downloadLink(decided, orgId, serving, "Its source is not UTF-8 text.")
  const fence = fenceFor(source)
  const text = `${headLine(file, FILE_TYPES[fileTypeOf(file.name) ?? "txt"])} — source\n\n${fence}${info}\n${source}\n${fence}`
  const data = { ...fieldsOf(decided), raw: true }
  if (serializedLength(text) + JSON.stringify(data).length > MAX_RESULT_CHARS - SOURCE_MARGIN) return downloadLink(decided, orgId, serving, tooLong)
  return output(decided, text, data)
}

/**
 * Sous le plafond, en place : la ligne de tête, puis le fichier. Une des quatre images part sous le type de son contenu,
 * quel que soit son nom ; un PDF sous un nom de PDF ; tout autre contenu vient en URL.
 */
async function shownOf(decided: Decided, orgId: string, serving: FileServing, type: FileType): Promise<ToolOutput> {
  const { file } = decided
  const bytes = await boundedObject(decided, orgId, MEDIA_FILE_MAX_BYTES)
  const image = shownImageOf(bytes)
  if (!image && !(type === "pdf" && holdsPdf(bytes))) return downloadLink(decided, orgId, serving, `Its content does not match its .${type} extension, so it is not shown here.`)
  const mime = FILE_TYPES[image ?? "pdf"]
  const base64 = Buffer.from(bytes).toString("base64")
  if (image) return output(decided, headLine(file, mime), fieldsOf(decided), { type: "image", data: base64, mimeType: mime })
  // L'adresse stable du fichier, jamais une URL signée : elle nomme la ressource sans la donner.
  const uri = `${serving.route}/${file.id}`
  const text = `${headLine(file, mime)}: the document is attached to this result; if it does not show, read it again with "raw": true for a download link.`
  return output(decided, text, fieldsOf(decided), { type: "resource", resource: { uri, mimeType: mime, blob: base64 } })
}

/**
 * Ce que `read {file}` sert hors des lecteurs de texte : le source ou l'URL sur `raw`, une image ou un PDF en place (l'URL
 * au-delà de 3 Mo, lue sur la taille avant tout téléchargement, ou pour un contenu qui ne se montre pas) ; `null` quand le
 * fichier se lit par son lecteur, ou se refuse faute de lecteur.
 */
export async function servedOriginal(decided: Decided, orgId: string, serving: FileServing): Promise<ToolOutput | null> {
  const { file } = decided
  const type = fileTypeOf(file.name)
  if (decided.request.input.raw === true) {
    const info = type ? SOURCE_FENCE[type] : undefined
    return info === undefined ? downloadLink(decided, orgId, serving, null) : sourceOf(decided, orgId, serving, info)
  }
  if (!type || !SHOWN[type]) return null
  if (serving.pseudonymized) throw pseudonymizedBytes(file.name)
  const megabytes = MEDIA_FILE_MAX_BYTES / 1_048_576
  if (file.size > MEDIA_FILE_MAX_BYTES) return downloadLink(decided, orgId, serving, `It is over ${megabytes} MB, too large to show here.`)
  return shownOf(decided, orgId, serving, type)
}
