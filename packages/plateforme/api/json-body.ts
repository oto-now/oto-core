// Le corps JSON d'une requête de la porte (`handler.ts`, `signup.ts`) : lu sous une borne d'octets, puis jugé sur sa
// forme (`jsonShapeRefusal`) avant tout schéma. Sans lui, chaque route lisait `request.text()` entier, sans borne.
import { readBounded } from "../server/bounded-read"
import type { Json } from "../server/database"
import { PlatformError } from "../server/errors"
import { jsonShapeRefusal } from "../server/json"

/**
 * Octets au plus du corps JSON d'une route : au niveau du plus lourd lot d'import de l'écran, 500 lignes de 100 cellules
 * tirées d'un fichier de 5 Mo (`IMPORT_FILE_BYTES_MAX`), ~10 Mo quand chacun de ses caractères s'échappe en deux (`\`,
 * tabulation, saut de ligne). Cas limite refusé : un fichier de 5 Mo fait tout entier de caractères à échapper, dont le
 * corps passe 10 Mo avec ses guillemets et ses séparateurs (à plus forte raison des caractères de contrôle, écrits en six).
 * Sous la mémoire qu'un corps sans borne prendrait. Le fichier d'un dépôt a sa porte et sa borne (`uploads.ts`).
 */
export const JSON_BODY_BYTES_MAX = 10 * 1024 * 1024

function bodyTooLarge(): never {
  throw new PlatformError("too_large", `Request body is over ${JSON_BODY_BYTES_MAX / (1024 * 1024)} MB.`)
}

/**
 * Le corps d'un `POST` ou d'un `PATCH` : un `Content-Length` au-delà de la borne est refusé sans rien lire ; sinon le
 * flux se lit par morceaux et s'arrête à la borne (`readBounded`). Puis le JSON (`invalid_arguments` s'il n'en est pas),
 * et sa forme (`too_large`).
 */
export async function readJson(request: Request): Promise<Json> {
  const length = request.headers.get("content-length")
  if (length !== null && Number(length) > JSON_BODY_BYTES_MAX) bodyTooLarge()
  const bytes = request.body ? await readBounded(request.body, JSON_BODY_BYTES_MAX, bodyTooLarge) : new Uint8Array(0)
  let parsed: Json
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new PlatformError("invalid_arguments", "Request body must be JSON.")
  }
  const refusal = jsonShapeRefusal(parsed, "Request body")
  if (refusal) throw refusal
  return parsed
}
