// @vitest-environment node
// Un argument dans le chemin d'une requête (`path-argument.ts`, connecteurs et comptes, § Moteur des connecteurs décrits) :
// par le chemin réel d'appel d'une fonction décrite, sur un `fetch` simulé, sans base. Les règles de `pathSegment` ont leurs
// cas communs dans le dépôt `connectors` ; ici, que le moteur passe par lui, que son refus se nomme, sans la valeur, et que
// rien n'est envoyé ; puis `pathSlashes`, servi et contrôlé à la déclaration.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { pathArgument } from "../../packages/plateforme/server/connectors/path-argument"
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { memoryTokens } from "../factories/described-connector"
import { connector as base, createRecord } from "../factories/nested-body-cases"

const deleteItem: ConnectorFunctionDefinition = {
  ...createRecord,
  name: `${base.name}.delete_item`,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["list_id", "item_id"],
    properties: { list_id: { type: "string", minLength: 1 }, item_id: { type: "string", minLength: 1 } },
  },
  examples: [{ title: "One item", input: { list_id: "l1", item_id: "i1" } }],
  request: { method: "DELETE", path: "/lists/{list_id}/items/{item_id}", pathParams: ["list_id", "item_id"], query: {}, body: {}, headers: {} },
}
const having = (pathSlashes: unknown): ConnectorDefinition =>
  ({ ...base, functions: [{ ...deleteItem, request: { ...deleteItem.request, ...(pathSlashes === undefined ? {} : { pathSlashes }) } }] }) as ConnectorDefinition
const served = deleteItem.act ? `${base.name}_act.delete_item` : deleteItem.name

let fetcher: ReturnType<typeof vi.fn<Fetch>>
beforeEach(() => {
  fetcher = vi.fn<Fetch>(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }))
  vi.stubGlobal("fetch", fetcher)
})
afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
})

async function run(input: Record<string, unknown>) {
  const fn = findFunction(catalogFunctions(), served)
  if (!fn) throw new Error(`${served} is not declared`)
  const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens() }
  await fn.run({ db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext, input as never)
  return new URL(String(fetcher.mock.calls[0][0])).pathname
}

describe("an argument in the path", () => {
  it("should reach the vendor encoded, in its own place", async () => {
    registerConnectors([having(undefined)])
    expect(await run({ list_id: "l 1", item_id: "ada@example.test" })).toBe("/v1/lists/l%201/items/ada%40example.test")
  })

  it.each(["..", ".", "%2e%2e", "../x", "a/b", "a\\b", "a\nb", " "])("should refuse %j before anything is sent", async (value) => {
    registerConnectors([having(undefined)])
    await expect(run({ list_id: "l1", item_id: value })).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("argument item_id must not") })
    await expect(run({ list_id: value, item_id: "i1" })).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([[["a"]], [{ id: "a" }], [true]])("should refuse %j, neither a text nor an integer", async (value) => {
    registerConnectors([having(undefined)])
    await expect(run({ list_id: "l1", item_id: value })).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("should tell the organisation of a private connector what to declare, and only it", () => {
    const refusal = (own: boolean, value: string) => {
      try {
        return pathArgument(deleteItem, "item_id", value, own)
      } catch (error) {
        return (error as Error).message
      }
    }
    expect(refusal(true, "a/b")).toContain("encoded for one value the service documents with a slash")
    expect(refusal(true, "50%")).toContain("call.path_slashes: { item_id: refused }")
    expect(refusal(true, " ")).not.toContain("path_slashes")
    expect(refusal(false, "a/b")).not.toContain("path_slashes")
  })

  it("should refuse an integer JavaScript cannot hold, never round it", async () => {
    registerConnectors([having(undefined)])
    for (const value of [2 ** 53, 1e21, 1.5]) await expect(run({ list_id: "l1", item_id: value })).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(fetcher).not.toHaveBeenCalled()
    expect(await run({ list_id: "l1", item_id: 42 })).toBe("/v1/lists/l1/items/42")
  })

  it("should not repeat the value in the refusal", async () => {
    registerConnectors([having(undefined)])
    await expect(run({ list_id: "l1", item_id: "ada/lovelace" })).rejects.toMatchObject({ message: expect.not.stringContaining("ada") })
  })
})

describe("pathSlashes", () => {
  it("should keep the slashes of a path, its segments encoded one by one", async () => {
    registerConnectors([having({ item_id: "kept" })])
    expect(await run({ list_id: "l1", item_id: "guides/get started" })).toBe("/v1/lists/l1/items/guides/get%20started")
    fetcher.mockClear()
    await expect(run({ list_id: "l1", item_id: "guides/../../x" })).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("should encode the slashes of a value that is one segment", async () => {
    registerConnectors([having({ item_id: "encoded" })])
    expect(await run({ list_id: "l1", item_id: "https://www.example.test/" })).toBe("/v1/lists/l1/items/https%3A%2F%2Fwww.example.test%2F")
  })

  it("should admit a percent sign and never a slash, even encoded", async () => {
    registerConnectors([having({ item_id: "refused" })])
    expect(await run({ list_id: "l1", item_id: "Margin 50%" })).toBe("/v1/lists/l1/items/Margin%2050%25")
    fetcher.mockClear()
    for (const value of ["x/rows/5", "x%2frows%2f5", "x%252frows"]) await expect(run({ list_id: "l1", item_id: value })).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([[{ other: "kept" }], [{ item_id: "yes" }], [["item_id"]], ["kept"]])("should be refused at the declaration: %j", (declared) => {
    expect(() => registerConnectors([having(declared)])).toThrow(CatalogRegistrationError)
  })
})
