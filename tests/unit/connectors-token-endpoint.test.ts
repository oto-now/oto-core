// Les bornes de ce que rend un point de jeton (`token-endpoint.ts`) : la durée d'un jeton, ramenée à un an, et la taille du
// jeton d'accès, pour que toute réponse admise se range en base. Sans base ni réseau.
import { afterEach, describe, expect, it, vi } from "vitest"
import { ACCESS_TOKEN_MAX, expiryOf, givenAccessToken, TOKEN_LIFE_MAX_S } from "../../packages/plateforme/server/connectors/token-endpoint"

const NOW = Date.UTC(2026, 11, 22)
const secondsOf = (answer: Record<string, unknown>, fallback: number | null = null) => {
  const expiry = expiryOf(answer, fallback, NOW)
  return expiry === null ? null : (expiry.getTime() - NOW) / 1000
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("the bounds of a token answer", () => {
  it("should read the life of a token, a year at most, whether given or declared", () => {
    expect([3600, "3600", TOKEN_LIFE_MAX_S, TOKEN_LIFE_MAX_S + 1, 1e18, "1e300", Number.MAX_VALUE].map((given) => secondsOf({ expires_in: given }))).toEqual([
      3600,
      3600,
      ...Array(5).fill(TOKEN_LIFE_MAX_S),
    ])
    expect([secondsOf({}, 7200), secondsOf({}, 1e18), secondsOf({}), secondsOf({ expires_in: -1 }, 60), secondsOf({ expires_in: Infinity }, 60)]).toEqual([7200, TOKEN_LIFE_MAX_S, null, 60, 60])
  })

  it("should admit an access token up to its bound, and refuse a longer, empty or missing one without quoting it", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {})
    const longest = "a".repeat(ACCESS_TOKEN_MAX)
    expect(givenAccessToken({ access_token: longest }, "Crm").token).toBe(longest)
    for (const answer of [{ access_token: `${longest}a` }, { access_token: "" }, { access_token: 12 }, {}, null, "text"]) {
      expect(() => givenAccessToken(answer, "Crm")).toThrow("Crm sent an unreadable token answer. Retry later.")
    }
    expect(said.mock.calls.flat().join(" ")).not.toContain("aaaa")
  })
})
