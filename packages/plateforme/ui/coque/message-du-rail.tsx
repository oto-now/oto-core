"use client"

// Un message du rail dit après une navigation (la copie d'un contenu, l'import d'un fichier) : au bas de ce qui défile dans le
// rail, ou en bas de l'écran quand le rail est un tiroir, que cette navigation ferme, avec de quoi le retirer. Sans lui, un
// tiroir refermé emporterait le message sans que personne l'ait lu.
import type { ReactNode } from "react"
import { Portail } from "../ds/react/overlays"
import { Button } from "../ds/react/primitives"
import { GESTES_DU_RAIL } from "./libelles"

/** La place d'un message qui se voit : dans le rail, ou dans la pile des messages quand il est un tiroir. */
export const placeDuMessage = (tiroir: boolean): string => (tiroir ? "oto-toast-stack" : "sticky bottom-0 z-10")

/** Hors du rail quand il est un tiroir : fermé, rien de ce qu'il contient ne se voit ni ne s'annonce. */
export function HorsDuTiroir({ tiroir, children }: { tiroir: boolean; children: ReactNode }) {
  return tiroir ? <Portail conteneur={document.querySelector(".oto")}>{children}</Portail> : children
}

/** « Fermer » un message : le focus va ensuite au bouton « Menu », le seul contrôle du rail resté à l'écran. */
export function FermerLeMessage({ fermer }: { fermer: () => void }) {
  const retirer = () => {
    fermer()
    document.querySelector<HTMLElement>(".oto-rail-toggle")?.focus()
  }
  return (
    <Button variant="secondary" size="sm" onClick={retirer}>
      {GESTES_DU_RAIL.fermerLeMessage}
    </Button>
  )
}
