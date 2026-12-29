"use client"

// L'étoile d'un contenu, à gauche de « Partager » : dans ses favoris ou non, d'un clic. Rien sans rail qui serve les
// favoris, ni pour un contenu qui n'a pas de ligne dans le rail (la racine, un espace personnel) : il ne s'y montrerait pas.
import { Star } from "@phosphor-icons/react/dist/csr/Star"
import { useFavoris, useGesteDeFavori } from "../coque/favoris"
import { FAVORIS } from "../coque/libelles"
import { Icon, type Glyphe } from "../ds/react/icon"
import { IconButton } from "../ds/react/primitives"
import { Tooltip } from "../ds/react/tooltip"

/** Pleine quand le contenu est un favori : la forme le dit, la teinte la souligne. */
const EtoilePleine: Glyphe = (props) => <Star {...props} weight="fill" />

export function EtoileDuNoeud({ chemin, nom }: { chemin: string; nom: string }) {
  const montres = useFavoris()
  const { garder, annonce, refus } = useGesteDeFavori()
  if (!montres?.lignes.has(chemin)) return null
  const favori = montres.favoris.includes(chemin)
  return (
    <>
      <Tooltip content={favori ? FAVORIS.retirer : FAVORIS.ajouter} side="bottom">
        <IconButton label={FAVORIS.etoile} size="sm" className="oto-node-action oto-node-star" aria-pressed={favori} onClick={() => void garder({ chemin, nom }, !favori)}>
          <Icon as={favori ? EtoilePleine : Star} size="xs" />
        </IconButton>
      </Tooltip>
      <span role="status" className="oto-sr-only">
        {annonce}
      </span>
      {refus && (
        <p role="alert" className="oto-field-error order-last basis-full">
          {refus}
        </p>
      )}
    </>
  )
}
