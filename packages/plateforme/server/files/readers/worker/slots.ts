// Les places de worker d'un processus (`lecture-des-fichiers.md` § Bornes) : une lecture en prend une pour la vie de son
// worker (`run.ts`) et la rend quand le thread s'arrête, quelle qu'en soit la raison ; une lecture de plus attend son
// tour, dans son échéance, et la quitte sans place (`busy`) si l'échéance tombe avant. Une personne tient une place et une
// attente au plus : ses autres lectures sont refusées aussitôt, `busy` aussi. Sans elles, la mémoire des workers
// s'ajouterait à chaque lecture simultanée, et une personne retiendrait celles des autres.
import { READER_LIMITS, ReaderStatusError } from "../types"

/** Une place prise : `release()` la rend, une seule fois quel que soit le nombre d'appels. */
export type WorkerSlot = { release: () => void }

type Waiter = { person: string | undefined; grant: () => void }

/** Une autre lecture tient la place. */
export const busy = () => new ReaderStatusError({ status: "busy" })

/** `run` une seule fois. */
function once(run: () => void): () => void {
  let done = false
  return () => {
    if (done) return
    done = true
    run()
  }
}

export class WorkerSlots {
  /** La personne de chaque place prise. */
  private readonly holders: (string | undefined)[] = []
  private readonly waiters: Waiter[] = []
  /** Les lectures admises de chaque personne, téléchargement compris. */
  private readonly admitted = new Map<string, number>()

  constructor(readonly size: number) {}

  /** Places prises. */
  get busy(): number {
    return this.holders.length
  }

  /** Lectures qui attendent une place. */
  get waiting(): number {
    return this.waiters.length
  }

  /**
   * L'entrée d'une lecture, avant le téléchargement du fichier : lève `busy` quand la personne en a déjà
   * `READER_LIMITS.readsPerPerson`. Rend de quoi sortir, à appeler à la fin de la lecture.
   */
  admit(person: string): () => void {
    const count = this.admitted.get(person) ?? 0
    if (count >= READER_LIMITS.readsPerPerson) throw busy()
    this.admitted.set(person, count + 1)
    return once(() => {
      const left = (this.admitted.get(person) ?? 1) - 1
      if (left > 0) this.admitted.set(person, left)
      else this.admitted.delete(person)
    })
  }

  /**
   * Une place, tout de suite s'il en reste, sinon à la première rendue ; `busy` si la personne attend déjà, ou si `signal`
   * tombe avant : la lecture quitte la file sans avoir pris de place. Sans `person`, les places seules comptent.
   */
  take(signal: AbortSignal, person?: string): Promise<WorkerSlot> {
    if (signal.aborted) return Promise.reject(new ReaderStatusError({ status: "timeout" }))
    if (person !== undefined && this.waiters.some((one) => one.person === person)) return Promise.reject(busy())
    if (this.free(person)) return Promise.resolve(this.slot(person))
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        person,
        grant: () => {
          signal.removeEventListener("abort", leave)
          resolve(this.slot(person))
        },
      }
      const leave = () => {
        const at = this.waiters.indexOf(waiter)
        if (at >= 0) this.waiters.splice(at, 1)
        reject(busy())
      }
      signal.addEventListener("abort", leave, { once: true })
      this.waiters.push(waiter)
    })
  }

  /** Une place reste, et la personne n'en tient aucune. */
  private free(person: string | undefined): boolean {
    return this.holders.length < this.size && (person === undefined || !this.holders.includes(person))
  }

  /** Une place prise ; rendue, elle va à la première lecture en attente qui peut la prendre. */
  private slot(person: string | undefined): WorkerSlot {
    this.holders.push(person)
    return {
      release: once(() => {
        this.holders.splice(this.holders.indexOf(person), 1)
        const next = this.waiters.findIndex((one) => this.free(one.person))
        if (next >= 0) this.waiters.splice(next, 1)[0].grant()
      }),
    }
  }
}

/** Les places du processus : `READER_LIMITS.workers`, sans réglage de l'hôte. */
export const WORKER_SLOTS = new WorkerSlots(READER_LIMITS.workers)
