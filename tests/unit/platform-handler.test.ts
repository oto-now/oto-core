// @vitest-environment node
// Le gestionnaire de toutes les portes HTTP (`api/platform-handler.ts`, `portes-http-hors-next.md`), sans base :
// l'aiguillage des chemins (404, 405, préflight des métadonnées), le jeton `Bearer`, le travail après la fin du corps ;
// puis, monté sur un vrai serveur `node:http` avec un émetteur OIDC servi lui aussi en `node:http` sur 127.0.0.1, la
// découverte OAuth qui annonce cet émetteur, le 401 d'un MCP sans jeton ou au jeton d'une autre clé, et un jeton signé
// par la JWKS de l'émetteur accepté par le vérificateur par défaut. Le MCP servi avec une base :
// `tests/integration/portes-http-hors-next.test.ts`.
import { generateKeyPair } from "jose"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { makeVerifyToken, type VerifyToken } from "../../packages/plateforme/mcp/auth"
import { afterBody, bearerToken, createPlatformHandler } from "../../packages/plateforme/api/platform-handler"
import { testIssuer, type TestIssuer } from "../helpers/oidc-issuer"
import { serveOnNode } from "../helpers/pont-node"

// Sans base : un jeton accepté s'arrête au premier service, qui ne trouve pas de client et répond 503.
vi.mock("../../packages/plateforme/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/db")>()),
  createAnonPlatformDb: vi.fn(() => ({})),
  createPlatformDb: vi.fn(() => ({})),
}))

const ORIGIN = "https://acme.example.test"
const AUDIENCE = "https://api.example.test"

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`${ORIGIN}${path}`, init)
}

describe("createPlatformHandler: routing", () => {
  const handler = createPlatformHandler({ verifyToken: async () => undefined })

  it("should answer 404 not_found outside the gates of the package", async () => {
    for (const path of ["/", "/api", "/api/platform", "/api/mcp/extra", "/f", "/f/a/b", "/connect"]) {
      const response = await handler(request(path))
      expect(response.status, path).toBe(404)
      expect((await response.json()).error.code, path).toBe("not_found")
    }
  })

  it("should answer 405 for a method a gate does not serve", async () => {
    const cases: Array<[string, string, string]> = [
      ["/api/mcp", "GET", "POST"],
      ["/api/mcp-admin", "DELETE", "POST"],
      ["/.well-known/oauth-protected-resource", "POST", "GET, OPTIONS"],
      ["/api/platform/invitations", "PUT", "GET, POST, PATCH, DELETE"],
      ["/f/abc", "POST", "GET"],
    ]
    for (const [path, method, allow] of cases) {
      const response = await handler(request(path, { method }))
      expect(response.status, `${method} ${path}`).toBe(405)
      expect(response.headers.get("allow"), `${method} ${path}`).toBe(allow)
    }
  })

  it("should answer the CORS preflight of the metadata", async () => {
    const response = await handler(request("/.well-known/oauth-protected-resource/api/mcp", { method: "OPTIONS" }))
    expect(response.status).toBeLessThan(300)
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
  })

  it("should refuse the API without a session token, by the Bearer read by default", async () => {
    const response = await handler(request("/api/platform/invitations"))
    expect(response.status).toBe(401)
  })
})

describe("bearerToken", () => {
  it("should read the Bearer token of Authorization, and nothing else", () => {
    const withHeader = (value: string) => new Request(ORIGIN, { headers: { authorization: value } })
    expect(bearerToken(withHeader("Bearer abc.def"))).toBe("abc.def")
    expect(bearerToken(withHeader("bearer abc"))).toBe("abc")
    expect(bearerToken(withHeader("Basic abc"))).toBeNull()
    expect(bearerToken(withHeader("Bearer a b"))).toBeNull()
    expect(bearerToken(new Request(ORIGIN))).toBeNull()
  })
})

