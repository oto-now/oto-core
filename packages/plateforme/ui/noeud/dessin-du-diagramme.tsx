"use client"

// Le dessin d'un diagramme et « Ouvrir en grand », à la lecture comme dans l'éditeur riche. Sans lui, un grand
// diagramme restait à la largeur de la colonne, ses libellés illisibles.
import { useState } from "react"
import { Dialog } from "../ds/react/dialog"
import { Button } from "../ds/react/primitives"
import { DIAGRAMME } from "./libelles"

/** `svg` : déjà assaini par mermaid (`securityLevel: "strict"`, DOMPurify, voir `diagramme-mermaid.tsx`). */
export function DessinDuDiagramme({ svg, nom }: { svg: string; nom: string }) {
  const [ouvert, setOuvert] = useState(false)
  const [zoome, setZoome] = useState(false)
  return (
    <div className="oto-diagramme-cadre">
      <div role="img" aria-label={nom} className="oto-diagramme-dessin" dangerouslySetInnerHTML={{ __html: svg }} />
      <span className="oto-diagramme-agrandir">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onMouseDown={(evenement) => evenement.preventDefault()}
          onClick={(evenement) => {
            evenement.stopPropagation()
            setZoome(false)
            setOuvert(true)
          }}
        >
          {DIAGRAMME.ouvrirEnGrand}
        </Button>
      </span>
      {ouvert && (
        <Dialog
          open
          onClose={() => setOuvert(false)}
          title={DIAGRAMME.legendeAgrandie}
          className="oto-dialog-diagramme"
          footer={
            <Button type="button" variant="secondary" size="sm" onClick={() => setZoome(!zoome)}>
              {zoome ? DIAGRAMME.ajuster : DIAGRAMME.zoomer}
            </Button>
          }
        >
          <div role="img" aria-label={nom} className="oto-diagramme-grand" data-zoome={zoome ? "" : undefined} dangerouslySetInnerHTML={{ __html: svg }} />
        </Dialog>
      )}
    </div>
  )
}
