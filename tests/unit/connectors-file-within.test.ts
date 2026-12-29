// @vitest-environment node
// Un fichier rendu dans un élément de liste sans place fixe (`output.file.within`, `file-encoded.ts`) : la déclaration, puis
// l'appel par son chemin réel sur un `fetch` simulé, sans base. Les cas communs de `connectors` (`file-cases`) s'y ajoutent à
// la montée de l'épingle.
import { randomUUID } from "crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { fileConnector, memoryMark } from "../factories/described-connector"

const { kept } = vi.hoisted(() => ({ kept: [] as string[] }))
vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async () => undefined,
  storeTransitFile: async (_db: unknown, _identity: unknown, file: { name: string; bytes: Uint8Array }) => {
    kept.push(Buffer.from(file.bytes).toString("utf8"))
    return { id: "6f0c2b9e-1d4a-4c3e-9b7f-2a8e5d1c0f34", name: file.name, mime: "text/csv", size: file.bytes.byteLength, expiresAt: "2026-10-22T09:12:34.567+00:00" }
  },
}))
vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => ({}),
}))

const WITHIN = [{ list: "result.steps", last: { type: "output" } }, { list: "content", last: { type: "table", role: "final" } }]

function connector(file: object = {}): ConnectorView {
  const base = fileConnector("crm")
  const output = { file: { from: "base64", within: WITHIN, path: "data", types: { csv: ["text/csv"] }, name: { template: "export-{export_id}.csv" }, ...file } }
  return { ...base, functions: base.functions.map((fn) => (fn.name === "crm.get_export" ? ({ ...fn, output } as unknown as ConnectorFunctionDefinition) : fn)) }
}

function declaration(file: object = {}): string {
  try {
    registerConnectors([connector(file)])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

/** Le refus de l'appel dont la réponse est `answer`, ou `null` si un fichier est gardé. */
async function call(answer: unknown): Promise<PlatformError | null> {
  expect(declaration()).toBe("declared")
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } }))
  const fn = findFunction(catalogFunctions(), "crm.get_export")
  const checked = fn && checkArguments(fn.schema, { export_id: 7 })
  if (!fn || !checked?.success) throw new Error("the function is not declared as expected")
  const fields = Object.fromEntries(connector().credential.map(({ name }) => [name, "x"]))
  const context = { db: {}, identity: {}, credential: { fields, settings: {}, mark: memoryMark() }, account: { id: randomUUID() }, origin: "https://acme.example.test" } as unknown as FunctionContext
  return Promise.resolve(fn.run(context, checked.data as never)).then(
    () => null,
    (error: unknown) => {
      if (error instanceof PlatformError) return error
      throw error
    },
  )
}

const encoded = (text: string) => Buffer.from(text).toString("base64")
const table = (text: string, role = "final") => ({ type: "table", role, data: encoded(text) })

beforeEach(() => {
  kept.length = 0
  vi.spyOn(console, "error").mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("a file in an element of a list whose place is not fixed", () => {
  it("should take the last matching element of the last matching step, whatever stands around it", async () => {
    const steps = [
      { type: "thought", content: [table("thought")] },
      { type: "output", content: [table("first output")] },
      { type: "output", content: [table("draft"), table("the file"), table("other role", "draft"), "table", null, { type: "text", text: "done" }] },
      { type: "usage" },
    ]
    expect(await call({ result: { steps } })).toBeNull()
    expect(kept).toEqual(["the file"])
  })

  it("should go back to the last step that leads to an element, when a text follows in a step of its own", async () => {
    const steps = [{ type: "output", content: [table("the file")] }, { type: "thought" }, { type: "output", content: [{ type: "text", text: "done" }] }, { type: "output" }]
    expect(await call({ result: { steps } })).toBeNull()
    expect(kept).toEqual(["the file"])
  })

  it.each([
    ["no element of the text asked", { result: { steps: [{ type: "output", content: [{ type: "text", text: "secret words" }] }] } }, "no type table, role final in content"],
    ["no step", { result: { steps: [] } }, "no type output in result.steps"],
    ["a list that is not one", { result: { steps: { type: "output" } } }, "no type output in result.steps"],
    ["an element without its field", { result: { steps: [{ type: "output", content: [{ type: "table", role: "final" }] }] } }, "data is empty"],
  ])("should refuse %s as a missing file, without a word of the answer", async (_case, answer, reason) => {
    const refusal = await call(answer)
    expect(refusal?.details).toMatchObject({ refusal: "file_missing" })
    expect(refusal?.message).toContain(reason)
    expect(refusal?.message).not.toContain("secret words")
    expect(kept).toEqual([])
  })
})

describe("the declaration of within", () => {
  it.each([
    ["url", { from: "url" }],
    ["json", { from: "json", types: undefined, name: { template: "export-{export_id}.json" } }],
    ["body", { from: "body", path: undefined }],
  ])("should be refused with from %s, by its code", (_from, file) => {
    expect(declaration(file)).toContain("file_within_source")
  })

  it.each([
    ["empty", []],
    ["five steps", Array(5).fill(WITHIN[0])],
    ["not a list", WITHIN[0]],
    ["a step without last", [{ list: "steps" }]],
    ["an empty last", [{ list: "steps", last: {} }]],
    ["a value that is not a text", [{ list: "steps", last: { rank: 1 } }]],
    ["an unknown key", [{ list: "steps", last: { type: "a" }, first: true }]],
    ["a path that is not one", [{ list: "steps..a", last: { type: "a" } }]],
  ])("should be refused when it is malformed: %s", (_case, within) => {
    expect(declaration({ within })).toContain("within must be one to 4 steps")
  })
})
