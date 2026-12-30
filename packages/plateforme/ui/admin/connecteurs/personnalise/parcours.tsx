"use client"

// Le parcours « Connecteur personnalisé », de la description d'un outil à son enregistrement, monté dans la fenêtre
// « Ajouter un connecteur » et dans la fiche d'un connecteur existant (une nouvelle version) : décrire, choisir, contrôler
// à blanc, enregistrer, puis se connecter. Il garde le brouillon d'une étape à l'autre ; le service juge à chaque envoi et
// refuse une version de départ dépassée. Réservé à l'équipe plateforme, ce que décide le service, jamais cet écran.
import { useLayoutEffect, useReducer, useState } from "react"
import type { ConnectorProblem, PrivateConnectorChanges, PrivateConnectorProposal, PrivateConnectorVerdict, PrivateConnectorWrite, PrivateConnectorWritten } from "../../../../schemas"
import { appelerPlateforme } from "../../../api/client"
import { messageDErreur } from "../../../api/messages"
import { Alert } from "../../../ds/react/primitives"
import { useRafraichir } from "../../../hote/rafraichir"
import { brouillonSuivant, envoiDuBrouillon } from "./brouillon"
import { EtapeBranchement, type Branchement, type Ecrit } from "./etape-branchement"
import { EtapeControle } from "./etape-controle"
import { EtapeFonctions } from "./etape-fonctions"
import { EtapeSource, SOURCE_VIDE } from "./etape-source"
import { refusDeLEcriture } from "./phrases"

type Etape = { nom: "source" } | { nom: "fonctions" } | { nom: "controle"; changes: PrivateConnectorChanges } | { nom: "enregistre"; ecrit: Ecrit; application: PrivateConnectorChanges["application"] }

/** Envoie le brouillon au contrôle ou à l'enregistrement, qui reçoivent la même chose. */
const envoyer = <T,>(geste: "check" | "save", envoi: PrivateConnectorWrite) => appelerPlateforme<T>({ methode: "POST", ressource: `admin/private-connectors/${geste}`, corps: envoi })

type ParcoursPersonnaliseProps = {
  /** Le connecteur dont c'est une nouvelle version ; absent : un connecteur neuf. */
  existant?: { namespace: string; label: string }
  fermer: () => void
  /** L'envoi en cours, pendant lequel la fenêtre ne se ferme pas. */
  occuper: (occupe: boolean) => void
  /** Un brouillon est en cours : la fenêtre demande avant de se fermer (`useAbandon`). */
  garder: (brouillon: boolean) => void
  /** Où mener la personne une fois le connecteur enregistré, par sa clé. */
  branchementDe?: (cle: string) => Branchement
}

export function ParcoursPersonnalise({ existant, fermer, occuper, garder, branchementDe }: ParcoursPersonnaliseProps) {
  const rafraichir = useRafraichir()
  const [brouillon, agir] = useReducer(brouillonSuivant, null)
  const [etape, setEtape] = useState<Etape>({ nom: "source" })
  const [saisie, setSaisie] = useState(SOURCE_VIDE)
  const [controles, setControles] = useState(0)
  const [enCours, setEnCours] = useState(false)
  const [refus, setRefus] = useState<string | null>(null)
  const erreur = <div role="alert">{refus && <Alert role="presentation" tone="fail" title={refus} />}</div>

  const aPerdre = brouillon !== null && etape.nom !== "enregistre"
  // Avant l'affichage : une croix pressée aussitôt demande déjà.
  useLayoutEffect(() => {
    garder(aPerdre)
    return () => garder(false)
  }, [aPerdre, garder])

  function aller(suivante: Etape) {
    setRefus(null)
    setEtape(suivante)
  }

  function proposer(proposition: PrivateConnectorProposal) {
    agir({ geste: "proposer", proposition })
    setControles(0)
    aller({ nom: "fonctions" })
  }

  /** Des problèmes : retour au choix des fonctions, chacun à sa place. */
  function corriger(problemes: readonly ConnectorProblem[]) {
    agir({ geste: "problemes", problemes })
    setControles((nombre) => nombre + 1)
    aller({ nom: "fonctions" })
  }

  /** Un envoi à la fois ; son refus se dit dans l'étape, et rien n'est perdu. */
  async function envoyerLeBrouillon<T>(geste: "check" | "save"): Promise<T | null> {
    if (!brouillon || enCours) return null
    const pret = envoiDuBrouillon(brouillon)
    if ("problemes" in pret) {
      corriger(pret.problemes)
      return null
    }
    setEnCours(true)
    occuper(true)
    setRefus(null)
    const reponse = await envoyer<T>(geste, pret.envoi)
    setEnCours(false)
    occuper(false)
    if (!reponse.erreur) return reponse.data
    setRefus(messageDErreur(reponse.erreur, refusDeLEcriture(!existant)))
    return null
  }

  async function controler() {
    const reponse = await envoyerLeBrouillon<{ verdict: PrivateConnectorVerdict }>("check")
    if (!reponse) return
    const { problems, changes } = reponse.verdict
    if (!changes) return corriger(problems)
    agir({ geste: "problemes", problemes: [] })
    aller({ nom: "controle", changes })
  }

  async function enregistrer({ application }: PrivateConnectorChanges) {
    const reponse = await envoyerLeBrouillon<{ written: PrivateConnectorWritten }>("save")
    if (!reponse) return
    const { written } = reponse
    if (written.kind === "refused") return corriger(written.problems)
    aller({ nom: "enregistre", ecrit: written, application })
    rafraichir()
  }

  if (etape.nom === "enregistre") return <EtapeBranchement ecrit={etape.ecrit} application={etape.application} branchement={branchementDe?.(etape.ecrit.connector.key) ?? null} fermer={fermer} />
  if (etape.nom === "source" || !brouillon) {
    return (
      <EtapeSource
        espace={existant?.namespace}
        titre={existant ? `Nouvelle version de ${existant.label}` : "Décrire l'outil"}
        saisie={saisie}
        saisir={setSaisie}
        brouillon={brouillon && { retouche: brouillon.retouche, reprendre: () => aller({ nom: "fonctions" }) }}
        annuler={fermer}
        proposer={proposer}
      />
    )
  }
  if (etape.nom === "controle") {
    return <EtapeControle libelle={brouillon.libelle} changes={etape.changes} retour={() => aller({ nom: "fonctions" })} enregistrer={() => void enregistrer(etape.changes)} enCours={enCours} erreur={erreur} />
  }
  return <EtapeFonctions brouillon={brouillon} agir={agir} retour={() => aller({ nom: "source" })} controler={() => void controler()} enCours={enCours} controles={controles} erreur={erreur} />
}
