"use client"

// « Changer l'accès », dans le détail d'un connecteur : la personne reconnecte son compte à un autre niveau d'accès. Le
// niveau ne change qu'avec une nouvelle autorisation chez le tiers, jamais par un simple réglage ici.
import { useState } from "react"
import { ChoixDuNiveau, nomDuNiveau } from "./choix-du-niveau"
import { ConnexionParConsentement } from "./connexion-par-consentement"
import { Section } from "./section-du-detail"

type ChangementProps = { connecteur: string; acces?: string; outil: string; niveaux: readonly string[]; actuel: string; ici: string }

export function ChangementDeNiveau({ connecteur, acces, outil, niveaux, actuel, ici }: ChangementProps) {
  const [choisi, setChoisi] = useState(actuel)
  return (
    <Section titre="Accès donné à votre assistant">
      <ChoixDuNiveau niveaux={niveaux} choisi={choisi} choisir={setChoisi} outil={outil} avant={actuel} />
      {!niveaux.includes(choisi) ? (
        <p className="oto-caption">{`${outil} ne propose plus l'accès que vous aviez donné : choisissez-en un autre.`}</p>
      ) : choisi === actuel ? (
        <p className="oto-caption">{`Aujourd'hui : ${nomDuNiveau(actuel).toLowerCase()}. Pour en changer, choisissez l'autre accès, puis autorisez-le chez ${outil} avec le même compte.`}</p>
      ) : (
        <ConnexionParConsentement ressource="connector-consent" connecteur={connecteur} acces={acces} niveau={choisi} libelle={`Autoriser chez ${outil}`} retour={ici} />
      )}
    </Section>
  )
}