describe("afterBody", () => {
  function streamed(chunks: string[]): Response {
    const encoder = new TextEncoder()
    return new Response(new ReadableStream({ start: (controller) => (chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk))), controller.close()) }), {
      status: 201,
      headers: { "x-test": "kept" },
    })
  }

  it("should run the work only once the body has been read to its end, status and headers kept", async () => {
    const ran = vi.fn(async () => {})
    const response = afterBody(streamed(["a", "b"]), [ran])
    expect(response.status).toBe(201)
    expect(response.headers.get("x-test")).toBe("kept")
    await Promise.resolve()
    expect(ran).not.toHaveBeenCalled()
    expect(await response.text()).toBe("ab")
    expect(ran).toHaveBeenCalledOnce()
  })

  it("should run the work when the client abandons the body, and at once without a body", async () => {
    const abandoned = vi.fn(async () => {})
    await afterBody(streamed(["a"]), [abandoned]).body?.cancel()
    expect(abandoned).toHaveBeenCalledOnce()
    const empty = vi.fn(async () => {})
    afterBody(new Response(null, { status: 204 }), [empty])
    expect(empty).toHaveBeenCalledOnce()
  })

  it("should log a failed work without failing the response", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const response = afterBody(streamed(["a"]), [async () => Promise.reject(new Error("journal down"))])
    expect(await response.text()).toBe("a")
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("[platform] http: work after the response failed", expect.any(Error)))
    log.mockRestore()
  })
})

describe("createPlatformHandler on node:http, with an OIDC issuer of its own", () => {
  let issuer: TestIssuer
  let closeIssuer: () => Promise<void>
  let closeHost: () => Promise<void>
  let host: string
  let verified: Awaited<ReturnType<VerifyToken>>[]

  beforeAll(async () => {
    // L'émetteur sert sa découverte et sa JWKS en `http` sur 127.0.0.1, que le paquet admet pour la machine locale.
    let serveIssuer: (request: Request) => Promise<Response> = async () => new Response(null, { status: 503 })
    const issuerServer = await serveOnNode((incoming) => serveIssuer(incoming))
    closeIssuer = issuerServer.close
    issuer = await testIssuer({ issuer: `${issuerServer.origin}/oidc` })
    serveIssuer = (incoming) => issuer.fetch(incoming)
    vi.stubEnv("PLATFORM_OIDC_ISSUER", issuer.issuer)
    vi.stubEnv("PLATFORM_OIDC_AUDIENCE", AUDIENCE)
    verified = []
    const byDefault = makeVerifyToken()
    const handler = createPlatformHandler({
      verifyToken: async (incoming, bearer) => {
        const info = await byDefault(incoming, bearer)
        verified.push(info)
        return info
      },
    })
    const served = await serveOnNode(handler)
    host = served.origin
    closeHost = served.close
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await closeHost?.()
    await closeIssuer?.()
  })

  afterEach(() => {
    verified.length = 0
  })

  const rpc = (path: string, bearer?: string) =>
    fetch(`${host}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })

  it("should announce the issuer of the host in the OAuth discovery of the admin MCP", async () => {
    const response = await fetch(`${host}/.well-known/oauth-protected-resource/api/mcp-admin`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ resource: `${host}/api/mcp-admin`, authorization_servers: [issuer.issuer] })
  })

  it("should refuse an MCP call without a token, pointing to the metadata", async () => {
    const response = await rpc("/api/mcp")
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toContain(`${host}/.well-known/oauth-protected-resource/api/mcp`)
  })

  it("should refuse a token signed by another key, and accept one signed by the JWKS of the issuer", async () => {
    const other = await generateKeyPair("ES384")
    const forged = await issuer.sign({ sub: "ada" }, { key: other.privateKey, audience: AUDIENCE })
    expect((await rpc("/api/mcp-admin", forged)).status).toBe(401)
    expect(verified).toEqual([undefined])

    verified.length = 0
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const signed = await issuer.sign({ sub: "ada", email: "ada@example.invalid", email_verified: true }, { audience: AUDIENCE })
    const response = await rpc("/api/mcp-admin", signed)
    await response.text()
    expect(response.status).toBe(503)
    log.mockRestore()
    expect(verified).toHaveLength(1)
    expect(verified[0]?.extra).toMatchObject({ sub: "ada", iss: issuer.issuer, issuer_kind: "oidc", email: "ada@example.invalid" })
  })
})
