// Une seule garde à la fois par fichier rangé sous `transit/` (fichiers et stockage, § Fichier en transit, « Adresse de
// l'objet ») : sa copie va à l'adresse que portera le fichier joint. Sans ce module, une seconde garde, lue avant le
// rattachement par la première, réécrirait l'objet d'un fichier déjà joint. La transaction qui copie tient une connexion
// du pool : au plus `COPIES_AT_ONCE` par processus, avant d'en prendre une, comme les échanges de jeton
// (`connectors/exchange-slots.ts`).
import { PlatformError } from "../errors"
import type { Tx } from "../sql"

/** La classe du verrou consultatif d'une garde avec copie, clé `file_id` (`database-patterns.md`). */
export const KEEP_COPY_LOCK = 8001

/** Les gardes avec copie qu'un processus tient à la fois : deux connexions du pool (5) au plus. */
const COPIES_AT_ONCE = 2

/** La vie d'une transaction qui copie : la copie (10 s au plus), puis la relecture des deux objets (10 s au plus). */
const COPY_BOUND_MS = 25_000

/** Ce qu'attend, sans place ni connexion, une garde qui n'a pas pu commencer, avant de réessayer. */
const RETRY_MS = 250

/** Ce que rend une garde qui n'a pas pu commencer : son fichier déjà en garde, ici ou dans un autre processus, ou aucune place. */
export const KEPT_ELSEWHERE = Symbol("kept elsewhere")

const running = new Set<string>()

/**
 * Prend le verrou du fichier jusqu'à la fin de la transaction ; `false`, sans attendre, si un autre processus le tient. Le
 * verrou pris, la base coupe une transaction restée inactive au-delà de `COPY_BOUND_MS`, et rend le verrou.
 */
export async function lockKeep(sql: Tx, fileId: string): Promise<boolean> {
  const [{ locked }] = await sql<{ locked: boolean }[]>`
    select pg_catalog.pg_try_advisory_xact_lock(${KEEP_COPY_LOCK}, pg_catalog.hashtext(${fileId}::text)) as locked`
  if (locked) await sql`select pg_catalog.set_config('idle_in_transaction_session_timeout', ${`${COPY_BOUND_MS}ms`}, true)`
  return locked
}

/** `run` sur une place du processus, rendue quoi qu'il arrive ; aucune de libre, ou le fichier déjà en garde : `KEPT_ELSEWHERE`. */
async function onPlace<T>(fileId: string, run: () => Promise<T | typeof KEPT_ELSEWHERE>): Promise<T | typeof KEPT_ELSEWHERE> {
  if (running.has(fileId) || running.size >= COPIES_AT_ONCE) return KEPT_ELSEWHERE
  running.add(fileId)
  try {
    return await run()
  } finally {
    running.delete(fileId)
  }
}

/** `run` quand une place se libère et que le fichier n'est en garde nulle part ; `conflict`, à rejouer, passé `COPY_BOUND_MS`. */
export async function withKeepPlace<T>(fileId: string, run: () => Promise<T | typeof KEPT_ELSEWHERE>): Promise<T> {
  const until = Date.now() + COPY_BOUND_MS
  for (;;) {
    const kept = await onPlace(fileId, run)
    if (kept !== KEPT_ELSEWHERE) return kept
    if (Date.now() + RETRY_MS > until) throw new PlatformError("conflict", "Another file is still being kept: nothing was written. Retry in a few seconds.", { reason: "keep_running" })
    await new Promise((done) => setTimeout(done, RETRY_MS))
  }
}
