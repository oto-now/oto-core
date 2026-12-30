// @vitest-environment node
// Ce que l'écran « Connecteur personnalisé » propose d'un document OpenAPI (`connecteurs-prives.md` § Création à l'écran),
// sans base : les fonctions, leur défaut, leurs exemples et leur rapprochement avec une version servie ; les bornes d'un
// document ; et la lecture de son adresse, par le vrai transport gardé et par un serveur local à sa place.
import { createServer, type RequestListener, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { PrivateConnectorDraft, PrivateConnectorProposal } from "@otomata_tech/oto_platform/schemas"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { definitionOf } from "../../packages/plateforme/server/private-connectors/draft"
import { plainSchema } from "../../packages/plateforme/server/private-connectors/openapi-bounds"
import { openApiDocument } from "../../packages/plateforme/server/private-connectors/openapi-source"
import { proposalOf } from "../../packages/plateforme/server/private-connectors/proposal"
import { privateConnectorProblems } from "../../packages/plateforme/server/private-connectors/validation"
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
const refusalOf = (document: Record<string, unknown>) => reasonOf(Promise.resolve().then(() => proposalOf(document, null)))

describe("proposalOf", () => {
  it("should propose the connector and tick the reads only, each write left to the person, its missing example composed", () => {
    const proposal = proposalOf(ordersDocument(), null)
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

  it("should give a draft the service accepts once completed, whatever class the person chose", async () => {
    const proposal = proposalOf(ordersDocument(), null)
    const draft = draftOf(proposal, ["list_orders", "create_order", "delete_order"])
    expect(await privateConnectorProblems(definitionOf(draft, null), new Set())).toEqual([])
    const reclassed = { ...draft, functions: draft.functions.map((fn, i) => ({ ...fn, class: ["read", "sensitive", "write"][i] })) }
    const definition = definitionOf(reclassed, null)
    expect(await privateConnectorProblems(definition, new Set())).toEqual([])
    expect(definition.functions).toMatchObject([{ class: "read" }, { class: "sensitive", effect: "send", confirm: { summary: "POST /orders" } }, { class: "write" }])
  })

  it("should complete each way to connect: its fields, who may hold it", async () => {
    const draft = draftOf(proposalOf(ordersDocument(), null), ["list_orders"])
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

  it("should start a new version from the served one: its names, texts and hidden settings kept, a change and a missing operation said", () => {
    const first = proposalOf(ordersDocument(), null)
    const document = definitionOf(draftOf(first, ["list_orders", "get_order", "create_order"]), null)
    const connector = document.connector as Record<string, unknown>
    connector.headers = { "X-Client": "oto" }
    const functions = document.functions as Record<string, unknown>[]
    Object.assign(functions[0], { name: "all_orders", description: "Our own words." })
    const next = ordersDocument()
    next.paths["/orders"].get.parameters.push({ name: "state", in: "query", schema: { type: "string" } } as never)
    delete (next.paths["/orders/{id}"] as { get?: unknown }).get
    const proposal = proposalOf(next, { document, version: 4 })
    expect(proposal.base).toBe(4)
    expect(reduced(proposal)).toMatchObject({ all_orders: { state: "changed", checked: true }, get_order: { state: "absent", checked: true }, create_order: { state: "served", checked: true }, delete_order: { state: "new", checked: false } })
    expect(proposal.functions[0].definition).toMatchObject({ description: "Our own words.", call: { query: { state: "state" } } })
    const again = definitionOf({ ...proposal.draft, functions: proposal.functions.slice(0, 3).map((fn) => fn.definition) }, document)
    expect(again.connector).toEqual({ ...connector, api_version: "2.1" })
  })

  it("should refuse what is not an OpenAPI document, by its reason and without quoting it", async () => {
    expect(await refusalOf({ hello: "world" })).toBe("document_not_openapi")
    expect(await refusalOf({ openapi: "3.1.0", paths: { "/a": { get: { parameters: 5 } } } })).toBe("document_unreadable")
  })
})

describe("the bounds of a document", () => {
  /** Des schémas dont chacun cite dix fois le suivant : quelques lignes, dix milliards de valeurs une fois développés. */
  const nested = () => {
    const schemas = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`S${i}`, { type: "object", properties: Object.fromEntries(Array.from({ length: 10 }, (_, j) => [`p${j}`, i === 8 ? { type: "string" } : { $ref: `#/components/schemas/S${i + 1}` }])) }]),
    )
    const body = { content: { "application/json": { schema: { $ref: "#/components/schemas/S0" } } } }
    return { ...ordersDocument(), components: { ...ordersDocument().components, schemas }, paths: { "/deep": { post: { operationId: "deep", requestBody: body } }, "/ping": { get: { operationId: "ping" } } } }
  }

  it("should leave out an operation too large once its references are followed, and keep the others", () => {
    const proposal = proposalOf(nested(), null)
    expect(proposal.skipped).toEqual([{ path: "/deep", method: "POST", code: "openapi_operation_too_large" }])
    expect(Object.keys(reduced(proposal))).toEqual(["ping"])
  })

  it("should never follow a reference outside the document", () => {
    const document = { ...ordersDocument(), paths: { "/a": { get: { operationId: "a", parameters: [{ $ref: "https://ailleurs.exemple.test/p.json" }] } } } }
    expect(proposalOf(document, null).skipped).toEqual([{ path: "/a", method: "GET", code: "openapi_ref_external" }])
  })

  it("should keep a hundred operations and say the others", () => {
    const paths = Object.fromEntries(Array.from({ length: 320 }, (_, i) => [`/p${i}`, { get: { operationId: `p${i}` } }]))
    const proposal = proposalOf({ ...ordersDocument(), paths }, null)
    expect(proposal.functions).toHaveLength(100)
    expect(proposal.skipped).toHaveLength(200)
    expect(proposal.skippedTotal).toBe(220)
  })

  it("should cut texts and drop characters that hide or reorder them", () => {
    const document = ordersDocument()
    document.info.title = `Or\u202eders\u200b${"x".repeat(5_000)}`
    document.paths["/orders"].get.summary = `Lists\u0000\u2066 the orders.${"y".repeat(5_000)}`
    const proposal = proposalOf(document, null)
    expect(proposal.draft.label).toMatch(/^Ordersx+$/)
    expect(proposal.draft.namespace.length).toBeLessThanOrEqual(40)
    const description = String(proposal.functions[0].definition.description)
    expect(description).toMatch(/^Lists the orders\.y/)
    expect(description.length).toBeLessThanOrEqual(1_000)
  })

  it("should reduce a schema to known words, without a pattern that is slow to run", () => {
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
