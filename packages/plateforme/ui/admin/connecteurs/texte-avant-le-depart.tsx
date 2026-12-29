// Ce que la personne lit juste avant de partir chez le tiers pour y donner son accord : ce qui est lu, ce qui est modifié,
// pourquoi, et à qui vont les données, avec la politique de confidentialité. Un seul composant pour chaque départ (la page
// de connexion d'un connecteur, la fiche d'ajout, le détail d'un compte à reconnecter) : sans lui, un départ dirait moins
// qu'un autre. Les textes viennent du serveur (`ConsentNotice`), dans la langue de la personne ; un accès qui n'en a pas ne
// rend rien, et l'écran garde sa phrase.
import type { ConsentNotice } from "../../../schemas"
import { LIEN } from "../../components/classes"

export const AVANT_LE_DEPART = {
  lu: "Ce qui est lu",
  modifie: "Ce qui est modifié",
  rienDeModifie: "Rien.",
  pourquoi: "Pourquoi",
  aQui: "À qui vont les données",
  confidentialite: "Politique de confidentialité",
} as const

function Rubrique({ titre, texte }: { titre: string; texte: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-sm font-semibold text-ink">{titre}</dt>
      <dd className="text-sm text-ink">{texte}</dd>
    </div>
  )
}

export function TexteAvantLeDepart({ notice }: { notice: ConsentNotice | undefined }) {
  if (!notice) return null
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <dl className="flex flex-col gap-3">
        <Rubrique titre={AVANT_LE_DEPART.lu} texte={notice.reads} />
        <Rubrique titre={AVANT_LE_DEPART.modifie} texte={notice.changes ?? AVANT_LE_DEPART.rienDeModifie} />
        <Rubrique titre={AVANT_LE_DEPART.pourquoi} texte={notice.purpose} />
        <Rubrique titre={AVANT_LE_DEPART.aQui} texte={notice.recipients} />
      </dl>
      <p className="text-sm">
        <a className={LIEN} href={notice.privacyUrl} target="_blank" rel="noopener noreferrer">
          {AVANT_LE_DEPART.confidentialite}
        </a>
      </p>
    </div>
  )
}
