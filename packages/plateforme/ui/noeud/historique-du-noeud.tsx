"use client"

// L'historique d'un contenu à l'écran (refonte #217, #218 ; modale décidée par JB le 03/12/2026) : le bouton « Historique
// des versions » de l'en-tête et l'icône « Historique du bloc » au survol d'un bloc ouvrent la même modale
// (`ModaleDHistorique`, `historique/`), sur la page ou sur un bloc, à toutes les largeurs. Ce module tient la portée
// ouverte, que l'en-tête et les blocs, dans deux branches de l'écran, demandent. Sans lui, la bulle d'un bloc ne saurait
// pas ouvrir l'historique de l'en-tête.
import { createContext, useContext, useMemo, useState, type ReactNode } from "react"
import { ModaleDHistorique, type PorteeDeLHistorique } from "./historique/modale-d-historique"

type Historique = {
  ouvrir: (portee: PorteeDeLHistorique) => void
}

const ContexteDeLHistorique = createContext<Historique | null>(null)

/** L'historique, ou `null` hors de l'écran d'un contenu publié (page publique, widget) : pas d'icône. */
export function useHistorique(): Historique | null {
  return useContext(ContexteDeLHistorique)
}

type FournisseurDHistoriqueProps = {
  /** Le contenu dont l'historique lit les versions. */
  noeud: { chemin: string; titre: string }
  children: ReactNode
}

export function FournisseurDHistorique({ noeud, children }: FournisseurDHistoriqueProps) {
  const [portee, setPortee] = useState<PorteeDeLHistorique | null>(null)
  const valeur = useMemo(() => ({ ouvrir: setPortee }), [])
  return (
    <ContexteDeLHistorique.Provider value={valeur}>
      {children}
      <ModaleDHistorique node={noeud} scope={portee ?? "page"} open={portee !== null} onClose={() => setPortee(null)} />
    </ContexteDeLHistorique.Provider>
  )
}
