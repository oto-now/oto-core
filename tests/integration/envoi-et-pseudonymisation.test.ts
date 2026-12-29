// @vitest-environment node
// Une fonction qui envoie sans plafond (`sends: true`) dans une organisation qui pseudonymise (`connecteurs-et-comptes.md`
// § Dire si une fonction envoie), sur une vraie base et par la vraie porte MCP, avec un compte partagé ou sans clé : refusée
// avant l'accord comme à l'exécution, porte en panne comprise. Une fonction sans marque, ou qui dit ne rien envoyer, demande
// l'accord comme avant. Tiers faux, aucun réseau.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { registerSensitiveEntities } from "../../packages/plateforme/server/pseudonym/declaration"
import { describedConnector } from "../factories/described-connector"
import { connectDeps, type McpSession } from "../helpers/mcp"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const CONNECTOR = `t${hex(4)}`
const SUITE = "a send without limits where people are masked"
const ARGS = { label: "Fees", lines: [{ debit: "15.00" }, { credit: "15" }] }
type Data = { status?: string; confirm_token?: string }

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let mcp: McpSession
  let ctx: string
  let sent: number
  let masked: () => boolean

  const register = (sends: boolean | undefined, changes: Partial<ConnectorView> = {}) => {
    const base = describedConnector(CONNECTOR)
    registerConnectors([{ ...base, functions: base.functions.map((fn) => (fn.class === "sensitive" ? { ...fn, sends } : fn)), ...changes } as ConnectorView])
  }
  const ask = async (confirm?: string) => {
    const { text, isError, result } = await mcp.call("call", { ctx, function: `${CONNECTOR}_act.post_entry`, arguments: ARGS, ...(confirm ? { confirm } : {}) })
    return { text, isError, data: (result.structuredContent ?? {}) as Data }
  }
  const direct = () => callFunction(door.people.ada.db, door.people.ada.identity, { function: `${CONNECTOR}_act.post_entry`, arguments: ARGS, confirm: true }, { origin: door.origin })

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    vi.stubEnv("PLATFORM_PSEUDONYM_KEY", randomBytes(32).toString("base64"))
    register(true)
    door = await connectorDoor(CONNECTOR, "Crm")
    const { db, identity } = door.people.ada
    const account = await door.fx.createAccount(door.o.org.id, { connector: CONNECTOR, ownerKind: "org", label: "Crm", mode: "reel" })
    await setAccountSecret(db, identity, { account_id: account, input: { secret: { api_key: "k" } } })
    const connectors = () => loadOpenConnectors(db, door.o.org.id)
    mcp = await connectDeps({ db, org: identity.org, caller: { kind: "member", identity }, userAgent: "unit-test", journal: [], activeConnectors: connectors, adoptedConnectors: connectors, origin: door.origin })
    ctx = (await mcp.openContext("Passe l'écriture")).code
  }, 180_000)
  beforeEach(() => {
    sent = 0
    masked = () => true
    vi.stubGlobal("fetch", async () => {
      sent++
      return new Response("{}", { headers: { "content-type": "application/json" } })
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const person = { lastName: "Lovelace", firstNames: "Ada", emails: ["ada@example.invalid"] }
    registerSensitiveEntities([{ kind: "client", list: async () => [{ id: "c-1", values: person }], read: async () => person }], { enabled: async () => masked() })
  })
  afterEach(() => {
    registerSensitiveEntities(null)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  afterAll(async () => {
    registerConnectors([])
    vi.unstubAllEnvs()
    await door?.cleanup()
  }, 180_000)

  it("should refuse it before approval, at the run and through callFunction, on an account of the organisation", async () => {
    register(true)
    const asked = await ask()
    expect([asked.isError, asked.data.confirm_token]).toEqual([true, undefined])
    expect(asked.text).toContain("so the real recipient cannot be shown here for approval. Tell the user to send this message from Crm itself.")
    expect(await refusalOf(direct())).toMatchObject({ code: "forbidden", details: { reason: "pseudonymized_recipient" } })
    masked = () => {
      throw new Error("host down")
    }
    expect(await refusalOf(direct())).toMatchObject({ code: "internal", details: { reason: "pseudonymization_unavailable" } })
    // Allumée entre l'accord et l'envoi : rien ne part ; éteinte, le même accord sert.
    masked = () => false
    const approved = await ask()
    expect(approved.data.status).toBe("needs_confirmation")
    masked = () => true
    expect((await ask(approved.data.confirm_token)).isError).toBe(true)
    expect(sent).toBe(0)
    masked = () => false
    expect((await ask(approved.data.confirm_token)).isError).toBe(false)
    expect(sent).toBe(1)
    expect(await door.admin`select 1 from platform.connector_sends where connector = ${CONNECTOR}`).toHaveLength(0)
  })

  it("should refuse it on a connector without a key too", async () => {
    register(true, { auth: { kind: "none" }, credential: [], modes: ["platform"] })
    expect((await refusalOf(direct())).details).toEqual({ reason: "pseudonymized_recipient" })
    expect(sent).toBe(0)
    masked = () => false
    expect((await direct()).status).toBe("done")
    expect(sent).toBe(1)
  })

  it.each([undefined, false])("should change nothing for a function whose mark is %s", async (sends) => {
    register(sends)
    const asked = await ask()
    expect(asked.data.status).toBe("needs_confirmation")
    expect((await ask(asked.data.confirm_token)).isError).toBe(false)
    expect((await direct()).status).toBe("done")
    expect(sent).toBe(2)
  })
})
