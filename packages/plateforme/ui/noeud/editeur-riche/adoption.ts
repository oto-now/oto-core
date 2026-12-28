// Ce qu'une écriture de l'éditeur riche fait adopter (étape 2, `synchronisation.ts`) : chaque bloc écrit prend l'`id`, la
// référence et la révision que la réponse rend, dans l'ordre des opérations, comme le service les a appliquées. Les blocs
// tenus gardent le nœud envoyé, qui ne se relit pas toujours à l'identique de son texte : sans lui, un bloc écrit
// paraîtrait encore changé et repartirait à chaque envoi. L'identité se pose sur le document attribut par attribut :
// la sélection et l'historique n'en bougent pas.
import type { Node as Noeud } from "@tiptap/pm/model"
import type { Transaction } from "@tiptap/pm/state"
import type { ReponseDEcriture } from "../editeur/file-d-operations"
import { blocDuNoeud, type OperationDuDocument } from "./document"
import { avecIdentite, trouver, type Tenu } from "./fusion"

/** Une écriture de l'éditeur en route : ses opérations, le nœud écrit par chacune, la place des blocs neufs. */
export type EnVol = { operations: OperationDuDocument[]; noeuds: (Noeud | null)[]; positions: (number | null)[] }

/** La position du nœud de rang `rang`. */
export function positionDuRang(doc: Noeud, rang: number): number {
  let position = 0
  for (let un = 0; un < rang; un++) position += doc.child(un).nodeSize
  return position
}

/** Les places des blocs neufs d'une écriture en route, après une transaction ; `null` : le bloc n'est plus dans le document. */
export function placesSuivies(positions: EnVol["positions"], tr: Transaction): EnVol["positions"] {
  return positions.map((position) => {
    if (position === null) return null
    const suite = tr.mapping.mapResult(position, 1)
    return suite.deleted ? null : suite.pos
  })
}

/** `tenus` avec `id` placé juste après `ancre` (`null` : en tête). */
function placerApres(tenus: ReadonlyMap<string, Tenu>, ancre: string | null, id: string, tenu: Tenu): Map<string, Tenu> {
  const ordre = [...tenus.entries()].filter(([un]) => un !== id)
  ordre.splice(ancre === null ? 0 : ordre.findIndex(([un]) => un === ancre) + 1, 0, [id, tenu])
  return new Map(ordre)
}

/** L'identité tenue posée sur le nœud du document, attribut par attribut. */
function poserLIdentite(tr: Transaction, position: number | null, tenu: Noeud): void {
  const ici = position === null ? null : tr.doc.nodeAt(position)
  if (position === null || !ici) return
  for (const nom of ["id", "ref", "revision", "cle"] as const) if (ici.attrs[nom] !== tenu.attrs[nom]) tr.setNodeAttribute(position, nom, tenu.attrs[nom])
}

/** Les blocs tenus après la réponse ; l'identité de chaque bloc écrit est posée dans `tr`. */
export function adopter(base: ReadonlyMap<string, Tenu>, vol: EnVol, reponse: ReponseDEcriture, tr: Transaction): Map<string, Tenu> {
  let tenus = new Map(base)
  vol.operations.forEach(({ operation }, rang) => {
    const rendu = reponse.touched[rang]?.blocks[0]
    const id = operation.block ?? ""
    if (operation.op === "delete_block") return void tenus.delete(id)
    if (operation.op === "move_block") {
      const tenu = tenus.get(id)
      if (!tenu) return
      const suite = rendu ? { bloc: { ...tenu.bloc, revision: rendu.revision }, noeud: avecIdentite(tenu.noeud, { ...tenu.bloc, revision: rendu.revision }) } : tenu
      tenus = placerApres(tenus, operation.after_block ?? null, id, suite)
      return poserLIdentite(tr, trouver(tr.doc, id)?.pos ?? null, suite.noeud)
    }
    const envoye = vol.noeuds[rang]
    if (!rendu || !envoye) return
    if (operation.op === "replace_block") {
      const noeud = avecIdentite(envoye, rendu)
      tenus.set(id, { bloc: { ...blocDuNoeud(envoye), ...rendu }, noeud })
      return poserLIdentite(tr, trouver(tr.doc, id)?.pos ?? null, noeud)
    }
    // Un bloc neuf : il n'a pas de clé (une copie ne reprend pas celle de son modèle).
    const noeud = avecIdentite(envoye, rendu, null)
    tenus = placerApres(tenus, operation.block ?? null, rendu.id, { bloc: { ...blocDuNoeud(envoye, true), ...rendu }, noeud })
    // Le nœud parti en bloc neuf : sans `id`, une autre place d'un `id` (une scission, une copie), ou un `id` que l'éditeur
    // ne tient plus (« Annuler » après une suppression enregistrée). Sans ce dernier cas, le bloc garderait son ancien
    // `id` et serait supprimé puis réinséré à chaque écriture.
    const position = vol.positions[rang]
    const ici = position === null ? null : tr.doc.nodeAt(position)
    const porte: unknown = ici?.attrs.id
    const neuf = typeof porte === "string" ? !tenus.has(porte) || trouver(tr.doc, porte)?.pos !== position : porte === null
    if (neuf) poserLIdentite(tr, position, noeud)
  })
  return tenus
}
