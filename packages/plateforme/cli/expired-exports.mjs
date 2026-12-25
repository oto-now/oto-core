/**
 * Les exports d'arborescence échus d'une organisation, retirés du stockage (`transfert-d-arborescence.md`). Un export
 * n'est inscrit nulle part en base : sa clé, `<org_id>/exports/<échéance en secondes>-<uuid>.<format>`, dit quand il
 * échoit. Partagé par le serveur, aux gestes de l'organisation (`server/transfer/files.ts`), et par la commande
 * `oto-platform transit purge` (`transit-purge.mjs`), pour toutes. Sans lui, un export resterait dans le stockage d'une
 * organisation où plus personne n'exporte, n'importe ni n'ouvre la corbeille.
 */

/** Où vont les exports d'une organisation. @param {string} orgId */
export const exportsPrefix = (orgId) => `${orgId}/exports/`

/** Après le préfixe, exactement ce qu'écrit `exportKey` (`server/transfer/files.ts`) : `<10 chiffres>-<uuid>.<format>`. */
const EXPORT_NAME = /^(\d{10})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:json|zip)$/

/**
 * L'échéance d'un export, en secondes ; `null` pour toute clé qui n'en a pas exactement la forme : elle n'est pas à
 * retirer ici.
 * @param {string} prefix
 * @param {string} key
 */
function exportExpiry(prefix, key) {
  const name = key.startsWith(prefix) ? EXPORT_NAME.exec(key.slice(prefix.length)) : null
  return name ? Number(name[1]) : null
}

/**
 * Chaque export échu essayé une fois : un refus du stockage n'arrête pas les suivants, sa clé est rendue dans `refused`
 * et l'export, toujours listé, se reprend au passage suivant. Une liste refusée lève.
 * @param {{ list(prefix: string): Promise<string[]>, remove(key: string): Promise<void> }} store
 * @param {string} orgId
 * @param {number} now
 * @returns {Promise<{ removed: number, refused: string[] }>}
 */
export async function removeExpiredExports(store, orgId, now) {
  const prefix = exportsPrefix(orgId)
  const refused = []
  let removed = 0
  for (const key of await store.list(prefix)) {
    const expires = exportExpiry(prefix, key)
    if (expires === null || expires * 1000 > now) continue
    try {
      await store.remove(key)
      removed += 1
    } catch {
      refused.push(key)
    }
  }
  return { removed, refused }
}
