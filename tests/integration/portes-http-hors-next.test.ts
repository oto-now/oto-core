// @vitest-environment node
// Les portes HTTP du paquet chez un hôte qui n'est pas Next (`portes-http-hors-next.md`) : `createPlatformHandler`
// monté sur un vrai serveur `node:http`, devant un émetteur OIDC de test servi lui aussi en `node:http` sur 127.0.0.1
// (sa découverte et sa JWKS lues par le réseau, comme chez l'hôte), et la base des suites portables. La découverte
// OAuth de l'organisation annonce l'émetteur de l'hôte ; un MCP sans jeton est refusé ; avec un jeton signé par la
// JWKS de l'émetteur, le MCP est servi (`initialize`, `tools/list`), et le journal part après la fin du corps, sans
// `after` de Next ; l'API répond au jeton `Bearer`, à l'adresse que choisit l'hôte (`host`) ; un autre chemin rend 404. Données jetables (`t<hex>`).
import { randomBytes } from "crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createPlatformHandler } from "../../packages/plateforme/api/platform-handler"
import { testIssuer, type TestIssuer } from "../helpers/oidc-issuer"
import { serveOnNode } from "../helpers/pont-node"
import { seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData, type SeededOrg, type SeededPerson } from "../helpers/sql"

const NETWORK_TIMEOUT = 60_000
const PROTOCOL = "2025-06-18"
const AUDIENCE = "https://api.example.invalid"
const hex = () => randomBytes(4).toString("hex")

type RpcMessage = { result?: { serverInfo?: { name?: string }; tools?: { name: string }[] }; error?: unknown }

describe.skipIf(!sqlConfigured)(sqlConfigured ? "platform gates on node:http (non-Next host)" : `platform gates on node:http (${SQL_SKIP_REASON})`, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let org: SeededOrg
  let ada: SeededPerson & { subject: string }
  let issuer: TestIssuer
  let host: string
  const closers: Array<() => Promise<void>> = []

  beforeAll(async () => {
    seed = seedWithAdmin()
    org = await seed.createOrg()
    let serveIssuer: (request: Request) => Promise<Response> = async () => new Response(null, { status: 503 })
    const issuerServer = await serveOnNode((request) => serveIssuer(request))
    closers.push(issuerServer.close)
    issuer = await testIssuer({ issuer: `${issuerServer.origin}/oidc` })
    serveIssuer = (request) => issuer.fetch(request)
    ada = { ...seed.person(), subject: `ada-${hex()}` }
    await seed.addMember(org.id, ada, "admin")
    await seed.admin`insert into platform.identities (issuer, subject, user_id) values (${issuer.issuer}, ${ada.subject}, ${ada.id})`
    vi.stubEnv("PLATFORM_OIDC_ISSUER", issuer.issuer)
    vi.stubEnv("PLATFORM_OIDC_AUDIENCE", AUDIENCE)
    const served = await serveOnNode(createPlatformHandler())
    closers.push(served.close)
    host = served.origin
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    for (const close of closers) await close()
    await seed?.cleanup()
  })

  /** Une requête sur l'adresse de l'organisation, derrière un proxy en `https`. */
  function call(path: string, init: { method?: string; bearer?: string; body?: unknown; userAgent?: string } = {}): Promise<Response> {
    const headers: Record<string, string> = { "x-forwarded-host": org.host, "x-forwarded-proto": "https", "user-agent": init.userAgent ?? "vitest" }
    if (init.bearer) headers.authorization = `Bearer ${init.bearer}`
    if (init.body !== undefined) Object.assign(headers, { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL })
    return fetch(`${host}${path}`, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) })
  }

  /** Le message JSON-RPC d'une réponse du MCP, en JSON ou en flux SSE. */
  async function message(response: Response): Promise<RpcMessage> {
    const text = await response.text()
    const data = text.split("\n").find((line) => line.startsWith("data: "))
    return JSON.parse(data ? data.slice("data: ".length) : text) as RpcMessage
  }

  const adaToken = () => issuer.sign({ sub: ada.subject, email: ada.email, email_verified: true, name: "Ada" }, { audience: AUDIENCE })

  it("should announce the issuer of the host in the OAuth discovery of the organisation", async () => {
    const response = await call("/.well-known/oauth-protected-resource")
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ resource: `https://${org.host}/api/mcp`, authorization_servers: [issuer.issuer] })
  })

  it("should refuse an MCP call without a token, pointing to the metadata of the organisation", async () => {
    const response = await call("/api/mcp", { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toContain(`https://${org.host}/.well-known/oauth-protected-resource/api/mcp`)
  })

  it("should serve the MCP to a token signed by the JWKS of the issuer, and journal after the end of the body", async () => {
    const bearer = await adaToken()
    const userAgent = `node-http-${hex()}`
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "claude-ai", version: "0.1.0" } } }
    const initialized = await call("/api/mcp", { bearer, body: init, userAgent })
    expect(initialized.status).toBe(200)
    expect((await message(initialized)).result?.serverInfo?.name).toBe("oto-platform")

    const listed = await call("/api/mcp", { bearer, body: { jsonrpc: "2.0", id: 2, method: "tools/list" }, userAgent })
    expect(listed.status).toBe(200)
    expect((await message(listed)).result?.tools?.map((tool) => tool.name)).toEqual(["context", "find", "read", "call", "write", "feedback"].map((key) => `${org.prefix}_${key}`))

    // Sans `defer` de l'hôte : les lignes partent une fois le corps lu, ici par le client.
    await vi.waitFor(async () => {
      const lines = await seed.admin`select method from platform.journal where org_id = ${org.id} and user_agent = ${userAgent} order by id`
      expect(lines.map((line) => line.method)).toEqual(["initialize", "tools/list"])
    })
  })

  it("should serve the API of the package to the Bearer token of the session", async () => {
    const response = await call("/api/platform/invitations", { bearer: await adaToken() })
    expect(response.status).toBe(200)
    expect(await response.json()).toHaveProperty("data")
  })

  it("should serve the API at the address the host chooses, and refuse an address for which it chooses none", async () => {
    // Une autre adresse de l'organisation, absente d'`org_domains` : seule la fonction de l'hôte la rattache.
    const portal = `portal-${hex()}.example.invalid`
    const served = await serveOnNode(createPlatformHandler({ host: ({ host }) => (host === portal ? org.host : null) }))
    closers.push(served.close)
    const bearer = await adaToken()
    const at = (address: string) => fetch(`${served.origin}/api/platform/invitations`, { headers: { "x-forwarded-host": address, "x-forwarded-proto": "https", authorization: `Bearer ${bearer}` } })

    const atPortal = await at(portal)
    expect(atPortal.status).toBe(200)
    expect(await atPortal.json()).toHaveProperty("data")
    for (const address of [`other-${hex()}.example.invalid`, org.host]) {
      const refused = await at(address)
      expect(refused.status, address).toBe(404)
      expect((await refused.json()).error.code, address).toBe("unknown_org")
    }
  })

  it("should answer 404 on a path the package does not serve", async () => {
    const response = await call("/unknown")
    expect(response.status).toBe(404)
    expect((await response.json()).error.code).toBe("not_found")
  })
})
