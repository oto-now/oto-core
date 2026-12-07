// @vitest-environment node
// Un fichier et ses métadonnées en un seul corps `multipart/related` (`request.multipart: "related"`, connecteurs et
// comptes, § Fichiers envoyés à un tiers) : sur un `fetch` simulé, sans base ni bucket, les fichiers de l'appelant
// simulés. Les cas communs avec la lib (`@otomata_tech/connectors/multipart-related-cases`, dépendance de développement
// épinglée à un commit), leurs frontières injectées : la requête envoyée (chemin, query, type du corps et corps exact),
// les fichiers consommés ; le refus d'un appel, rien d'envoyé ni de consommé ; les entrées que le schéma refuse ; les
// trois fonctions que la règle 30 refuse, avec leur code. Puis ce que les cas ne disent pas : une valeur inconnue de
// `multipart` refuse la fonction, une frontière qui paraît dans le contenu se tire de nouveau, le contenu ne part
// jamais au log, un type de fichier à saut de ligne n'ouvre pas d'en-tête.
import {
  connector,
  multipartRelatedCallRefusals,
  multipartRelatedCases,
  multipartRelatedRefusals,
  multipartRelatedRefusedFunctions,
  multipartRelatedRejectedInputs,
  multipartRelatedStore,
} from "@otomata_tech/connectors/multipart-related-cases"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { memoryTokens } from "../factories/described-connector"

type Stored = { name: string; type: string; text: string; page?: true }

const state = vi.hoisted(() => ({ boundaries: [] as string[], drawn: 0, consumed: [] as string[], extra: {} as Record<string, Stored> }))

vi.mock("../../packages/plateforme/server/connectors/boundary", () => ({
  drawBoundary: () => {
    state.drawn += 1
    const next = state.boundaries.shift()
    if (next === undefined) throw new Error("no boundary left to draw")
    return next
  },
}))

vi.mock("../../packages/plateforme/server/files/caller-file", () => ({
  readCallerBytes: async (_db: unknown, _identity: unknown, id: unknown) => {
    const known = typeof id === "string" && Object.hasOwn(multipartRelatedStore, id) ? multipartRelatedStore[id] : undefined
    const stored = typeof id === "string" ? (state.extra[id] ?? known) : undefined
    if (!stored) throw new PlatformError("not_found", "Unknown file.")
    const bytes = new TextEncoder().encode(stored.text)
    return { id, name: stored.name, mime: stored.type, size: bytes.length, bytes, attached: stored.page === true }
  },
}))

vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async (_db: unknown, _identity: unknown, id: string) => {
    state.consumed.push(id)
  },
}))

const BASE = "https://api.example.test"

type Sent = { url: URL; method: string | undefined; headers: Record<string, string>; body: string }

