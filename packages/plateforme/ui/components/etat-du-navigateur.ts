"use client"

// Un état dont la première valeur n'est connue que du navigateur, une fois l'écran monté : ce qu'il garde (plis, largeur du
// rail, dossier affiché seul, partage au retour d'un consentement), sa fenêtre, sa page. Le rendu du serveur, l'hydratation
// et le premier rendu montrent la valeur `servi` ; `lire` est appelée une seule fois, au montage, et l'écran se rend sur ce
// qu'elle a lu, puis sur ce que la personne change. Sans lui, chaque écran posait cet état depuis un effet, ce que React
// déconseille (`react-hooks/set-state-in-effect`).
import { useState, useSyncExternalStore } from "react"

/** Le petit magasin d'un état du navigateur, lu par `useSyncExternalStore` : un par montage. */
export function etatDuNavigateur<T>(lire: () => T, servi: T) {
  let valeur = servi
  let lu = false
  const abonnes = new Set<() => void>()
  const lireUneFois = () => {
    if (lu) return
    lu = true
    valeur = lire()
  }
  return {
    abonner: (prevenir: () => void) => {
      // React relit la valeur juste après l'abonnement : ce que `lire` vient de rendre s'affiche.
      lireUneFois()
      abonnes.add(prevenir)
      return () => void abonnes.delete(prevenir)
    },
    valeur: () => valeur,
    servi: () => servi,
    /** La valeur suivante, calculée depuis la valeur lue, même avant que l'écran ne la montre. */
    changer: (calculer: (avant: T) => T) => {
      lireUneFois()
      valeur = calculer(valeur)
      for (const prevenir of abonnes) prevenir()
    },
  }
}

/** L'état, et de quoi le changer (stable d'un rendu à l'autre). */
export function useEtatDuNavigateur<T>(lire: () => T, servi: T): [T, (calculer: (avant: T) => T) => void] {
  const [etat] = useState(() => etatDuNavigateur(lire, servi))
  return [useSyncExternalStore(etat.abonner, etat.valeur, etat.servi), etat.changer]
}
