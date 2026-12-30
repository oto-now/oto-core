"use client"

// « Copier » sur un bloc de code ou la source d'un diagramme, à la lecture comme dans les deux éditeurs. Sans lui, on
// sélectionnait le bloc à la main, et dans un éditeur le clic ouvrait l'écriture. Le bouton ne paraît qu'au survol du
// bloc et au clavier, toujours au doigt (`misc.css`, `.oto-code-copy`).
import { useEffect, useState } from "react"
import { copierLeTexte } from "../components/presse-papiers"
import { Button } from "../ds/react/primitives"
import { CODE } from "./libelles"

const RETOUR_MS = 2_000

export function CopieDuCode({ texte }: { texte: string }) {
  const [etat, setEtat] = useState<"" | "copie" | "echec">("")
  useEffect(() => {
    if (etat === "") return
    const minuterie = setTimeout(() => setEtat(""), RETOUR_MS)
    return () => clearTimeout(minuterie)
  }, [etat])
  return (
    <span className="oto-code-copy" contentEditable={false}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        // L'appui ne prend ni le focus ni la sélection : dans un éditeur, il ouvrirait l'écriture du bloc.
        onMouseDown={(evenement) => evenement.preventDefault()}
        onClick={async (evenement) => {
          evenement.stopPropagation()
          setEtat((await copierLeTexte(texte)) ? "copie" : "echec")
        }}
      >
        {etat === "" ? CODE.copier : etat === "copie" ? CODE.copie : CODE.echec}
      </Button>
    </span>
  )
}
