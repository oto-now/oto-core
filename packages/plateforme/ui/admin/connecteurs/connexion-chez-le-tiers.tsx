"use client"

// La fiche d'un outil connecté chez le tiers (consentement, compte rattaché), dans « Ajouter un connecteur » : ce que
// l'assistant pourra faire, « Qui pourra s'en servir » (le connecteur reste à vous, quel que soit le partage), puis
// le bouton qui part chez le tiers, dans le pied de la fenêtre. Un partage choisi passe par la confirmation du premier
// partage (l'autre agira par votre compte, en votre nom), puis est gardé dans l'onglet et posé au retour
// (`partage-au-retour.tsx`). Un outil dont les comptes ne se partagent jamais le dit à la place du partage. Module à part : la fenêtre d'ajout dépassait sa taille.
import { useState } from "react"
import { Button } from "../../ds/react/primitives"
import type { SujetsDeRegle } from "../../equipes/types"
import { nomDuCandidat } from "../../noeud/champ-d-ajout-d-acces"
import type { OutilAAjouter } from "./catalogue-des-connecteurs"
import { ChoixDuNiveau } from "./choix-du-niveau"
import { ConnexionParConsentement } from "./connexion-par-consentement"
import { FonctionsDuConnecteur } from "./fonctions-du-connecteur"
import { actionsParClasse, JAMAIS_PARTAGE, nomDe } from "./libelles-des-partages"
import { PartageALAjout, SANS_PARTAGE, type PartageDeLAjout } from "./partage-a-l-ajout"
import { garderLePartage, oublierLePartage, stockageDisponible } from "./partage-au-retour"
import { PiedDeLaFiche } from "./pied-de-la-fiche"
import { PremierPartage, type Accord } from "./premier-partage"


/** À qui le partage choisi s'adresse, en un nom : « Nadia Roux », « Nadia Roux et 2 autres ». */
function destinataires(partage: PartageDeLAjout): string {
  const noms = [...(partage.general ? ["toute l'organisation"] : []), ...partage.regles.map(({ sujet }) => nomDuCandidat(sujet))]
  return noms.length > 1 ? `${noms[0]} et ${noms.length - 1} ${noms.length > 2 ? "autres" : "autre"}` : (noms[0] ?? "")
}

type ConnexionChezLeTiersProps = {
  outil: OutilAAjouter
  ici: string
  sujets: SujetsDeRegle
  moi: string
  administre: boolean
  /** « Annuler » : retour au catalogue, comme la fiche d'un outil à clé. */
  annuler: () => void
  /** Le départ chez le tiers commence, ou échoue : la fiche ferme le choix de la façon pendant ce temps. */
  signalerLEnvoi?: (enCours: boolean) => void
  /** Les sièges de l'outil sont sur la fiche : la personne en a-t-elle un ? Sans, le refus « aucun siège » y renvoie. */
  monSiege?: boolean
}

export function ConnexionChezLeTiers({ outil, ici, sujets, moi, administre, annuler, signalerLEnvoi, monSiege }: ConnexionChezLeTiersProps) {
  const [partage, setPartage] = useState<PartageDeLAjout>(SANS_PARTAGE)
  const [question, setQuestion] = useState<Accord | null>(null)
  const niveaux = outil.formulaire?.levels
  // Le niveau d'un compte déjà connecté par cette façon, un restreint d'abord : le reconnecter ici ne l'élargit pas sans qu'on le choisisse.
  const gardes = outil.mesNiveaux.filter((garde) => garde.acces === outil.acces?.nom && niveaux?.includes(garde.niveau)).map((garde) => garde.niveau)
  const avant = gardes.find((garde) => garde !== "full") ?? gardes.at(0)
  const [choisi, setNiveau] = useState<string | null>(null)
  const niveau = choisi ?? avant ?? "full"
  const partageChoisi = partage.general !== null || partage.regles.length > 0

  /** Avant de partir : l'accord du premier partage, puis le partage gardé pour le retour ; sans partage, on part. */
  async function accordDuPartage(): Promise<boolean> {
    if (!partageChoisi) return true
    // Un seul niveau se nomme ; des niveaux différents se disent « aux niveaux choisis ».
    const niveaux = new Set([...partage.regles.map(({ niveau }) => niveau), ...(partage.general ? [partage.general] : [])])
    const niveau = niveaux.size === 1 ? [...niveaux][0] : null
    const oui = await new Promise<boolean>((resoudre) =>
      setQuestion({
        nom: destinataires(partage),
        niveau,
        repondre: (reponse) => {
          setQuestion(null)
          resoudre(reponse)
        },
      }),
    )
    // Un onglet qui ne garde rien laisse partir quand même : le retour dira de le partager.
    if (oui) garderLePartage({ connecteur: outil.connecteur, outil: outil.libelle, partage, avant: outil.mesComptes })
    return oui
  }

  /** On part : l'envoi commence ; il finit au départ du navigateur, ou à l'échec (`apresUnEchec`). */
  async function avantDePartir(): Promise<boolean> {
    const oui = await accordDuPartage()
    if (oui) signalerLEnvoi?.(true)
    return oui
  }

  return (
    <>
      {outil.jamaisPartage ? (
        <p className="oto-caption">{JAMAIS_PARTAGE}</p>
      ) : (
        <PartageALAjout
          partage={partage}
          changer={setPartage}
          proprietaire={{ owner_kind: "user" }}
          nomDeMoi={nomDe(sujets, moi)}
          sujets={sujets}
          actions={outil.fonctions.length > 0 ? actionsParClasse(outil.fonctions) : null}
          administre={administre}
          moi={moi}
          parAutorisation
        />
      )}
      {partageChoisi && !stockageDisponible() && <p className="oto-caption">Ce navigateur ne gardera pas ce partage pendant la connexion : vous le poserez au retour, dans le détail.</p>}
      {niveaux && <ChoixDuNiveau niveaux={niveaux} choisi={niveau} choisir={setNiveau} outil={outil.libelle} avant={avant} />}
      <FonctionsDuConnecteur titre="Ce que votre assistant IA pourra faire" fonctions={outil.fonctions} />
      <p className="oto-caption min-w-0">{`Vous autorisez chez ${outil.libelle}, puis vous revenez ici. Le connecteur reste à vous, à votre nom.`}</p>
      <PiedDeLaFiche>
        <Button type="button" variant="ghost" onClick={annuler}>
          Annuler
        </Button>
        <ConnexionParConsentement
          ressource={outil.facon === "branchement" ? "hosted-link" : "connector-consent"}
          connecteur={outil.connecteur}
          acces={outil.acces?.nom}
          niveau={niveaux ? niveau : undefined}
          libelle={outil.facon === "branchement" ? `Relier mon compte ${outil.libelle}` : `Connecter mon compte ${outil.libelle}`}
          retour={ici}
          avantDePartir={avantDePartir}
          apresUnEchec={() => {
            oublierLePartage()
            signalerLEnvoi?.(false)
          }}
          variante="primary"
          // Une instance par état du siège : le refus « aucun siège » ne reste pas après l'attribution.
          key={String(monSiege)}
          siegesIci={monSiege === false ? outil.libelle : undefined}
          dansLePied
        />
      </PiedDeLaFiche>
      {question && <PremierPartage libelle={outil.libelle} accord={question} />}
    </>
  )
}
