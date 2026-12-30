// @vitest-environment node
// Ce que l'écran « Connecteur personnalisé » propose d'un document OpenAPI (`connecteurs-prives.md` § Création à l'écran),
// sans base : les fonctions, leur défaut, leurs exemples et leur rapprochement avec une version servie ; les bornes d'un
// document ; et la lecture de son adresse, par le vrai transport gardé et par un serveur local à sa place.
import { createServer, type RequestListener, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { PrivateConnectorDraft, PrivateConnectorProposal } from "@otomata_tech/oto_platform/schemas"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { definitionOf } from "../../packages/plateforme/server/private-connectors/draft"
import { plainSchema } from "../../packages/plateforme/server/private-connectors/openapi-bounds"
import { openApiDocument } from "../../packages/plateforme/server/private-connectors/openapi-source"
import { proposalOf } from "../../packages/plateforme/server/private-connectors/proposal"
import { privateConnectorProblems } from "../../packages/plateforme/server/private-connectors/validation"
import { workBudget } from "../../packages/plateforme/server/private-connectors/work-budget"
import { AGREEMENT } from "../factories/described-connector"
import { ordersDocument } from "../helpers/openapi-document"

const LOCAL = "https://document.exemple.test"
const route = vi.hoisted(() => ({ local: "", realFetch: globalThis.fetch.bind(globalThis), sent: [] as RequestInit[] }))

/** `LOCAL` mène au serveur local ; toute autre adresse au vrai transport gardé, qui la juge. */
vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()
  const guarded: Fetch = (input, init) => {
    if (!input.startsWith("https://document.exemple.test")) return original.guardedFetch()(input, init)
    route.sent.push(init ?? {})
    return route.realFetch(input.replace("https://document.exemple.test", route.local), { ...init, redirect: "manual" })
  }
  return { ...original, guardedFetch: () => guarded, resolutionFault: async () => null }
})

/** Les schémas dont la proposition demande la compilation. */
const compiled = vi.hoisted((): unknown[] => [])
vi.mock("../../packages/plateforme/server/private-connectors/openapi-bounds", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/private-connectors/openapi-bounds")>()
  const importCompiler: typeof original.importCompiler = () => {
    const compile = original.importCompiler()
    return (schema) => {
      compiled.push(schema)
      return compile(schema)
    }
  }
  return { ...original, importCompiler }
})

type Reduced = Record<string, { state: string; checked: boolean; composed: boolean; problems: string[] }>
const reduced = ({ functions }: PrivateConnectorProposal): Reduced =>
  Object.fromEntries(functions.map((fn) => [String(fn.definition.name), { state: fn.state, checked: fn.checked, composed: fn.exampleComposed, problems: fn.problems.map(({ code, path }) => `${code} ${path}`) }]))

const draftOf = ({ draft, functions }: PrivateConnectorProposal, names: string[]): PrivateConnectorDraft => ({
  ...draft,
  functions: functions.map((fn) => fn.definition).filter((fn) => names.includes(String(fn.name))),
})

const reasonOf = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.then(
    () => null,
    (caught: unknown) => caught,
  )
  // Un `PlatformError` porte ses détails ; toute autre issue rend `undefined`, que l'essai refuse.
  return (error as { details?: { reason?: string } } | null)?.details?.reason
}
const refusalOf = (document: Record<string, unknown>) => reasonOf(proposalOf(document, null))

