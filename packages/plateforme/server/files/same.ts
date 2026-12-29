// Un fichier déjà joint à une page, reconnu à son nom et à ses octets : l'import d'un arbre (`transfer/files.ts`) le
// réutilise quand il refait une page ou reprend une étape coupée.
import { createHash } from "node:crypto"
import type { FileReady } from "../../schemas"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import { objectDigest, requireStore } from "./service"
import { objectKey } from "./store"

/**
 * Le fichier déjà joint à ce nœud avec ce nom et ces octets, hors ceux de `used` ; `null` s'il n'y en a pas. La taille
 * choisit les candidats, l'empreinte de l'objet relu décide. Un objet qu'on ne peut relire ne prouve rien : il est dit au
 * log et passé. Sans lui, une page réimportée joindrait à chaque fois une copie de plus de ses fichiers.
 */
export async function sameAttachedFile(db: PlatformDb, identity: Identity, file: { nodeId: string; name: string; bytes: Uint8Array; used: ReadonlySet<string> }): Promise<FileReady | null> {
  const rows = await inTransaction(db, "files: same attached", (sql) => sql<FileReady[]>`
    select id, name, mime, size::int as size from platform.files
     where org_id = ${identity.org.id} and node_id = ${file.nodeId} and status = 'ready'
       and name = ${file.name} and size = ${file.bytes.byteLength}
     order by created_at, id`)
  const candidates = rows.filter((row) => !file.used.has(row.id))
  if (candidates.length === 0) return null
  const store = requireStore()
  const sha256 = createHash("sha256").update(file.bytes).digest("hex")
  for (const row of candidates) {
    const key = objectKey(identity.org.id, row.id)
    const digest = await objectDigest(store, key).catch((error: unknown) => {
      console.error(`[platform] files: attached copy not read ${key}`, error instanceof Error ? error.message : error)
      return null
    })
    if (digest?.sha256 === sha256) return row
  }
  return null
}
