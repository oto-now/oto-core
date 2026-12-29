"use client"

// « Transformer en équipe… » (#445, décidé par JB les 23 et 26/12/2026) : depuis le « ⋯ » d'une page de Tout le monde, qui
// administre l'organisation en fait une équipe sur place. Le dialogue lit l'aperçu du service (`GET nodes/team`,
// `folderTeamImpact`) à l'ouverture, puis quand le nom ou la case change ; il dit ce qui suit, qui gagne, perd ou change
// d'accès, ou le refus ; le geste l'envoie (`POST nodes/team`, `teamFromFolder`), puis la page et le rail se relisent.
// Aucune règle ici : le service refuse, `libelles-de-l-equipe-sur-place.ts` le dit en français. Sans lui, le geste
// n'existait que derrière `call`, pour un assistant.
import { useEffect, useRef, useState } from "react"
import { teamFromFolderSchema, type TeamFromFolderImpact } from "../../schemas"
import { appelerPlateforme, type ErreurPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { phrasesDesAcces } from "../coque/impact-du-deplacement"
import { Checkbox } from "../ds/react/checkbox"
import { Dialog } from "../ds/react/dialog"
import { Field, Input } from "../ds/react/forms"
import { Button } from "../ds/react/primitives"
import { useGeste } from "../equipes/gestes"
import { NOM_D_EQUIPE_INVALIDE, refusDuNom, surLeNom } from "../equipes/libelles"
import { EQUIPE_SUR_PLACE, REFUS_DE_L_EQUIPE_SUR_PLACE } from "./libelles-de-l-equipe-sur-place"

/** Le temps d'arrêt de la frappe avant de relire l'aperçu : un nom ne change que son refus. */
const PAUSE_DE_FRAPPE_MS = 400

const REFUS = { ...refusDuNom(), ...REFUS_DE_L_EQUIPE_SUR_PLACE }

type Lu = { demande: string; impact?: TeamFromFolderImpact; erreur?: ErreurPlateforme }

/** Le dernier aperçu lu pour `parametres` (`null` : un nom refusé avant l'envoi) ; une réponse à une demande remplacée est ignorée. */
function useApercu(parametres: string | null, pause: number) {
  const [lu, setLu] = useState<Lu | null>(null)
  const [tour, setTour] = useState(0)
  const demande = `${tour} ${parametres}`
  useEffect(() => {
    if (parametres === null) return
    let remplacee = false
    const minuterie = setTimeout(async () => {
      const reponse = await appelerPlateforme<TeamFromFolderImpact>({ methode: "GET", ressource: `nodes/team?${parametres}` })
      if (!remplacee) setLu(reponse.erreur ? { demande, erreur: reponse.erreur } : { demande, impact: reponse.data })
    }, pause)
    return () => {
      remplacee = true
      clearTimeout(minuterie)
    }
  }, [demande, parametres, pause])
  return { lu, aJour: lu?.demande === demande, relire: () => setTour((avant) => avant + 1) }
}

/** Ce qui passe à l'équipe, puis qui y a accès : les phrases de la confirmation d'un déplacement (`phrasesDesAcces`). */
function Recapitulatif({ impact }: { impact: TeamFromFolderImpact }) {
  const faits = [
    EQUIPE_SUR_PLACE.adresse,
    EQUIPE_SUR_PLACE.contenus(impact.contents),
    ...(impact.kept > 0 ? [EQUIPE_SUR_PLACE.gardes(impact.kept)] : []),
    impact.lead ? EQUIPE_SUR_PLACE.responsable(impact.lead) : EQUIPE_SUR_PLACE.sansMembre,
    EQUIPE_SUR_PLACE.droitsAuDessus,
  ]
  const acces = [...(impact.totals.lost === 0 ? [EQUIPE_SUR_PLACE.personneNePerd] : []), ...phrasesDesAcces(impact), ...(impact.stillOpen > 0 ? [EQUIPE_SUR_PLACE.encoreOuverts(impact.stillOpen)] : [])]
  return (
    <>
      <Liste titre={EQUIPE_SUR_PLACE.ceQuiChange} lignes={faits} />
      <Liste titre={EQUIPE_SUR_PLACE.acces} lignes={acces} />
    </>
  )
}

function Liste({ titre, lignes }: { titre: string; lignes: readonly string[] }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="oto-section-title">{titre}</h3>
      <ul className="list-disc ps-5 text-sm text-ink">
        {lignes.map((ligne) => (
          <li key={ligne}>{ligne}</li>
        ))}
      </ul>
    </section>
  )
}

