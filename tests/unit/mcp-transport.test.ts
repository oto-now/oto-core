// @vitest-environment node
// Le transport des portes MCP sans `mcp-handler` (`mcp/transport.ts`, `moteur-hors-next.md`) : ce que les tests des portes
// (`mcp-handler.test.ts`, `mcp-admin-handler.test.ts`, `mcp-metadata.test.ts`) ne voient pas, l'origine lue par `Forwarded`,
// le jeton en erreur ou échu, une méthode autre que `POST`, et un chemin que l'hôte choisit.
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"
import { describe, expect, it, vi } from "vitest"
import { publicOrigin, serveStateless, withBearer } from "../../packages/plateforme/mcp/transport"

const AUTH: AuthInfo = { token: "t", clientId: "c", scopes: [] }
const METADATA = "/.well-known/oauth-protected-resource/api/mcp"
const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "0.1.0" } },
}
const SERVER = { options: { serverInfo: { name: "test", version: "1.0.0" }, capabilities: { tools: {} } }, install: () => {} }

function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Request(url, { method: init.method ?? "POST", headers: init.headers, body: init.body })
}

describe("publicOrigin", () => {
  it("should read x-forwarded-host first, then Forwarded, then the URL", () => {
    expect(publicOrigin(request("http://localhost:3000/api/mcp", { headers: { "x-forwarded-host": "acme.example.test, proxy" } }))).toBe("https://acme.example.test")
    expect(publicOrigin(request("http://localhost:3000/api/mcp", { headers: { forwarded: 'for=1.2.3.4;host="acme.example.test";proto=http' } }))).toBe("http://acme.example.test")
    expect(publicOrigin(request("http://localhost:3000/api/mcp"))).toBe("http://localhost:3000")
  })
})

describe("withBearer", () => {
  const serve = vi.fn(async () => new Response("served"))

  it("should answer 401 invalid_token when the verification throws, without serving", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const response = await withBearer(request("https://acme.example.test/api/mcp"), async () => Promise.reject(new Error("down")), METADATA, serve)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: "invalid_token", error_description: "Invalid token" })
    expect(response.headers.get("www-authenticate")).toBe(`Bearer error="invalid_token", error_description="Invalid token", resource_metadata="https://acme.example.test${METADATA}"`)
    expect(serve).not.toHaveBeenCalled()
  })

  it("should answer 401 on a token past its expiresAt, and pass a valid one to serve", async () => {
    const expired = await withBearer(request("https://acme.example.test/api/mcp"), async () => ({ ...AUTH, expiresAt: 1 }), METADATA, serve)
    expect(expired.status).toBe(401)
    expect(await expired.json()).toEqual({ error: "invalid_token", error_description: "Token has expired" })
    const served = await withBearer(request("https://acme.example.test/api/mcp", { headers: { authorization: "Bearer abc" } }), async (_request, bearer) => ({ ...AUTH, token: bearer ?? "" }), METADATA, serve)
    expect(await served.text()).toBe("served")
    expect(serve).toHaveBeenCalledWith(expect.any(Request), { ...AUTH, token: "abc" })
  })
})

describe("serveStateless", () => {
  it("should answer 405 with Allow: POST to another method", async () => {
    const response = await serveStateless(request("https://acme.example.test/api/mcp", { method: "DELETE", body: JSON.stringify(INITIALIZE) }), AUTH, SERVER)
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("POST")
  })

  it("should serve initialize on the path the host chose", async () => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" }
    const response = await serveStateless(request("https://acme.example.test/mcp", { headers, body: JSON.stringify(INITIALIZE) }), AUTH, SERVER)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('"serverInfo":{"name":"test","version":"1.0.0"}')
  })
})
