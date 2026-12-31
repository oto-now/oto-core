// Les liens d'un nœud pour « Contenus liés » (E05-S10, AC-b6) : ses liens sortants relus pour la personne
// et ses liens entrants lisibles, avec leurs totaux, les champs de `read` (`linkHeader`, E03-S07) sans le
// reste de sa lecture, l'identifiant et le genre de chaque nœud lié, ses sources et les pages qui le citent comme source (`screenLinks`). Une cible à la corbeille,
// comme une cible invisible, est « sans cible » : l'écran la rend en texte. Sans lui, la page d'un nœud appelle
// `readNode` pour ces seuls champs (HN-E05S10b-6).
import type { NodeLinksView } from "../../schemas"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import { screenLinks } from "./link-lines"
import { findTarget, nodeAddress } from "./lookup"

/**
 * `nodeLinks(db, identity, { path } | { id })` : le nœud lu par `findTarget` (inconnu ou invisible : `not_found`),
 * puis ses liens, filtrés comme ceux de `read` (niveaux en un lot, 20 par sens, les totaux comptés après
 * le filtre).
 */
export async function nodeLinks(db: PlatformDb, identity: Identity, input: unknown): Promise<NodeLinksView> {
  const target = nodeAddress(input)
  // Le nœud, son niveau et ses liens dans une transaction (E05-S10, partie c).
  return inTransaction(db, "nodes: links", async () => {
    const found = await findTarget(db, identity, target)
    return screenLinks(db, identity, found.node)
  })
}
