// @vitest-environment node
// La garde de sortie d'un connecteur privé (`connecteurs-prives.md` § Garde de sortie) : toute requête de sa version
// servie (`declaredVersion`) part par le transport gardé, jamais par `fetch` ni par le transport d'un appelant : la
// fonction et ses pages, le jeton d'un échange, la sonde ; une adresse résolue interne au moment de la connexion est
// refusée et rien ne part ; le logo n'est jamais lu. Le réseau est simulé (`private-connector-wire.ts`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { connectorDescription, needsAccount } from "../../packages/plateforme/server/catalog/registry"
import { executeDescribed, type PreparedFunction } from "../../packages/plateforme/server/connectors/engine"
import { connectorLogo } from "../../packages/plateforme/server/connectors/logo"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { memoryTokens } from "../factories/described-connector"
import { declaredVersion, secretOrigin } from "../../packages/plateforme/server/private-connectors/served"
import { privateConnectorProblems } from "../../packages/plateforme/server/private-connectors/validation"
import { ERP_BINDING, erpConsentDefinition, erpDefinition } from "../helpers/private-connectors"
import { newWire, type Wire } from "../helpers/private-connector-wire"

const net = vi.hoisted(() => ({ wire: null as unknown as Wire }))
vi.mock("node:dns", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:dns")>()
  const { fakeLookup } = await import("../helpers/private-connector-wire")
  const lookup = (...args: Parameters<ReturnType<typeof fakeLookup>>) => fakeLookup(net.wire)(...args)
  return { ...original, lookup, default: { ...original, lookup } }
})
vi.mock("node:https", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:https")>()
  const { fakeRequest } = await import("../helpers/private-connector-wire")
  const request = (...args: Parameters<ReturnType<typeof fakeRequest>>) => fakeRequest(net.wire)(...args)
  return { ...original, request, default: { ...original, request } }
})

/** Un stock joint par un échange de jeton, qui pagine sa liste et la sonde. */
function stockDefinition() {
  return {
    connector: {
      name: "custom_stock",
      label: "Stock",
      namespace: "custom_stock",
      version: "1.0.0",
      api_version: "v1",
      base_url: "https://stock.exemple.test/api",
      auth: {
        kind: "oauth2_client_credentials",
        token_url: "https://auth.exemple.test/token",
        token_request: "form",
        client_auth: "body",
        client_id: "client_id",
        client_secret: "client_secret",
      },
      credential: [
        { name: "client_id", label: "Client ID", secret: false },
        { name: "client_secret", label: "Client secret", secret: true },
      ],
      modes: ["byo_org"],
      probe: { function: "list_articles", non_empty: ["data"] },
      errors: [{ status: 401, code: "unauthorized", retryable: false, marks_account: "credential_rejected", message: "The stock refuses the client of this account." }],
    },
    functions: [
      {
        name: "list_articles",
        class: "read",
        description: "Articles of the stock, page by page.",
        input: { type: "object", additionalProperties: false, properties: { cursor: { type: "string" } } },
        examples: [{ title: "All articles", input: {} }],
        call: { method: "GET", path: "/articles", query: { cursor: "cursor" } },
        pagination: { kind: "cursor", request_param: "cursor", next: "next", max_pages: 3 },
        output: { items: "data" },
      },
    ],
  }
}

const ROW = { id: "00000000-0000-4000-8000-000000000001", name: "custom_0a1b2c3d", namespace: "custom_stock", version: 1 }

/** La version servie de `document` sous `ROW`, qui doit se déclarer. */
function served(document: unknown = stockDefinition()) {
  const declared = declaredVersion(ROW, document)
  if (!declared) throw new Error("the version does not declare")
  return declared
}

/** Un annuaire public, sans clé (`auth: none`), qui se décrit. */
function keylessDefinition() {
  const erp = erpDefinition("custom_annuaire")
  return {
    ...erp,
    connector: { ...erp.connector, description: "A public directory of the products. Use it to look a product up.", auth: { kind: "none" }, credential: [], modes: ["byo_org"] },
    functions: [erp.functions[0]],
  }
}
/** Un compte ouvert : ses deux champs, et un jeton gardé le temps de l'appel. */
function credential() {
  return { fields: { client_id: "id_1", client_secret: "secret_1" }, settings: {}, tokens: memoryTokens() }
}

/** Le tiers simulé : un jeton, puis deux pages d'articles. */
function answers(wire: Wire): void {
  wire.answer = (request) => {
    if (request.url.startsWith("https://auth.exemple.test/")) return { status: 200, body: { access_token: "tok_1", expires_in: 3600 } }
    return request.url.includes("cursor=c2") ? { status: 200, body: { data: [{ id: 2 }] } } : { status: 200, body: { data: [{ id: 1 }], next: "c2" } }
  }
}

