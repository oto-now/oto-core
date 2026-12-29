// Les fichiers de l'appelant qu'un argument nomme, lus sous une borne (`connecteurs-et-comptes.md` § Message construit et
// § Fichiers dans un corps JSON) : leurs tailles et types connus d'abord, dans l'ordre de la liste (`not_found` pour celui
// que l'appelant ne peut pas envoyer), puis un type que le tiers ne prend pas (`file_type_refused`), puis leur total au-delà de la borne (`file_too_large`) sans lire d'octet ; ensuite
// seulement leurs octets, dont le total réellement lu est encore compté. Rien n'est envoyé avant. Le contenu d'un fichier
// n'est jamais rendu, journalisé ni cité dans une erreur.
import { PlatformError } from "../errors"
import type { CallerBytes } from "../files/caller-file"
import type { ConnectorFunctionDefinition } from "./definition"
import type { TransitFiles } from "./multipart"

/**
 * Ce qu'un refus dit des fichiers : l'argument qui les nomme, leur nom dans la phrase, et la borne de leur total ;
 * `types`, les types MIME que le tiers prend, tous sans elle.
 */
export type FilesBound = { argument: string; named: string; bound: number; types?: readonly string[] }

/** Le refus d'un fichier que l'appelant ne peut pas envoyer, sans changer les autres erreurs. */
function missingFile(fn: ConnectorFunctionDefinition, argument: string, error: unknown): never {
  if (!(error instanceof PlatformError) || error.code !== "not_found") throw error
  throw new PlatformError("not_found", `${fn.name}: ${argument} names no file you can send: neither a transit file of yours (unknown, expired or already sent) nor a file on a page you read. Nothing was sent.`)
}

/** Le refus d'un total au-delà de la borne, à une seule place pour les tailles et les octets lus. */
function filesTooLarge(fn: ConnectorFunctionDefinition, { named, bound }: FilesBound): never {
  throw new PlatformError("too_large", `${fn.name}: ${named} are over ${bound} bytes in all. Nothing was sent.`, { refusal: "file_too_large" })
}

/** Le refus d'un fichier d'un type que le tiers ne prend pas : le type et ceux admis, jamais le nom du fichier. */
function typeRefused(fn: ConnectorFunctionDefinition, { argument, types = [] }: FilesBound, mime: string): never {
  throw new PlatformError("invalid_arguments", `${fn.name}: ${argument} takes ${types.join(", ")} only, not ${mime}. Nothing was sent.`, { refusal: "file_type_refused" })
}

/** Les fichiers `ids`, dans l'ordre, sous l'identité de l'appelant. Sans ses fichiers, câblage fautif. */
export async function boundedFiles(fn: ConnectorFunctionDefinition, given: FilesBound, ids: readonly unknown[], files: TransitFiles | undefined): Promise<CallerBytes[]> {
  if (ids.length === 0) return []
  if (!files) {
    console.error(`[platform] connector ${fn.connector}: ${fn.name} called without the transit files of the caller`)
    throw new PlatformError("internal", "Internal error.")
  }
  const each = async <Read>(one: (id: unknown) => Promise<Read>): Promise<Read[]> => {
    const read: Read[] = []
    for (const id of ids) read.push(await one(id).catch((error: unknown) => missingFile(fn, given.argument, error)))
    return read
  }
  const known = await each((id) => files.about(id))
  const other = given.types && known.find(({ mime }) => !given.types?.includes(mime))
  if (other) typeRefused(fn, given, other.mime)
  if (known.reduce((total, { size }) => total + size, 0) > given.bound) filesTooLarge(fn, given)
  const read = await each((id) => files.read(id))
  if (read.reduce((total, file) => total + file.bytes.length, 0) > given.bound) filesTooLarge(fn, given)
  return read
}

/** Les fichiers en transit, chacun une fois, qu'un envoi réussi consommera ; jamais un fichier de page. */
export const transitIds = (read: readonly CallerBytes[]): string[] => [...new Set(read.filter((file) => !file.attached).map((file) => file.id))]
