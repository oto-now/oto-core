"use client"

// Un fichier lâché n'importe où sur la page qu'on écrit (E10-S02, AC-b4) : la marge, l'espace entre deux blocs, le titre,
// le vide sous le texte. Le bloc visé est le dernier qui commence au-dessus du pointeur. Partagé par l'éditeur actuel et
// l'éditeur riche. Sans lui, seul un fichier lâché exactement sur un bloc se joignait ; ailleurs, le navigateur l'ouvrait
// à la place de la page, ou rien ne se passait.
import { useEffect, useRef, type RefObject } from "react"

/** Le rang du bloc visé à la hauteur `y` : le dernier, parmi ceux qui se montrent, qui commence au-dessus ; sinon le premier. */
export function rangSous(boites: readonly Pick<DOMRect, "top" | "height">[], y: number): number {
  let rang = -1
  for (const [un, { top, height }] of boites.entries()) {
    if (height > 0 && (rang < 0 || top <= y)) rang = un
  }
  return Math.max(rang, 0)
}

const porteDesFichiers = (evenement: DragEvent) => Array.from(evenement.dataTransfer?.types ?? []).includes("Files")

/**
 * Écoute la fenêtre, après tout le reste : ce qu'un bloc, un tableau ou un dialogue a déjà pris ne revient pas ici. La
 * page est le `<main>` qui contient `racine` ; `data-depot` y marque l'éditeur tant qu'un fichier la survole
 * (`editeur.css`). Un fichier lâché ailleurs, sur le rail par exemple, n'est pas pris.
 */
export function useDepotSurLaPage(racine: RefObject<HTMLElement | null>, deposer: (fichiers: File[], y: number) => void) {
  const lu = useRef(deposer)
  useEffect(() => {
    lu.current = deposer
  })
  useEffect(() => {
    const marquer = (survol: boolean) => racine.current?.toggleAttribute("data-depot", survol)
    const surLaPage = (evenement: DragEvent) => {
      const page = racine.current?.closest("main") ?? racine.current
      return evenement.target instanceof Element && page?.contains(evenement.target) === true && !evenement.target.closest("dialog")
    }
    const survoler = (evenement: DragEvent) => {
      if (!porteDesFichiers(evenement)) return
      const ici = surLaPage(evenement)
      const dejaPris = evenement.defaultPrevented
      if (ici && !dejaPris) evenement.preventDefault()
      // Un bloc de l'éditeur a déjà accepté le fichier : la page le montre aussi. Un tableau a sa propre zone.
      marquer(ici && (!dejaPris || racine.current?.contains(evenement.target as Element) === true))
    }
    const quitter = (evenement: DragEvent) => {
      if (evenement.relatedTarget === null) marquer(false)
    }
    const lacher = (evenement: DragEvent) => {
      marquer(false)
      const fichiers = Array.from(evenement.dataTransfer?.files ?? [])
      if (evenement.defaultPrevented || fichiers.length === 0 || !surLaPage(evenement)) return
      evenement.preventDefault()
      lu.current(fichiers, evenement.clientY)
    }
    window.addEventListener("dragover", survoler)
    window.addEventListener("dragleave", quitter)
    window.addEventListener("drop", lacher)
    return () => {
      window.removeEventListener("dragover", survoler)
      window.removeEventListener("dragleave", quitter)
      window.removeEventListener("drop", lacher)
    }
  }, [racine])
}
