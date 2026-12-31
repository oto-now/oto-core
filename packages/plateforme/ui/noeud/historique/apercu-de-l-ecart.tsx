"use client"

// Ce qu'une version a changé, dans le volet de la version choisie : les changements de l'en-tête, puis chaque bloc
// changé (sa section, puis « Supprimé » et « Ajouté ») ; au-delà des blocs servis, leur nombre. Lu à la demande
// (`GET nodes/history/diff`) ; chargement, échec avec « Réessayer », et rien à montrer, chacun dit. Le texte d'un bloc se
// lit comme dans la page pour ses liens internes (le libellé, souligné) et ses titres (sans `#`) ; le reste tel quel.
import { useCallback, useEffect, useState, type ReactNode } from "react"
import type { HistoryBlockChange, NodeHistoryDiffView } from "../../../schemas/node-history"
import { messageDErreur } from "../../api/messages"
import { LIEN } from "../../components/classes"
import { Diff, DiffLine } from "../../ds/react/history-list"
import { Alert, Button } from "../../ds/react/primitives"
import { SkeletonText } from "../../ds/react/skeleton"
import { liensDuTexte } from "../en-ligne"
import { lireLEcart } from "./api"
import { HISTORIQUE, MOTS_DE_L_ECART } from "./libelles"

type Lecture = { etat: "chargement" } | { etat: "echec"; message: string } | { etat: "pret"; ecart: NodeHistoryDiffView }

/** L'écart d'une version, relu quand la version ou le bloc changent ; `relire` le relit après un échec. */
function useEcart(chemin: string, revision: number, bloc: string | undefined) {
  const [tour, setTour] = useState(0)
  // Une lecture vaut pour sa demande : celle d'avant ne se montre pas sous une autre version, le chargement prend sa place.
  const demande = JSON.stringify([chemin, revision, bloc, tour])
  const [lue, setLue] = useState<{ demande: string; lecture: Lecture } | null>(null)
  useEffect(() => {
    let actif = true
    void lireLEcart(chemin, revision, bloc).then((reponse) => {
      if (!actif) return
      setLue({ demande, lecture: reponse.erreur ? { etat: "echec", message: messageDErreur(reponse.erreur) } : { etat: "pret", ecart: reponse.data } })
    })
    return () => {
      actif = false
    }
  }, [chemin, revision, bloc, demande])
  const lecture: Lecture = lue?.demande === demande ? lue.lecture : { etat: "chargement" }
  return { lecture, relire: useCallback(() => setTour((n) => n + 1), []) }
}

/** Les marqueurs d'un titre en tête du markdown d'un bloc (`## Possible`) : le seul bloc dont le texte commence ainsi. */
const MARQUEURS_DU_TITRE = /^#{1,6}[ \t]+/u

/**
 * Le texte d'un bloc lu : un titre sans ses `#`, un lien interne `[[chemin|libellé]]` par son libellé souligné, lu par
 * `liensDuTexte` comme la page le lit ; le reste du texte tel quel, balisage compris. Un lien sans libellé (`[[chemin]]`)
 * reste écrit, sans soulignement : la page le lit par le titre de sa cible, que la modale ne connaît pas, et son chemin ne
 * se fait pas passer pour un titre. Le libellé n'est pas un lien : l'aperçu ne quitte pas la modale.
 */
function TexteDuBloc({ texte }: { texte: string }): ReactNode {
  const lu = texte.replace(MARQUEURS_DU_TITRE, "")
  const parts: ReactNode[] = []
  let depuis = 0
  for (const { debut, fin, forme, lien } of liensDuTexte(lu)) {
    if (forme !== "page" || lien.genre !== "lien" || lien.libelle === "") continue
    parts.push(lu.slice(depuis, debut))
    parts.push(
      <span key={debut} className={LIEN}>
        {lien.libelle}
      </span>,
    )
    depuis = fin
  }
  parts.push(lu.slice(depuis))
  return parts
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
            <TexteDuBloc texte={change.before} />
          </DiffLine>
        )}
        {change.change !== "moved" && change.after !== null && (
          <DiffLine change="added" label={MOTS_DE_L_ECART.added}>
            <TexteDuBloc texte={change.after} />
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
      {nonServis > 0 && <p className="oto-caption">{HISTORIQUE.autresBlocs(nonServis)}</p>}
    </>
  )
}
