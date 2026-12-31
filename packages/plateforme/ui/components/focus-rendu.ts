"use client"

// Le contrôle d'un geste est inerte pendant son envoi : le navigateur lui retire alors le focus, avant même qu'une question
// ne s'ouvre et ne retienne où le rendre. Sans lui, « Annuler », Échap ou un refus laissent le focus sur `<body>`.
import { useEffect, useRef } from "react"

/** Rend l'appel à faire au départ du geste : quand `enCours` retombe, le focus revient à son contrôle, si rien d'autre ne l'a pris. */
export function useFocusRendu(enCours: boolean): () => void {
  const geste = useRef<Element | null>(null)
  useEffect(() => {
    const avant = geste.current
    if (enCours || !(avant instanceof HTMLElement)) return
    geste.current = null
    if (avant.isConnected && (document.activeElement === null || document.activeElement === document.body)) avant.focus()
  }, [enCours])
  return () => {
    geste.current = document.activeElement
  }
}
