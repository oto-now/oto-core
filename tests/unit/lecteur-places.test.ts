// @vitest-environment node
// Les places de worker des lecteurs (`lecture-des-fichiers.md` § Le lecteur du tableur), sans worker ni base : une lecture
// à la fois, dans l'ordre d'arrivée ; par personne, une en cours et une en attente au plus, le reste refusé aussitôt ; une
// place rendue sur tout chemin, une seule fois.
import { describe, expect, it } from "vitest"
import { READER_LIMITS, ReaderStatusError } from "../../packages/plateforme/server/files/readers/types"
import { WorkerSlots, type WorkerSlot } from "../../packages/plateforme/server/files/readers/worker/slots"

const never = () => new AbortController().signal
const statusOf = (run: Promise<unknown>) => run.then(() => "taken", (error: unknown) => (error instanceof ReaderStatusError ? error.reader.status : error))

/** Une prise de place observée : `slot` une fois accordée. */
function asked(slots: WorkerSlots, person?: string, signal = never()): { slot: WorkerSlot | null; end: Promise<unknown> } {
  const one: { slot: WorkerSlot | null; end: Promise<unknown> } = { slot: null, end: Promise.resolve() }
  one.end = statusOf(slots.take(signal, person).then((slot) => (one.slot = slot)))
  return one
}
const settle = () => new Promise((resolve) => setImmediate(resolve))

describe("the worker places", () => {
  it("should be one per process, two reads per person", () => {
    expect([READER_LIMITS.workers, READER_LIMITS.readsPerPerson]).toEqual([1, 2])
  })

  it("should let a person hold one place and wait for one, refuse the next at once, and serve the others in turn", async () => {
    const slots = new WorkerSlots(1)
    const [lea, leaNext] = [asked(slots, "lea"), asked(slots, "lea")]
    expect(await asked(slots, "lea").end).toBe("busy")
    const paul = asked(slots, "paul")
    await settle()
    expect([lea.slot !== null, leaNext.slot, paul.slot, slots.busy, slots.waiting]).toEqual([true, null, null, 1, 2])
    lea.slot?.release()
    lea.slot?.release()
    await settle()
    expect([leaNext.slot !== null, paul.slot, slots.busy, slots.waiting]).toEqual([true, null, 1, 1])
    leaNext.slot?.release()
    await settle()
    expect([paul.slot !== null, slots.busy, slots.waiting]).toEqual([true, 1, 0])
    paul.slot?.release()
    expect(slots.busy).toBe(0)
  })

  it("should never give two places to one person, a place left going to the next person", async () => {
    const slots = new WorkerSlots(2)
    const [lea, leaNext, paul, nina] = ["lea", "lea", "paul", "nina"].map((person) => asked(slots, person))
    await settle()
    expect([lea.slot !== null, leaNext.slot, paul.slot !== null, nina.slot]).toEqual([true, null, true, null])
    paul.slot?.release()
    await settle()
    expect([leaNext.slot, nina.slot !== null, slots.waiting]).toEqual([null, true, 1])
    lea.slot?.release()
    await settle()
    expect(leaNext.slot).not.toBeNull()
  })

  it("should take out of the line a read whose deadline falls, as busy, its person free to ask again", async () => {
    const slots = new WorkerSlots(1)
    const holder = asked(slots, "paul")
    const deadline = new AbortController()
    const waiting = asked(slots, "lea", deadline.signal)
    await settle()
    deadline.abort()
    expect([await waiting.end, slots.waiting]).toEqual(["busy", 0])
    const again = asked(slots, "lea")
    holder.slot?.release()
    await settle()
    expect([again.slot !== null, waiting.slot, slots.busy]).toEqual([true, null, 1])
    expect(await statusOf(slots.take(AbortSignal.abort(), "nina"))).toBe("timeout")
  })

  it("should admit two reads of a person, a third once one is over, each person apart", () => {
    const slots = new WorkerSlots(1)
    const [first] = [slots.admit("lea"), slots.admit("lea")]
    expect(() => slots.admit("lea")).toThrow(ReaderStatusError)
    slots.admit("paul")
    first()
    first()
    slots.admit("lea")
    expect(() => slots.admit("lea")).toThrow(ReaderStatusError)
  })
})
