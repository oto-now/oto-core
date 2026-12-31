"use client"

// Les favoris en tête du rail (décidé par JB le 28/12/2026) : chaque ligne ouvre son contenu, son emplacement en
// infobulle ; sans titre, un filet les sépare de l'arbre, et rien sans favori. Jamais la ligne courante : l'arbre la
// porte seul. Sans eux, un contenu ouvert tous les jours se cherche dans l'arbre à chaque fois.
import { useEffect, useRef, useState } from "react"
import { CrosshairSimple } from "@phosphor-icons/react/dist/csr/CrosshairSimple"
import { DotsThree } from "@phosphor-icons/react/dist/csr/DotsThree"
import { Star } from "@phosphor-icons/react/dist/csr/Star"
import { AnimatedIcon } from "../ds/react/icon"
import { RailItem } from "../ds/react/layout"
import { DropdownMenu, type MenuItem } from "../ds/react/overlays"
import { GLYPHES, LigneDuRail } from "./arbre-du-rail"
import { ligneDuRail } from "./gestes-du-rail"
import { FAVORIS } from "./libelles"
import { enUneLigne, type LigneDeLArbre } from "./lignes"

/** Les favoris montrés avant « Voir les N autres » : au-delà, ils repousseraient l'arbre hors de l'écran. */
const MONTRES = 5

/** « Ajouter aux favoris » ou « Retirer des favoris », et « N'afficher que ce dossier » pour qui a des sous-contenus. */
export function itemsDuFavori({ favori, garder, isoler }: { favori: boolean; garder?: (favori: boolean) => void; isoler?: () => void }): MenuItem[] {
  return [
    ...(garder ? [{ label: favori ? FAVORIS.retirer : FAVORIS.ajouter, icon: <AnimatedIcon as={Star} size="xs" />, onSelect: () => garder(!favori) }] : []),
    ...(isoler ? [{ label: FAVORIS.isoler, icon: <AnimatedIcon as={CrosshairSimple} size="xs" />, onSelect: isoler }] : []),
  ]
}

/** Le « ⋯ » d'un favori. */
function MenuDuFavori({ titre, retirer, isoler }: { titre: string; retirer: () => void; isoler?: () => void }) {
  return (
    <DropdownMenu
      align="start"
      items={itemsDuFavori({ favori: true, garder: retirer, isoler })}
      trigger={
        <button type="button" className="oto-rail-more" aria-label={FAVORIS.actions(titre)}>
          <AnimatedIcon as={DotsThree} anim="pulse" size="xs" />
        </button>
      }
    />
  )
}

type FavorisDuRailProps = {
  lignes: readonly LigneDeLArbre[]
  prefixe: string
  retirer: (ligne: LigneDeLArbre) => void
  /** N'afficher que ce contenu et ce qu'il contient. */
  isoler: (chemin: string) => void
}

export function FavorisDuRail({ lignes, prefixe, retirer, isoler }: FavorisDuRailProps) {
  const [tous, setTous] = useState(false)
  // Un favori retiré emporte son « ⋯ », qui tenait le focus : la ligne qui prend sa place le reçoit ; après le dernier, la section
  // part, et c'est la ligne du même contenu dans l'arbre.
  const liste = useRef<HTMLUListElement>(null)
  const retire = useRef<{ rang: number; chemin: string } | null>(null)
  useEffect(() => {
    if (retire.current === null) return
    const { rang, chemin } = retire.current
    const liens = [...(liste.current?.querySelectorAll<HTMLElement>("a[href]") ?? [])]
    const suivante = liens[Math.min(rang, liens.length - 1)] ?? ligneDuRail(prefixe, chemin)
    suivante?.focus()
    retire.current = null
  }, [lignes.length, prefixe])
  if (lignes.length === 0) return null
  const reste = lignes.length - MONTRES
  return (
    <div role="group" aria-label={FAVORIS.titre} className="oto-rail-favorites">
      <ul ref={liste}>
        {(tous ? lignes : lignes.slice(0, MONTRES)).map((ligne, rang) => {
          const dossier = (ligne.noeud.enfants?.length ?? 0) > 0
          const surIsoler = () => isoler(ligne.chemin)
          const surRetirer = () => {
            retire.current = { rang, chemin: ligne.chemin }
            retirer(ligne)
          }
          return (
            <li key={ligne.chemin} className="oto-rail-row">
              <RailItem
                as={LigneDuRail}
                href={`${prefixe}${ligne.chemin}`}
                label={ligne.titre}
                title={enUneLigne([...ligne.lieu, ligne.titre])}
                icon={<AnimatedIcon as={GLYPHES[ligne.nature]} size="xs" />}
              />
              <span className="oto-rail-actions">
                {dossier && (
                  <button type="button" className="oto-rail-more" title={FAVORIS.isoler} aria-label={FAVORIS.isolerLe(ligne.titre)} onClick={surIsoler}>
                    <AnimatedIcon as={CrosshairSimple} size="xs" />
                  </button>
                )}
                <MenuDuFavori titre={ligne.titre} retirer={surRetirer} isoler={dossier ? surIsoler : undefined} />
              </span>
            </li>
          )
        })}
      </ul>
      {reste > 0 && (
        <button type="button" className="oto-rail-reste" aria-expanded={tous} onClick={() => setTous(!tous)}>
          {tous ? FAVORIS.moins : FAVORIS.autres(reste)}
        </button>
      )}
    </div>
  )
}
