"use client"

// « Changer d'espace… » (décidé par JB le 17/12/2026) : depuis le « ⋯ » d'un contenu qu'elle gère, la personne le met dans
// Tout le monde, une de ses équipes ou son espace privé, avec ses sous-pages du même espace. Le choix lit l'aperçu du
// service (`GET nodes/space`, qui le verra une fois passé), le geste l'envoie (`POST nodes/space`) puis la page se relit ;
// les droits (gérer le contenu et ses sous-pages du même espace, écrire dans l'espace choisi) sont décidés par le service,
// son refus dit dans le dialogue. Sans lui, une page Privée rangée dans le dossier de son équipe y restait invisible de
// l'équipe, aucun geste de membre ne l'y faisant passer.
import { useId, useRef, useState } from "react"
import { nodeSpaceSchema, type SpaceChangeImpact } from "../../schemas"
import { appelerPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { Dialog } from "../ds/react/dialog"
import { Button } from "../ds/react/primitives"
import { Select } from "../ds/react/select"
import { useRafraichir } from "../hote/rafraichir"
import { CHANGEMENT_D_ESPACE } from "./libelles"

/** Un espace proposé : sa valeur pour le service (`everyone`, `private`, `team:<slug>`) et son nom à l'écran. */
export type EspacePropose = { valeur: string; nom: string }

export type ChangementDEspaceProps = { chemin: string; titre: string; espaces: readonly EspacePropose[]; fermer: () => void }

type Apercu = { etat: "vide" } | { etat: "lecture" } | { etat: "lu"; impact: SpaceChangeImpact } | { etat: "refus"; message: string }

/** Le corps d'un aperçu ou d'un envoi, validé par le schéma du service ; `null` s'il ne l'est pas. */
function corpsDe(chemin: string, espace: string) {
  const corps = nodeSpaceSchema.safeParse({ path: chemin, space: espace })
  return corps.success ? corps.data : null
}

const INVALIDE = { code: "invalid_arguments", statut: 400 } as const

/** L'aperçu du choix, ou son refus dit ; une réponse d'un choix déjà remplacé est ignorée. */
function useChangementDEspace(chemin: string, fermer: () => void) {
  const rafraichir = useRafraichir()
  const [choix, setChoix] = useState("")
  const [apercu, setApercu] = useState<Apercu>({ etat: "vide" })
  const [envoi, setEnvoi] = useState<{ enCours: boolean; refus: string | null }>({ enCours: false, refus: null })
  const dernier = useRef(0)

  async function choisir(valeur: string) {
    const numero = ++dernier.current
    setChoix(valeur)
    setEnvoi({ enCours: false, refus: null })
    const corps = corpsDe(chemin, valeur)
    if (!corps) return setApercu(valeur ? { etat: "refus", message: messageDErreur(INVALIDE) } : { etat: "vide" })
    setApercu({ etat: "lecture" })
    const reponse = await appelerPlateforme<SpaceChangeImpact>({ methode: "GET", ressource: `nodes/space?${new URLSearchParams(corps)}` })
    if (numero !== dernier.current) return
    setApercu(reponse.erreur ? { etat: "refus", message: messageDErreur(reponse.erreur, CHANGEMENT_D_ESPACE.refus) } : { etat: "lu", impact: reponse.data })
  }

  async function passer() {
    const corps = corpsDe(chemin, choix)
    if (!corps) return
    setEnvoi({ enCours: true, refus: null })
    const reponse = await appelerPlateforme<{ path: string; changed: number }>({ methode: "POST", ressource: "nodes/space", corps })
    if (reponse.erreur) return setEnvoi({ enCours: false, refus: messageDErreur(reponse.erreur, CHANGEMENT_D_ESPACE.refus) })
    fermer()
    rafraichir()
  }

  return { choix, apercu, envoi, choisir, passer }
}

function TexteDeLApercu({ apercu }: { apercu: Apercu }) {
  if (apercu.etat === "lecture") return <p>{CHANGEMENT_D_ESPACE.lecture}</p>
  if (apercu.etat === "refus") return <p>{apercu.message}</p>
  if (apercu.etat !== "lu") return null
  return <p>{apercu.impact.unchanged ? CHANGEMENT_D_ESPACE.deja : CHANGEMENT_D_ESPACE.apercu(apercu.impact.viewers, apercu.impact.heirs)}</p>
}

/** Le dialogue, à la largeur par défaut (520 px) : l'espace choisi, ce que l'aperçu en dit, puis « Passer dans … », qui nomme l'espace, ou « Annuler ». */
export function ChangementDEspace({ chemin, titre, espaces, fermer }: ChangementDEspaceProps) {
  const id = useId()
  const { choix, apercu, envoi, choisir, passer } = useChangementDEspace(chemin, fermer)
  const nom = espaces.find((espace) => espace.valeur === choix)?.nom ?? ""
  const possible = apercu.etat === "lu" && !apercu.impact.unchanged
  const pied = (
    <>
      <Button variant="secondary" onClick={fermer}>
        {CHANGEMENT_D_ESPACE.annuler}
      </Button>
      <Button variant="primary" onClick={() => void passer()} disabled={!possible || envoi.enCours} aria-busy={envoi.enCours}>
        {nom ? CHANGEMENT_D_ESPACE.passer(nom) : CHANGEMENT_D_ESPACE.geste}
      </Button>
    </>
  )
  return (
    <Dialog open onClose={fermer} title={CHANGEMENT_D_ESPACE.titre(titre)} footer={pied}>
      <div className="oto-field">
        <label htmlFor={id} className="oto-field-label">
          {CHANGEMENT_D_ESPACE.espace}
        </label>
        <Select
          id={id}
          value={choix}
          placeholder={CHANGEMENT_D_ESPACE.choisir}
          options={espaces.map((espace) => ({ value: espace.valeur, label: espace.nom }))}
          onChange={(evenement) => void choisir(evenement.target.value)}
        />
      </div>
      <div role="status" className="text-sm text-ink">
        <TexteDeLApercu apercu={apercu} />
      </div>
      {envoi.refus && (
        <p role="alert" className="text-sm text-ink">
          {envoi.refus}
        </p>
      )}
    </Dialog>
  )
}
