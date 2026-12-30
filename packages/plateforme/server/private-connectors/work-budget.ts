// Le temps de travail d'une proposition (`proposal.ts`), compté d'une fonction à l'autre : une compilation de schéma coûte
// parfois bien plus que ce que ses valeurs laissent prévoir. Entre deux fonctions, le serveur reprend la main, et ce qu'il
// fait alors n'est pas compté : une instance chargée ne propose pas moins. Sans ce module, un document retiendrait le
// serveur le temps de toutes ses fonctions.
import { setImmediate as nextTurn } from "node:timers/promises"

/** Au plus, en millisecondes, le travail d'une proposition ; une fonction commencée se finit. */
export const PROPOSAL_WORK_MS = 2_000

export type WorkBudget = {
  /** Rend la main au serveur, puis dit s'il reste du temps. */
  next: () => Promise<boolean>
}

/** `clock` : l'heure en millisecondes, remplacée par un test. */
export function workBudget(clock: () => number = () => performance.now()): WorkBudget {
  let spent = 0
  let since = clock()
  return {
    async next() {
      spent += clock() - since
      await nextTurn()
      since = clock()
      return spent < PROPOSAL_WORK_MS
    },
  }
}
