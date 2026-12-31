// La fenêtre glissante d'une borne par personne, tenue dans le processus : les tests de compte (`connectors/probe.ts`) et
// les aperçus d'inscription (`admin/signup.ts`). Un processus neuf repart de zéro, et une instance de plus élargit la
// borne d'autant : elle freine la répétition d'un appel coûteux, elle n'est pas un quota. Sans ce module, chacun
// recopierait la fenêtre, son délai d'attente et l'oubli de ce qui en est sorti.

export class SlidingWindow {
  /**
   * Les dates des appels admis de chaque personne dans la plus longue fenêtre, dans l'ordre. Les personnes sont rangées
   * par dernier appel : celles à oublier sont en tête, et un appel ne parcourt pas les autres.
   */
  private readonly calls = new Map<string, number[]>()
  private readonly bounds: readonly { max: number; ms: number }[]
  private readonly longest: number

  /** Chaque borne : au plus `max` appels sur `ms` millisecondes glissantes. */
  constructor(bounds: readonly { max: number; ms: number }[]) {
    this.bounds = bounds
    this.longest = Math.max(...bounds.map(({ ms }) => ms))
  }

  /** Compte un appel de `key` et rend `null` ; au-delà d'une borne, ne le compte pas et rend les secondes à attendre. */
  count(key: string): number | null {
    const now = Date.now()
    const live = (at: number | undefined) => at !== undefined && at > now - this.longest
    for (const [person, dates] of this.calls) {
      if (live(dates.at(-1))) break
      this.calls.delete(person)
    }
    const dates = (this.calls.get(key) ?? []).filter(live)
    // Une borne se rouvre quand le `max`-ième appel, en partant du dernier, sort de sa fenêtre.
    const wait = Math.max(...this.bounds.map(({ max, ms }) => (dates.at(-max) ?? -Infinity) + ms - now))
    if (wait > 0) return Math.ceil(wait / 1000)
    this.calls.delete(key)
    this.calls.set(key, [...dates, now])
    return null
  }

  /** Les personnes retenues : la mémoire que tient la fenêtre. */
  get size(): number {
    return this.calls.size
  }

  /** Oublie tout, comme un processus neuf. */
  clear(): void {
    this.calls.clear()
  }
}
