// Les favoris de chacun (migration `20261229191000_platform_favoris.sql`) : un contenu que la personne garde en tête de son
// menu. Décidé par le service avant l'écriture : le nœud lu par `findNode`, que la personne lit (niveau 0 : introuvable,
// H68). La base ne lui rend et ne lui laisse écrire que ses propres lignes. Sans lui, un contenu ouvert tous les jours se
// cherche dans tout l'arbre. Un favori n'ouvre aucun droit, et ne se dit à personne : son geste n'a pas de ligne de journal.
import { nodeFavoriteSchema } from "../schemas"
import type { PlatformDb } from "./db"
import { inTransaction, invalidInput, PlatformError } from "./errors"
import type { Identity } from "./identity"
import { findNode, unknownNode } from "./nodes/lookup"

/** Les favoris d'une personne dans une organisation : au-delà, le menu ne se lit plus, et chaque lecture de l'arbre les porte. */
export const NODE_FAVORITES_MAX = 100

/**
 * Ajoute le contenu au chemin donné aux favoris de la personne (`favorite: true`), ou l'en retire ; un ancien chemin mène
 * au nœud courant. Refait à l'identique, ne change rien. Lève comme `findNode`, `forbidden` à qui n'est entré que par un accès plateforme, et `conflict` au-delà de
 * `NODE_FAVORITES_MAX`.
 */
export async function setNodeFavorite(db: PlatformDb, identity: Identity, input: unknown): Promise<{ path: string; favorite: boolean }> {
  const parsed = nodeFavoriteSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  // Un favori part avec l'appartenance (clé vers `members`) : sans elle, rien où le garder.
  if (identity.viaGrant) throw new PlatformError("forbidden", "Only a member of the organisation keeps favorites here.")
  const { path, favorite } = parsed.data
  const found = await findNode(db, identity, path)
  if (!found) throw unknownNode(path, identity.org.prefix)
  const org = identity.org.id
  const person = identity.user.id
  const node = found.node.id
  await inTransaction(db, "node favorites: set", async (sql) => {
    if (!favorite) {
      await sql`delete from platform.node_favorites where org_id = ${org} and user_id = ${person} and node_id = ${node}`
      return
    }
    const [{ others }] = await sql<{ others: number }[]>`
      select count(*)::int as others from platform.node_favorites where org_id = ${org} and user_id = ${person} and node_id <> ${node}`
    if (others >= NODE_FAVORITES_MAX) throw new PlatformError("conflict", `A person keeps ${NODE_FAVORITES_MAX} favorites at most: remove one first.`)
    await sql`insert into platform.node_favorites (org_id, user_id, node_id) values (${org}, ${person}, ${node}) on conflict do nothing`
  })
  return { path: found.node.path, favorite }
}
