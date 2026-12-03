"use client"

// La liste de la modale « Historique des versions », dans ses quatre états : chargement (squelettes), échec (« Réessayer »),
// aucune version, et les versions (avatar, auteur, date, ce qui a changé ; la version actuelle étiquetée « Actuelle », la
// choisie marquée, son écart lu dans le volet d'à côté), puis « Voir les versions plus anciennes » quand une page suit.
// Interne à la modale.
import type { HistoryEntry, NodeHistoryView } from "../../../schemas/node-history"
import { HistoryItem, HistoryList } from "../../ds/react/history-list"
import { Alert, Avatar, Button } from "../../ds/react/primitives"
import { Skeleton } from "../../ds/react/skeleton"
import { Tag } from "../../ds/react/tag"
import { auteurDeLaVersion, HISTORIQUE, quandLaVersion, resumeDeLaVersion } from "./libelles"
import type { LectureDesVersions } from "./use-versions"

type ListeDesVersionsProps = {
  bloc: string | undefined
  lecture: LectureDesVersions
  /** La version marquée choisie : celle du volet, `null` quand aucun volet n'est montré (sous 768 px). */
  choisie: number | null
  /** La version étiquetée « Actuelle » : celle publiée pour la page, la plus récente de la liste pour un bloc. */
  actuelle: number | null
  choisir: (revision: number) => void
  relire: () => void
  plus: () => void
}

function Chargement() {
  return (
    <div role="status" aria-busy="true" aria-label={HISTORIQUE.chargement} className="oto-history-stack">
      {[0, 1, 2].map((rang) => (
        <div key={rang} className="oto-history-skeleton">
          <Skeleton shape="circle" width={24} height={24} />
          <div className="oto-history-text">
            <Skeleton width="60%" />
            <Skeleton width="40%" />
          </div>
        </div>
      ))}
    </div>
  )
}

function Version({ version, vue, choisie, actuelle, choisir }: { version: HistoryEntry; vue: NodeHistoryView; choisie: boolean; actuelle: boolean; choisir: (revision: number) => void }) {
  const auteur = auteurDeLaVersion(version)
  const quand = quandLaVersion(version.at)
  return (
    <HistoryItem
      // Le nom se lit déjà dans la ligne : l'avatar est muet, sinon le bouton dirait le nom deux fois.
      lead={<Avatar size="sm" aria-hidden="true" name={version.author?.name ?? HISTORIQUE.ancienMembre} />}
      title={auteur}
      meta={
        actuelle ? (
          <>
            {quand}
            <Tag>{HISTORIQUE.actuelle}</Tag>
          </>
        ) : (
          quand
        )
      }
      description={resumeDeLaVersion(version.summary, vue.kind)}
      selected={choisie}
      onSelect={() => choisir(version.revision)}
    />
  )
}

export function ListeDesVersions({ bloc, lecture, choisie, actuelle, choisir, relire, plus }: ListeDesVersionsProps) {
  if (lecture.etat === "chargement") return <Chargement />
  if (lecture.etat === "echec") {
    return (
      <Alert tone="fail" title={HISTORIQUE.echec} actions={<Button size="sm" onClick={relire}>{HISTORIQUE.reessayer}</Button>}>
        {HISTORIQUE.echecDeLaListe}
      </Alert>
    )
  }
  const { vue, versions, suite } = lecture
  if (versions.length === 0) return <p className="oto-caption">{bloc === undefined ? HISTORIQUE.vide : HISTORIQUE.videDuBloc}</p>
  return (
    <>
      <HistoryList aria-label={HISTORIQUE.liste}>
        <Versions versions={versions} vue={vue} choisie={choisie} actuelle={actuelle} choisir={choisir} />
      </HistoryList>
      {suite !== "aucune" && (
        <Button variant="secondary" size="sm" loading={suite === "en-cours"} onClick={plus}>
          {HISTORIQUE.plus}
        </Button>
      )}
      {suite === "echec" && <p role="alert" className="oto-caption">{HISTORIQUE.echecDeLaListe}</p>}
    </>
  )
}

function Versions({ versions, vue, choisie, actuelle, choisir }: { versions: readonly HistoryEntry[]; vue: NodeHistoryView; choisie: number | null; actuelle: number | null; choisir: (revision: number) => void }) {
  return (
    <>
      {versions.map((version) => (
        <Version key={version.revision} version={version} vue={vue} choisie={choisie === version.revision} actuelle={actuelle === version.revision} choisir={choisir} />
      ))}
    </>
  )
}
