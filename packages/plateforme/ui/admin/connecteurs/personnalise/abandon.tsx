"use client"

// Quitter la fenêtre d'un connecteur personnalisé quand un brouillon y est : la croix, Échap, le fond et « Annuler » demandent
// d'abord. Partagé par la fenêtre d'ajout et par la fiche. Sans lui, une touche perdrait la relecture de cent fonctions.
import { useCallback, useEffect, useState, type ReactNode } from "react"
import { ConfirmDialog } from "../../../ds/react/confirm-dialog"

type Abandon = {
  /** À poser sur la fenêtre : ferme, ou demande si un brouillon est en cours. */
  quitter: () => void
  /** Le parcours dit s'il tient un brouillon. */
  garder: (brouillon: boolean) => void
  /** La question, à monter à côté de la fenêtre. */
  question: ReactNode
}

/** `fermer` : ce que fait la fenêtre une fois l'abandon décidé ; `retenu` : un envoi en cours, que rien n'interrompt. */
export function useAbandon(fermer: () => void, retenu: boolean): Abandon {
  const [brouillon, garder] = useState(false)
  const [demande, setDemande] = useState(false)
  const renoncer = useCallback(() => setDemande(false), [])

  // Échap s'arrête au document : répété, Chrome fermerait la fenêtre sans demander (`ds/react/dialog.tsx`).
  useEffect(() => {
    if (!brouillon || retenu) return
    const surEchap = (evenement: KeyboardEvent) => {
      if (evenement.key !== "Escape") return
      evenement.preventDefault()
      setDemande((demandee) => !demandee)
    }
    document.addEventListener("keydown", surEchap, true)
    return () => document.removeEventListener("keydown", surEchap, true)
  }, [brouillon, retenu])

  const abandonner = () => {
    setDemande(false)
    garder(false)
    fermer()
  }
  return {
    quitter: () => (brouillon ? setDemande(true) : fermer()),
    garder,
    question: demande && brouillon && (
      <ConfirmDialog open title="Abandonner ?" cancelLabel="Continuer" confirmLabel="Abandonner" onCancel={renoncer} onConfirm={abandonner}>
        <p className="text-sm text-ink">Rien n&apos;est enregistré : ce que vous avez relu et modifié sera perdu.</p>
      </ConfirmDialog>
    ),
  }
}