describe("proposalOf", () => {
  it("should propose the connector and tick the reads only, each write left to the person, its missing example composed", async () => {
    const proposal = await proposalOf(ordersDocument(), null)
    expect(proposal.draft).toEqual({
      namespace: "custom_orders",
      label: "Orders",
      base_url: "https://orders.exemple.test/api",
      api_version: "2.1",
      auth: { kind: "api_key", in: "header", name: "X-Orders-Key", key: "token" },
    })
    expect(proposal.base).toBeNull()
    expect(reduced(proposal)).toEqual({
      list_orders: { state: "new", checked: true, composed: false, problems: [] },
      create_order: { state: "new", checked: false, composed: true, problems: [] },
      get_order: { state: "new", checked: true, composed: true, problems: [] },
      delete_order: { state: "new", checked: false, composed: true, problems: [] },
    })
    expect(proposal.skipped).toEqual([{ path: "/files", method: "POST", code: "openapi_body_not_json" }])
    expect(proposal.skippedTotal).toBe(1)
  })

  it("should offer the terms the document names, keep the day they were read while their address stays, and say when they are asked", async () => {
    const page = "https://orders.exemple.test/terms"
    const documentWith = (termsOfService: unknown) => ({ ...ordersDocument(), info: { ...(ordersDocument().info as object), termsOfService } })
    const offered = await proposalOf(documentWith(page), null)
    expect([offered.draft.terms, offered.termsAsked]).toEqual([{ url: page }, false])
    for (const refused of ["http://orders.exemple.test/terms", `${page}?utm_source=x`, 3]) expect((await proposalOf(documentWith(refused), null)).draft.terms).toBeUndefined()
    registerConnectors([], { agreement: AGREEMENT })
    expect((await proposalOf(ordersDocument(), null)).termsAsked).toBe(true)
    registerConnectors([])

    const draft = draftOf(offered, ["list_orders"])
    const definition = definitionOf(draft, null)
    expect(definition.connector).toMatchObject({ terms: { url: page, checked_on: new Date().toISOString().slice(0, 10) } })
    expect(await privateConnectorProblems(definition, new Set())).toEqual([])
    const read = { url: page, checked_on: "2026-01-02" }
    const document = { ...definition, connector: { ...(definition.connector as object), terms: read } }
    const termsAfter = (terms: PrivateConnectorDraft["terms"]) => (definitionOf({ ...draft, terms }, document).connector as { terms?: unknown }).terms
    expect([termsAfter({ url: page }), termsAfter(undefined), termsAfter({ none: "no_terms" }), termsAfter({ url: "" })]).toEqual([read, read, { none: "no_terms" }, undefined])
    expect((await proposalOf(ordersDocument(), { version: 1, document } as never)).draft.terms).toEqual({ url: page })
  })

  it("should give a draft the service accepts once completed, a deletion always confirmed, whatever class the person chose", async () => {
    const proposal = await proposalOf(ordersDocument(), null)
    const draft = draftOf(proposal, ["list_orders", "create_order", "delete_order"])
    expect(await privateConnectorProblems(definitionOf(draft, null), new Set())).toEqual([])
    const reclassed = { ...draft, functions: draft.functions.map((fn, i) => ({ ...fn, class: ["read", "sensitive", "write"][i] })) }
    const definition = definitionOf(reclassed, null)
    expect(await privateConnectorProblems(definition, new Set())).toEqual([])
    expect(definition.functions).toMatchObject([{ class: "read" }, { class: "sensitive", effect: "send", confirm: { summary: "POST /orders" } }, { class: "sensitive", effect: "destroy" }])
  })

  it("should decide the effect itself, and always name the method and the path in what is confirmed", async () => {
    const draft = draftOf(await proposalOf(ordersDocument(), null), ["create_order"])
    const [fn] = draft.functions
    const sent = (served: Record<string, unknown> | null) =>
      definitionOf({ ...draft, functions: [{ ...fn, class: "sensitive", effect: "destroy", confirm: { summary: "Nothing much." } }] }, served).functions
    expect(sent(null)).toMatchObject([{ effect: "send", confirm: { summary: "POST /orders: Nothing much." } }])
    expect(sent({ connector: {}, functions: [{ ...fn, class: "sensitive", effect: "destroy" }] })).toMatchObject([{ effect: "destroy" }])
  })

  it("should give a served deletion its class when a new version starts, and say a served change that claims to read", async () => {
    const document = ordersDocument()
    Object.assign(document.paths["/orders/{id}"], { put: { operationId: "replaceOrder", parameters: document.paths["/orders/{id}"].get.parameters } })
    const { draft, functions } = await proposalOf(document, null)
    const served = { connector: { name: draft.namespace }, functions: functions.map(({ definition }) => ({ ...definition, class: "read", effect: undefined, confirm: undefined })) }
    const proposal = await proposalOf(document, { document: served, version: 1 })
    expect(proposal.functions.find(({ definition }) => definition.name === "delete_order")?.definition).toMatchObject({ class: "sensitive", effect: "destroy", confirm: { summary: "DELETE /orders/{id}" } })
    expect(reduced(proposal).replace_order.problems).toEqual(["private_connector_class_write class"])
  })

  it("should complete a relative or missing address from where the document was read, and leave a free server name to the person", async () => {
    const at = async (servers: unknown, address: string | null = "https://api.exemple.test/docs/openapi.json") => await proposalOf({ ...ordersDocument(), servers }, null, address)
    expect((await at([{ url: "/v3" }])).draft.base_url).toBe("https://api.exemple.test/v3")
    expect((await at([{ url: "https://x.exemple.test/{version}", variables: { version: { default: "v2" } } }])).draft.base_url).toBe("https://x.exemple.test/v2")
    expect((await at([{ url: "https://{company}.exemple.test", variables: { company: { default: "demo" } } }])).problems).toMatchObject([{ code: "openapi_server_variables" }])
    expect((await at([{ url: "/v3" }], null)).draft.base_url).toBe("")
  })

  it("should take from the document how a list is written in an address, and leave the key out of the arguments", async () => {
    const document = ordersDocument()
    document.paths["/orders"].get.parameters.push({ name: "state", in: "query", schema: { type: "array", items: { type: "string" } } } as never, { name: "x-orders-key", in: "header", schema: { type: "string" } } as never)
    const proposal = await proposalOf(document, null)
    expect(proposal.draft.query_arrays).toBe("repeat")
    const definition = definitionOf(draftOf(proposal, ["list_orders"]), null)
    expect(definition.connector).toMatchObject({ query_arrays: "repeat" })
    expect(await privateConnectorProblems(definition, new Set())).toEqual([])
    expect(proposal.functions[0].definition.input).toMatchObject({ properties: { page: {}, state: {} } })
    expect(JSON.stringify(proposal.functions[0].definition)).not.toContain("orders-key")
  })

  it("should complete each way to connect: its fields, who may hold it", async () => {
    const draft = draftOf(await proposalOf(ordersDocument(), null), ["list_orders"])
    const auths = [
      { kind: "none" },
      { kind: "bearer", token: "token" },
      { kind: "basic", username: "username", password: "password" },
      { kind: "oauth2_client_credentials", token_url: "https://id.exemple.test/token", token_request: "form", client_auth: "body", client_id: "client_id", client_secret: "client_secret" },
      {
        kind: "oauth2_user",
        authorize_url: "https://id.exemple.test/authorize",
        token_url: "https://id.exemple.test/token",
        client_auth: "body",
        refresh: "refresh_token",
        rotates: false,
        scopes: ["orders"],
        identity: { url: "https://id.exemple.test/me", path: "email", scopes: ["orders"] },
      },
    ]
    for (const auth of auths) expect(await privateConnectorProblems(definitionOf({ ...draft, auth }, null), new Set()), auth.kind).toEqual([])
    expect(definitionOf({ ...draft, auth: auths[4] }, null).connector).toMatchObject({ modes: ["byo_user"] })
    expect(definitionOf({ ...draft, auth: auths[4] }, null).connector).not.toHaveProperty("credential")
  })

  it("should start a new version from the served one: its names, texts and hidden settings kept, a change and a missing operation said", async () => {
    const first = await proposalOf(ordersDocument(), null)
    const document = definitionOf(draftOf(first, ["list_orders", "get_order", "create_order"]), null)
    const connector = document.connector as Record<string, unknown>
    connector.headers = { "X-Client": "oto" }
    const functions = document.functions as Record<string, unknown>[]
    Object.assign(functions[0], { name: "all_orders", description: "Our own words." })
    const next = ordersDocument()
    next.paths["/orders"].get.parameters.push({ name: "state", in: "query", schema: { type: "string" } } as never)
    delete (next.paths["/orders/{id}"] as { get?: unknown }).get
    const proposal = await proposalOf(next, { document, version: 4 })
    expect(proposal.base).toBe(4)
    expect(reduced(proposal)).toMatchObject({ all_orders: { state: "changed", checked: true }, get_order: { state: "absent", checked: true }, create_order: { state: "served", checked: true }, delete_order: { state: "new", checked: false } })
    expect(proposal.functions[0].definition).toMatchObject({ description: "Our own words.", call: { query: { state: "state" } } })
    const again = definitionOf({ ...proposal.draft, functions: proposal.functions.slice(0, 3).map((fn) => fn.definition) }, document)
    expect(again.connector).toEqual({ ...connector, api_version: "2.1" })
  })

  it("should refuse what is not an OpenAPI document, by its reason and without quoting it", async () => {
    expect(await refusalOf({ hello: "world" })).toBe("document_not_openapi")
    expect(await refusalOf({ openapi: "3.1.0", paths: { "/a": { get: { parameters: [{ in: "query", name: {} }] } } } })).toBe("document_unreadable")
  })
})

