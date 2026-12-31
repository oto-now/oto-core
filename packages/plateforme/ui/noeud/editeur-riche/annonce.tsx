"use client"

// La ligne d'annonce de l'éditeur riche : ce qu'un geste sur des blocs a fait (supprimés, déplacés, copiés), dix
// secondes, avec « Annuler » quand il se défait, ou le geste qu'il attend d'un clic (coller ce qui a été retenu).
import { useEffect, useRef, useState } from "react"
import { undo } from "@tiptap/pm/history"
import type { Editor } from "@tiptap/core"
import { Button } from "../../ds/react/primitives"

type Annonce = { id: number; message: string; annulable: boolean; annuler?: () => void; geste?: { libelle: string; faire: () => void } }

/** Dix secondes : le temps de lire l'annonce d'un geste et de l'annuler, comme dans l'éditeur actuel. */
const DUREE_D_ANNONCE_MS = 10_000

/** L'annonce en cours, et de quoi la poser ; `annoncer` et `proposer` gardent la même référence d'un rendu à l'autre. */
export function useAnnonce() {
  const [annonce, setAnnonce] = useState<Annonce | null>(null)
  const annoncer = useRef((message: string, annulable: boolean, annuler?: () => void) =>
    setAnnonce((avant) => (message === "" ? null : { id: (avant?.id ?? 0) + 1, message, annulable: annulable || annuler !== undefined, annuler })),
  )
  const proposer = useRef((message: string, libelle: string, faire: () => void) => setAnnonce((avant) => ({ id: (avant?.id ?? 0) + 1, message, annulable: false, geste: { libelle, faire } })))
  const id = annonce?.id
  useEffect(() => {
    if (id === undefined) return
    const minuteur = setTimeout(() => setAnnonce(null), DUREE_D_ANNONCE_MS)
    return () => clearTimeout(minuteur)
  }, [id])
  return { annonce, annoncer, proposer, effacer: () => setAnnonce(null) }
}

export function LigneDAnnonce({ annonce, editor, effacer }: { annonce: Annonce | null; editor: Editor | null; effacer: () => void }) {
  const bouton = (libelle: string, faire: () => void) =>
    editor && (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          faire()
          effacer()
          editor.view.focus()
        }}
      >
        {libelle}
      </Button>
    )
  return (
    <p role="status" className="oto-caption flex min-h-5 flex-wrap items-center gap-2">
      {annonce?.message}
      {annonce?.geste && bouton(annonce.geste.libelle, annonce.geste.faire)}
      {annonce?.annulable &&
        editor &&
        bouton("Annuler", () => {
          if (annonce.annuler) annonce.annuler()
          else undo(editor.state, editor.view.dispatch)
        })}
    </p>
  )
}
