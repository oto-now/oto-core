// @vitest-environment node
// Le contrôle `same_id` d'une réponse (`expect`, connecteurs et comptes, § Moteur des connecteurs décrits) : la réponse
// d'un tiers sur un autre enregistrement que celui demandé n'arrive pas à l'agent. Les cas communs avec la lib
// (`connectors/_cases/same_id.yaml`, copiés dans `tests/factories/same-id-cases.ts`), par le chemin réel d'appel d'une
// fonction décrite, sur un `fetch` simulé, sans base.
import { afterEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { memoryTokens } from "../factories/described-connector"
import { connector, getMember, sameIdCases } from "../factories/same-id-cases"

async function run(asked: string, answer: unknown) {
  registerConnectors([connector])
  vi.stubGlobal(
    "fetch",
    vi.fn<Fetch>(async () => new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } })),
  )
  const fn = findFunction(catalogFunctions(), getMember.name)
  if (!fn) throw new Error("get_member is not declared")
  const checked = checkArguments(fn.schema, { member: asked })
  if (!checked.success) throw new Error("invalid test arguments")
  const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens() }
  return fn.run({ db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext, checked.data as never)
}

const withExpect = (expectation: unknown): ConnectorDefinition => ({ ...connector, functions: [{ ...getMember, expect: [expectation] } as typeof getMember] })

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
})

describe("the shared same_id cases", () => {
  it.each(sameIdCases.filter((one) => one.same).map((one) => [one.name, one] as const))("should give the answer: %s", async (_name, one) => {
    expect((await run(one.asked, one.answer)).text).toContain(JSON.stringify(one.answer))
  })

  it.each(sameIdCases.filter((one) => !one.same).map((one) => [one.name, one] as const))("should refuse the answer and show nothing of it: %s", async (_name, one) => {
    await expect(run(one.asked, one.answer)).rejects.toMatchObject({
      code: "not_found",
      message: "The answer is about another member: nothing of it is shown. Retry. (other_member)",
    })
  })
})

describe("a number too long to be read exactly", () => {
  it("should be refused as a number, even when it looks the same, and read as a text", async () => {
    await expect(run("9007199254740992", { id: 9007199254740992 })).rejects.toMatchObject({ code: "not_found" })
    expect((await run("9007199254740993", { id: "9007199254740993" })).text).toContain("9007199254740993")
    await expect(run("9007199254740992", { id: "9007199254740993" })).rejects.toMatchObject({ code: "not_found" })
  })
})

describe("the declaration of an expectation", () => {
  const same = { kind: "same_id", refusal: "other_member", argument: "member", paths: ["id"] }
  it.each([
    ["a kind the engine does not know", { ...same, kind: "newer" }, "expect newer is not supported, or names no refusal of the function."],
    ["a refusal the function does not declare", { ...same, refusal: "nope" }, "expect same_id is not supported, or names no refusal of the function."],
    ["an argument the function does not take", { ...same, argument: "nope" }, "expect same_id compares nope, which must be a required text argument."],
    ["no path", { ...same, paths: [] }, "expect same_id needs at least one path."],
    ["a type without its text", { ...same, type: { path: "object" } }, "expect same_id type needs a path and the text expected."],
    ["non_empty without a path", { kind: "non_empty", refusal: "other_member" }, "expect non_empty needs a path."],
  ])("should refuse %s", (_name, expectation, message) => {
    expect(() => registerConnectors([withExpect(expectation)])).toThrow(`${getMember.name}: ${message}`)
  })
})
