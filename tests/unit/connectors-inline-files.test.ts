// @vitest-environment node
// Le fichier encodé dans un corps JSON (`request.inlineFiles`, connecteurs et comptes, § Fichiers dans un corps JSON) :
// sur un `fetch` simulé, sans base ni bucket, les fichiers de l'appelant simulés. Les cas communs avec la lib
// (`@otomata_tech/connectors/inline-file-cases`) : la requête envoyée, les fichiers consommés, les deux refus d'un appel,
// les entrées que le schéma refuse, les fonctions que la règle 29 refuse avec leur code. Puis ce que l'épingle ne dit pas
// encore : le texte placé devant les fichiers (`first`), ses refus, une clé inconnue, un envoi refusé qui ne consomme rien.
import {
  connector,
  inlineFileCallRefusals,
  inlineFileCases,
  inlineFileRefusedFunctions,
  inlineFileRejectedInputs,
  inlineFileStore,
} from "@otomata_tech/connectors/inline-file-cases"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition, ConnectorInlineFiles } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { memoryTokens } from "../factories/described-connector"

const state = vi.hoisted(() => ({ consumed: [] as string[], reads: [] as unknown[] }))

const storedFile = (id: unknown) => {
  const stored = typeof id === "string" && Object.hasOwn(inlineFileStore, id) ? inlineFileStore[id] : undefined
  if (!stored) throw new PlatformError("not_found", "Unknown file.")
  return { id: String(id), stored, bytes: new TextEncoder().encode(stored.text) }
}

vi.mock("../../packages/plateforme/server/files/caller-file", () => ({
  callerFile: async (_db: unknown, _identity: unknown, id: unknown) => {
    const { stored, bytes } = storedFile(id)
    return { id, name: stored.name, size: bytes.length, mime: stored.type }
  },
  readCallerBytes: async (_db: unknown, _identity: unknown, id: unknown) => {
    state.reads.push(id)
    const { stored, bytes } = storedFile(id)
    return { id, name: stored.name, mime: stored.type, size: bytes.length, bytes, attached: stored.page === true }
  },
}))

vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async (_db: unknown, _identity: unknown, id: string) => {
    state.consumed.push(id)
  },
}))

const BASE = "https://api.example.test/v1"

/** Le `fetch` simulé : une réponse JSON au statut donné. */
function recorder(status = 200): ReturnType<typeof vi.fn<Fetch>> {
  const fetcher = vi.fn<Fetch>(async () => new Response(JSON.stringify({ id: "d-1" }), { status, headers: { "content-type": "application/json" } }))
  vi.stubGlobal("fetch", fetcher)
  return fetcher
}

function sentBy(fetcher: ReturnType<typeof recorder>): { url: URL; headers: Record<string, string>; body: unknown } {
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [input, init] = fetcher.mock.calls[0]
  return { url: new URL(String(input)), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) }
}

/** Appelle une fonction déclarée comme `call` : arguments contrôlés, puis `run` ; sinon le refus du contrôle. */
async function call(fn: ConnectorFunctionDefinition, input: Readonly<Record<string, unknown>>): Promise<{ refused: unknown }> {
  const declared = findFunction(catalogFunctions(), fn.act ? fn.name.replace(".", "_act.") : fn.name)
  if (!declared) throw new Error(`${fn.name} is not declared`)
  const checked = checkArguments(declared.schema, structuredClone(input))
  if (!checked.success) return { refused: checked.issues }
  const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens() }
  // Le moteur ne lit du contexte que le compte, son secret et les fichiers de l'appelant (simulés) : le reste ne sert pas.
  const context = { db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext
  await declared.run(context, checked.data as never)
  return { refused: null }
}

