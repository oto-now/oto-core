"use client"

// Les branches ouvertes de l'arbre du rail (E05-S10, partie b, AC-b2) : un clic sur un nœud qui a des
// sous-nœuds l'ouvre (sa page) ET le déplie ; les ancêtres de la page ouverte se déplient à chaque
// navigation, d'où qu'elle vienne (fil, palette, lien dans un bloc) ; la bascule garde son geste. Sans lui,
// une branche ne se dépliait qu'au montage du rail (`defaultExpanded`), jamais au clic sur son nom. Une branche
// repliée à la main le reste jusqu'à l'ouverture d'une autre page : ni un renommage ni l'arbre relu ne la rouvrent.
// Tenues par l'identifiant du contenu, que son chemin suive son titre ou un déplacement.
import { createContext, useCallback, useContext, useMemo, useState } from "react"
import type { TreeNode } from "../../schemas"
import { aplatir } from "./freres"

/** Le chemin d'un nœud dans une adresse de l'hôte, sous le préfixe de ses pages ; `null` hors de l'arbre. */
function cheminDans(adresse: string, prefixe: string): string | null {
  if (!adresse.startsWith(prefixe)) return null
  const chemin = adresse.slice(prefixe.length).split(/[?#]/)[0]
  return chemin === "" ? null : chemin
}

export type DepliageDuRail = {
  /** Les chemins des branches ouvertes, dans l'arbre montré. */
  ouverts: ReadonlySet<string>
  /** La bascule d'une branche (son chevron). */
  basculer: (chemin: string, ouvert: boolean) => void
  /** Le clic sur le nom d'une ligne, par son adresse : sa branche s'ouvre. */
  deplier: (adresse: string) => void
}

type Lecture = {
  /** L'adresse de l'hôte, qui ne change qu'à une navigation. */
  page: string
  /** Les chemins des lignes au-dessus de celle de la page ouverte, dans l'arbre montré ; aucune quand il ne la montre pas. */
  ancetres: readonly string[]
  arbre: readonly TreeNode[]
  prefixe: string
}

export function useDepliageDuRail({ page, ancetres, arbre, prefixe }: Lecture): DepliageDuRail {
  const noeuds = useMemo(() => aplatir(arbre), [arbre])
  const idParChemin = useMemo(() => new Map(noeuds.map((noeud) => [noeud.path, noeud.id])), [noeuds])
  const idsDesAncetres = ancetres.flatMap((chemin) => idParChemin.get(chemin) ?? [])
  // Par identifiant : vrai, la branche est ouverte ; faux, repliée à la main depuis que cette page est ouverte.
  const [plis, setPlis] = useState<ReadonlyMap<string, boolean>>(() => new Map(idsDesAncetres.map((id) => [id, true])))
  const cle = idsDesAncetres.join(" ")
  const [vu, setVu] = useState({ page, cle })
  // Une navigation, ou un arbre qui place autrement la page : ses ancêtres se déplient, ce qui était ouvert le reste.
  if (vu.page !== page || vu.cle !== cle) {
    const gardes = [...plis].filter(([, ouvert]) => ouvert || vu.page === page)
    setVu({ page, cle })
    setPlis(new Map([...idsDesAncetres.map((id) => [id, true] as const), ...gardes]))
  }
  const ouverts = useMemo(() => new Set(noeuds.filter((noeud) => plis.get(noeud.id)).map((noeud) => noeud.path)), [noeuds, plis])
  const basculer = useCallback(
    (chemin: string, ouvert: boolean) => {
      const id = idParChemin.get(chemin)
      if (id !== undefined) setPlis((avant) => (avant.get(id) === ouvert ? avant : new Map(avant).set(id, ouvert)))
    },
    [idParChemin],
  )
  const deplier = useCallback(
    (adresse: string) => {
      const chemin = cheminDans(adresse, prefixe)
      if (chemin) basculer(chemin, true)
    },
    [prefixe, basculer],
  )
  return { ouverts, basculer, deplier }
}

/** Le dépliage au clic, que lit la ligne du rail (`LigneDuRail`) ; hors de l'arbre (Accueil), rien. */
export const DeplierAuClic = createContext<((adresse: string) => void) | null>(null)

export const useDeplierAuClic = () => useContext(DeplierAuClic)
