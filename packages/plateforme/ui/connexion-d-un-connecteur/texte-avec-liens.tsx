// Le texte simple de l'hôte, chaque adresse `https://` qu'il cite devenue un lien (`connecteurs-et-comptes.md` § Texte à
// accepter) : la personne ouvre les conditions du service sans recopier. Les mots restent ceux de l'hôte, à l'octet.
import { Fragment } from "react"
import { LIEN } from "../components/classes"

/** Une adresse jusqu'à l'espace ou au guillemet, sans la ponctuation qui finit la phrase. */
const ADRESSE = /(https:\/\/[^\s<>"«»“”]*[^\s<>"«»“”.,;:!?)\]'’])/

export function TexteAvecLiens({ texte }: { texte: string }) {
  // `split` sur un groupe capturant : les rangs impairs sont les adresses.
  return texte.split(ADRESSE).map((morceau, rang) =>
    rang % 2 === 1 && URL.canParse(morceau) ? (
      <a key={rang} className={`break-all ${LIEN}`} href={morceau} target="_blank" rel="noopener noreferrer">
        {morceau}
      </a>
    ) : (
      <Fragment key={rang}>{morceau}</Fragment>
    ),
  )
}
