// Les places des échanges de jeton d'un processus (`exchange-slots.ts`) : deux à la fois, une par compte et une par
// organisation pour ses connecteurs privés ; un échange qui n'en a pas attend celle qu'un autre rend, sans barrer ceux qui
// peuvent la prendre, ou est refusé à la borne sans avoir rien pris ; une place se rend après un succès comme après une
// erreur. Sans base : tout est en mémoire.
import { afterEach, describe, expect, it, vi } from "vitest"
import { EXCHANGES_AT_ONCE, exchangePlaces, HELD_ELSEWHERE, withExchangePlace, type ExchangeOwner } from "../../packages/plateforme/server/connectors/exchange-slots"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { deferred } from "../helpers/verrou-consultatif"

const BOUND_MS = 17_000
const NONE = { taken: 0, waiting: 0 }

/** Le compte d'un connecteur de l'instance, ou d'un connecteur privé de l'organisation `privateOrgId`. */
const owner = (accountId: string, privateOrgId: string | null = null): ExchangeOwner => ({ accountId, privateOrgId })

/** Un échange en cours, tenu jusqu'à `release`, qui dit s'il a commencé. */
function hold(of: ExchangeOwner) {
  const gate = deferred()
  const run = vi.fn(() => gate.promise)
  const done = withExchangePlace(of, BOUND_MS, run)
  return { started: () => run.mock.calls.length > 0, release: async () => (gate.resolve(), await done) }
}

/** Laisse commencer les échanges qui viennent de recevoir leur place. */
const settled = () => new Promise((done) => setImmediate(done))

/** `EXCHANGES_AT_ONCE` échanges en cours, de comptes différents. */
function holdAll() {
  const held = Array.from({ length: EXCHANGES_AT_ONCE }, (_, rank) => hold(owner(`held-${rank}`)))
  return { release: async () => void (await Promise.all(held.map((one) => one.release()))) }
}

