// La lecture bornée d'un document JSON distant, par le transport gardé (`address-guard.ts` : IP publiques seules, contrôlées
// à la connexion) : `GET` sans session ni cookie, redirections refusées, taille et durée bornées, corps compris. Sans ce
// module, le document de l'hôte d'une organisation (`host-api/document.ts`) et celui d'un connecteur privé
// (`private-connectors/openapi-source.ts`) recopieraient les mêmes bornes. Chaque échec est rendu, jamais levé : l'appelant
// décide ce qu'il en dit.
import { readBounded } from "../bounded-read"
import { PlatformError } from "../errors"
import { guardedFetch } from "./address-guard"
import type { Fetch } from "./http"

/** Délai de la lecture, corps compris. */
const TIMEOUT_MS = 10_000

export type RemoteJson =
  | { kind: "document"; document: unknown; headers: Headers }
  | { kind: "not_modified" }
  | { kind: "address_refused"; message: string }
  | { kind: "unreachable"; cause: string }
  | { kind: "status"; status: number }
  | { kind: "too_large" }
  | { kind: "not_json" }

const unreachable = (error: unknown): RemoteJson => ({ kind: "unreachable", cause: error instanceof Error ? error.name : "error" })

/** Lit `address`, déjà contrôlée en `https` par l'appelant ; `etag` : envoyé en `If-None-Match`. */
export async function readRemoteJson(address: string, options: { maxBytes: number; etag?: string | null }): Promise<RemoteJson> {
  // `guardedFetch` lu à l'appel : un test le remplace par son serveur local.
  const fetcher: Fetch = guardedFetch()
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const { etag, maxBytes } = options
  let answer: Response
  try {
    answer = await fetcher(address, {
      method: "GET",
      headers: { accept: "application/json", ...(etag ? { "if-none-match": etag } : {}) },
      redirect: "error",
      signal,
    })
  } catch (error) {
    return error instanceof PlatformError ? { kind: "address_refused", message: error.message } : unreachable(error)
  }
  if (answer.status !== 200) {
    await answer.body?.cancel()
    return answer.status === 304 && etag ? { kind: "not_modified" } : { kind: "status", status: answer.status }
  }
  let bytes: Uint8Array | null
  try {
    bytes = answer.body ? await readBounded(answer.body, maxBytes, () => null) : new Uint8Array()
  } catch (error) {
    return unreachable(error)
  }
  if (bytes === null) return { kind: "too_large" }
  try {
    return { kind: "document", document: JSON.parse(new TextDecoder().decode(bytes)), headers: answer.headers }
  } catch {
    return { kind: "not_json" }
  }
}
