"use client"

// Ce qu'une version a changé, dans le volet de la version choisie : les changements de l'en-tête, puis chaque bloc
// changé (sa section, puis « Supprimé » et « Ajouté ») ; au-delà des blocs servis, leur nombre. Lu à la demande
// (`GET nodes/history/diff`) ; chargement, échec avec « Réessayer », et rien à montrer, chacun dit.
import { useCallback, useEffect, useState } from "react"
import type { HistoryBlockChange, NodeHistoryDiffView } from "../../../schemas/node-history"
import { messageDErreur } from "../../api/messages"
import { Diff, DiffLine } from "../../ds/react/history-list"
import { Alert, Button } from "../../ds/react/primitives"
import { SkeletonText } from "../../ds/react/skeleton"
import { ENCARTS } from "../libelles"
import { lireLEcart } from "./api"
import { HISTORIQUE, MOTS_DE_L_ECART } from "./libelles"

type Lecture = { etat: "chargement" } | { etat: "echec"; message: string } | { etat: "pret"; ecart: NodeHistoryDiffView }

/** L'écart d'une version, relu quand la version ou le bloc changent ; `relire` le relit après un échec. */
function useEcart(chemin: string, revision: number, bloc: string | undefined) {
  const [lecture, setLecture] = useState<Lecture>({ etat: "chargement" })
  const [tour, setTour] = useState(0)
  useEffect(() => {
    let actif = true
    setLecture({ etat: "chargement" })
    void lireLEcart(chemin, revision, bloc).then((reponse) => {
      if (!actif) return
      setLecture(reponse.erreur ? { etat: "echec", message: messageDErreur(reponse.erreur) } : { etat: "pret", ecart: reponse.data })
    })
    return () => {
      actif = false
    }
  }, [chemin, revision, bloc, tour])
  return { lecture, relire: useCallback(() => setTour((n) => n + 1), []) }
}

/** Un bloc changé : où il est, puis son texte d'avant et d'après ; un déplacement seul le dit. */
function BlocChange({ change }: { change: HistoryBlockChange }) {
  return (
    <div className="oto-history-stack" data-gap="xs">
      <p className="oto-caption">{change.section ?? HISTORIQUE.debutDeLaPage}</p>
      <Diff>
        {change.change === "moved" && <p className="oto-caption">Bloc déplacé</p>}
        {change.change !== "moved" && change.before !== null && (
          <DiffLine change="deleted" label={MOTS_DE_L_ECART.deleted}>
            {change.before}
          </DiffLine>
        )}
        {change.change !== "moved" && change.after !== null && (
          <DiffLine change="added" label={MOTS_DE_L_ECART.added}>
            {change.after}
          </DiffLine>
        )}
      </Diff>
    </div>
  )
}

const CHAMPS = { title: "Titre", summary: "Résumé", kind: "Genre" } as const

/** Les champs de l'en-tête changés : titre, résumé, genre, chacun avant et après ; les colonnes d'un tableau, nommées. */
function EnTeteChange({ ecart }: { ecart: NodeHistoryDiffView }) {
  const champs = (Object.keys(CHAMPS) as (keyof typeof CHAMPS)[]).flatMap((champ) => {
    const change = ecart.header[champ]
    return change ? [{ champ, change }] : []
  })
  if (champs.length === 0 && !ecart.schema) return null
  return (
    <>
      {champs.map(({ champ, change }) => (
        <div key={champ} className="oto-history-stack" data-gap="xs">
          <p className="oto-caption">{CHAMPS[champ]}</p>
          <Diff>
            <DiffLine change="deleted" label={MOTS_DE_L_ECART.deleted}>
              {change.before}
            </DiffLine>
            <DiffLine change="added" label={MOTS_DE_L_ECART.added}>
              {change.after}
            </DiffLine>
          </Diff>
        </div>
      ))}
      {ecart.schema && <p className="oto-caption">Colonnes modifiées</p>}
    </>
  )
}

function Blocs({ blocs }: { blocs: readonly HistoryBlockChange[] }) {
  return (
    <>
      {blocs.map((change) => (
        <BlocChange key={change.id} change={change} />
      ))}
    </>
  )
}

type ApercuDeLEcartProps = { chemin: string; revision: number; bloc?: string }

export function ApercuDeLEcart({ chemin, revision, bloc }: ApercuDeLEcartProps) {
  const { lecture, relire } = useEcart(chemin, revision, bloc)
  if (lecture.etat === "chargement") return <SkeletonText lines={4} />

  if (lecture.etat === "echec") {
    return (
      <Alert tone="fail" title={HISTORIQUE.echecDeLEcart} actions={<Button size="sm" onClick={relire}>{HISTORIQUE.reessayer}</Button>}>
        {lecture.message}
      </Alert>
    )
  }
  const { ecart } = lecture
  // Le service sert au plus `HISTORY_DIFF_BLOCKS_MAX` blocs : les autres se comptent, sans se taire.
  const nonServis = ecart.total - ecart.blocks.length
  const vide = ecart.blocks.length === 0 && Object.keys(ecart.header).length === 0 && !ecart.schema
  return (
    <>
      <EnTeteChange ecart={ecart} />
      <Blocs blocs={ecart.blocks} />
      {vide && <p className="oto-caption">{HISTORIQUE.aucunTexte}</p>}
      {nonServis > 0 && <p className="oto-caption">{ENCARTS.autres(nonServis)}</p>}
    </>
  )
}
