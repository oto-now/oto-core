// @vitest-environment node
// Le transfert d'un message (`request.message.forward`, connecteurs et comptes, § Transférer un message) : les cas communs avec
// la lib (`@otomata_tech/connectors/forward-cases`), devant un faux service, leurs frontières injectées. Le message exact, les
// chemins lus, les refus d'un appel, et chaque fonction que la règle 42 refuse, avec son code.
import { connector, forwardCases, forwardRefusals, forwardRefusedFunctions } from "@otomata_tech/connectors/forward-cases"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { memoryTokens } from "../factories/described-connector"
import { mailService } from "../factories/forwarding"

const state = vi.hoisted(() => ({ boundaries: [] as string[] }))
vi.mock("../../packages/plateforme/server/connectors/boundary", () => ({ drawBoundary: () => state.boundaries.shift() ?? "none-left" }))
vi.mock("../../packages/plateforme/server/sql", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/sql")>()),
  withRunnerSession: async (run: (sql: unknown) => Promise<unknown>) => run(async () => [{ settled: 1 }]),
}))

const definition = connector as unknown as ConnectorDefinition

afterEach(() => {
  vi.unstubAllGlobals()
  registerConnectors([])
})

describe("the common cases of a forward", () => {
  it.each(forwardCases.map((one) => [one.name, one] as const))("should play %s", async (_name, one) => {
    const service = mailService((one.original as { payload: unknown }).payload, { ...one.files })
    vi.stubGlobal("fetch", service.fetcher)
    state.boundaries = [...(one.boundaries ?? [])]
    registerConnectors([definition])
    const context = { db: {}, identity: { org: { id: "o-1" }, user: { id: "u-1" } }, account: { id: "a-1" }, credential: { fields: { api_key: "k" }, settings: {}, tokens: memoryTokens() } } as unknown as FunctionContext
    const run = findFunction(catalogFunctions(), one.function.name.replace(".", "_act."))?.run(context, one.input as never)
    if (one.refusal) {
      await expect(Promise.resolve(run)).rejects.toMatchObject({ details: { [one.refusal === "forward_read_failed" ? "reason" : "refusal"]: one.refusal } })
      expect(service.sent).toEqual([])
      return
    }
    await run
    expect(service.asked.slice(0, -1)).toEqual(one.reads?.map((path) => `GET ${path}`))
    expect(service.sent).toEqual([one.message?.map((line) => `${line}\r\n`).join("")])
  })

  it("should refuse each function that rule 42 refuses, with its code", () => {
    expect(new Set(forwardRefusedFunctions.map(({ refusal }) => refusal))).toEqual(new Set(forwardRefusals))
    for (const { name, function: refused, refusal } of forwardRefusedFunctions) {
      const functions = definition.functions.map((fn) => (fn.name === refused.name ? refused : fn))
      expect(() => registerConnectors([{ ...definition, functions } as unknown as ConnectorDefinition]), name).toThrow(refusal)
    }
  })
})