async function refusal(work: Promise<unknown>): Promise<PlatformError> {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

/** Le message du refus de `registerConnectors` pour cette seule fonction, ou `"declared"`. */
function verdict(fn: ConnectorFunctionDefinition): string {
  try {
    registerConnectors([{ ...connector, functions: [fn] }])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

const CALL_REFUSALS = {
  file_too_large: { code: "too_large", refusal: "file_too_large" },
  file_type_refused: { code: "invalid_arguments", refusal: "file_type_refused" },
  not_found: { code: "not_found", refusal: undefined },
} as const

beforeEach(() => {
  state.consumed = []
  state.reads = []
})

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the shared inline file cases", () => {
  beforeEach(() => {
    registerConnectors([connector])
  })

  it.each(inlineFileCases.filter((one) => one.request !== undefined).map((one) => [one.name, one] as const))("%s", async (_name, one) => {
    const fetcher = recorder()
    expect(await call(one.function, one.input)).toEqual({ refused: null })
    const { url, headers, body } = sentBy(fetcher)
    expect(`${url.origin}${url.pathname}`).toBe(`${BASE}${one.request?.path}`)
    expect([...url.searchParams]).toEqual(one.request?.query)
    expect(headers).toMatchObject(one.request?.headers ?? {})
    expect(body).toEqual(one.request?.body)
    expect(state.consumed).toEqual(one.consumed)
  })

  it.each(inlineFileCases.filter((one) => one.refusal !== undefined).map((one) => [one.name, one] as const))("%s: refused before anything is sent", async (_name, one) => {
    const fetcher = recorder()
    const error = await refusal(call(one.function, one.input))
    expect({ code: error.code, refusal: error.details?.refusal }).toEqual(one.refusal && CALL_REFUSALS[one.refusal])
    expect(error.message.endsWith("Nothing was sent.")).toBe(true)
    expect(fetcher).not.toHaveBeenCalled()
    expect(state).toEqual({ consumed: [], reads: [] })
  })

  it("should know the refusals of a call the lib names", () => {
    expect(Object.keys(CALL_REFUSALS)).toEqual(expect.arrayContaining([...inlineFileCallRefusals]))
  })

  it.each(inlineFileRejectedInputs.map((one) => [one.name, one] as const))("%s: refused by the schema, nothing sent", async (_name, one) => {
    const fetcher = recorder()
    expect((await call(one.function, one.input)).refused).not.toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("should consume nothing and write no content to the log when the third party refuses", async () => {
    recorder(400)
    const logged = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")]
    for (const spy of logged) spy.mockImplementation(() => undefined)
    const [one] = inlineFileCases
    await refusal(call(one.function, one.input))
    expect(state.consumed).toEqual([])
    expect(logged.flatMap((spy) => spy.mock.calls).join("\n")).not.toMatch(/PDF|JVBER|report/)
  })
})

describe("the shared refused inline files (registerConnectors)", () => {
  it.each(inlineFileRefusedFunctions.map((one) => [one.name, one] as const))("%s", (_name, one) => {
    expect(verdict(one.function)).toMatch(new RegExp(`^${one.function.name}: request\\.inlineFiles .*\\(${one.refusal}\\)\\.$`))
  })
})

type Inline = ConnectorInlineFiles[string]

/** Une question, puis des documents, dans une même liste. */
const FIRST = { argument: "question", item: { type: "text", text: "{value}" } }
function asking(change: { inline?: Partial<Inline> & Record<string, unknown>; schema?: Record<string, unknown>; request?: Partial<ConnectorFunctionDefinition["request"]> } = {}): ConnectorFunctionDefinition {
  const [model] = connector.functions
  return {
    ...model,
    name: "inline_file_cases.describe_files",
    description: "Ask one question about several documents.",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["question", "documents"],
      properties: { question: { type: "string" }, documents: { type: "array", minItems: 1, maxItems: 3, items: { type: "string" } } },
      ...change.schema,
    },
    examples: [{ title: "Two documents", input: { question: "What changed?", documents: ["t-notes", "p-terms"] } }],
    request: {
      method: "POST",
      path: "/questions",
      pathParams: [],
      query: {},
      headers: {},
      body: { input: "documents" },
      inlineFiles: { documents: { item: { type: "document", mime_type: "{type}", data: "{base64}" }, first: FIRST, maxBytes: 40, ...change.inline } },
      ...change.request,
    },
  }
}

describe("a text before the files (first)", () => {
  it("should send the text as it is, then each file in the order given, and consume the transit file only", async () => {
    const fn = asking()
    expect(verdict(fn)).toBe("declared")
    const fetcher = recorder()
    await call(fn, { question: "What changed in {name}?", documents: ["t-notes", "p-terms"] })
    expect(sentBy(fetcher).body).toEqual({
      input: [
        { type: "text", text: "What changed in {name}?" },
        { type: "document", mime_type: "text/plain", data: "TWVldGluZyBub3Rlczogw6k=" },
        { type: "document", mime_type: "application/pdf", data: "JVBERi0xLjQgdGVybXMu" },
      ],
    })
    expect(state.consumed).toEqual(["t-notes"])
  })

  it.each([
    ["a text not required", asking({ schema: { required: ["documents"] } })],
    ["files not required", asking({ schema: { required: ["question"] } })],
    ["no {value}", asking({ inline: { first: { ...FIRST, item: { type: "text" } } } })],
    ["{value} twice", asking({ inline: { first: { ...FIRST, item: { a: "{value}", b: "{value}" } } } })],
    ["{value} in a longer text", asking({ inline: { first: { ...FIRST, item: { text: "Question: {value}" } } } })],
    ["a marker of a file", asking({ inline: { first: { ...FIRST, item: { text: "{value}", name: "{name}" } } } })],
  ])("should refuse %s", (_name, fn) => {
    expect(verdict(fn)).toMatch(/\(inline_file_first\)\.$/)
  })

  it("should refuse a text placed twice and a field this package does not execute", () => {
    expect(verdict(asking({ request: { query: { q: "question" } } }))).toBe(
      "inline_file_cases.describe_files: argument question of request.inlineFiles is placed elsewhere or encoded: its only place is the body.",
    )
    expect(verdict(asking({ inline: { last: FIRST } }))).toBe(
      "inline_file_cases.describe_files: request.inlineFiles documents: unknown field last: this package does not execute it, so the function is refused.",
    )
  })
})

describe("the types the third party takes, and the bound of a call", () => {
  const inline = { types: ["text/plain", "application/pdf"] }

  it("should refuse a file of another type before anything is read or sent, without its name", async () => {
    const fn = asking({ inline })
    expect(verdict(fn)).toBe("declared")
    const fetcher = recorder()
    const error = await refusal(call(fn, { question: "What changed?", documents: ["t-notes", "t-table"] }))
    expect({ code: error.code, refusal: error.details?.refusal, message: error.message }).toEqual({
      ...CALL_REFUSALS.file_type_refused,
      message: "inline_file_cases.describe_files: documents takes text/plain, application/pdf only, not text/csv. Nothing was sent.",
    })
    expect(fetcher).not.toHaveBeenCalled()
    expect(state).toEqual({ consumed: [], reads: [] })
    await call(fn, { question: "What changed?", documents: ["t-notes", "p-terms"] })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([[[]], [["image"]], ["image/png"]])("should refuse the malformed types %j", (types) => {
    expect(verdict(asking({ inline: { types: types as string[] } }))).toContain("types, when given, as a list of MIME types")
  })

  it("should bound the arguments of a function together", () => {
    const { schema, request } = asking()
    const properties = { ...(schema.properties as object), other: { type: "string" } }
    const both = (maxBytes: number) =>
      asking({
        schema: { properties },
        request: { body: { input: "documents", other: "other" }, inlineFiles: { ...request.inlineFiles, other: { item: { data: "{base64}" }, maxBytes } } },
      })
    expect(verdict(both(26_214_400 - 40))).toBe("declared")
    expect(verdict(both(26_214_400 - 39))).toMatch(/total 26214400 \(25 MiB\) at most \(inline_file_max_bytes\)\.$/)
  })
})
