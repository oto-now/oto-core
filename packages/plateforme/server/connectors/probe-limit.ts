// La limite des essais d'une clé chez un tiers : 10 par minute et par personne, dans le processus. Commune aux deux sondes
// (`probe.ts`) et au réglage lu avec la clé saisie (`account-setting-read.ts`), qui appellent le tiers avec une clé et que rien
// d'autre ne borne. Tenue à part : la saisie d'un secret (`account-secret.ts`), que la sonde importe, la compte aussi.
import { PlatformError } from "../errors"
import type { Identity } from "../identity"
import { SlidingWindow } from "../sliding-window"

/** Essais au plus par personne et par fenêtre, sondes et lectures comptées ensemble, dans le processus. */
const PROBES_PER_WINDOW = 10

/** Les derniers essais de chaque personne, dans la minute ; un processus neuf repart de zéro. */
const recentProbes = new SlidingWindow([{ max: PROBES_PER_WINDOW, ms: 60_000 }])

/** Oublie les essais comptés, comme un processus neuf : pour une suite de tests qui essaie plus de 10 fois par minute. */
export function forgetRecentProbes(): void {
  recentProbes.clear()
}

/**
 * Compte un essai de la personne, ou le refuse au-delà de 10 par minute (`rate_limited`, `retry_after_s`) : une sonde ou une
 * lecture appelle le tiers avec une clé, et rien d'autre ne borne leur répétition. La limite vit dans le processus : une
 * instance de plus l'élargit d'autant, ce qui suffit à freiner un essai de clés à la chaîne.
 */
export function countProbe(identity: Identity): void {
  const retryAfter = recentProbes.count(identity.user.id)
  if (retryAfter !== null) {
    throw new PlatformError("rate_limited", `Too many tests: ${PROBES_PER_WINDOW} per minute at most. Retry in ${retryAfter} s.`, { retry_after_s: retryAfter })
  }
}
