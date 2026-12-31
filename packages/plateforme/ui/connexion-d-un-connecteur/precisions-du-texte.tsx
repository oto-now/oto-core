// Ce que l'hôte ajoute au texte à accepter pour un connecteur (`agreementDetails`) : pour un consentement, ce qui est lu, ce
// qui est modifié, pourquoi, et à qui vont les données, avec la politique de confidentialité ; pour un compte rattaché, sa note. La personne l'accepte avec le texte :
// l'empreinte de sa version le couvre. Un connecteur qui n'en a pas ne rend rien.
import type { AgreementDetails } from "../../schemas"
import { LIEN } from "../components/classes"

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

export function PrecisionsDuTexte({ precisions }: { precisions: AgreementDetails | undefined }) {
  if (!precisions) return null
  if ("note" in precisions) return <p className="whitespace-pre-line text-sm text-ink">{precisions.note}</p>
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <dl className="flex flex-col gap-3">
        <Rubrique titre={AVANT_LE_DEPART.lu} texte={precisions.reads} />
        <Rubrique titre={AVANT_LE_DEPART.modifie} texte={precisions.changes ?? AVANT_LE_DEPART.rienDeModifie} />
        <Rubrique titre={AVANT_LE_DEPART.pourquoi} texte={precisions.purpose} />
        <Rubrique titre={AVANT_LE_DEPART.aQui} texte={precisions.recipients} />
      </dl>
      <p className="text-sm">
        <a className={LIEN} href={precisions.privacyUrl} target="_blank" rel="noopener noreferrer">
          {AVANT_LE_DEPART.confidentialite}
        </a>
      </p>
    </div>
  )
}
