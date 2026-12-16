// Le compteur du grand livre de la clé de l'hôte (`connecteurs-et-comptes.md` § Grand livre de la clé de l'hôte) : ce
// que le moteur (`engine.ts`) dit au grand livre (`ledger.ts`) de chaque page d'un appel, sur son transport. Sans lui, le
// grand livre ne saurait pas si le tiers a servi un appel qui échoue, ni quelles pages.
import { PlatformError } from "../errors"
import type { Fetch } from "./http"

/**
 * Ce que le grand livre de la clé de l'hôte (`ledger.ts`) suit d'un appel, page par page (`page`, de 0) : l'issue de
 * chaque requête de la page au tiers (`answered` : son statut, ou `null` quand l'envoi n'a rien reçu, délai ou
 * coupure ; un refus du transport gardé avant toute connexion n'en est pas une), puis sa réponse lue, contrôles passés
 * (`read`). Ni le jeton d'un échange ni le téléchargement d'un fichier rendu n'y entrent.
 */
export type RequestMeter = {
  answered: (page: number, status: number | null) => void
  read: (page: number, answer: unknown) => void
}

/** Le transport d'une page, suivi par le compteur (`RequestMeter`) quand l'appel en a un. */
export function metered(fetcher: Fetch, meter: RequestMeter | undefined, page: number): Fetch {
  if (!meter) return fetcher
  return async (input, init) => {
    try {
      const answer = await fetcher(input, init)
      meter.answered(page, answer.status)
      return answer
    } catch (error) {
      if (!(error instanceof PlatformError)) meter.answered(page, null)
      throw error
    }
  }
}
