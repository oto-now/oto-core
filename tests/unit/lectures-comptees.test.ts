// @vitest-environment node
// Une lecture faite avant l'accord (`confirm.reads`) et le grand livre de la clé de l'hôte (`ledger.ts`), sans base : les
// fonctions du grand livre sont remplacées par un relevé. Une lecture qui déclare `per: request` y est inscrite comme tout
// appel de la même fonction ; sur la clé du client, sans coût ou refusée par le service, elle ne l'est pas.
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { draftPayload, readingConnector } from "../factories/confirm-reads"

const ledger = vi.hoisted(() => ({ calls: [] as { name: string; values: unknown[] }[] }))
vi.mock("../../packages/plateforme/server/sql", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/sql")>()),
  withRunnerSession: async (run: (sql: unknown) => Promise<unknown>) =>
    run(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      ledger.calls.push({ name: /platform\.(\w+)\(/.exec(strings.join("?"))?.[1] ?? "?", values })
      return [{ settled: 1 }]
    }),
}))

const USER = "2b9f6e1a-8d4c-4e7f-a3b0-5c6d7e8f9a01"
/** Le connecteur de test, sa clé fournie par l'hôte ou par le client, sa lecture d'un brouillon comptée ou non. */
function connector(holder: "host" | "account", counted = true): ConnectorDefinition {
  const base = readingConnector("lc")
  const functions = base.functions.map((fn) => (counted && fn.name === "lc.get_draft" ? { ...fn, cost: { per: "request" as const } } : fn))
  return { ...base, credential: (base.credential ?? []).map((field) => ({ ...field, holder })), modes: [holder === "host" ? "platform" : "byo_org"], functions } as ConnectorDefinition
}

async function summary(definition: ConnectorDefinition, answer: { status: number; body: unknown }): Promise<string> {
  const hosted = definition.credential?.some((field) => field.holder === "host")
  registerConnectors([definition], hosted ? { hostCredentials: { lc: () => ({ api_key: "k" }) } } : {})
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } }))
  const context = { identity: { org: { id: "o-1" }, user: { id: USER } }, account: { id: "a-1", clientKeyBypassed: true }, credential: { fields: { api_key: "k" }, settings: {} } } as unknown as FunctionContext
  return (await findFunction(catalogFunctions(), "lc_act.send_draft")?.summarize?.(context, { draft_id: "d-1" } as never))?.text ?? ""
}
const draft = { status: 200, body: { message: { payload: draftPayload("Hello") } } }

beforeEach(() => void (ledger.calls.length = 0))
afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
})

it("should hold and settle a counted read on the host's key, under the name of the read", async () => {
  expect(await summary(connector("host"), draft)).toContain("Subject: Quote 42")
  expect(ledger.calls.map((call) => call.name)).toEqual(["hold_usage", "settle_usage"])
  const [held, settled] = ledger.calls
  expect(held.values.slice(1, 8)).toEqual(["o-1", USER, "a-1", "lc", "lc.get_draft", ["requests"], [1]])
  expect(held.values.at(-1)).toBe(true)
  expect(settled.values.slice(1)).toEqual([["requests"], [1], ["requests"]])
})

it("should release a read that the service refused", async () => {
  await expect(summary(connector("host"), { status: 404, body: {} })).rejects.toMatchObject({ details: { reason: "confirm_read_failed" } })
  expect(ledger.calls.map((call) => call.name)).toEqual(["hold_usage", "release_usage"])
})

it("should count nothing on the client's key, nor for a read without cost", async () => {
  await summary(connector("account"), draft)
  await summary(connector("host", false), draft)
  expect(ledger.calls).toEqual([])
})
