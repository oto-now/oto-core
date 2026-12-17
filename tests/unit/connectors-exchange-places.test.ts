// Les places des échanges de jeton d'un processus (`exchange-slots.ts`) : deux à la fois, un troisième attend la place
// qu'un autre rend ou est refusé à la borne sans avoir rien pris, et une place se rend après un succès comme après une
// erreur. Sans base : le sémaphore est en mémoire.
import { afterEach, describe, expect, it, vi } from "vitest"
import { EXCHANGES_AT_ONCE, exchangePlaces, withExchangePlace } from "../../packages/plateforme/server/connectors/exchange-slots"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { deferred } from "../helpers/verrou-consultatif"

const BOUND_MS = 17_000

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** `EXCHANGES_AT_ONCE` échanges en cours, tenus jusqu'à `release`. */
function holdAll() {
  const gate = deferred()
  const held = Array.from({ length: EXCHANGES_AT_ONCE }, () => withExchangePlace(BOUND_MS, () => gate.promise))
  return { release: async () => (gate.resolve(), await Promise.all(held)) }
}

describe("the places of the token exchanges of a process", () => {
  it("should give a place back after an error, a refusal or a success", async () => {
    const failures = await Promise.allSettled(
      Array.from({ length: EXCHANGES_AT_ONCE + 1 }, () => withExchangePlace(BOUND_MS, () => Promise.reject(new PlatformError("upstream_error", "refused")))),
    )
    expect([failures.map((outcome) => outcome.status), exchangePlaces()]).toEqual([Array(EXCHANGES_AT_ONCE + 1).fill("rejected"), { taken: 0, waiting: 0 }])
    expect([await withExchangePlace(BOUND_MS, async () => "served"), exchangePlaces()]).toEqual(["served", { taken: 0, waiting: 0 }])
  })

  it("should make one more exchange wait for the place another gives back, then run it", async () => {
    const held = holdAll()
    const run = vi.fn(async () => "served")
    const third = withExchangePlace(BOUND_MS, run)
    await Promise.resolve()
    expect([exchangePlaces(), run.mock.calls.length]).toEqual([{ taken: EXCHANGES_AT_ONCE, waiting: 1 }, 0])
    await held.release()
    expect([await third, exchangePlaces()]).toEqual(["served", { taken: 0, waiting: 0 }])
  })

  it("should refuse one more exchange at the bound, having run nothing, and keep the places of the others", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "error").mockImplementation(() => {})
    const held = holdAll()
    const run = vi.fn(async () => "served")
    const third = withExchangePlace(BOUND_MS, run).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(BOUND_MS)
    const refused = (await third) as PlatformError
    expect([refused.code, refused.message, run.mock.calls.length, exchangePlaces()]).toEqual([
      "upstream_error",
      "Too many token renewals are running on this server right now. Retry in a few seconds.",
      0,
      { taken: EXCHANGES_AT_ONCE, waiting: 0 },
    ])
    await held.release()
    expect(exchangePlaces()).toEqual({ taken: 0, waiting: 0 })
  })
})
