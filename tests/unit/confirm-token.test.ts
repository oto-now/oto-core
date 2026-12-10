// @vitest-environment node
// Le jeton de confirmation d'une fonction sensible (`server/confirm-token.ts`), sans base : ce qu'il lie (la personne,
// l'organisation, la fonction, les arguments, l'équipe et le compte), son échéance, la clé du coffre qui le signe, et ce
// que `confirm: true` vaut selon la porte et la clé. Le parcours par la porte MCP est joué dans `mcp-call.test.ts`.
import { randomBytes, randomUUID } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { CONFIRM_TOKEN_TTL_S, confirmation, type ConfirmBinding } from "../../packages/plateforme/server/confirm-token"

const KEY = "PLATFORM_VAULT_KEY"

const binding = (): ConfirmBinding => ({
  userId: randomUUID(),
  orgId: randomUUID(),
  function: "mail.send_draft",
  teamId: randomUUID(),
  accountId: randomUUID(),
  args: { id: "sim_1a2b3c4d", options: { cc: ["a@example.invalid"], urgent: false } },
})

/** Le jeton qu'un récapitulatif de la porte MCP sert pour cet appel. */
function issued(call: ConfirmBinding): string {
  const asked = confirmation(undefined, call, { byToken: true })
  if (asked.confirmed || asked.token === null) throw new Error("no token issued")
  return asked.token
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("confirmation of a sensitive function", () => {
  it("should accept the token of the summary for the same call only, and answer anything else with a new token", () => {
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-03T10:00:00Z"))
    const call = binding()
    const token = issued(call)
    const last = token.at(-1) === "0" ? "1" : "0"
    const cases: Record<string, [boolean | string | undefined, ConfirmBinding]> = {
      "same call": [token, call],
      "same arguments, keys in another order": [token, { ...call, args: { options: { urgent: false, cc: ["a@example.invalid"] }, id: "sim_1a2b3c4d" } }],
      "other arguments": [token, { ...call, args: { ...call.args, id: "sim_ffffffff" } }],
      "other person": [token, { ...call, userId: randomUUID() }],
      "other organisation": [token, { ...call, orgId: randomUUID() }],
      "other function": [token, { ...call, function: "node.trash" }],
      "other team": [token, { ...call, teamId: null }],
      "other account": [token, { ...call, accountId: randomUUID() }],
      "retouched token": [`${token.slice(0, -1)}${last}`, call],
      "not a token": ["yes", call],
      "true without the token": [true, call],
    }
    const verdicts = Object.fromEntries(
      Object.entries(cases).map(([name, [confirm, asked]]) => {
        const decided = confirmation(confirm, asked, { byToken: true })
        return [name, decided.confirmed ? "runs" : typeof decided.token === "string" ? "new summary" : "summary without token"]
      }),
    )
    expect(verdicts).toEqual({
      "same call": "runs",
      "same arguments, keys in another order": "runs",
      "other arguments": "new summary",
      "other person": "new summary",
      "other organisation": "new summary",
      "other function": "new summary",
      "other team": "new summary",
      "other account": "new summary",
      "retouched token": "new summary",
      "not a token": "new summary",
      "true without the token": "new summary",
    })

    // Rejouable dans l'heure, échu au-delà.
    vi.setSystemTime(new Date(Date.now() + (CONFIRM_TOKEN_TTL_S - 1) * 1000))
    expect(confirmation(token, call, { byToken: true })).toEqual({ confirmed: true })
    vi.setSystemTime(new Date(Date.now() + 1000))
    expect(confirmation(token, call, { byToken: true })).toMatchObject({ confirmed: false, token: expect.any(String) })
  })

  it("should refuse a token signed by another key", () => {
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    const call = binding()
    const token = issued(call)
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    expect(confirmation(token, call, { byToken: true }).confirmed).toBe(false)
  })

  it("should keep confirm: true for a trusted caller, the vault key set, and serve it no token", () => {
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    const call = binding()
    expect([confirmation(true, call, { byToken: false }), confirmation(undefined, call, { byToken: false })]).toEqual([
      { confirmed: true },
      { confirmed: false, token: null },
    ])
  })

  it("should accept confirm: true on the MCP gate when the host has no vault key, and say so once in the server log", async () => {
    vi.stubEnv(KEY, "")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    // Un module neuf : l'avertissement se dit une fois par processus.
    vi.resetModules()
    const fresh = await import("../../packages/plateforme/server/confirm-token")
    const call = binding()
    expect([fresh.confirmation(undefined, call, { byToken: true }), fresh.confirmation(true, call, { byToken: true })]).toEqual([
      { confirmed: false, token: null },
      { confirmed: true },
    ])
    expect(warn.mock.calls).toEqual([
      ["[platform] call: PLATFORM_VAULT_KEY is not set: an assistant confirms a sensitive function with confirm: true, without a confirmation token"],
    ])
  })
})
