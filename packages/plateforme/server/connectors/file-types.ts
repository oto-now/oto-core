// Les types qu'une fonction décrite déclare pour le fichier qu'elle rend (`file-output.ts`, `output.file.types`) : une
// extension du paquet, à son premier type MIME, jamais un type qu'un navigateur rend, sauf
// `text/html` pour `txt` sous une session (`closedPage`). Sans ce module, un connecteur
// déclarerait un fichier que le paquet ne sait pas ranger.
import { FILE_TYPES } from "../../schemas"
import { MEDIA_TYPE, REFUSED_MIMES } from "../files/readers/registry"
import { isJsonObject } from "../json"

/** L'extension d'un type, comme `fileExtension` la lit. */
const EXTENSION = /^[a-z0-9]{1,16}$/

/**
 * Le problème des types déclarés : extension et types MIME bien formés, une extension du paquet à son premier type ; `html` :
 * `text/html` admis pour `txt`, jamais en premier : pour le corps d'une réponse, sous une session dont `closedPage` dit la page
 * fermée. Le fichier gardé reste un `.txt` servi en `text/plain` : son type vient de son extension, jamais de l'annonce.
 */
export function typesProblem(at: string, types: unknown, html: boolean): string | null {
  if (!isJsonObject(types) || Object.keys(types).length === 0) return `${at} types must list at least one extension with its media types.`
  for (const [extension, mimes] of Object.entries(types)) {
    if (!EXTENSION.test(extension)) return `${at} type ${JSON.stringify(extension)}: 1 to 16 lowercase ASCII letters or digits.`
    if (!Array.isArray(mimes) || mimes.length === 0) return `${at} type ${extension} must list at least one media type.`
    for (const mime of mimes) {
      if (typeof mime !== "string" || !MEDIA_TYPE.test(mime)) return `${at} type ${extension}: ${String(mime)} must be a lowercase media type without parameters.`
      if (REFUSED_MIMES.has(mime) && !(html && extension === "txt" && mime === "text/html")) return `${at} type ${extension}: ${mime} is rendered or run by a browser.`
    }
    if (!Object.hasOwn(FILE_TYPES, extension)) return `${at} type ${extension} is not a type of the package (the types of a host reader do not count for a shared description).`
    const own = FILE_TYPES[extension as keyof typeof FILE_TYPES]
    if (mimes[0] !== own) return `${at} type ${extension} must first name ${own}, the type of the package.`
  }
  return null
}
