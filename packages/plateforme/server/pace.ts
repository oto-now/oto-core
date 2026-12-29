// Un long travail de calcul rendu par tranches, pour que le serveur réponde aux autres requêtes entre deux : `step` rend la
// main quand la tranche a assez duré, `run` déroule un calcul écrit en étapes (`function*`). Sans lui, une longue
// lecture ne se partagerait pas avec les autres requêtes.

/** Le temps de travail d'affilée avant de rendre la main. */
const WORK_MS = 20

export class Pace {
  private readonly started = performance.now()
  private since = this.started
  private readonly limit: number
  private readonly expired: () => Error

  /** `limit` : la durée au-delà de laquelle le travail s'arrête, par l'erreur que rend `expired`. */
  constructor(limit = Infinity, expired: () => Error = () => new Error("the work took too long")) {
    this.limit = limit
    this.expired = expired
  }

  /** À appeler souvent : rend la main quand la tranche a duré `WORK_MS`. */
  async step(): Promise<void> {
    const now = performance.now()
    if (now - this.since < WORK_MS) return
    if (now - this.started > this.limit) throw this.expired()
    await new Promise((resolve) => setImmediate(resolve))
    this.since = performance.now()
  }

  /** Le résultat d'un calcul en étapes, la main rendue entre deux au besoin. */
  async run<T>(work: Generator<void, T>): Promise<T> {
    let done = work.next()
    for (; !done.done; done = work.next()) await this.step()
    return done.value
  }
}
