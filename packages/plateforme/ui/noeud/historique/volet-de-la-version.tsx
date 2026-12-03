"use client"

// Le volet de la version choisie, à droite de la liste dans la modale « Historique des versions » (décision de JB du
// 03/12/2026) : une tête fixe, « Version du 12 nov., 10:05 » (« · Actuelle » pour la version actuelle), l'auteur et ce
// qui a changé, et « Revenir à cette version », bouton secondaire confirmé en ligne (`useConfirmationEnLigne`) ;
// désactivé, avec sa raison, pour qui ne fait que lire ; absent sur la version actuelle, sur un tableau et dans
// l'historique d'un bloc (décision de JB du 03/12/2026 : le retour republie toute la page et effacerait ce qui a changé
// ailleurs ; l'actuelle d'un bloc est la plus récente de sa liste, que la modale désigne). Le retour
// publie la version comme une révision de plus ; la page et la liste sont relues, le succès s'annonce, un refus se dit en
// `role="alert"`. Sous la tête, l'écart, qui défile seul. Sous 768 px, « ‹ Versions » ramène à la liste. Interne à la modale.
import { useId, useState, type ReactNode } from "react"
import { ArrowCounterClockwise } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise"
import { CaretLeft } from "@phosphor-icons/react/dist/csr/CaretLeft"
import type { HistoryEntry, NodeHistoryView } from "../../../schemas/node-history"
import { messageDErreur, type MessagesDuGeste } from "../../api/messages"
import { useConfirmationEnLigne } from "../../components/confirmation-en-ligne"
import { Icon } from "../../ds/react/icon"
import { Button } from "../../ds/react/primitives"
import { useRafraichir } from "../../hote/rafraichir"
import { ApercuDeLEcart } from "./apercu-de-l-ecart"
import { revenirALaVersion } from "./api"
import { auteurDeLaVersion, HISTORIQUE, quandLaVersion, resumeDeLaVersion } from "./libelles"

/** Les refus propres au retour à une version ; les autres suivent la table commune. */
const REFUS: MessagesDuGeste = {
  forbidden: HISTORIQUE.lectureSeule,
  stale_revision: "Le contenu a été publié depuis : l'historique est relu, choisissez de nouveau la version.",
  conflict: "Ce contenu a des modifications non publiées : publiez-les ou abandonnez-les, puis revenez à la version.",
}

type VoletDeLaVersionProps = {
  chemin: string
  /** Le bloc dont l'historique est lu, absent pour la page. */
  bloc: string | undefined
  vue: NodeHistoryView
  version: HistoryEntry
  /** La version montrée est l'actuelle : celle publiée pour la page, la plus récente de la liste pour un bloc. */
  actuelle: boolean
  /** La liste relue après un retour, ou après un refus de révision périmée. */
  apres: () => void
  /** Sous 768 px seulement : le retour à la liste. */
  retour: (() => void) | null
}

/** « Revenir à cette version », confirmé en ligne, et l'issue du geste ; rien pour la version actuelle ni pour un tableau. */
function useRetour({ chemin, vue, version, apres }: Pick<VoletDeLaVersionProps, "chemin" | "vue" | "version" | "apres">) {
  const rafraichir = useRafraichir()
  const raisonId = useId()
  const [envoi, setEnvoi] = useState(false)
  const [statut, setStatut] = useState<{ ok: boolean; texte: string } | null>(null)
  const quand = quandLaVersion(version.at)
  const raison = vue.writable ? null : HISTORIQUE.lectureSeule

  async function confirmer() {
    setEnvoi(true)
    try {
      const reponse = await revenirALaVersion(chemin, version.revision, vue.revision)
      if (reponse.erreur) {
        setStatut({ ok: false, texte: messageDErreur(reponse.erreur, REFUS) })
        confirmation.revenir()
        if (reponse.erreur.code === "stale_revision") apres()
        return
      }
      confirmation.refermer()
      setStatut({ ok: true, texte: HISTORIQUE.revenu(quand) })
      rafraichir()
      apres()
    } finally {
      setEnvoi(false)
    }
  }

  const confirmation = useConfirmationEnLigne({ question: HISTORIQUE.question, libelleConfirmer: HISTORIQUE.confirmer, confirmer: () => void confirmer(), envoi })

  return {
    bouton: !confirmation.ouverte && (
      <Button
        ref={confirmation.depart}
        variant="secondary"
        iconStart={<Icon as={ArrowCounterClockwise} size="sm" />}
        disabled={raison !== null}
        aria-describedby={raison === null ? undefined : raisonId}
        onClick={confirmation.demander}
      >
        {HISTORIQUE.revenir}
      </Button>
    ),
    suite: (
      <>
        {confirmation.rendu}
        {raison !== null && (
          <p id={raisonId} className="oto-caption">
            {raison}
          </p>
        )}
        <p role="status" className="oto-caption">
          {statut?.ok ? statut.texte : null}
        </p>
        {statut?.ok === false && (
          <p role="alert" className="oto-caption">
            {statut.texte}
          </p>
        )}
      </>
    ),
  }
}

function Tete({ titre, sousTitre, titreId, retour, bouton, suite }: { titre: string; sousTitre: string; titreId: string; retour: (() => void) | null; bouton?: ReactNode; suite?: ReactNode }) {
  return (
    <header className="oto-history-pane-head">
      {retour && (
        <Button variant="ghost" iconStart={<Icon as={CaretLeft} size="sm" />} onClick={retour}>
          {HISTORIQUE.versions}
        </Button>
      )}
      <div className="oto-history-pane-row">
        <div className="oto-history-text">
          <h3 id={titreId} className="oto-section-title">
            {titre}
          </h3>
          <p className="oto-caption">{sousTitre}</p>
        </div>
        {bouton}
      </div>
      {suite}
    </header>
  )
}

function TeteAvecRetour(props: Pick<VoletDeLaVersionProps, "chemin" | "vue" | "version" | "apres"> & { titre: string; sousTitre: string; titreId: string; retour: (() => void) | null }) {
  const { bouton, suite } = useRetour(props)
  return <Tete titre={props.titre} sousTitre={props.sousTitre} titreId={props.titreId} retour={props.retour} bouton={bouton} suite={suite} />
}

export function VoletDeLaVersion({ chemin, bloc, vue, version, actuelle, apres, retour }: VoletDeLaVersionProps) {
  const titreId = useId()
  const titre = actuelle ? `${HISTORIQUE.version(quandLaVersion(version.at))} · ${HISTORIQUE.actuelle}` : HISTORIQUE.version(quandLaVersion(version.at))
  const sousTitre = `${auteurDeLaVersion(version)} · ${resumeDeLaVersion(version.summary, vue.kind)}`
  // Un tableau n'a pas de retour (ses lignes n'ont pas d'historique), la version actuelle non plus, ni un bloc : le retour
  // republierait toute la page.
  const offreLeRetour = !actuelle && vue.kind !== "table" && bloc === undefined
  return (
    <section className="oto-history-pane" aria-labelledby={titreId}>
      {offreLeRetour ? (
        <TeteAvecRetour chemin={chemin} vue={vue} version={version} apres={apres} titre={titre} sousTitre={sousTitre} titreId={titreId} retour={retour} />
      ) : (
        <Tete titre={titre} sousTitre={sousTitre} titreId={titreId} retour={retour} />
      )}
      <div className="oto-history-pane-body">
        <ApercuDeLEcart chemin={chemin} revision={version.revision} bloc={bloc} />
      </div>
    </section>
  )
}
