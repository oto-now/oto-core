"use client"

// L'application OAuth qui manque à un outil, saisie par un administrateur dans sa fiche d'« Ajouter un connecteur » : celle
// d'un connecteur privé, ou celle de l'organisation chez le tiers. Les mêmes présentation, adresses, champs et route que
// sur son îlot (`ilot-d-application.tsx`), qui reste pour la remplacer ou la retirer ; une fois la page relue, la fiche
// enchaîne sur la connexion. La saisie part avec la fiche : fermer la fenêtre ou changer d'outil l'efface. Sans ce module,
// l'administrateur fermerait la fenêtre, chercherait l'îlot, puis rechoisirait l'outil.
import { useState } from "react"
import type { OrgConnectorApplication, OrgOauthApplication } from "../../../schemas"
import { Alert, Button } from "../../ds/react/primitives"
import { useRafraichir } from "../../hote/rafraichir"
import { contenuDeLApplicationDOrganisation } from "./application-de-l-organisation"
import { contenuDeLApplicationDuConnecteur } from "./application-du-connecteur"
import type { OutilAAjouter } from "./catalogue-des-connecteurs"
import { AdresseDeRetour, FormulaireDApplication, type ContenuDApplication } from "./ilot-d-application"
import { PiedDeLaFiche } from "./pied-de-la-fiche"

/** Les applications OAuth que qui administre peut saisir : des connecteurs privés, et de l'organisation chez chaque tiers. */
export type ApplicationsASaisir = {
  privees: OrgConnectorApplication[]
  organisation: { application: OrgOauthApplication; outils: string[] }[]
}

const aSaisir = (etat: string) => etat === "missing" || etat === "stale"

/** L'application à saisir avant que quelqu'un se connecte à cet outil, par la façon choisie ; `null` : aucune, ou pas ici. */
export function applicationASaisir(outil: OutilAAjouter, applications: ApplicationsASaisir | undefined): ContenuDApplication | null {
  if (!applications) return null
  const attendue = outil.formulaire?.application
  if (attendue !== undefined) {
    const privee = applications.privees.find(({ connector, state }) => connector === outil.connecteur && aSaisir(state))
    return attendue !== "ready" && privee ? contenuDeLApplicationDuConnecteur(privee, "fiche") : null
  }
  // Seul un consentement passe par l'application de l'organisation : une autre façon du même outil n'en a pas besoin.
  if (outil.facon !== "consentement") return null
  const tiers = applications.organisation.find(({ application }) => application.connectors.includes(outil.connecteur) && aSaisir(application.state))
  return tiers ? contenuDeLApplicationDOrganisation(tiers.application, tiers.outils, "fiche") : null
}

type ApplicationDansLaFicheProps = {
  contenu: ContenuDApplication
  annuler: () => void
  /** L'application est enregistrée : la page se relit. */
  enregistree: () => void
  /** Une adresse a changé : rien n'est enregistré, la page se relit. */
  relire: () => void
}

export function ApplicationDansLaFiche({ contenu, annuler, enregistree, relire }: ApplicationDansLaFicheProps) {
  const rafraichir = useRafraichir()
  const [changees, setChangees] = useState(false)
  const [faite, setFaite] = useState(false)
  const { outil, etat, presentation, adresseDeRetour, saisie } = contenu
  const { cle, ...formulaire } = saisie

  // Enregistrée, la page pas encore relue : plus rien à saisir, seule la sortie reste.
  if (faite) {
    return (
      <PiedDeLaFiche>
        <Button type="button" variant="ghost" onClick={annuler}>
          Annuler
        </Button>
      </PiedDeLaFiche>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {changees ? (
        <Alert tone="fail" title={`Les adresses de ${outil} ont changé entre-temps : rien n'a été enregistré.`}>
          Vérifiez où part le secret, puis saisissez-le de nouveau.
        </Alert>
      ) : (
        presentation
      )}
      {/* L'application manquante la dit dans sa première étape. */}
      {(etat !== "missing" || changees) && <AdresseDeRetour outil={outil} adresse={adresseDeRetour} />}
      <FormulaireDApplication
        key={cle}
        {...formulaire}
        dansLaFiche
        annuler={annuler}
        enregistree={() => {
          setFaite(true)
          enregistree()
          rafraichir()
        }}
        adressesChangees={() => {
          setChangees(true)
          relire()
          rafraichir()
        }}
      />
    </div>
  )
}
