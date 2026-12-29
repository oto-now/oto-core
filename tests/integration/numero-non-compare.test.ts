// @vitest-environment node
// Un numéro qu'une lecture n'a pas pu comparer à celui de l'appel (`connecteurs-et-comptes.md` § Lire avant de demander
// l'accord), sur une vraie base et contre un faux service local : seul l'accord donné au récapitulatif qui le dit fait courir
// l'appel. Par le MCP, par le serveur de l'hôte, en file, et sur un hôte sans clé de coffre.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { runJobs } from "../../packages/plateforme/server/jobs/runner"
import { fakeService, readingConnector } from "../factories/confirm-reads"
import { connectDeps, type McpSession } from "../helpers/mcp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261229133900"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "a number that could not be compared"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

const TO = "+33612345678"
const HEAD = `Number not compared: to ${TO}. The call or the service gives no readable number: check the recipient before approving.\nSend to ${TO}:\nHello`

/** Le connecteur de test, signé par la clé de l'hôte : un compte sans secret s'ouvre aussi sans clé de coffre. `send_later` : la même fonction, longue. */
function connector(): ConnectorDefinition {
  const base = readingConnector(CONNECTOR)
  const now = base.functions.find((fn) => fn.name === `${CONNECTOR}.send_to_number`)
  if (!now) throw new Error("send_to_number is gone from the factory")
  return {
    ...base,
    credential: [{ name: "api_key", label: "API key", secret: true, holder: "host" }],
    modes: ["platform"],
    functions: [...base.functions, { ...now, name: `${CONNECTOR}.send_later`, background: true, timeoutMs: 60_000 }],
  } as ConnectorDefinition
}

type Data = { status?: string; confirm_token?: string }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 60_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let db: PlatformDb
  let identity: Identity
  let account: string
  let service: Awaited<ReturnType<typeof fakeService>>
  let mcp: McpSession
  let ctx: string
  let id: string

  /** Ce que le service dit du numéro de la conversation. */
  const contact = (value: string) => service.answers.set(`/chats/${id}`, { body: { name: "Ada", contact: value } })
  const args = () => ({ chat_id: id, to: TO, text: "Hello" })
  const assistant = async (confirm?: string | true, name = "send_to_number") => {
    const { text, isError, result } = await mcp.call("call", { ctx, function: `${CONNECTOR}_act.${name}`, arguments: args(), account, ...(confirm ? { confirm } : {}) })
    return { text, isError, data: (result.structuredContent ?? {}) as Data }
  }
  const server = (confirm?: true, name = "send_to_number") =>
    callFunction(db, identity, { function: `${CONNECTOR}_act.${name}`, arguments: args(), account, ...(confirm ? { confirm } : {}) }, { origin: "https://acme.test" })
  const REFUSED = { code: "needs_confirmation", details: { reason: "number_not_compared", arguments: ["to"] } }

  beforeAll(async () => {
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Crm')`
    o = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, CONNECTOR)
    db = fx.as(o.people.ada)
    identity = await resolveIdentity(db, o.host, { userId: o.people.ada.id, email: o.people.ada.email })
    registerConnectors([connector()], { hostCredentials: { [CONNECTOR]: () => ({ api_key: `hk_${hex(12)}` }) }, backgroundRunner: "process" })
    account = await fx.createAccount(o.org.id, { connector: CONNECTOR, ownerKind: "org", label: "Crm", mode: "reel" })
    service = await fakeService()
    const connectors = () => loadOpenConnectors(db, o.org.id)
    mcp = await connectDeps({ db, org: identity.org, caller: { kind: "member", identity }, userAgent: "unit-test", journal: [], activeConnectors: connectors, adoptedConnectors: connectors, origin: "https://acme.test" })
    ctx = (await mcp.openContext("Réponds à Ada")).code
  }, 180_000)

  beforeEach(() => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    id = hex(4)
    service.answers.clear()
    service.requests.length = 0
    vi.stubGlobal("fetch", service.fetch)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    registerConnectors([])
    await service?.close()
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      await admin`delete from platform.connectors where name = ${CONNECTOR}`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  it("should say it first in the summary, next to the recipient, and send once that summary is approved", async () => {
    contact("4567@lid")
    const asked = await assistant()
    expect(asked.data.status).toBe("needs_confirmation")
    expect(asked.text.startsWith(HEAD), asked.text).toBe(true)
    // `true` n'est l'accord d'aucun récapitulatif : il en rend un, et rien ne part.
    expect((await assistant(true)).data.status).toBe("needs_confirmation")
    expect(service.writes()).toEqual([])
    expect((await assistant(asked.data.confirm_token)).isError).toBe(false)
    expect(service.writes()).toEqual([`POST /v2/chats/${id}/messages`])
  })

  it("should refuse the direct call of the host's server, and tell what to do", async () => {
    contact("4567@lid")
    await expect(server(true)).rejects.toMatchObject(REFUSED)
    await expect(server(true)).rejects.toThrow("the user's assistant calls the function without confirm, shows the summary, then calls again with its confirm_token")
    const asked = await server()
    expect([asked.status, asked.text.startsWith(HEAD)]).toEqual(["needs_confirmation", true])
    expect(asked.text).toContain("do not call again with confirm: true")
    expect(service.writes()).toEqual([])
  })

  it("should let the direct call go when the numbers match, and refuse it as before when they differ", async () => {
    contact("33612345678@chat.example.net")
    const asked = await server()
    expect(asked.text).not.toContain("not compared")
    expect(asked.text).toContain("then call again with confirm: true.")
    expect((await server(true)).status).toBe("done")
    expect(service.writes()).toHaveLength(1)
    contact("33612345679@chat.example.net")
    await expect(server(true)).rejects.toMatchObject({ code: "invalid_arguments", details: { reason: "confirm_read_refused" } })
    expect(service.writes()).toHaveLength(1)
  })

  it("should refuse on an application without a vault key, where no summary can be approved by a token", async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", "")
    contact("4567@lid")
    const asked = await assistant()
    expect([asked.data.status, asked.data.confirm_token, asked.text.startsWith(HEAD)]).toEqual(["needs_confirmation", undefined, true])
    expect(asked.text).toContain("do not call again with confirm: true: it is refused while a number is not compared. This application gives no confirm_token, because its PLATFORM_VAULT_KEY is not set")
    const confirmed = await assistant(true)
    expect([confirmed.isError, confirmed.text]).toEqual([true, expect.stringContaining("the user does it in the service itself, or whoever runs the application sets that key.")])
    await expect(server(true)).rejects.toMatchObject(REFUSED)
    await expect(server(true)).rejects.toThrow("PLATFORM_VAULT_KEY is not set")
    expect(service.writes()).toEqual([])
    // Le numéro comparé et concordant : `confirm: true` y reste l'accord.
    contact("33612345678")
    expect((await assistant()).text).toContain("then call again with confirm: true.")
    expect((await assistant(true)).isError).toBe(false)
    expect(service.writes()).toHaveLength(1)
  })

  it("should queue a long function only after the same approval, then run it", async () => {
    contact("4567@lid")
    await expect(server(true, "send_later")).rejects.toMatchObject(REFUSED)
    const asked = await assistant(undefined, "send_later")
    expect(asked.text.startsWith(HEAD)).toBe(true)
    const queued = await assistant(asked.data.confirm_token, "send_later")
    expect([queued.isError, queued.data.status], queued.text).toEqual([false, "queued"])
    expect(service.writes()).toEqual([])
    await runJobs({ limit: 1 })
    expect(service.writes()).toEqual([`POST /v2/chats/${id}/messages`])
  })
})
