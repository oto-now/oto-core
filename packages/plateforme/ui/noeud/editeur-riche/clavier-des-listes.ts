// Le clavier d'une liste et d'une liste à cocher dans l'éditeur riche (`docs/conception/editeur-de-blocs.md § Éditeur
// riche`), comme dans l'éditeur actuel (`clavier.ts`, `niveauDeLigne`) : Entrée ajoute un élément, et sort de la liste sur
// un élément vide ; Tab et ⇧Tab changent le niveau de l'élément du curseur, trois niveaux au plus ; Retour arrière au début
// d'un élément le remonte. Un changement de niveau refusé ne change rien et se dit dans la ligne d'annonce de l'éditeur,
// avec les phrases de l'éditeur actuel. Une liste à cocher n'a pas de sous-liste.
import type { Editor } from "@tiptap/core"
import type { NodeType } from "@tiptap/pm/model"
import type { EditorState } from "@tiptap/pm/state"
import { LIST_DEPTH_MAX } from "../../../schemas/blocks"
import { MESSAGES_DU_BLOC } from "../editeur/operations"
import { NIVEAUX_DE_LISTE } from "../libelles"
import { descendreDUnNiveau } from "./listes"
import { CASE_A_COCHER, ELEMENT_DE_LISTE } from "./schema"

/** L'élément de liste ou la case qui tient le curseur : son type, ses niveaux de liste, sa ligne vide ou le curseur à son début. */
export function elementAuCurseur(etat: EditorState): { type: NodeType; niveaux: number; ligneVide: boolean; auDebut: boolean } | null {
  const { $from, empty } = etat.selection
  if ($from.depth < 2) return null
  const element = $from.node(-1)
  if (element.type.name !== ELEMENT_DE_LISTE && element.type.name !== CASE_A_COCHER) return null
  let niveaux = 0
  for (let profondeur = $from.depth; profondeur > 0; profondeur--) if ($from.node(profondeur).type.name === "list") niveaux++
  const premiereLigne = $from.index(-1) === 0
  return { type: element.type, niveaux, ligneVide: $from.parent.content.size === 0, auDebut: empty && premiereLigne && $from.parentOffset === 0 }
}

/** Les touches d'une liste ; chacune rend `false` hors d'une liste, pour que la touche suive son cours. */
export function toucheDesListes(editor: Editor, annoncer: (message: string) => void) {
  return {
    Enter: () => {
      const element = elementAuCurseur(editor.state)
      if (!element) return false
      return element.ligneVide ? editor.commands.liftListItem(element.type) : editor.commands.splitListItem(element.type)
    },
    Tab: () => {
      const element = elementAuCurseur(editor.state)
      if (!element) return false
      if (element.type.name !== ELEMENT_DE_LISTE) return true
      // Trois niveaux au plus (E10-S04, AC-b1) ; rien au-dessus de la première ligne d'une liste ou d'une sous-liste.
      if (element.niveaux >= LIST_DEPTH_MAX) annoncer(MESSAGES_DU_BLOC.troisNiveaux)
      // La sous-liste ouverte dans une liste numérotée est numérotée (`descendreDUnNiveau`, #423).
      else if (!descendreDUnNiveau(editor.state, editor.view.dispatch, element.type)) annoncer(NIVEAUX_DE_LISTE.rienAuDessus)
      return true
    },
    "Shift-Tab": () => {
      const element = elementAuCurseur(editor.state)
      if (!element) return false
      // Au premier niveau, ⇧Tab ne sort pas de la liste : il le dit.
      if (element.type.name === ELEMENT_DE_LISTE && element.niveaux === 1) annoncer(NIVEAUX_DE_LISTE.premierNiveau)
      else editor.commands.liftListItem(element.type)
      return true
    },
    Backspace: () => {
      const element = elementAuCurseur(editor.state)
      return element?.auDebut === true && editor.commands.liftListItem(element.type)
    },
  }
}