/** Le `fetch` simulé : chaque requête gardée, son corps relu en UTF-8 ; une réponse `{ id: "d-1" }`. */
function recorder(): { sent: Sent[]; fetcher: ReturnType<typeof vi.fn<Fetch>> } {
  const sent: Sent[] = []
  const fetcher = vi.fn<Fetch>(async (input, init) => {
    const body = init?.body
    const text = body instanceof Uint8Array ? Buffer.from(body).toString("utf8") : String(body)
    sent.push({ url: new URL(String(input)), method: init?.method, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: text })
    return new Response(JSON.stringify({ id: "d-1" }), { status: 200, headers: { "content-type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetcher)
  return { sent, fetcher }
}

/** Le nom sous lequel `call` sert une fonction qui engage. */
const served = (fn: ConnectorFunctionDefinition): string => (fn.act ? fn.name.replace(/^multipart_related_cases\./, "multipart_related_cases_act.") : fn.name)

/** Appelle une fonction déclarée comme `call` : arguments contrôlés, puis `run` ; sinon le refus du contrôle. */
async function call(fn: ConnectorFunctionDefinition, input: Record<string, unknown>): Promise<{ refused: unknown }> {
  const declared = findFunction(catalogFunctions(), served(fn))
  if (!declared) throw new Error(`${fn.name} is not declared`)
  const checked = checkArguments(declared.schema, structuredClone(input))
  if (!checked.success) return { refused: checked.issues }
  const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens() }
  // Le moteur ne lit du contexte que le compte, son secret et les fichiers de l'appelant (simulés) : le reste ne sert pas.
  const context = { db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext
  // `run` prend les arguments que le contrôle a rendus, dont le type est celui du schéma déclaré, inconnu ici.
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

const [uploadDocument] = connector.functions

beforeEach(() => {
  state.boundaries = []
  state.drawn = 0
  state.consumed = []
  state.extra = {}
})

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the shared multipart/related cases", () => {
  beforeEach(() => {
    registerConnectors([connector])
  })

  it("should declare the connector of the shared cases", () => {
    expect(multipartRelatedCases.length).toBeGreaterThanOrEqual(5)
    expect(connector.functions.every((fn) => findFunction(catalogFunctions(), served(fn)) !== undefined)).toBe(true)
  })

  it.each(multipartRelatedCases.filter((one) => one.refusal === undefined).map((one) => [one.name, one] as const))("%s", async (_name, one) => {
    const { sent } = recorder()
    state.boundaries = one.boundary === undefined ? [] : [one.boundary]
    const messages = vi.spyOn(console, "error")
    expect(await call(one.function, one.input)).toEqual({ refused: null })
    expect(state.boundaries).toEqual([])
    expect(sent).toHaveLength(1)
    const [request] = sent
    expect(request.method).toBe(one.function.request.method)
    expect(`${request.url.origin}${request.url.pathname}`).toBe(`${BASE}${one.request?.path}`)
    expect([...request.url.searchParams]).toEqual(one.request?.query)
    expect(request.headers).toMatchObject(one.request?.headers ?? {})
    expect(request.headers["content-type"]).toBe(one.request?.contentType)
    expect(request.body).toBe(one.request?.body)
    expect(state.consumed).toEqual(one.consumed)
    expect(messages).not.toHaveBeenCalled()
  })

  it.each(multipartRelatedCases.filter((one) => one.refusal !== undefined).map((one) => [one.name, one] as const))("%s: refused before anything is sent", async (_name, one) => {
    const { fetcher } = recorder()
    const error = await refusal(call(one.function, one.input))
    expect(error.code).toBe(one.refusal)
    expect(error.message.startsWith(`${one.function.name}: `)).toBe(true)
    expect(error.message.endsWith("Nothing was sent.")).toBe(true)
    expect(fetcher).not.toHaveBeenCalled()
    expect(state.consumed).toEqual([])
  })

  it("should name the call refusal of the lib, with a case", () => {
    expect(new Set(multipartRelatedCases.flatMap((one) => (one.refusal ? [one.refusal] : [])))).toEqual(new Set(multipartRelatedCallRefusals))
  })

  it.each(multipartRelatedRejectedInputs.map((one) => [one.name, one] as const))("%s: refused by the schema, nothing sent", async (_name, one) => {
    const { fetcher } = recorder()
    expect((await call(one.function, one.input)).refused).not.toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe("the shared refused multipart/related functions (registerConnectors)", () => {
  it("should name the three refusals of rule 30, each with a refused function", () => {
    expect(multipartRelatedRefusals).toHaveLength(3)
    expect(new Set(multipartRelatedRefusedFunctions.map((one) => one.refusal))).toEqual(new Set(multipartRelatedRefusals))
  })

  it.each(multipartRelatedRefusedFunctions.map((one) => [one.name, one] as const))("%s", (_name, one) => {
    const message = refusedWith({ ...connector, functions: [one.function] })
    expect(message.startsWith(`${one.function.name}: request.multipart`)).toBe(true)
    expect(message.endsWith(`(${one.refusal}).`)).toBe(true)
  })

  it("should refuse a multipart value the package does not send, rather than send a form", () => {
    const mixed = { multipart: "mixed" } as unknown as Pick<ConnectorFunctionDefinition["request"], "multipart">
    const unknown: ConnectorFunctionDefinition = { ...uploadDocument, request: { ...uploadDocument.request, ...mixed } }
    expect(refusedWith({ ...connector, functions: [unknown] })).toBe(
      'multipart_related_cases.upload_document: unknown request.multipart "mixed": this package only sends "related", so the function is refused, not sent as a form.',
    )
  })
})

describe("the body of a multipart/related call", () => {
  beforeEach(() => {
    registerConnectors([connector])
  })

  it("should draw a boundary again when it occurs in the metadata or in the file", async () => {
    const { sent } = recorder()
    state.boundaries = ["union", "Meeting", "b-ok"]
    await call(uploadDocument, { file: "t-notes", name: "Réunion.txt" })
    expect(state.drawn).toBe(3)
    expect(sent[0].headers["content-type"]).toBe('multipart/related; boundary=b-ok; type="application/json"')
    expect(sent[0].body.startsWith("--b-ok\r\n")).toBe(true)
    expect(sent[0].body.endsWith("\r\n--b-ok--\r\n")).toBe(true)
  })

  it("should never write the metadata nor the content of the file to the log, and keep the file after a refusal", async () => {
    const { fetcher } = recorder()
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: "bad" }), { status: 400, headers: { "content-type": "application/json" } }))
    const logged = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")]
    for (const spy of logged) spy.mockImplementation(() => undefined)
    state.boundaries = ["b-1"]
    await refusal(call(uploadDocument, { file: "t-report", name: "Secret name.pdf" }))
    const text = logged.flatMap((spy) => spy.mock.calls.map((one) => one.map(String).join(" "))).join("\n")
    expect(text).not.toMatch(/Secret|report|PDF/)
    expect(state.consumed).toEqual([])
  })

  it("should send nothing when the type of the file holds a line break", async () => {
    const { fetcher } = recorder()
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    state.extra = { "t-bad": { name: "bad.txt", type: "text/plain\r\nX-Injected: 1", text: "content" } }
    state.boundaries = ["b-1"]
    await expect(call(uploadDocument, { file: "t-bad", name: "bad.txt" })).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
    expect(state.consumed).toEqual([])
  })
})