export type EquipeSurPlaceProps = { chemin: string; titre: string; fermer: () => void }

export function EquipeSurPlace({ chemin, titre, fermer }: EquipeSurPlaceProps) {
  const [nom, setNom] = useState(titre)
  const [lecture, setLecture] = useState(true)
  const [pause, setPause] = useState(0)
  const [refus, setRefus] = useState("")
  const champ = useRef<HTMLInputElement>(null)
  const geste = useGeste()
  const corps = teamFromFolderSchema.safeParse({ folder: chemin, name: nom, organisation_reads: lecture })
  const parametres = corps.success ? new URLSearchParams({ folder: chemin, name: corps.data.name ?? "", organisation_reads: String(lecture) }).toString() : null
  const { lu, aJour, relire } = useApercu(parametres, pause)

  // Le `<dialog>` natif focalise son premier élément à l'ouverture ; cet effet passe après lui (comme « Créer une équipe »).
  useEffect(() => champ.current?.focus(), [])

  const erreur = aJour ? lu?.erreur : undefined
  const message = erreur && messageDErreur(erreur, REFUS)
  const erreurDuNom = corps.success ? (erreur && surLeNom(erreur) ? message : undefined) : NOM_D_EQUIPE_INVALIDE
  // Le nom ne change rien à qui a accès : le récapitulatif reste pendant sa relecture, pas quand la case change.
  const impact = lu?.impact?.organisationReads === lecture ? lu.impact : undefined
  const pret = corps.success && aJour && impact !== undefined

  const transformer = () => {
    if (!pret || geste.enCours) return
    setRefus("")
    geste.envoyer({ methode: "POST", ressource: "nodes/team", corps: corps.data }, REFUS, {
      succes: fermer,
      // Un refus au moment du geste : l'état a changé depuis l'aperçu, qui se relit.
      refus: (dit) => {
        setRefus(dit)
        relire()
      },
    })
  }
  const changer = (attente: number) => {
    setPause(attente)
    setRefus("")
  }
  const pied = (
    <>
      <Button variant="secondary" onClick={fermer}>
        {EQUIPE_SUR_PLACE.annuler}
      </Button>
      <Button variant="primary" onClick={transformer} disabled={!pret || geste.enCours} aria-busy={geste.enCours}>
        {geste.enCours ? EQUIPE_SUR_PLACE.enCours : EQUIPE_SUR_PLACE.geste}
      </Button>
    </>
  )
  return (
    <Dialog open onClose={fermer} title={EQUIPE_SUR_PLACE.titre(titre)} footer={pied}>
      <div className="flex flex-col gap-4">
        <Field label={EQUIPE_SUR_PLACE.nom} error={erreurDuNom}>
          <Input
            ref={champ}
            type="text"
            autoComplete="off"
            value={nom}
            disabled={geste.enCours}
            onChange={(evenement) => {
              changer(PAUSE_DE_FRAPPE_MS)
              setNom(evenement.target.value)
            }}
          />
        </Field>
        <Checkbox
          label={EQUIPE_SUR_PLACE.lecture}
          description={EQUIPE_SUR_PLACE.lectureDetail}
          checked={lecture}
          disabled={geste.enCours}
          onChange={(evenement) => {
            changer(0)
            setLecture(evenement.target.checked)
          }}
        />
        <div role="status" aria-busy={corps.success && !aJour} className="flex flex-col gap-4">
          {impact && <Recapitulatif impact={impact} />}
          {!impact && corps.success && !aJour && <p className="text-sm text-mute">{EQUIPE_SUR_PLACE.enLecture}</p>}
        </div>
        {message && !erreurDuNom && (
          <div role="alert" className="flex flex-col items-start gap-2 text-sm text-ink">
            {message}
            <Button variant="secondary" size="sm" onClick={relire}>
              {EQUIPE_SUR_PLACE.reessayer}
            </Button>
          </div>
        )}
        {refus && refus !== message && (
          <p role="alert" className="text-sm text-ink">
            {refus}
          </p>
        )}
      </div>
    </Dialog>
  )
}
