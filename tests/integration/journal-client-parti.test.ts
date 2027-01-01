// @vitest-environment node
// Le journal d'un geste dont le client coupe la connexion avant la réponse : la porte MCP sur un vrai serveur
// `node:http`, une connexion neuve par appel, fermée juste après la réception du corps. Chaque appel a sa ligne d'issue, que la
// tâche différée de l'hôte parte tôt, tard ou jamais ; la porte d'administration de même. Données jetables (`t<hex>`).
import { randomBytes } from "crypto"
import { request as httpRequest, type Server } from "node:http"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createPlatformHandler, type PlatformHandlerOptions } from "../../packages/plateforme/api/platform-handler"
import { testIssuer, type TestIssuer } from "../helpers/oidc-issuer"
import { serveOnNode } from "../helpers/pont-node"
import { seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData, type SeededOrg, type SeededPerson } from "../helpers/sql"

const NETWORK_TIMEOUT = 90_000
const PROTOCOL = "2025-06-18"
const AUDIENCE = "https://api.example.invalid"
const CUTS = 30
const CUT_AFTER_MS = 10
const hex = () => randomBytes(4).toString("hex")

type Rpc = { jsonrpc: "2.0"; id: number; method: string; params: Record<string, unknown> }

describe.skipIf(!sqlConfigured)(sqlConfigured ? "journal of calls whose client left" : `journal of calls whose client left (${SQL_SKIP_REASON})`, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let org: SeededOrg
  let ada: SeededPerson & { subject: string }
  let issuer: TestIssuer
  let bearer: string
  let ctx: string
  const closers: Array<() => Promise<void>> = []
  const servers = new Map<string, Server>()

  async function serve(options: PlatformHandlerOptions = {}): Promise<string> {
    const served = await serveOnNode(createPlatformHandler(options))
    closers.push(served.close)
    servers.set(served.origin, served.server)
    return served.origin
  }

  const tool = (name: string, args: Record<string, unknown>, id = 1): Rpc => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: `${org.prefix}_${name}`, arguments: { ctx, ...args } } })
  const page = (path: string) => ({ path, space: "everyone", title: path, summary: "R.", ops: [{ op: "add_section", section: "S", text: "Texte." }] })

  /**
   * Envoie le corps, puis lit la réponse, ou ferme la connexion `cutAfter` ms après que le serveur a lu le corps entier :
   * comptée depuis l'envoi, la coupure pouvait précéder l'arrivée de la requête, qui n'a alors rien à journaliser. Un appel
   * coupé à la fois.
   */
  function send(origin: string, body: Rpc | Rpc[], options: { cutAfter?: number; userAgent: string; path?: string; protocol?: string }): Promise<string> {
    const text = JSON.stringify(body)
    const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(text), accept: "application/json, text/event-stream", "mcp-protocol-version": options.protocol ?? PROTOCOL, "x-forwarded-host": org.host, "x-forwarded-proto": "https", "user-agent": options.userAgent, authorization: `Bearer ${bearer}` }
    return new Promise((resolve, reject) => {
      const sent = httpRequest(`${origin}${options.path ?? "/api/mcp"}`, { method: "POST", headers, agent: false }, (response) => {
        let read = ""
        response.on("data", (chunk) => (read += chunk))
        response.on("end", () => resolve(read))
        response.on("error", () => resolve(read))
      })
      sent.on("error", (error) => (options.cutAfter === undefined ? reject(error) : resolve("")))
      const cut = () => setTimeout(() => (sent.destroy(), resolve("")), options.cutAfter)
      if (options.cutAfter !== undefined) servers.get(origin)?.once("request", (received) => received.once("end", cut))
      sent.end(text)
    })
  }

  const linesOf = (userAgent: string) => seed.admin<{ method: string; tool: string | null; target: string | null; is_error: boolean }[]>`
    select method, tool, target, is_error from platform.journal where org_id = ${org.id} and user_agent = ${userAgent} order by id`
  const finished = async (userAgent: string) => (await linesOf(userAgent)).filter((line) => line.method === "tools/call")
  const pagesAt = async (prefix: string) => (await seed.admin`select 1 from platform.nodes where org_id = ${org.id} and path like ${`${prefix}%`}`).length
  const startedLeft = async (userAgent: string) => (await linesOf(userAgent)).length - (await finished(userAgent)).length
  /** Attend les `count` lignes que rend `read` : l'instant où la dernière s'écrit dépend de la machine, aucune durée ne le dit. */
  const written = (read: () => Promise<readonly unknown[]>, count: number) => vi.waitFor(async () => expect((await read()).length).toBeGreaterThanOrEqual(count), { timeout: 30_000, interval: 50 })
  /** Laisse paraître une ligne en trop, une fois les lignes attendues écrites. */
  const settle = (ms = 1500) => new Promise((resolve) => setTimeout(resolve, ms))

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
    await seed.admin`insert into platform.nodes (org_id, parent_id, path, title, summary, owner_kind) values (${org.id}, null, 'guide', 'Guide', 'Racine.', 'org')`
    await seed.admin`insert into platform.identities (issuer, subject, user_id) values (${issuer.issuer}, ${ada.subject}, ${ada.id})`
    vi.stubEnv("PLATFORM_OIDC_ISSUER", issuer.issuer)
    vi.stubEnv("PLATFORM_OIDC_AUDIENCE", AUDIENCE)
    bearer = await issuer.sign({ sub: ada.subject, email: ada.email, email_verified: true, name: "Ada" }, { audience: AUDIENCE })
    ctx = ""
    const opened = await send(await serve(), { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: `${org.prefix}_context`, arguments: {} } }, { userAgent: "ouverture" })
    ctx = /ctx: ([A-Z0-9-]{9})/.exec(opened)?.[1] ?? ""
    expect(ctx, opened.slice(0, 400)).not.toBe("")
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    for (const close of closers) await close()
    await seed?.cleanup()
  })

  it.each([
    ["the package runs its own work after the response", undefined],
    ["the host runs the deferred task at once", (task: () => Promise<void>) => void task()],
    ["the host never runs the deferred task", () => {}],
  ])("should journal the 30 writes of 30 clients gone, when %s", async (_case, defer) => {
    const origin = await serve({ defer })
    const mark = `c${hex()}`
    for (let i = 0; i < CUTS; i++) {
      await send(origin, tool("write", page(`${mark}_${i}`)), { cutAfter: CUT_AFTER_MS, userAgent: mark })
      await settle(60)
    }
    await written(() => finished(mark), CUTS)
    await settle()
    const lines = await finished(mark)
    expect({ done: await pagesAt(mark), journaled: lines.length, refused: lines.filter((line) => line.is_error).length, started: await startedLeft(mark) }).toEqual({ done: CUTS, journaled: CUTS, refused: 0, started: CUTS })
  })

  it("should journal a read whose client left, in one line", async () => {
    const origin = await serve({ defer: () => {} })
    const mark = `r${hex()}`
    for (let i = 0; i < 10; i++) await send(origin, tool("read", { path: "guide" }), { cutAfter: CUT_AFTER_MS, userAgent: mark })
    await written(() => linesOf(mark), 10)
    await settle()
    expect((await linesOf(mark)).map((line) => [line.method, line.target, line.is_error])).toEqual(Array.from({ length: 10 }, () => ["tools/call", "guide", false]))
  })

  it("should journal every tool of one request whose client left", async () => {
    const origin = await serve({ defer: (task) => void task() })
    const mark = `b${hex()}`
    const batch = [1, 2, 3].flatMap((i) => [tool("write", page(`${mark}_${i}`), 2 * i), tool("read", { path: "guide" }, 2 * i + 1)])
    // Plusieurs appels dans un corps : la version du protocole qui l'admet.
    await send(origin, batch, { cutAfter: CUT_AFTER_MS, userAgent: mark, protocol: "2025-03-26" })
    await written(() => finished(mark), batch.length)
    await settle()
    const lines = await finished(mark)
    expect({ done: await pagesAt(mark), writes: lines.filter((line) => line.tool?.endsWith("_write")).length, reads: lines.filter((line) => line.tool?.endsWith("_read")).length }).toEqual({ done: 3, writes: 3, reads: 3 })
  })

  it("should journal the gestures of the administration server whose client left", async () => {
    await seed.admin`insert into platform.platform_staff (user_id, email) values (${ada.id}, ${ada.email})`
    const origin = await serve({ defer: () => {} })
    const mark = `a${hex()}`
    const admin = (name: string, args: Record<string, unknown>): Rpc => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    const opened = await send(origin, admin("admin_context", {}), { userAgent: mark, path: "/api/mcp-admin" })
    const code = /ctx: ([A-Z0-9-]{9})/.exec(opened)?.[1]
    for (let i = 0; i < 10; i++) {
      await send(origin, admin("admin_team", { ctx: code, op: "create", org: org.slug, name: `Équipe ${i}` }), { cutAfter: CUT_AFTER_MS, userAgent: mark, path: "/api/mcp-admin" })
      await settle(60)
    }
    await written(() => seed.admin`select 1 from platform.admin_journal where user_agent = ${mark} and op = 'create' and method = 'tools/call'`, 10)
    await settle()
    const lines = await seed.admin<{ method: string; n: number }[]>`
      select method, count(*)::int as n from platform.admin_journal where user_agent = ${mark} and op = 'create' and not is_error group by method order by method`
    const teams = await seed.admin`select 1 from platform.teams where org_id = ${org.id}`
    expect({ done: teams.length, lines: [...lines] }).toEqual({ done: 10, lines: [{ method: "tools/call", n: 10 }, { method: "tools/call:started", n: 10 }] })
  })
})
