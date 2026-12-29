// @vitest-environment node
// Le jeton de confirmation d'une fonction sensible (`server/confirm-token.ts`), sans base : ce qu'il lie (la personne,
// l'organisation, la fonction, les arguments, l'équipe, le compte et ce que le récapitulatif a montré), son échéance, le
// tirage qui le rend unique et la clé du coffre qui le signe. La décision des deux temps, l'usage unique et `confirm: true`
// selon la porte et la clé sont joués dans `jeton-a-usage-unique.test.ts` ; la porte MCP, dans `mcp-call.test.ts`.
import { randomBytes, randomUUID } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { callDigest, CONFIRM_TOKEN_TTL_S, issueToken, tokenVerdict, type ConfirmBinding } from "../../packages/plateforme/server/confirm-token"

const KEY = "PLATFORM_VAULT_KEY"
const SHOWN = { text: "Send draft 1 to a@example.invalid", data: { to: ["a@example.invalid"] } }

const binding = (): ConfirmBinding => ({
  userId: randomUUID(),
  orgId: randomUUID(),
  function: "mail.send_draft",
  teamId: randomUUID(),
  accountId: randomUUID(),
  args: { id: "sim_1a2b3c4d", options: { cc: ["a@example.invalid"], urgent: false } },
})

/** L'empreinte signée d'un appel, la clé posée. */
function digest(call: ConfirmBinding): string {
  const value = callDigest(call)
  if (value === null) throw new Error("no vault key")
  return value
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("confirmation token of a sensitive function", () => {
  it("should be valid for the same call and the same summary only, for ten minutes", () => {
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-28T10:00:00Z"))
    const call = binding()
    const token = issueToken(digest(call), SHOWN)
    const parts = token.split(".")
    const later = [String(Number(parts[0]) + 60), ...parts.slice(1)].join(".")
    const cases: Record<string, [string, ConfirmBinding, Record<string, unknown>]> = {
      "same call": [token, call, SHOWN],
      "same arguments, keys in another order": [token, { ...call, args: { options: { urgent: false, cc: ["a@example.invalid"] }, id: "sim_1a2b3c4d" } }, SHOWN],
      "other text shown": [token, call, { ...SHOWN, text: `${SHOWN.text}!` }],
      "other data shown": [token, call, { ...SHOWN, data: { to: ["b@example.invalid"] } }],
      "other arguments": [token, { ...call, args: { ...call.args, id: "sim_ffffffff" } }, SHOWN],
      "other person": [token, { ...call, userId: randomUUID() }, SHOWN],
      "other organisation": [token, { ...call, orgId: randomUUID() }, SHOWN],
      "other function": [token, { ...call, function: "node.trash" }, SHOWN],
      "other team": [token, { ...call, teamId: null }, SHOWN],
      "other account": [token, { ...call, accountId: randomUUID() }, SHOWN],
      "retouched signature": [`${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`, call, SHOWN],
      "retouched expiry": [later, call, SHOWN],
      "not a token": ["yes", call, SHOWN],
    }
    expect(Object.fromEntries(Object.entries(cases).map(([name, [given, asked, shown]]) => [name, tokenVerdict(given, digest(asked), shown)]))).toEqual({
      "same call": "valid",
      "same arguments, keys in another order": "valid",
      "other text shown": "changed",
      "other data shown": "changed",
      "other arguments": null,
      "other person": null,
      "other organisation": null,
      "other function": null,
      "other team": null,
      "other account": null,
      "retouched signature": null,
      "retouched expiry": null,
      "not a token": null,
    })

    expect(CONFIRM_TOKEN_TTL_S).toBe(600)
    vi.setSystemTime(new Date(Date.now() + 599_000))
    expect(tokenVerdict(token, digest(call), SHOWN)).toBe("valid")
    vi.setSystemTime(new Date(Date.now() + 1000))
    expect(tokenVerdict(token, digest(call), SHOWN)).toBeNull()
  })

  it("should differ between two summaries served in the same second, and fit the confirm field", () => {
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    vi.useFakeTimers({ toFake: ["Date"] })
    const call = digest(binding())
    const tokens = [issueToken(call, SHOWN), issueToken(call, SHOWN)]
    expect(new Set(tokens).size).toBe(2)
    expect(tokens.map((token) => [tokenVerdict(token, call, SHOWN), token.length <= 200])).toEqual([["valid", true], ["valid", true]])
  })

  it("should refuse a token signed by another key, and give no digest without a key", () => {
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    const call = binding()
    const token = issueToken(digest(call), SHOWN)
    vi.stubEnv(KEY, randomBytes(32).toString("base64"))
    expect(tokenVerdict(token, digest(call), SHOWN)).toBeNull()
    vi.stubEnv(KEY, "")
    expect(callDigest(call)).toBeNull()
  })
})