describe("the egress guard of a private connector", () => {
  const forbidden = vi.fn(() => {
    throw new Error("fetch must never carry a request of a private connector")
  })

  beforeEach(() => {
    net.wire = newWire()
    answers(net.wire)
    vi.stubGlobal("fetch", forbidden)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    forbidden.mockClear()
  })

  it("should accept the definition of the stock", async () => {
    expect(await privateConnectorProblems(stockDefinition(), new Set())).toEqual([])
  })

  it("should send the token request and every page by the guarded transport, never by fetch nor by the caller's transport", async () => {
    const prepared = served().connector.accesses[0].probe as PreparedFunction
    const caller = vi.fn(forbidden)
    const { answers: pages } = await executeDescribed(prepared, { credential: credential(), accountId: "a1", fetcher: caller }, { all_pages: true })
    expect(pages).toHaveLength(2)
    expect(net.wire.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      "POST https://auth.exemple.test/token",
      "GET https://stock.exemple.test/api/articles",
      "GET https://stock.exemple.test/api/articles?cursor=c2",
    ])
    expect(net.wire.requests[1].headers.authorization).toBe("Bearer tok_1")
    expect([caller.mock.calls.length, forbidden.mock.calls.length]).toEqual([0, 0])
  })

  it("should serve the functions under the namespace of the organisation and name the internal key as their connector", () => {
    const stock = served()
    expect(stock.connector.functions.map((fn) => [fn.name, fn.connector])).toEqual([["custom_stock.list_articles", "custom_0a1b2c3d"]])
    expect(stock.origin).toBe("https://auth.exemple.test https://stock.exemple.test")
  })

  it("should refuse an address that resolves to an internal host at the connection, the token request included, and send nothing", async () => {
    const prepared = served().connector.accesses[0].probe as PreparedFunction
    net.wire.addresses["auth.exemple.test"] = "10.0.0.7"
    const refused = await executeDescribed(prepared, { credential: credential(), accountId: "a1" }, {}).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(PlatformError)
    expect([(refused as PlatformError).code, (refused as PlatformError).message]).toEqual([
      "not_enabled",
      "The address of this account resolves to a private or internal host (auth.exemple.test): refused. Ask whoever manages the account to fix its settings.",
    ])
    net.wire.addresses = { "stock.exemple.test": "169.254.169.254" }
    const tokens = memoryTokens({ token: "tok_1", expiresAt: null })
    const call = await executeDescribed(prepared, { credential: { ...credential(), tokens }, accountId: "a1" }, {}).catch((error: unknown) => error)
    expect((call as PlatformError).code).toBe("not_enabled")
    expect([net.wire.requests, forbidden.mock.calls.length]).toEqual([[], 0])
  })

  it("should never read the logo of a private connector", async () => {
    const get = vi.fn()
    expect(await connectorLogo(ROW.name, { get })).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it("should bind a key to the origins of the API and of the token, the logo apart", () => {
    expect(secretOrigin({ connector: { ...erpDefinition().connector, logo_domain: "exemple.test" } })).toBe("https://erp.exemple.test")
    expect(secretOrigin(stockDefinition())).toBe("https://auth.exemple.test https://stock.exemple.test")
  })

  it("should bind a consent to its mode and to the origin of each role, so that swapped hosts are another binding", () => {
    expect(secretOrigin(erpConsentDefinition())).toBe(ERP_BINDING)
    // Un hôte qui tient deux rôles se répète, l'identité lue par une fonction n'a pas d'adresse à elle.
    const oneHost = { authorize_url: "https://erp.exemple.test/authorize", token_url: "https://erp.exemple.test/token", identity: { function: "search_produits", path: "email" } }
    expect(secretOrigin(erpConsentDefinition({ auth: oneHost }))).toBe("oauth2_user token=https://erp.exemple.test authorize=https://erp.exemple.test api=https://erp.exemple.test")
    const swapped = erpConsentDefinition({ auth: { token_url: "https://erp.exemple.test/token" }, connector: { base_url: "https://auth.exemple.test/api" } })
    expect(secretOrigin(swapped)).toBe("oauth2_user token=https://erp.exemple.test authorize=https://login.exemple.test api=https://auth.exemple.test identity=https://id.exemple.test")
    const otherPage = erpConsentDefinition({ auth: { authorize_url: "https://autre.exemple.test/authorize" } })
    expect(secretOrigin(otherPage)).not.toBe(ERP_BINDING)
    // Même hôtes, un seul changement de chemin ou de droit : la même liaison.
    expect(secretOrigin(erpConsentDefinition({ auth: { token_url: "https://auth.exemple.test/v2/token", scopes: ["produits.read", "commandes.write"] } }))).toBe(ERP_BINDING)
  })

  it("should carry on each served function the binding of its own version, and never an application", () => {
    const erp = served(erpConsentDefinition())
    expect(erp.connector.functions.map((fn) => fn.privateConnector?.origin)).toEqual(erp.connector.functions.map(() => ERP_BINDING))
    expect(erp.connector.accesses.map((access) => access.application)).toEqual([null])
  })

  it("should set aside a served version that no longer declares, with one line at the log, instead of failing", () => {
    expect(declaredVersion(ROW, { connector: { name: "custom_stock" }, functions: [] })).toBeNull()
    expect(vi.mocked(console.error).mock.calls.map(([line]) => String(line).split(" (")[0])).toEqual(["[platform] private connector custom_0a1b2c3d v1 no longer declares, not served"])
  })

  it("should call the functions of a keyless private connector without an account, and serve its description", () => {
    const [fn] = served(keylessDefinition()).connector.functions
    const [withKey] = served(erpDefinition()).connector.functions
    expect([needsAccount(fn), connectorDescription(fn), needsAccount(withKey)]).toEqual([false, "A public directory of the products. Use it to look a product up.", true])
  })

  it("should refuse a namespace that ends in _act, the served namespace of another private connector's writes", async () => {
    const problems = await privateConnectorProblems(erpDefinition("custom_erp_act"), new Set())
    expect(problems.map((problem) => problem.code)).toContain("private_connector_declaration")
  })
})
