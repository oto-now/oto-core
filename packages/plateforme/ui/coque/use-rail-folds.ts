"use client"

// Porté d'oto-frontend (src/components/coque/use-rail-folds.ts et src/hooks/use-preference-locale.ts) :
// les sections repliées du rail, une préférence de CE navigateur (ni l'adresse, ni le serveur) ; le
// stockage porte les sections REPLIÉES, jamais les dépliées, pour qu'une clé absente donne un rail
// complet ; un stockage refusé (navigation privée) garde le défaut. Changé : la préférence se lit après
// le montage, le rendu du serveur et l'hydratation s'accordent (portage-ecrans.md § 2) ; un seul hook.
import { useCallback, useEffect, useRef } from "react"
import { useEtatDuNavigateur } from "../components/etat-du-navigateur"
import { ecrireLaListe, lireLaListe } from "../components/liste-gardee"

const CLE_DE_STOCKAGE = "oto-rail-plis"
const AUCUNE: string[] = []
const lire = () => lireLaListe(CLE_DE_STOCKAGE)
const ecrire = (sections: string[]) => ecrireLaListe(CLE_DE_STOCKAGE, sections)

export type RailFolds = {
  /** Vrai quand la section est repliée ; une section inconnue du stockage est dépliée. */
  isFolded: (section: string) => boolean
  /** Replie ce qui est déplié, déplie ce qui est replié, et l'écrit. */
  toggle: (section: string) => void
  /** Déplie une section repliée, et l'écrit ; dépliée, rien. */
  unfold: (section: string) => void
}

/**
 * Les plis des sections. Celle de la page ouverte (`courante`, `null` quand l'arbre ne la montre pas) se déplie à chaque
 * navigation (`page`, l'adresse de l'hôte), d'où qu'elle vienne : repliée, la ligne courante ne se voyait pas. Repliée à
 * la main ensuite, elle le reste jusqu'à l'ouverture d'une autre page, même si la page est renommée ou l'arbre relu.
 */
export function useRailFolds(page: string, courante: string | null): RailFolds {
  const [repliees, changer] = useEtatDuNavigateur(lire, AUCUNE)
  // Les sections pliées ou dépliées à la main depuis que cette page est ouverte.
  const aLaMain = useRef({ page, sections: new Set<string>() })

  const toggle = useCallback(
    (section: string) =>
      changer((avant) => {
        const suivantes = avant.includes(section) ? avant.filter((une) => une !== section) : [...avant, section]
        aLaMain.current.sections.add(section)
        ecrire(suivantes)
        return suivantes
      }),
    [changer],
  )

  const unfold = useCallback(
    (section: string) =>
      changer((avant) => {
        if (!avant.includes(section)) return avant
        const suivantes = avant.filter((une) => une !== section)
        ecrire(suivantes)
        return suivantes
      }),
    [changer],
  )

  useEffect(() => {
    if (aLaMain.current.page !== page) aLaMain.current = { page, sections: new Set() }
    if (courante !== null && !aLaMain.current.sections.has(courante)) unfold(courante)
  }, [page, courante, unfold])

  return { isFolded: (section) => repliees.includes(section), toggle, unfold }
}
