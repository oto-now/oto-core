// Le document OpenAPI que l'équipe plateforme donne à l'écran : son adresse, ou son texte (`connecteurs-prives.md` § Création
// à l'écran). Une adresse est en `https`, sur le port 443, sans identifiant, et se lit par le transport gardé, sans suivre de
// redirection (`remote-json.ts`). Sans ce module, la porte recopierait ces règles. Un échec de lecture est dit d'une
// seule façon, sans statut ni cause.
import { OPENAPI_DOCUMENT_BYTES_MAX, type PrivateConnectorSource } from "../../schemas/private-connectors"
import { readRemoteJson } from "../connectors/remote-json"
import { PlatformError } from "../errors"
import { isJsonObject, jsonShapeRefusal } from "../json"

const refusal = (reason: string, message: string) => new PlatformError("invalid_arguments", `${message} Nothing was saved.`, { reason })

const tooLarge = () => refusal("document_too_large", "The document is too large.")
const notJson = () => refusal("document_not_json", "The document is not JSON.")

/** L'adresse telle qu'elle sera lue ; un identifiant (`user:pass@`) partirait en en-tête, il est refusé. */
function readableAddress(raw: string): string {
  const url = URL.canParse(raw) ? new URL(raw) : null
  if (!url || url.protocol !== "https:" || url.username || url.password || (url.port !== "" && url.port !== "443")) {
    throw refusal("document_address", "The address must start with https://, without user, password or port.")
  }
  url.hash = ""
  return url.href
}

async function documentAt(address: string): Promise<unknown> {
  const read = await readRemoteJson(readableAddress(address), { maxBytes: OPENAPI_DOCUMENT_BYTES_MAX })
  if (read.kind === "document") return read.document
  if (read.kind === "too_large") throw tooLarge()
  if (read.kind === "not_json") throw notJson()
  throw refusal("document_unreachable", "The document could not be read at this address.")
}

function documentIn(text: string): unknown {
  if (Buffer.byteLength(text) > OPENAPI_DOCUMENT_BYTES_MAX) throw tooLarge()
  try {
    return JSON.parse(text)
  } catch {
    throw notJson()
  }
}

/** Le document de la source, un objet de profondeur bornée ; tout refus porte sa raison, jamais le contenu lu. */
export async function openApiDocument(source: PrivateConnectorSource): Promise<Record<string, unknown>> {
  const document = "url" in source ? await documentAt(source.url) : documentIn(source.text)
  if (!isJsonObject(document)) throw refusal("document_not_openapi", "The document is not an OpenAPI document.")
  if (jsonShapeRefusal(document, "Document", { sizes: false })) throw refusal("document_too_complex", "The document is too deeply nested.")
  return document
}
