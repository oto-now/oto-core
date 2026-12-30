"use client"

// Le titre d'une étape du parcours « Connecteur personnalisé » : où l'on en est, puis ce qu'on y fait. Il prend le focus à
// l'arrivée, l'étape d'avant ayant emporté le contrôle qui l'avait. Sans lui, le focus tomberait sur la page à chaque étape.
import { useEffect, useRef } from "react"

const ETAPES = ["Décrire l'outil", "Choisir les fonctions", "Vérifier", "Se connecter"]

export function TitreDeLEtape({ etape, titre }: { etape: 1 | 2 | 3 | 4; titre: string }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <div className="flex flex-col gap-2">
      <p className="oto-caption sm:hidden">{`Étape ${etape} sur ${ETAPES.length}`}</p>
      {/* Le fil disparaît au téléphone par son enveloppe : `.oto-stepper` pose son propre `display`. */}
      <div className="hidden sm:block">
        <ol aria-label="Étapes" className="oto-stepper m-0 list-none p-0">
          {ETAPES.map((nom, rang) => (
            <li key={nom} className="oto-step" data-state={rang + 1 < etape ? "done" : rang + 1 === etape ? "current" : "upcoming"} aria-current={rang + 1 === etape ? "step" : undefined}>
              <span aria-hidden="true" className="oto-step-marker">
                {rang + 1}
              </span>
              <span className="oto-step-body">
                <span className="oto-step-title">{nom}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
      <h3 ref={ref} tabIndex={-1} className="oto-card-title text-ink">
        {titre}
      </h3>
    </div>
  )
}
