"use client"

// « N'afficher que ce dossier » (décidé par JB le 28/12/2026) : le rail ne montre qu'un contenu et ce qu'il contient, sous
// une ligne qui dit lequel et rend tout. Un réglage de CE navigateur, gardé par l'identifiant du contenu : renommé ou
// déplacé, il reste ; devenu illisible ou supprimé, le rail montre tout. Sans lui, qui travaille dans un seul dossier
// traverse chaque jour tout l'arbre de l'organisation.
import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowLeft } from "@phosphor-icons/react/dist/csr/ArrowLeft"
import { Plus } from "@phosphor-icons/react/dist/csr/Plus"
import type { TreeNode } from "../../schemas"
import { useEtatDuNavigateur } from "../components/etat-du-navigateur"
import { ecrireLaListe, lireLaListe } from "../components/liste-gardee"
import { AnimatedIcon } from "../ds/react/icon"
import { DropdownMenu, type MenuItem } from "../ds/react/overlays"
import { IconButton } from "../ds/react/primitives"
import { menuDeCreation } from "../ds/react/rail"
import { useHote } from "../hote/navigation"
import { aplatir } from "./freres"
import { ligneDuRail } from "./gestes-du-rail"
import { DOSSIER_SEUL } from "./libelles"
import { enUneLigne, type LigneDeLArbre } from "./lignes"

const CLE_DE_STOCKAGE = "oto-rail-dossier"

export type DossierSeul = {
  /** Le chemin du contenu affiché seul ; `null`, tout le rail. */
  chemin: string | null
  isoler: (chemin: string) => void
  toutAfficher: () => void
  /** Vrai après un geste : la barre du dossier prend le focus, sa ligne étant partie. */
  parGeste: boolean
}

export function useDossierSeul(arbre: readonly TreeNode[], prefixe: string): DossierSeul {
  // Lu après le montage : le rendu du serveur et l'hydratation s'accordent, comme les plis.
  const [id, changerLId] = useEtatDuNavigateur<string | null>(() => lireLaListe(CLE_DE_STOCKAGE)[0] ?? null, null)
  const [parGeste, setParGeste] = useState(false)
  const focusVers = useRef<string | null>(null)
  // Après chaque rendu : la ligne n'existe qu'une fois tout le rail rendu ; la demande ne sert qu'une fois.
  useEffect(() => {
    if (focusVers.current === null) return
    ligneDuRail(prefixe, focusVers.current)?.focus()
    focusVers.current = null
  })

  const noeuds = id === null ? [] : aplatir(arbre)
  const chemin = noeuds.find((noeud) => noeud.id === id)?.path ?? null
  const poser = useCallback(
    (suivant: string | null) => {
      changerLId(() => suivant)
      setParGeste(true)
      ecrireLaListe(CLE_DE_STOCKAGE, suivant === null ? [] : [suivant])
    },
    [changerLId],
  )
  return {
    chemin,
    parGeste,
    isoler: (vers) => poser(aplatir(arbre).find((noeud) => noeud.path === vers)?.id ?? null),
    toutAfficher: () => {
      poser(null)
      focusVers.current = chemin
    },
  }
}

type BarreDuDossierProps = { ligne: LigneDeLArbre; prefixe: string; addItems: MenuItem[] | undefined; toutAfficher: () => void; prendreLeFocus: boolean }

/** « ← Alpha + » : la flèche rend tout le rail, le nom ouvre la page du dossier, le « + » crée dedans. */
export function BarreDuDossier({ ligne, prefixe, addItems, toutAfficher, prendreLeFocus }: BarreDuDossierProps) {
  const { Lien, chemin } = useHote()
  const retour = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (prendreLeFocus) retour.current?.focus()
  }, [prendreLeFocus])
  const adresse = `${prefixe}${ligne.chemin}`
  return (
    <div className="oto-rail-only">
      {/* `title` et non `Tooltip` : le bouton prend le focus en arrivant, et l'infobulle du design system couvrirait la première page. */}
      <IconButton ref={retour} label={DOSSIER_SEUL.toutAfficher} title={DOSSIER_SEUL.toutAfficher} size="sm" onClick={toutAfficher}>
        <AnimatedIcon as={ArrowLeft} size="xs" />
      </IconButton>
      <Lien href={adresse} className="oto-rail-only-name" title={enUneLigne([...ligne.lieu, ligne.titre])} aria-current={chemin === adresse ? "page" : undefined}>
        {ligne.titre}
      </Lien>
      {addItems?.length ? (
        <DropdownMenu
          items={menuDeCreation(addItems, ligne.titre)}
          trigger={
            <IconButton label={`Créer dans ${ligne.titre}`} size="sm">
              <AnimatedIcon as={Plus} anim="pop" size="xs" />
            </IconButton>
          }
        />
      ) : null}
    </div>
  )
}
