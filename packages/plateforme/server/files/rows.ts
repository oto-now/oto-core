// Les lignes `files` d'un envoi (ADR-016 § 4) : le quota de l'organisation, lu sous son verrou ; la ligne `pending`
// insérée sous ce quota, jointe à un nœud ou en transit ; son passage à `ready`, que le serveur seul affirme après avoir
// lu l'objet (`mark_files_ready`, réservée au rôle du serveur). Communes au fichier joint
// (`service.ts`) et au fichier en transit (`transit.ts`) : sans elles, chacun recompterait le quota et réécrirait
// l'insertion. Le quota compte aussi les fichiers en transit des autres, que la RLS cache : il se lit par
// `org_files_bytes`, qui ne rend qu'une somme.
import type { PlatformDb } from "../db"
import { changedMeanwhile, inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { orgStorageQuota } from "../limits"
import type { Tx } from "../sql"

/** Le verrou consultatif du quota d'une organisation (`database-patterns.md § Transactions`, après 7401). */
const QUOTA_LOCK = 7501

const GB = 1_073_741_824

/** `10 GB` : le quota dit dans un refus. */
function gigabytes(bytes: number): string {
  return `${Math.round((bytes / GB) * 10) / 10} GB`
}

/**
 * Le quota de l'organisation (AC-a3, 5 ; ADR-016 § 4), dans la transaction qui écrit des lignes `files` : le verrou de
 * l'organisation, puis la somme des lignes `pending` et `ready` (les fichiers en transit non échus compris, de toute
 * personne) plus `adding` octets ; au-delà de `quota` (`orgStorageQuota`, lu chez l'hôte avant la transaction, 10 Go par
 * défaut, E12-S02), `too_large` (raison `quota`, `max` en octets), qui annule la transaction. Pris avant l'insertion (la
 * demande d'envoi) ou après elle (la duplication d'une page, AC-e3, `adding` nul) : la dernière transaction à prendre le
 * verrou compte les lignes des autres, validées.
 */
export async function requireQuota(sql: Tx, identity: Identity, request: { adding: number; what: string; quota: number }): Promise<void> {
  await sql`select pg_catalog.pg_advisory_xact_lock(${QUOTA_LOCK}, pg_catalog.hashtext(${identity.org.id}::text))`
  const [{ used }] = await sql<{ used: string }[]>`select platform.org_files_bytes(${identity.org.id})::text as used`
  if (Number(used) + request.adding > request.quota) {
    throw new PlatformError("too_large", `${request.what} would take the files of ${identity.org.name} beyond ${gigabytes(request.quota)}: delete the pages that hold files no longer needed.`, { reason: "quota", max: request.quota })
  }
}

/**
 * L'origine d'une ligne neuve (fichiers et stockage, § Origine d'un fichier ; étape 4) : déposée par une personne, par
 * un lien de dépôt ou rendue par une fonction, avec la fonction et la conversation de l'appel ; ou la copie d'un
 * fichier, dont la base reprend l'origine. L'auteur et la date, la base les pose (`files_origin`).
 */
export type FileOrigin = { kind: "upload" } | { kind: "link" | "function"; function: string; ctx: string | null } | { copiedFrom: string }

/** Une ligne à insérer : jointe à `nodeId`, ou en transit (`nodeId` nul) pour `transitHours` heures ; et son origine. */
export type PendingFile = ({ nodeId: string } | { nodeId: null; transitHours: number }) & { name: string; mime: string; size: number; origin: FileOrigin }

/** Les colonnes d'origine écrites par le service ; le reste vient de la base. */
function originColumns(origin: FileOrigin) {
  if ("copiedFrom" in origin) return { kind: null, fn: null, ctx: null, copiedFrom: origin.copiedFrom }
  if (origin.kind === "upload") return { kind: origin.kind, fn: null, ctx: null, copiedFrom: null }
  return { kind: origin.kind, fn: origin.function, ctx: origin.ctx, copiedFrom: null }
}

/**
 * La ligne `pending` d'un envoi (AC-a3, 5), sous le quota lu dans la même transaction, sous le verrou de l'organisation :
 * la demande de l'écran, l'envoi par le serveur du dépôt par lien (lot f, `storeFile`) et la demande d'un fichier en
 * transit, dont l'échéance part de l'horloge de la base. Rend son identifiant, son échéance (nulle pour un fichier joint)
 * et où son objet s'écrit : sous `transit/` pour un fichier en transit (`fileKey`).
 */
export async function insertPending(db: PlatformDb, identity: Identity, file: PendingFile): Promise<{ id: string; expiresAt: string | null; transitObject: boolean }> {
  const quota = await orgStorageQuota(identity.org)
  return inTransaction(db, "files: request", async (sql) => {
    await requireQuota(sql, identity, { adding: file.size, what: file.name, quota })
    const expiry = file.nodeId === null ? sql`now() + make_interval(hours => ${file.transitHours})` : sql`null`
    const origin = originColumns(file.origin)
    const [row] = await sql<{ id: string; expires_at: string | null; transit_object: boolean }[]>`
      insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at, transit_object, origin_kind, origin_function, origin_ctx, copied_from)
      values (${identity.org.id}, ${file.nodeId}, ${file.name}, ${file.mime}, ${file.size}, 'pending', ${identity.user.id}, ${expiry}, ${file.nodeId === null},
              ${origin.kind}, ${origin.fn}, ${origin.ctx}, ${origin.copiedFrom})
      returning id, to_json(expires_at) #>> '{}' as expires_at, transit_object`
    return { id: row.id, expiresAt: row.expires_at, transitObject: row.transit_object }
  })
}

/**
 * Les lignes `pending` de l'organisation dont le serveur a lu les objets, passées à `ready` sous le rôle du serveur
 * (`mark_files_ready`, aux droits de la RLS de `files` pour l'appelant) ; rend celles qui l'ont été.
 */
export async function readyFiles(db: PlatformDb, identity: Identity, ids: readonly string[], context: string): Promise<string[]> {
  const rows = await inTransaction(db, context, (sql) => sql<{ id: string }[]>`
    select id from platform.mark_files_ready(${identity.org.id}, ${ids}::uuid[]) as id`, "server")
  return rows.map((row) => row.id)
}

/**
 * La ligne `pending` d'un objet lu passée à `ready` : la confirmation de l'écran (AC-a4), l'envoi par le serveur (lot f) et
 * la confirmation d'un fichier en transit. Aucune ligne : la ligne a changé entre-temps (ou, en transit, elle est échue et
 * purgée), `conflict` journalisé d'abord (`changedMeanwhile`).
 */
export async function markReady(db: PlatformDb, identity: Identity, file: { id: string; name: string }, meanwhile: { label: string; advice: string }): Promise<void> {
  const updated = await readyFiles(db, identity, [file.id], meanwhile.label)
  if (updated.length === 0) throw changedMeanwhile(meanwhile.label, file.id, `${file.name} changed meanwhile: ${meanwhile.advice}.`)
}
