// Un repli discret sous un texte (#270) : un `<details>` natif dont le résumé est une légende grise, pour un détail qu'on
// ne lit qu'au besoin (« Détail pour l'assistant » d'un appel, « En savoir plus » de l'écran Contexte). Le dessin de
// « Voir le code » d'un diagramme (`.oto-diagramme-code`, `misc.css`). Sans directive : l'état, le clavier et l'annonce
// viennent du navigateur. Sans lui, le même `<details>` et ses classes se recopiaient à chaque usage.
import type { ReactNode } from "react"

export function RepliDiscret({ resume, children }: { resume: string; children: ReactNode }) {
  return (
    <details className="oto-diagramme-code">
      <summary className="oto-caption rounded-sm focus-visible:ring-2 focus-visible:ring-ink">{resume}</summary>
      {children}
    </details>
  )
}
