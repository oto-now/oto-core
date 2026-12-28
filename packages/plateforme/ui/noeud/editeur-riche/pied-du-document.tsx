"use client"

// Le pied du document de l'éditeur riche : la bande sous le dernier bloc. Un clic y écrit à la suite, comme dans Notion
// (décision de JB du 18/12/2026) : un Texte vide s'ajoute après le dernier bloc, le curseur dedans ; si le dernier bloc
// est déjà un Texte vide, le curseur y va, sans en ajouter un second. Le Texte ajouté part comme une frappe d'Entrée
// (`insert_after`), par la synchronisation.
import type { Editor } from "@tiptap/core"
import { TextSelection } from "@tiptap/pm/state"

/** Écrire à la suite du dernier bloc : son Texte vide s'il en est un, sinon un Texte vide ajouté après lui. */
export function ecrireALaSuite(editor: Editor): void {
  const { state } = editor
  const { doc, schema } = state
  const dernier = doc.lastChild
  if (dernier?.type.name === "paragraph" && dernier.content.size === 0) {
    editor.view.dispatch(state.tr.setSelection(TextSelection.create(doc, doc.content.size - 1)).scrollIntoView())
  } else {
    const tr = state.tr.insert(doc.content.size, schema.nodes.paragraph.create())
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.doc.content.size - 1)).scrollIntoView())
  }
  editor.view.focus()
}

/** La bande sous le dernier bloc : au pointeur seulement, le clavier y arrive par ↓ et Entrée. */
export function PiedDuDocument({ editor }: { editor: Editor }) {
  return (
    <div
      className="oto-editeur-fin"
      aria-hidden="true"
      onMouseDown={(evenement) => {
        if (evenement.button !== 0) return
        // Le focus reste à l'éditeur : l'appui ne le prend pas à la bande.
        evenement.preventDefault()
        ecrireALaSuite(editor)
      }}
    />
  )
}
