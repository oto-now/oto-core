"use client"

// La modale « Historique des versions » d'un contenu (décision de JB du 03/12/2026, au lieu du tiroir à droite de la page) :
// un `Dialog` large et centré, le fond assombri, Échap et le focus rendu par le dialogue natif. Sa tête nomme le contenu.
// À gauche, « Page » ou « Ce bloc » (pas pour un tableau), puis les versions publiées, de la plus récente à la plus
// ancienne (qui, quand, ce qui a changé ; le nom de la personne seul, même quand son assistant a écrit) ; à droite, la
// version choisie, la plus récente à l'ouverture : son écart et « Revenir à cette version », offert à qui écrit le contenu
// (pour un bloc, ce seul bloc ; plus aucun retour sur un bloc que la modale vient de remettre dans la page).
// Chaque volet défile seul. Sous 768 px, un volet à la fois : la liste, puis la version touchée. Un tableau ne montre que
// les versions de son en-tête, ses lignes n'ayant pas d'historique. Les quatre états : chargement, échec avec
// « Réessayer », aucune version, données. Ouverte par l'en-tête (la page) ou par l'icône d'un bloc (`historique-du-noeud.tsx`).
import { useState } from "react"
import { Dialog } from "../../ds/react/dialog"
import { useBreakpoint } from "../../ds/react/hooks"
import { SegmentedControl, type Segment } from "../../ds/react/segmented-control"
import { SkeletonText } from "../../ds/react/skeleton"
import { HISTORIQUE } from "./libelles"
import { ListeDesVersions } from "./liste-des-versions"
import { useVersions } from "./use-versions"
import { VoletDeLaVersion } from "./volet-de-la-version"

/** La page entière, ou un bloc publié (son identifiant). */
export type PorteeDeLHistorique = "page" | { block: string }

export type ModaleDHistoriqueProps = {
  /** Le contenu ouvert : son chemin, que lisent les routes de l'historique, et son titre, sous celui de la modale. */
  node: { chemin: string; titre: string }
  /** Ce que montre la modale à l'ouverture ; la personne passe ensuite de l'un à l'autre. */
  scope: PorteeDeLHistorique
  open: boolean
  onClose: () => void
}

function segments(bloc: string | undefined): Segment[] {
  return [
    { value: "page", label: HISTORIQUE.page },
    { value: "bloc", label: HISTORIQUE.bloc, disabled: bloc === undefined },
  ]
}

export function ModaleDHistorique({ node, scope, open, onClose }: ModaleDHistoriqueProps) {
  const bloc = typeof scope === "object" ? scope.block : undefined
  const etroit = useBreakpoint("md")
  const [portee, setPortee] = useState<"page" | "bloc">(bloc === undefined ? "page" : "bloc")
  const [choisie, setChoisie] = useState<number | null>(null)
  // Le bloc ouvert a été remis dans la page par un retour : sous un identifiant neuf, son ancien historique n'offre plus de retour.
  const [remis, setRemis] = useState(false)
  // Rouverte sur une autre portée (l'icône d'un autre bloc), la modale repart de celle demandée.
  const [demandee, setDemandee] = useState({ bloc, open })
  if (bloc !== demandee.bloc || open !== demandee.open) {
    setDemandee({ bloc, open })
    setPortee(bloc === undefined ? "page" : "bloc")
    setChoisie(null)
    setRemis(false)
  }
  const blocLu = portee === "bloc" ? bloc : undefined
  const { lecture, relire, plus } = useVersions(node.chemin, blocLu, open)
  const tableau = lecture.etat === "pret" && lecture.vue.kind === "table"
  const versions = lecture.etat === "pret" ? lecture.versions : []
  // Au large, une version est toujours montrée : la choisie, sinon la plus récente ; sous 768 px, aucune tant qu'on n'en touche pas.
  const montree = versions.find((une) => une.revision === choisie) ?? (etroit ? undefined : versions[0])
  const seule = lecture.etat === "echec" || (lecture.etat === "pret" && versions.length === 0)
  // L'actuelle : pour la page, la version publiée ; pour un bloc, la plus récente de sa liste, son état présent (décision
  // de JB du 03/12/2026), la page ayant pu être publiée depuis sans le toucher.
  const actuelle = lecture.etat !== "pret" ? null : blocLu === undefined ? lecture.vue.revision : (versions[0]?.revision ?? null)

  return (
    <Dialog open={open} onClose={onClose} size="xl" className="oto-history-dialog" title={HISTORIQUE.titre} description={node.titre} closeLabel={HISTORIQUE.fermer}>
      <div className="oto-history-layout" data-seule={seule ? "" : undefined} data-volet={montree ? "version" : "liste"}>
        <div className="oto-history-side">
          {!tableau && (
            <div className="oto-history-side-top">
              <SegmentedControl
                block
                variant="neutral"
                label={HISTORIQUE.portee}
                options={segments(bloc)}
                value={portee}
                onChange={(valeur) => {
                  setPortee(valeur === "bloc" ? "bloc" : "page")
                  setChoisie(null)
                }}
              />
            </div>
          )}
          <div className="oto-history-side-list">
            <ListeDesVersions bloc={blocLu} lecture={lecture} choisie={montree?.revision ?? null} actuelle={actuelle} choisir={setChoisie} relire={relire} plus={plus} />
            {tableau && <p className="oto-caption">{HISTORIQUE.lignesDuTableau}</p>}
          </div>
        </div>
        {!seule && lecture.etat === "chargement" && !etroit && (
          <div className="oto-history-pane">
            <div className="oto-history-pane-body">
              <SkeletonText lines={4} />
            </div>
          </div>
        )}
        {lecture.etat === "pret" && montree && (
          <VoletDeLaVersion
            // Une autre version repart d'une tête neuve : ni confirmation ouverte ni issue d'un retour précédent.
            key={montree.revision}
            chemin={node.chemin}
            bloc={blocLu}
            vue={lecture.vue}
            version={montree}
            actuelle={montree.revision === actuelle}
            apres={relire}
            remis={remis && blocLu !== undefined}
            remettre={() => setRemis(true)}
            retour={etroit ? () => setChoisie(null) : null}
          />
        )}
      </div>
    </Dialog>
  )
}
