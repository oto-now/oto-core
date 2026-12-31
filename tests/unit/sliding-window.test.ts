// @vitest-environment node
// La fenêtre glissante des bornes par personne (tests de compte, aperçus d'inscription), tenue dans le processus.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SlidingWindow } from "../../packages/plateforme/server/sliding-window"

describe("SlidingWindow", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("should give the wait of the bound that lifts last, and not count a refused call", () => {
    const calls = new SlidingWindow([
      { max: 1, ms: 1_000 },
      { max: 2, ms: 10_000 },
    ])
    expect([calls.count("a"), calls.count("a")]).toEqual([null, 1])
    vi.advanceTimersByTime(1_000)
    expect([calls.count("a"), calls.count("a")]).toEqual([null, 9])
    vi.advanceTimersByTime(8_999)
    expect(calls.count("a")).toBe(1)
    vi.advanceTimersByTime(1)
    expect(calls.count("a")).toBeNull()
  })

  it("should drop the people whose calls have all left the longest window", () => {
    const calls = new SlidingWindow([{ max: 5, ms: 1_000 }])
    calls.count("a")
    calls.count("b")
    vi.advanceTimersByTime(600)
    // La première arrivée rappelle : elle reste, et ne retient pas la seconde.
    calls.count("a")
    expect(calls.size).toBe(2)
    vi.advanceTimersByTime(400)
    calls.count("c")
    expect(calls.size).toBe(2)
  })
})
