// Le port de stockage d'objets (ADR-016 § 1, § 2 ; E10-S02 AC-a1) : le troisième port du paquet, après
// l'identité et la base (ADR-012). Cinq opérations, un adaptateur S3 signé en SigV4 (`s3.ts`) et un
// adaptateur en mémoire pour les tests (`memory.ts`). L'hôte le configure par cinq variables ; sans l'une
// d'elles, `fileStore()` rend `null` et les fichiers sont désactivés, tout le reste fonctionne. Les clés
// d'accès restent dans `server/` : jamais dans `ui/`, jamais la clé secrète de la base, réservée à l'outillage.
import { STORAGE_VARIABLES, storageConfig, TRANSIT_PREFIX } from "../../cli/storage.mjs"
import { PlatformError } from "../errors"
import { s3FileStore } from "./s3"

/** Les cinq variables de l'hôte (ADR-016 § 2), toutes exigées ; écrites une fois, dans `cli/storage.mjs`. */
export { STORAGE_VARIABLES }

/** Ce que le bucket dit d'un objet (`HEAD`) : sa taille en octets et son type. */
export type ObjectHead = { size: number; mime: string }

/** Ce que l'URL de lecture fixe dans sa signature (ADR-016 § 5) : jamais lu de l'objet. */
export type ObjectResponse = { contentType: string; disposition: string; /** Durée de l'URL, `READ_URL_SECONDS` à défaut : une heure pour l'export d'un arbre. */ seconds?: number }

export type FileStore = {
  /**
   * URL présignée d'envoi (`PUT`), valable `UPLOAD_URL_SECONDS`, pour un seul envoi : `content-length`, `content-type` et
   * `WRITE_ONCE` y sont signés (ADR-016 § 4), et le stockage répond 412 dès que l'objet existe. `headers` : ce que l'envoi
   * doit porter (le navigateur pose seul `content-length`).
   */
  uploadUrl(key: string, object: ObjectHead): Promise<{ url: string; headers: Record<string, string> }>
  /** URL présignée de lecture (`GET`), valable `READ_URL_SECONDS`, type et disposition signés. */
  readUrl(key: string, response: ObjectResponse): Promise<string>
  /**
   * Taille et type de l'objet ; `null` quand il est absent ; `size` nul quand le stockage ne l'a pas dite (ni
   * `content-length` non compressé, ni `content-range`), jamais `NaN`.
   */
  head(key: string): Promise<{ size: number | null; mime: string } | null>
  /** Copie côté bucket (duplication d'une page, fiche D118). */
  copy(from: string, to: string): Promise<void>
  /** Supprime l'objet ; un objet déjà absent n'est pas une erreur. */
  remove(key: string): Promise<void>
  /** Écrit un objet produit par le serveur lui-même (l'export d'un arbre), sans URL d'envoi. */
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>
  /** Les clés sous un préfixe (les exports expirés d'une organisation, à purger), 10 000 au plus. */
  list(prefix: string): Promise<string[]>
}

/** 5 minutes pour envoyer (ADR-016 § 4). */
export const UPLOAD_URL_SECONDS = 300

/** L'écriture conditionnelle d'un envoi : elle ne passe que si aucun objet n'est à cette adresse (`If-None-Match`, RFC 9110). */
export const WRITE_ONCE = { "if-none-match": "*" } as const

/** 60 secondes pour lire (ADR-016 § 5) : une URL rejouable par qui la détient, le temps d'une redirection. */
export const READ_URL_SECONDS = 60

/** La clé d'un objet : `<org_id>/<id>`, jamais le nom d'origine (`uploads-patterns.md § Nommage du chemin`). */
export function objectKey(orgId: string, fileId: string): string {
  return `${orgId}/${fileId}`
}

/**
 * La clé de l'objet d'un fichier en transit rangé à part : `transit/<org_id>/<id>`. L'hôte y pose une règle d'expiration
 * qui ne vise que ce préfixe ; aucun fichier joint n'y est jamais (`files_transit_object_check`).
 */
export function transitKey(orgId: string, fileId: string): string {
  return `${TRANSIT_PREFIX}${objectKey(orgId, fileId)}`
}

/** Un fichier et le lieu de son objet, dit par sa ligne (`files.transit_object`) ; absent, l'adresse d'un fichier joint. */
export type StoredFile = { id: string; transit_object?: boolean }

/** La clé de l'objet d'un fichier, joint ou en transit, selon sa ligne. */
export function fileKey(orgId: string, file: StoredFile): string {
  return file.transit_object ? transitKey(orgId, file.id) : objectKey(orgId, file.id)
}

/**
 * Le stockage de l'hôte, lu dans l'environnement à chaque appel ; `null` sans l'une des cinq variables
 * (AC-a1). `env` : l'environnement lu, `process.env` par défaut.
 */
export function fileStore(env: Record<string, string | undefined> = process.env): FileStore | null {
  const config = storageConfig(env)
  return config ? s3FileStore(config) : null
}

/** Le refus d'un geste de fichier sans stockage configuré (AC-a1) : il nomme les cinq variables. */
export function storageNotEnabled(): PlatformError {
  return new PlatformError(
    "not_enabled",
    `Files are not enabled on this platform: the host sets ${STORAGE_VARIABLES.slice(0, -1).join(", ")} and ${STORAGE_VARIABLES[STORAGE_VARIABLES.length - 1]}.`,
  )
}

/**
 * La cause d'une panne du stockage, pour le log serveur : `http_<statut>`, `timeout`, le code d'un refus du paquet, sinon
 * `failed`. Jamais le message : celui de `fetch` peut citer l'adresse signée, qui porte le nom du fichier.
 */
export function storageCause(error: unknown): string {
  if (error instanceof PlatformError) return error.code
  if (!(error instanceof Error)) return "failed"
  if ("status" in error && typeof error.status === "number") return `http_${error.status}`
  return error.name === "TimeoutError" || error.name === "AbortError" ? "timeout" : "failed"
}
