"use client"

// Le rythme de ce qui se tient à jour sur une page ouverte : sa révision (`veille-de-la-page.tsx`) et ses commentaires
// (`commentaires/fournisseur-de-commentaires.tsx`) se relisent toutes les 30 secondes, onglet visible, et au retour sur
// l'onglet ou dans la fenêtre. Un onglet caché ne lit rien. Sans ce module, les deux veilles auraient chacune leur horloge.
import { useEffect } from "react"

/** L'intervalle entre deux lectures, onglet visible (décision de JB : 30 secondes). */
export const VEILLE_MS = 30_000

/** Appelle `verifier` à chaque tour de veille ; `verifier` est stable d'un rendu à l'autre (`useCallback`). */
export function useTourDeVeille(verifier: () => void) {
  useEffect(() => {
    const siVisible = () => {
      if (document.visibilityState === "visible") verifier()
    }
    const tour = window.setInterval(siVisible, VEILLE_MS)
    document.addEventListener("visibilitychange", siVisible)
    window.addEventListener("focus", siVisible)
    return () => {
      window.clearInterval(tour)
      document.removeEventListener("visibilitychange", siVisible)
      window.removeEventListener("focus", siVisible)
    }
  }, [verifier])
}
