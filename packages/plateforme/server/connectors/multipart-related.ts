// Un fichier et ses métadonnées en un seul corps `multipart/related` (`request.multipart: "related"`,
// `connecteurs-et-comptes.md` § Fichiers envoyés à un tiers ; `connectors : docs/conception/fichiers.md` § Un corps
// multipart/related, issue oto-now/oto-core#265) : les métadonnées en JSON, puis le fichier à son type, comme les prend
// le dépôt dans Drive. `FormData` n'écrit que `multipart/form-data` : le corps se compose ici, à la main, sous une
// frontière tirée au hasard et tirée de nouveau si elle paraît dans le contenu. Le contenu n'est jamais journalisé.
import type { CallerBytes } from "../files/caller-file"
import { isJsonObject } from "../json"
import { drawBoundary } from "./boundary"
import type { ConnectorFunctionDefinition } from "./definition"
import type { RawBody } from "./http"

/**
 * Le problème de `request.multipart` d'une fonction ; `null` : aucun. Une valeur que le paquet n'envoie pas refuse la
 * fonction plutôt que de partir en formulaire ; puis les trois refus de la règle 30 de la fabrique, dans son ordre.
 */
export function relatedProblem(fn: ConnectorFunctionDefinition): string | null {
  const { multipart, files } = fn.request
  if (multipart === undefined) return null
  if (multipart !== "related") return `${fn.name}: unknown request.multipart ${JSON.stringify(multipart)}: this package only sends "related", so the function is refused, not sent as a form.`
  const refused = (what: string, code: string) => `${fn.name}: request.multipart ${what} (${code}).`
  if (files === undefined) return refused("needs request.files, the file it sends", "multipart_without_files")
  const sent = Object.values(files)
  if (sent.length !== 1) return refused(`related sends exactly one file, not ${sent.length}`, "multipart_related_file_count")
  const required = isJsonObject(fn.schema) && Array.isArray(fn.schema.required) ? fn.schema.required : []
  if (!required.includes(sent[0])) return refused(`related needs its file argument ${sent[0]} required: the body always has its two parts`, "multipart_related_file_optional")
  return null
}

/**
 * Les métadonnées en JSON, comme les écrit `JSON.stringify` : chaque clé dans l'ordre donné (constantes du corps, puis
 * arguments dans l'ordre de la table), les valeurs gardant leur type JSON ; `{}` sans rien. Écrites clé à clé : un
 * objet rangerait d'abord les clés qui sont des entiers.
 */
function metadataJson(values: readonly (readonly [string, unknown])[]): string {
  return `{${values.map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(",")}}`
}

const CRLF = "\r\n"

/**
 * Le corps `multipart/related; boundary=<b>; type="application/json"` : les métadonnées, puis le fichier à son type
 * MIME chez l'hôte, ses octets tels quels ; parties sans nom, chaque ligne finie par CRLF, la frontière de fin aussi.
 */
export function relatedBody(values: readonly (readonly [string, unknown])[], file: CallerBytes): RawBody {
  // Le type vient du serveur ; un saut de ligne y ouvrirait un en-tête : câblage fautif, rien ne part.
  if (/[\r\n]/.test(file.mime)) throw new Error("[platform] connectors: a file type with a line break")
  const metadata = metadataJson(values)
  const content = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength)
  let boundary = drawBoundary()
  while (metadata.includes(boundary) || content.includes(boundary)) boundary = drawBoundary()
  const head = `--${boundary}${CRLF}Content-Type: application/json; charset=UTF-8${CRLF}${CRLF}${metadata}${CRLF}--${boundary}${CRLF}Content-Type: ${file.mime}${CRLF}${CRLF}`
  const bytes = Buffer.concat([Buffer.from(head, "utf8"), content, Buffer.from(`${CRLF}--${boundary}--${CRLF}`, "utf8")])
  return { bytes, contentType: `multipart/related; boundary=${boundary}; type="application/json"` }
}
