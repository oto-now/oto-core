// Les places des échanges de jeton d'un processus (`connecteurs-et-comptes.md` § Comptes à plusieurs champs et
// réglages, « Exécution ») : un échange tient une connexion du pool pendant sa demande au tiers (`token-store.ts`) ; au
// plus `EXCHANGES_AT_ONCE` à la fois, en mémoire, avant de prendre une connexion. Sans ce module, un fournisseur muet
// tiendrait autant de connexions que de comptes qui s'échangent, et le pool entier (5) attendrait avec lui.
import { PlatformError } from "../errors"

/** Les échanges de jeton qu'un processus tient à la fois : deux connexions du pool au plus, trois restent aux autres. */
export const EXCHANGES_AT_ONCE = 2

let taken = 0
/** Les échanges qui attendent une place, dans l'ordre d'arrivée : chacun reçoit celle qu'un autre rend. */
const waiting: (() => void)[] = []

/** Rend une place : au premier qui attend, sinon au processus. */
function giveBack(): void {
  const next = waiting.shift()
  if (next) next()
  else taken--
}

/** Une place prise tout de suite, ou après l'attente de celle qu'un autre rend, au plus `withinMs`. */
function takePlace(withinMs: number): Promise<void> {
  if (taken < EXCHANGES_AT_ONCE) {
    taken++
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    const given = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(given), 1)
      console.error(`[platform] connectors: no token exchange place freed within ${withinMs} ms`)
      reject(new PlatformError("upstream_error", "Too many token renewals are running on this server right now. Retry in a few seconds."))
    }, withinMs)
    waiting.push(given)
  })
}

/**
 * `run` sur une place parmi les échanges du processus (`EXCHANGES_AT_ONCE`), attendue au plus `withinMs` (la borne d'un
 * échange, `exchangeBoundMs`), puis refusée (`upstream_error`, à rejouer) sans rien avoir pris ; la place se rend quoi
 * qu'il arrive à `run`, succès, refus ou panne.
 */
export async function withExchangePlace<T>(withinMs: number, run: () => Promise<T>): Promise<T> {
  await takePlace(withinMs)
  try {
    return await run()
  } finally {
    giveBack()
  }
}

/** Les places prises et les échanges qui en attendent une, pour les tests. */
export const exchangePlaces = () => ({ taken, waiting: waiting.length })
