// La révision d'un nœud, seule (retour RET-008) : ce que l'écran d'une page ouverte relit toutes les 30 secondes pour
// savoir si elle a changé ailleurs (un assistant, une autre personne), sans relire ses blocs, son en-tête ni sa famille,
// comme le ferait `loadNode`. Les droits sont ceux de `findNode` : un nœud que l'appelant ne voit pas est inconnu.
// Par son chemin ou son identifiant stable (`?path=|id=`, `findTarget`).
import type { NodeRevision } from "../../schemas/search"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import { findTarget, nodeAddress, unknownScreenPath } from "./lookup"

export async function nodeRevision(db: PlatformDb, identity: Identity, input: unknown): Promise<NodeRevision> {
  const target = nodeAddress(input)
  const found = await inTransaction(db, "nodes: revision", () => findTarget(db, identity, target, unknownScreenPath))
  return { path: found.node.path, revision: found.node.revision }
}
