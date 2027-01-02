// ⌘Z, ⇧⌘Z et ⌘Y quand le focus n'est pas dans le texte de l'éditeur riche : la cellule d'un tableau simple, un champ d'un menu
// dépliant, la poignée ou le « + » ; ou nulle part, après une case cochée à la souris ou un bloc redessiné ou retiré. Le
// clavier de la vue (`extensions-de-la-vue.tsx`) ne reçoit pas ces touches ; sans ce module, elles vont à l'annulation du
// navigateur, qui ignore l'historique du document : une cellule tapée, une case cochée, une rangée ajoutée ne s'annulent pas.
// Un champ posé hors du document (l'adresse d'un cadre, un commentaire) garde l'annulation du navigateur.
import { useEffect } from "react"
import type { Editor } from "@tiptap/core"
import { redo, undo } from "@tiptap/pm/history"

/** Le geste d'une touche, `null` si elle n'en est pas un. Verrouillage des majuscules compris : ⌘Z y donne « Z ». */
function gesteDeLaTouche({ key, metaKey, ctrlKey, altKey, shiftKey }: KeyboardEvent): typeof undo | null {
  if (!(metaKey || ctrlKey) || altKey) return null
  const touche = key.toLowerCase()
  if (touche === "z") return shiftKey ? redo : undo
  return touche === "y" && !shiftKey ? redo : null
}

const CHAMP_DE_TEXTE = "textarea, select, input:not([type=checkbox])"

/** L'historique du document pour toute la zone de l'éditeur : un seul pour le texte, les champs et les gestes. */
export function useAnnulerHorsDuTexte(zone: HTMLElement | null, editor: Editor | null): void {
  useEffect(() => {
    if (!zone || !editor) return
    // Le dernier appui ou le dernier focus était dans la zone : une touche reçue par la page, sans focus, lui revient.
    let dansLaZone = false
    const suivre = ({ target }: Event) => {
      dansLaZone = target instanceof Node && zone.contains(target)
    }
    const surTouche = (evenement: KeyboardEvent) => {
      const { target } = evenement
      // Dans le texte, le clavier de la vue a déjà répondu.
      if (evenement.defaultPrevented || !editor.isEditable || !(target instanceof Element)) return
      const geste = gesteDeLaTouche(evenement)
      if (!geste || !(zone.contains(target) || (target === document.body && dansLaZone))) return
      if (target.matches(CHAMP_DE_TEXTE) && !editor.view.dom.contains(target)) return
      // Même sans rien à annuler : l'annulation du navigateur changerait le champ dans le dos du document.
      evenement.preventDefault()
      geste(editor.state, editor.view.dispatch)
    }
    document.addEventListener("pointerdown", suivre, true)
    document.addEventListener("focusin", suivre, true)
    document.addEventListener("keydown", surTouche)
    return () => {
      document.removeEventListener("pointerdown", suivre, true)
      document.removeEventListener("focusin", suivre, true)
      document.removeEventListener("keydown", surTouche)
    }
  }, [zone, editor])
}
