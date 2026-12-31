"use client"

// Porté d'oto-frontend (src/components/coque/use-rail-folds.ts et src/hooks/use-preference-locale.ts) :
// les sections repliées du rail, une préférence de CE navigateur (ni l'adresse, ni le serveur) ; le
// stockage porte les sections REPLIÉES, jamais les dépliées, pour qu'une clé absente donne un rail
// complet ; un stockage refusé (navigation privée) garde le défaut. Changé : la préférence se lit après
// le montage, le rendu du serveur et l'hydratation s'accordent (portage-ecrans.md § 2) ; un seul hook.
import { useCallback } from "react"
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
  /** Déplie une section repliée, et l'écrit ; dépliée, rien : la section de la page ouverte, à chaque navigation. */
  unfold: (section: string) => void
}

export function useRailFolds(): RailFolds {
  const [repliees, changer] = useEtatDuNavigateur(lire, AUCUNE)

  const toggle = useCallback(
    (section: string) =>
      changer((avant) => {
        const suivantes = avant.includes(section) ? avant.filter((une) => une !== section) : [...avant, section]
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

  return { isFolded: (section) => repliees.includes(section), toggle, unfold }
}