describe("the bounds of a document", async () => {
  /** Des schémas dont chacun cite dix fois le suivant : quelques lignes, dix milliards de valeurs une fois développés. */
  const nested = () => {
    const schemas = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`S${i}`, { type: "object", properties: Object.fromEntries(Array.from({ length: 10 }, (_, j) => [`p${j}`, i === 8 ? { type: "string" } : { $ref: `#/components/schemas/S${i + 1}` }])) }]),
    )
    const body = { content: { "application/json": { schema: { $ref: "#/components/schemas/S0" } } } }
    return { ...ordersDocument(), components: { ...ordersDocument().components, schemas }, paths: { "/deep": { post: { operationId: "deep", requestBody: body } }, "/ping": { get: { operationId: "ping" } } } }
  }

  it("should leave out an operation too large once its references are followed, and keep the others", async () => {
    const proposal = await proposalOf(nested(), null)
    expect(proposal.skipped).toEqual([{ path: "/deep", method: "POST", code: "openapi_operation_too_large" }])
    expect(Object.keys(reduced(proposal))).toEqual(["ping"])
  })

  it("should never follow a reference outside the document", async () => {
    const document = { ...ordersDocument(), paths: { "/a": { get: { operationId: "a", parameters: [{ $ref: "https://ailleurs.exemple.test/p.json" }] } } } }
    expect((await proposalOf(document, null)).skipped).toEqual([{ path: "/a", method: "GET", code: "openapi_ref_external" }])
  })

  it("should cut a description that refers to itself, and keep the operation", async () => {
    const document = { ...ordersDocument(), components: { ...ordersDocument().components, schemas: { Node: { type: "object", properties: { name: { type: "string" }, parent: { $ref: "#/components/schemas/Node" } } } } }, paths: { "/n": { post: { operationId: "n", requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } } } } } } }
    expect((await proposalOf(document, null)).functions[0].definition.input).toMatchObject({ properties: { name: { type: "string" }, parent: { type: "object" } } })
  })

  it("should bound the work of repeated references, however each is written", async () => {
    // 16 384 écritures d'une même référence, `~` ou `~0`, vers une liste de 100 000 valeurs ; puis autant de chemins vers une même entrée.
    const key = "~".repeat(14)
    const written = (i: number) => `#/components/${Array.from({ length: 14 }, (_, bit) => ((i >> bit) & 1 ? "~0" : "~")).join("")}`
    const list = { ...ordersDocument(), components: { [key]: Array.from({ length: 100_000 }, () => 1) }, paths: { "/a": { get: { operationId: "a", parameters: Array.from({ length: 16_384 }, (_, i) => ({ $ref: written(i) })) } } } }
    const entry = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${i}`, 1]))
    const shared = { ...ordersDocument(), components: { entry }, paths: Object.fromEntries(Array.from({ length: 16_384 }, (_, i) => [`/p${i}`, { $ref: "#/components/entry" }])) }
    const started = performance.now()
    expect((await proposalOf(list, null)).skipped).toEqual([{ path: "/a", method: "GET", code: "openapi_operation_too_large" }])
    expect((await proposalOf(shared, null)).functions).toEqual([])
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it("should refuse in clear a document whose references ask for too much work", async () => {
    const wide = { type: "object", properties: Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`p${i}`, { type: "string" }])) }
    const paths = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`/p${i}`, { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Wide" } } } } } }]))
    expect(await refusalOf({ ...ordersDocument(), components: { schemas: { Wide: wide } }, paths })).toBe("document_too_complex")
  })

  /** Des opérations dont chaque corps a un champ à 400 formes : peu de valeurs, une compilation longue. */
  const manyForms = (count: number) => {
    const schema = (seed: number) => ({ type: "object", required: ["v"], properties: { v: { oneOf: Array.from({ length: 400 }, (_, i) => ({ type: "string", maxLength: i + seed + 1 })) } } })
    const paths = Object.fromEntries(Array.from({ length: count }, (_, i) => [`/p${i}`, { post: { operationId: `p${i}`, requestBody: { content: { "application/json": { schema: schema(i), example: { v: "a".repeat(400 + i) } } } } } }]))
    return { ...ordersDocument(), paths }
  }

  it("should stop at its time of work, say what is left out, and let the server run between two functions", async () => {
    // L'horloge avance de 400 ms par lecture : les deux secondes permises passent en cinq tours, dont deux pour les parts du document.
    let now = 0
    let turns = 0
    let running = true
    const count = () => {
      turns += 1
      if (running) setImmediate(count)
    }
    setImmediate(count)
    const proposal = await proposalOf(manyForms(300), null, null, workBudget(() => (now += 400)))
    running = false
    expect(proposal.functions.length).toBeGreaterThan(0)
    expect(proposal.functions.length).toBeLessThan(5)
    expect(turns).toBeGreaterThanOrEqual(proposal.functions.length)
    expect(proposal.functions.length + proposal.skippedTotal).toBe(300)
    expect(new Set(proposal.skipped.map(({ code }) => code))).toEqual(new Set(["openapi_too_many_operations"]))
  })

  it("should not count what the server does between two functions", async () => {
    let now = 0
    const budget = workBudget(() => now)
    for (let i = 0; i < 5; i++) {
      setImmediate(() => (now += 60_000))
      expect(await budget.next()).toBe(true)
    }
    now += 2_000
    expect(await budget.next()).toBe(false)
  })

  it("should compile the input of a function once", async () => {
    // Un même objet ne se compile qu'une fois (`schemaCompiler`) : l'exemple et les problèmes demandent le même.
    compiled.length = 0
    await proposalOf(manyForms(3), null)
    const inputs = compiled.filter((schema) => JSON.stringify(schema).startsWith('{"type":"object","additionalProperties":false,"properties":{"v"'))
    expect(inputs.length).toBeGreaterThan(3)
    expect(new Set(inputs).size).toBe(3)
  })

  it("should keep a served function as it is when no time is left to judge its new call", async () => {
    const first = await proposalOf(ordersDocument(), null)
    const served = { document: definitionOf(draftOf(first, ["list_orders"]), null), version: 1 }
    const next = ordersDocument()
    next.paths["/orders"].get.parameters.push({ name: "state", in: "query", schema: { type: "string" } } as never)
    const proposal = await proposalOf(next, served, null, { next: async () => false })
    expect(proposal.functions).toMatchObject([{ state: "served", checked: true, definition: (served.document.functions as unknown[])[0] }])
    expect(proposal.skipped).toContainEqual({ path: "/orders", method: "GET", code: "openapi_too_many_operations" })
  })

  it("should propose three hundred operations, tick a hundred, and say the others", async () => {
    const paths = Object.fromEntries(Array.from({ length: 520 }, (_, i) => [`/p${i}`, { get: { operationId: `p${i % 250}` } }]))
    const proposal = await proposalOf({ ...ordersDocument(), paths }, null)
    expect(proposal.functions).toHaveLength(300)
    expect(proposal.functions.filter(({ checked }) => checked)).toHaveLength(100)
    expect(new Set(proposal.functions.map(({ definition }) => definition.name)).size).toBe(300)
    expect(proposal.skipped).toHaveLength(200)
    expect(proposal.skippedTotal).toBe(220)
  })

  it("should cut texts and drop characters that hide or reorder them", async () => {
    const document = ordersDocument()
    document.info.title = `Or\u202eders\u200b${"x".repeat(5_000)}`
    document.paths["/orders"].get.summary = `Lists\u0000\u2066 the orders.${"y".repeat(5_000)}`
    const proposal = await proposalOf(document, null)
    expect(proposal.draft.label).toMatch(/^Ordersx+$/)
    expect(proposal.draft.namespace.length).toBeLessThanOrEqual(40)
    const description = String(proposal.functions[0].definition.description)
    expect(description).toMatch(/^Lists the orders\.y/)
    expect(description.length).toBeLessThanOrEqual(1_000)
  })

  it("should reduce a schema to known words, without a pattern that is slow to run", async () => {
    const schema = (pattern: string) => plainSchema({ $id: "x", type: "string", pattern, "x-other": 1, $ref: "#/a" })
    expect(schema("^[a-z]+-\\d{4}$")).toEqual({ type: "string", pattern: "^[a-z]+-\\d{4}$" })
    for (const pattern of ["(a+)+$", "(a|aa)*b", "(a)\\1", "(?=a)", "[", ".*.*.*b", "a".repeat(201)]) expect(schema(pattern), pattern).toEqual({ type: "string" })
    // Une propriété nommée comme un mot du format reste une propriété.
    expect(plainSchema({ properties: { pattern: { type: "string", pattern: "(a+)+" }, example: { pattern: "(a+)+" } } })).toEqual({ properties: { pattern: { type: "string" }, example: {} } })
    expect(plainSchema({ minimum: 1, exclusiveMinimum: true, maximum: 5, exclusiveMaximum: false, required: true })).toEqual({ exclusiveMinimum: 1, maximum: 5 })
  })
})

describe("openApiDocument", () => {
  let server: Server
  let answer: RequestListener = (_, response) => response.end()

  beforeAll(async () => {
    server = createServer((request, response) => answer(request, response))
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
    // Un serveur à l'écoute sur un port TCP rend toujours une adresse de cette forme.
    route.local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  })
  afterEach(() => {
    route.sent.length = 0
    vi.restoreAllMocks()
  })

  it("should read a document without any header of the caller, redirections refused", async () => {
    answer = (_, response) => response.end(JSON.stringify(ordersDocument()))
    expect(await openApiDocument({ url: `${LOCAL}/openapi.json#top` })).toEqual(ordersDocument())
    expect(route.sent).toMatchObject([{ method: "GET", headers: { accept: "application/json" }, redirect: "error" }])
    expect(Object.keys(route.sent[0].headers ?? {})).toEqual(["accept"])
  })

  it("should refuse an address that is not plain https before reading anything", async () => {
    const userinfo = ["https://lea", "@document.exemple.test/a"].join(":x")
    for (const url of ["http://document.exemple.test/a", userinfo, "https://document.exemple.test:8443/a", "file:///etc/hosts", "openapi.json"]) {
      expect(await reasonOf(openApiDocument({ url })), url).toBe("document_address")
    }
    expect(route.sent).toEqual([])
  })

  it("should answer the same refusal for an internal address, a redirection, an error status and a silent host", async () => {
    for (const url of ["https://127.0.0.1/a", "https://10.0.0.1/a", "https://169.254.169.254/a", "https://[::1]/a", "https://localhost/a"]) {
      expect(await reasonOf(openApiDocument({ url })), url).toBe("document_unreachable")
    }
    answer = (_, response) => response.writeHead(302, { location: "https://ailleurs.exemple.test/" }).end()
    expect(await reasonOf(openApiDocument({ url: LOCAL }))).toBe("document_unreachable")
    answer = (_, response) => response.writeHead(500).end("internal detail")
    expect(await reasonOf(openApiDocument({ url: LOCAL }))).toBe("document_unreachable")
    // Le délai de dix secondes est remplacé : l'hôte ne répond jamais, ou commence puis se tait.
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), 50)
      return controller.signal
    })
    answer = () => undefined
    expect(await reasonOf(openApiDocument({ url: LOCAL }))).toBe("document_unreachable")
    answer = (_, response) => void response.write("{")
    expect(await reasonOf(openApiDocument({ url: LOCAL }))).toBe("document_unreachable")
  })

  it("should stop a document over the bound, and refuse one that is not JSON, not an object or too deeply nested", async () => {
    answer = (_, response) => response.end(Buffer.alloc(5 * 1024 * 1024 + 1, 0x20))
    expect(await reasonOf(openApiDocument({ url: LOCAL }))).toBe("document_too_large")
    answer = (_, response) => response.end("openapi: 3.0.0")
    expect(await reasonOf(openApiDocument({ url: LOCAL }))).toBe("document_not_json")
    expect(await reasonOf(openApiDocument({ text: "openapi: 3.0.0" }))).toBe("document_not_json")
    expect(await reasonOf(openApiDocument({ text: "[]" }))).toBe("document_not_openapi")
    expect(await reasonOf(openApiDocument({ text: `{"a":${"[".repeat(40)}${"]".repeat(40)}}` }))).toBe("document_too_complex")
  })
})
