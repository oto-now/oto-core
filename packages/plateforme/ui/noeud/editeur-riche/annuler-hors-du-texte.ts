// ⌘Z, ⇧⌘Z et ⌘Y quand le focus est dans la zone de l'éditeur riche sans être dans son texte : la cellule d'un tableau simple,
// un champ d'un menu dépliant, une case à cocher, la poignée ou le « + ». Le clavier de la vue (`extensions-de-la-vue.tsx`) ne
// reçoit pas ces touches ; sans ce module, elles vont à l'annulation du navigateur, qui ignore l'historique du document, et
// une cellule tapée, une case cochée ou une rangée ajoutée ne s'annulent pas. Un champ posé dans la zone hors du document
// (l'adresse d'un cadre) garde l'annulation du navigateur : sa frappe n'est pas encore dans la page.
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

/** L'historique du document, pour tout le focus de la zone : un seul historique pour le texte, les champs et les gestes. */
export function useAnnulerHorsDuTexte(zone: HTMLElement | null, editor: Editor | null): void {
  useEffect(() => {
    if (!zone || !editor) return
    const surTouche = (evenement: KeyboardEvent) => {
      // Dans le texte, le clavier de la vue a déjà répondu.
      if (evenement.defaultPrevented || !editor.isEditable || !(evenement.target instanceof Element)) return
      const geste = gesteDeLaTouche(evenement)
      if (!geste || (evenement.target.matches(CHAMP_DE_TEXTE) && !editor.view.dom.contains(evenement.target))) return
      // Même sans rien à annuler : l'annulation du navigateur changerait le champ dans le dos du document.
      evenement.preventDefault()
      geste(editor.state, editor.view.dispatch)
      // Le bloc qui tenait le focus est parti avec le geste : le document le reprend, pour que la touche suivante y arrive.
      requestAnimationFrame(() => {
        if (!editor.isDestroyed && (document.activeElement === null || document.activeElement === document.body)) editor.view.focus()
      })
    }
    zone.addEventListener("keydown", surTouche)
    return () => zone.removeEventListener("keydown", surTouche)
  }, [zone, editor])
}
