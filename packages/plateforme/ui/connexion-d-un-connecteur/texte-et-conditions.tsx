// Le texte simple de l'hôte, l'adresse des conditions du service devenue un lien (`connecteurs-et-comptes.md` § Texte à
// accepter), son domaine écrit à côté : la personne voit où elle va avant d'ouvrir. Seule cette adresse, contrôlée à la
// déclaration, devient un lien. Les mots restent ceux de l'hôte, à l'octet.
import { Fragment } from "react"
import { LIEN } from "../components/classes"

export function TexteEtConditions({ texte, conditions }: { texte: string; conditions: { url: string; domain: string } | undefined }) {
  if (!conditions) return texte
  return texte.split(conditions.url).map((morceau, rang) => (
    <Fragment key={rang}>
      {rang > 0 && (
        <>
          <a className={`break-all ${LIEN}`} href={conditions.url} target="_blank" rel="noopener noreferrer">
            {conditions.url}
          </a>
          {` [${conditions.domain}]`}
        </>
      )}
      {morceau}
    </Fragment>
  ))
}
