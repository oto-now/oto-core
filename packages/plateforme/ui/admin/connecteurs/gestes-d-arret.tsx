// Les gestes de la zone « Arrêter » du détail d'un connecteur : le désactiver ou le réactiver, le déconnecter et le
// supprimer, retirer tous les accès donnés chez le tiers, pour qui le gère ; bloquer ou débloquer son outil, pour un
// administrateur. Module à part : le détail dépassait sa taille.
import type { ReactNode } from "react"
import type { AccountView, ConnectorAccountForm, DeactivationImpact, ShownProvider } from "../../../schemas"
import { ActionPlateforme } from "../../components/action-plateforme"
import { pasUneInterdiction, questionDeDesactivationDuCompte } from "../textes"
import { BlocageDeLOutil, DeblocageDeLOutil } from "./blocage-de-l-outil"
import { DeconnexionDuCompte, RetraitDeTousLesAcces } from "./deconnexion-du-compte"
import { ANCRE_DE_L_ETAT, connexionDe, estAMoi, type BloqueurDeLOutil as Blocage } from "./etat-du-compte"
import type { PartagesDuCompte } from "./lignes-des-connecteurs"
import { pageDuTexte, REFUS_DE_LA_REACTIVATION } from "./refus-des-connecteurs"

function Ligne({ titre, texte, children }: { titre: string; texte: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col">
        <span className="text-sm font-semibold text-ink">{titre}</span>
        <span className="oto-caption">{texte}</span>
      </div>
      {children}
    </div>
  )
}

/** Ce qu'un administrateur lit et fait de l'outil d'un connecteur : son blocage pour toute l'organisation. */
export type GouvernanceDeLOutil = { impact: DeactivationImpact | undefined; actif: boolean }

type GestesDArretProps = { compte: AccountView; formulaire: ConnectorAccountForm | undefined; outil: string; moi: string; partages: PartagesDuCompte | undefined; fermer: string; bloquePar: Blocage; gouvernance: GouvernanceDeLOutil | undefined; prestataire: ShownProvider | undefined }

export function GestesDArret({ compte, formulaire, outil, moi, partages, fermer, bloquePar, gouvernance, prestataire }: GestesDArretProps) {
  const gere = compte.viewerLevel === "manage"
  // Un compte connecté par consentement : une clé, elle, se retire chez le tiers qui l'a émise.
  const deconnectable = gere && compte.mode === "reel" && connexionDe(formulaire) === "consentement"
  const ressource = `admin/accounts/${encodeURIComponent(compte.id)}`
  return (
    <>
      {gere && compte.status !== "disabled" && (
        <Ligne titre="Désactiver ce connecteur" texte="Plus aucun assistant ne s'en sert. Vous pourrez le réactiver.">
          <ActionPlateforme
            libelle="Désactiver"
            nomAccessible={`Désactiver ${compte.label}`}
            requete={{ methode: "POST", ressource: `${ressource}/disable`, corps: {} }}
            confirmation={{ question: [questionDeDesactivationDuCompte(compte.label), ...(compte.owner.kind === "user" && !estAMoi(compte, moi) ? [pasUneInterdiction(outil)] : [])].join(" "), libelleConfirmer: "Désactiver" }}
            ancre={ANCRE_DE_L_ETAT}
          />
        </Ligne>
      )}
      {gere && compte.status === "disabled" && (
        <Ligne titre="Réactiver ce connecteur" texte="Les assistants s'en servent de nouveau, avec sa clé ou sa connexion.">
          <ActionPlateforme libelle="Réactiver" nomAccessible={`Réactiver ${compte.label}`} requete={{ methode: "POST", ressource: `${ressource}/enable`, corps: {} }} messages={REFUS_DE_LA_REACTIVATION} pageDuRefus={pageDuTexte} ancre={ANCRE_DE_L_ETAT} />
        </Ligne>
      )}
      {deconnectable && (
        <Ligne titre="Déconnecter et supprimer ce connecteur" texte="Sa connexion et ses partages sont effacés. C'est définitif.">
          <DeconnexionDuCompte compte={{ id: compte.id, label: compte.label }} partage={partages !== undefined && (partages.general !== null || partages.rules.length > 0)} fermer={fermer} />
        </Ligne>
      )}
      {deconnectable && formulaire?.revocable && estAMoi(compte, moi) && (
        <Ligne titre="Retirer tous les accès donnés" texte="Tous les connecteurs ouverts avec ce même compte seront à reconnecter.">
          <RetraitDeTousLesAcces compte={{ id: compte.id, label: compte.label }} />
        </Ligne>
      )}
      {gouvernance && bloquePar === null && (
        <Ligne titre={`Bloquer ${outil} pour l'organisation`} texte={`Tous les connecteurs ${outil} de l'organisation cessent de répondre.`}>
          <BlocageDeLOutil connecteur={compte.connector} outil={outil} impact={gouvernance.impact} actif={gouvernance.actif} presentation="bouton" ancre={ANCRE_DE_L_ETAT} />
        </Ligne>
      )}
      {gouvernance && bloquePar !== null && (
        <Ligne titre={`Débloquer ${outil} pour l'organisation`} texte="Ses connecteurs repartent tels quels.">
          <DeblocageDeLOutil connecteur={compte.connector} outil={outil} prestataire={prestataire} ancre={ANCRE_DE_L_ETAT} />
        </Ligne>
      )}
    </>
  )
}
