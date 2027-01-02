"use client"

// Le niveau d'accès qu'une personne donne en connectant son compte chez le tiers (connecteurs et comptes § Consentement
// d'une personne) : lecture seule ou accès complet, choisi avant de partir, pour un outil qui en déclare. Partagé par la
// fiche d'ajout, la page de connexion et le détail d'un connecteur, pour que le choix s'y dise des mêmes mots.
import { useId } from "react"
import { RadioGroup } from "../../ds/react/radio"

/** Les mots des deux niveaux du format ; un autre niveau se dit par son nom déclaré. */
const MOTS: Record<string, { nom: string; aide: string }> = {
  read: { nom: "Lecture seule", aide: "Votre assistant IA consulte, sans rien créer ni modifier." },
  full: { nom: "Accès complet", aide: "Votre assistant IA peut aussi créer et modifier, selon ce que l'outil permet." },
}

/** Le nom lisible d'un niveau d'accès. */
export const nomDuNiveau = (niveau: string): string => MOTS[niveau]?.nom ?? niveau

type ChoixProps = { niveaux: readonly string[]; choisi: string; choisir: (niveau: string) => void }

export function ChoixDuNiveau({ niveaux, choisi, choisir }: ChoixProps) {
  const nom = useId()
  return (
    <RadioGroup
      legend="Ce que vous autorisez"
      name={nom}
      value={choisi}
      onChange={choisir}
      options={niveaux.map((niveau) => ({ value: niveau, label: nomDuNiveau(niveau), description: MOTS[niveau]?.aide }))}
    />
  )
}
