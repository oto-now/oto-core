// @vitest-environment node
// Garder des clés d'un objet embarqué (`output.keep`, connecteurs et comptes, § Moteur des connecteurs décrits) : une
// liste blanche à chemin, qui refuse l'appel quand l'objet manque ou n'en est pas un ; sur un `fetch` simulé, sans base.
// Les cas communs avec la lib (`connectors/_cases/keep.yaml`), copiés (`tests/factories/keep-cases.ts`) en attendant
// `@otomata_tech/connectors/keep-cases` : chaque cas par le chemin réel d'appel d'une fonction décrite, chaque sortie
// refusée contre `registerConnectors`, avec le code de la règle 32 de la fabrique.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition, ConnectorFunctionDefinition, ConnectorOutput } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { memoryTokens } from "../factories/described-connector"
import { connector, getInvoice, keepAnswerRefusals, keepCases, keepRefusals, keepRefusedOutputs } from "../factories/keep-cases"

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

/** Appelle une fonction décrite déclarée comme l'assistant : arguments contrôlés, puis `run`, sur la réponse simulée. */
async function run(name: string, args: Record<string, unknown>, answer: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn<Fetch>(async () => json(answer)),
  )
  const fn = findFunction(catalogFunctions(), name)
  if (!fn) throw new Error(`${name} is not declared`)
  const checked = checkArguments(fn.schema, args)
  if (!checked.success) throw new Error("invalid test arguments")
  const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens() }
  return fn.run({ db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext, checked.data as never)
}

/** Le refus de l'appel ; un appel servi fait échouer l'essai. */
async function refusal(name: string, args: Record<string, unknown>, answer: unknown): Promise<PlatformError> {
  const error: unknown = await run(name, args, answer).then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error("the call was not refused")
  return error
}

/** Le message du refus de `registerConnectors`, ou `"declared"`. */
function refusedWith(definition: ConnectorDefinition): string {
  try {
    registerConnectors([definition])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

/** Le connecteur des cas dont `get_invoice` porte ces changements. */
const withInvoice = (change: Partial<ConnectorFunctionDefinition>): ConnectorDefinition => ({
  ...connector,
  functions: connector.functions.map((fn) => (fn.name === getInvoice.name ? { ...fn, ...change } : fn)),
})
const withOutput = (output: unknown): ConnectorDefinition => withInvoice({ output: output as ConnectorOutput })

let logged: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
})

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the shared keep cases", () => {
  beforeEach(() => {
    registerConnectors([connector])
  })

  it("should cover served answers and both refusals", () => {
    expect(keepCases.some((one) => "shaped" in one)).toBe(true)
    expect(new Set(keepCases.flatMap((one) => ("refusal" in one ? [one.refusal] : [])))).toEqual(new Set(keepAnswerRefusals))
  })

  it.each(keepCases.map((one) => [one.name, one] as const))("%s", async (_name, one) => {
    const input = one.function.examples[0].input
    if ("refusal" in one) {
      const error = await refusal(one.function.name, input, one.answer)
      expect(error.code).toBe("upstream_error")
      expect(error.message).toContain(`(${one.refusal})`)
      expect(`${error.message}${JSON.stringify(error.details)}${JSON.stringify(logged.mock.calls)}`).not.toMatch(/Ada|Grace|1990|p-1|u-1/)
      return
    }
    const output = await run(one.function.name, input, one.answer)
    if (one.function.output?.items !== undefined) {
      const items = one.shaped as unknown[]
      expect(output.data).toEqual({ items, next_cursor: null, pages: 1 })
      expect(output.text.split("\n").slice(1)).toEqual(items.map((item) => `- ${JSON.stringify(item)}`))
    } else if (one.shaped === null) {
      expect(output.data).toEqual({})
    } else {
      expect(output.data).toEqual(one.shaped)
      expect(output.text).toBe(`${one.function.name}:\n${JSON.stringify(one.shaped)}`)
    }
  })

  it.todo("should play the keep cases of @otomata_tech/connectors/keep-cases, shared with the Python lib, once the connectors pin brings them")
})

describe("a refused answer", () => {
  const renamed = { id: "i-1", client: { id: "p-1", first_name: "Ada" } }

  it("should tell the assistant of a read not to call again", async () => {
    registerConnectors([connector])
    const error = await refusal(getInvoice.name, { id: "i-1" }, renamed)
    expect(error.message).toBe(
      'Keep cases sent an answer whose "patient" is missing, so it is withheld (keep_path_missing). Calling again will not help: the description of this function no longer matches the service.',
    )
    expect(error.details?.may_be_done).toBeUndefined()
  })

  it("should tell the assistant of a write that the action may have been carried out", async () => {
    registerConnectors([withInvoice({ class: "write", request: { ...getInvoice.request, method: "POST" } })])
    const error = await refusal(getInvoice.name, { id: "i-1" }, renamed)
    expect(error.message).toContain("(keep_path_missing): the action MAY have been carried out. Do not call again before checking")
    expect(error.details).toEqual({ may_be_done: true })
  })
})

describe("the shared refused keep outputs (registerConnectors)", () => {
  it("should name the five refusals of rule 32", () => {
    expect(new Set(keepRefusedOutputs.map((one) => one.refusal))).toEqual(new Set(keepRefusals))
  })

  it.each(keepRefusedOutputs.map((one) => [one.name, one] as const))("%s", (_name, one) => {
    const message = refusedWith(withOutput(one.output))
    expect(message.startsWith(`${getInvoice.name}: output.keep ${JSON.stringify(one.path)} `)).toBe(true)
    expect(message.endsWith(`(${one.refusal}).`)).toBe(true)
  })

  it.each([
    ["not a table", { keep: ["patient"] }, "output.keep must map at least one path to the keys it keeps."],
    ["an empty table", { keep: {} }, "output.keep must map at least one path to the keys it keeps."],
    ["keys that are not a list", { keep: { patient: "id" } }, 'output.keep "patient" must list at least one key, each once.'],
    ["no key", { keep: { patient: [] } }, 'output.keep "patient" must list at least one key, each once.'],
    ["a key twice", { keep: { patient: ["id", "id"] } }, 'output.keep "patient" must list at least one key, each once.'],
    ["a key that is not a text", { keep: { patient: [7] } }, 'output.keep "patient" keeps 7, which is not a key of the object: non-empty, without a dot (keep_key_malformed).'],
    ["an empty keepOptional", { keep: { patient: ["id"] }, keepOptional: [] }, "output.keepOptional must be a non-empty list of distinct paths."],
    ["keepOptional without keep", { keepOptional: ["patient"] }, 'output.keep "patient" is optional but not a path of keep (keep_optional_unknown).'],
    ["a projection that is not a list", { keep: { patient: ["id"] }, keepOptional: ["patient"], projection: "patient" }, 'output.keep "patient" is optional: it needs output.projection and a path of the first level (keep_optional_unprojected).'],
  ])("should refuse %s", (_name, output, message) => {
    expect(refusedWith(withOutput(output))).toBe(`${getInvoice.name}: ${message}`)
  })
})