/** Le refus d'un échange lancé maintenant, l'horloge avancée de la borne, et combien de fois il a couru. */
async function refusedAtTheBound(of: ExchangeOwner, answer: () => Promise<unknown> = async () => "served") {
  const run = vi.fn(answer)
  const outcome = withExchangePlace(of, BOUND_MS, run).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(BOUND_MS)
  const refused = (await outcome) as PlatformError
  return { refused: [refused.code, refused.message], ran: run.mock.calls.length }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("the places of the token exchanges of a process", () => {
  it("should give a place back after an error, a refusal or a success", async () => {
    const failures = await Promise.allSettled(
      Array.from({ length: EXCHANGES_AT_ONCE + 1 }, (_, rank) => withExchangePlace(owner(`a-${rank}`), BOUND_MS, () => Promise.reject(new PlatformError("upstream_error", "refused")))),
    )
    expect([failures.map((outcome) => outcome.status), exchangePlaces()]).toEqual([Array(EXCHANGES_AT_ONCE + 1).fill("rejected"), NONE])
    expect([await withExchangePlace(owner("a-0"), BOUND_MS, async () => "served"), exchangePlaces()]).toEqual(["served", NONE])
  })

  it("should make one more exchange wait for the place another gives back, then run it", async () => {
    const held = holdAll()
    const run = vi.fn(async () => "served")
    const third = withExchangePlace(owner("third"), BOUND_MS, run)
    await Promise.resolve()
    expect([exchangePlaces(), run.mock.calls.length]).toEqual([{ taken: EXCHANGES_AT_ONCE, waiting: 1 }, 0])
    await held.release()
    expect([await third, exchangePlaces()]).toEqual(["served", NONE])
  })

  it("should refuse one more exchange at the bound, having run nothing, and keep the places of the others", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "error").mockImplementation(() => {})
    const held = holdAll()
    expect(await refusedAtTheBound(owner("third"))).toEqual({ refused: ["upstream_error", "Too many token renewals are running on this server right now. Retry in a few seconds."], ran: 0 })
    expect(exchangePlaces()).toEqual({ taken: EXCHANGES_AT_ONCE, waiting: 0 })
    await held.release()
    expect(exchangePlaces()).toEqual(NONE)
  })

  it("should take no place to wait for an account already exchanging: the other place stays free, and the waiting call runs next", async () => {
    const first = hold(owner("same"))
    const second = hold(owner("same"))
    const other = hold(owner("other"))
    await settled()
    expect([first.started(), second.started(), other.started(), exchangePlaces()]).toEqual([true, false, true, { taken: 2, waiting: 1 }])
    await other.release()
    await settled()
    expect([second.started(), exchangePlaces()]).toEqual([false, { taken: 1, waiting: 1 }])
    await first.release()
    await settled()
    expect([second.started(), exchangePlaces()]).toEqual([true, { taken: 1, waiting: 0 }])
    await second.release()
  })

  it("should give the private connectors of an organisation one place at a time, without holding a connector of the instance", async () => {
    const first = hold(owner("a-1", "org-a"))
    const second = hold(owner("a-2", "org-a"))
    const elsewhere = hold(owner("instance"))
    await settled()
    expect([first.started(), second.started(), elsewhere.started(), exchangePlaces()]).toEqual([true, false, true, { taken: 2, waiting: 1 }])
    const shared = hold(owner("shared"))
    // La place rendue saute l'échange dont l'organisation a déjà la sienne, arrivé avant.
    await elsewhere.release()
    await settled()
    expect([second.started(), shared.started()]).toEqual([false, true])
    await first.release()
    await settled()
    expect([second.started(), exchangePlaces()]).toEqual([true, { taken: 2, waiting: 0 }])
    await Promise.all([second.release(), shared.release()])
    expect(exchangePlaces()).toEqual(NONE)
  })

  it("should keep one place for the connectors of the instance, whatever the private connectors of several organisations ask", async () => {
    const first = hold(owner("a-1", "org-a"))
    const second = hold(owner("b-1", "org-b"))
    await settled()
    expect([first.started(), second.started(), exchangePlaces()]).toEqual([true, false, { taken: 1, waiting: 1 }])
    const shared = hold(owner("shared"))
    await settled()
    expect([shared.started(), exchangePlaces()]).toEqual([true, { taken: 2, waiting: 1 }])
    // La place rendue par un connecteur de l'instance ne va pas à une seconde organisation : la première tient la sienne.
    await shared.release()
    await settled()
    expect(second.started()).toBe(false)
    await first.release()
    await settled()
    expect(second.started()).toBe(true)
    await second.release()
    expect(exchangePlaces()).toEqual(NONE)
  })

  it("should give the next place to the organisation served the longest ago, not to the first in line", async () => {
    const first = hold(owner("a-1", "org-a"))
    const second = hold(owner("a-2", "org-a"))
    const third = hold(owner("a-3", "org-a"))
    const late = hold(owner("b-1", "org-b"))
    await first.release()
    await settled()
    expect([second.started(), third.started(), late.started()]).toEqual([false, false, true])
    const again = hold(owner("b-2", "org-b"))
    await late.release()
    await settled()
    expect([second.started(), third.started(), again.started()]).toEqual([true, false, false])
    await second.release()
    await settled()
    expect([third.started(), again.started()]).toEqual([false, true])
    await again.release()
    await third.release()
    expect(exchangePlaces()).toEqual(NONE)
  })

  it("should say what an exchange refused at the bound was waiting for", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "error").mockImplementation(() => {})
    const held = hold(owner("a-1", "org-a"))
    const said = async (of: ExchangeOwner) => (await refusedAtTheBound(of)).refused[1]
    expect([await said(owner("a-1", "org-a")), await said(owner("a-2", "org-a"))]).toEqual([
      "Another call is still renewing the token of this account. Retry later.",
      "Another token renewal of your organisation is still running. Retry in a few seconds.",
    ])
    await held.release()
    expect(exchangePlaces()).toEqual(NONE)
  })

  it("should give its place back while another process holds its account, try again, then refuse at the bound", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "error").mockImplementation(() => {})
    const answers: unknown[] = [HELD_ELSEWHERE, HELD_ELSEWHERE, "served"]
    const run = vi.fn(async () => answers.shift())
    const waited = withExchangePlace(owner("a-1"), BOUND_MS, run)
    await vi.advanceTimersByTimeAsync(0)
    expect([run.mock.calls.length, exchangePlaces()]).toEqual([1, { taken: 0, waiting: 1 }])
    await vi.advanceTimersByTimeAsync(1_000)
    expect([await waited, run.mock.calls.length, exchangePlaces()]).toEqual(["served", 3, NONE])

    const { refused, ran } = await refusedAtTheBound(owner("a-1"), async () => HELD_ELSEWHERE)
    expect([refused, ran > 1, exchangePlaces()]).toEqual([["upstream_error", "Another call is still renewing the token of this account. Retry later."], true, NONE])
  })
})
