// @vitest-environment node
// Les plafonds d'envoi d'un compte hébergé (`connecteurs-et-comptes.md` § Plafonds d'envoi), sur une vraie base et par la
// vraie porte MCP : chaque plafond, avant l'accord et à l'exécution, avant tout appel au tiers ; deux envois simultanés ; un
// envoi incertain garde sa place, un refus la rend ; débrancher ne remet rien à zéro ; une organisation qui pseudonymise
// n'envoie pas. Le temps passe en reculant les lignes. Tiers faux, aucun réseau.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { HostSendLimits } from "../../packages/plateforme/server/connectors/send-declaration"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { registerSensitiveEntities } from "../../packages/plateforme/server/pseudonym/declaration"
import { sendingConnector } from "../factories/sending-connector"
import { connectDeps, type McpSession } from "../helpers/mcp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229143000"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the send limits of a hosted account"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
type Data = { status?: string; confirm_token?: string }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let mcp: McpSession
  let ctx: string
  const sentTo: string[] = []
  let answer: () => Response | Promise<Response>

  const register = (host?: HostSendLimits) =>
    registerConnectors([sendingConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) }, ...(host ? { sendLimits: { [CONNECTOR]: host } } : {}) })
  const connect = async (caller: Caller, linkedId = `acc-${caller}`, since = "3 days", org = door.o.org.id) =>
    (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${org}, ${CONNECTOR}, 'user', ${door.o.people[caller].id}, ${`Compte ${linkedId}`}, 'reel', ${linkedId}, now() - ${since}::interval) returning id`)[0].id
  const send = (caller: Caller, fn: "reply" | "start", to = "c-1", account?: string) =>
    callFunction(door.people[caller].db, door.people[caller].identity, { function: `${CONNECTOR}_act.${fn}`, arguments: { [fn === "reply" ? "chat_id" : "person_id"]: to, text: "Hello" }, confirm: true, ...(account ? { account } : {}) }, { origin: door.origin })
  const refused = async (caller: Caller, fn: "reply" | "start", to?: string, account?: string) => {
    const before = sentTo.length
    const error = await refusalOf(send(caller, fn, to, account))
    expect(sentTo).toHaveLength(before)
    return error
  }
  /** Des envois déjà partis du compte `linkedId`, `ago` avant maintenant. */
  const past = (caller: Caller, count: number, { kind = "reply", ago = "1 hour", to = "c-1", linkedId = `acc-${caller}`, state = "sent" } = {}) =>
    door.admin`
      insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, state, reserved_at, settled_at)
      select gen_random_uuid(), ${door.o.org.id}, ${door.o.people[caller].id}, gen_random_uuid(), ${CONNECTOR}, ${linkedId}, 'x.y', ${kind}, ${`digest-${to}`}, ${state}, now() - ${ago}::interval, now() - ${ago}::interval
        from generate_series(1, ${count})`
  const rows = () => door.admin<{ state: string; settled: boolean; function: string; kind: string }[]>`select state, settled_at is not null as settled, function, kind from platform.connector_sends where connector = ${CONNECTOR} order by reserved_at, id`
  /** Le temps passe : chaque envoi recule. */
  const later = (by: string) => door.admin`update platform.connector_sends set reserved_at = reserved_at - ${by}::interval, settled_at = settled_at - ${by}::interval where connector = ${CONNECTOR}`
  const call = async (args: Record<string, unknown>, confirm?: string, fn = "reply") => {
    const { text, isError, result } = await mcp.call("call", { ctx, function: `${CONNECTOR}_act.${fn}`, arguments: args, ...(confirm ? { confirm } : {}) })
    return { text, isError, data: (result.structuredContent ?? {}) as Data }
  }

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    register()
    door = await connectorDoor(CONNECTOR, "Hosted Chat")
    const { db, identity } = door.people.lea
    const connectors = () => loadOpenConnectors(db, door.o.org.id)
    mcp = await connectDeps({ db, org: identity.org, caller: { kind: "member", identity }, userAgent: "unit-test", journal: [], activeConnectors: connectors, adoptedConnectors: connectors, origin: door.origin })
    ctx = (await mcp.openContext("Réponds à Ada")).code
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    vi.unstubAllEnvs()
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    register()
    sentTo.length = 0
    answer = () => new Response(JSON.stringify({ id: `m-${sentTo.length}` }), { headers: { "content-type": "application/json" } })
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      sentTo.push((JSON.parse(String(init.body)) as { to: string }).to)
      return answer()
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.connector_sends where connector = ${CONNECTOR}`
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should let one send go, then wait twenty seconds whatever the kind, and say when to call again", async () => {
    await connect("lea")
    expect((await send("lea", "reply")).status).toBe("done")
    expect(await rows()).toEqual([{ state: "sent", settled: true, function: `${CONNECTOR}.reply`, kind: "reply" }])
    const error = await refused("lea", "start", "p-1")
    expect(error).toMatchObject({ code: "rate_limited", details: { reason: "send_limit", limit: "interval" } })
    const retry = Date.parse(String(error.details?.retry_at))
    expect([retry > Date.now() + 10_000, retry <= Date.now() + 21_000]).toEqual([true, true])
    expect(error.message).toMatch(/^Nothing was sent: this account waits 20 seconds between two sends\. The next one can go from \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC: call again then, not before\.$/)
    await later("21 seconds")
    expect((await send("lea", "start", "p-1")).status).toBe("done")
    expect(sentTo).toEqual(["c-1", "p-1"])
  })

  it("should open first messages 24 hours after the account is connected or reconnected, then allow three in 24 rolling hours; replies are not held", async () => {
    const id = await connect("lea", "acc-lea", "23 hours")
    const early = await refused("lea", "start")
    expect(early.message).toContain("« new conversation » sends open 24 hours after this account is connected or reconnected.")
    expect(Math.round((Date.parse(String(early.details?.retry_at)) - Date.now()) / 60_000)).toBe(60)
    expect((await send("lea", "reply")).status).toBe("done")
    await later("1 minute")
    await door.admin`update platform.accounts set linked_at = now() - interval '25 hours' where id = ${id}`
    await past("lea", 1, { kind: "new_conversation", ago: "23 hours" })
    await past("lea", 1, { kind: "new_conversation", ago: "2 hours" })
    expect((await send("lea", "start")).status).toBe("done")
    await later("1 minute")
    const full = await refused("lea", "start")
    expect(full).toMatchObject({ message: expect.stringContaining("this account has reached its limit of 3 « new conversation » sends in 24 hours."), details: { limit: "per_day" } })
    // La place se rouvre quand la plus ancienne des trois a vingt-quatre heures.
    expect(Math.round((Date.parse(String(full.details?.retry_at)) - Date.now()) / 60_000)).toBe(59)
    await later("1 hour")
    expect((await send("lea", "start")).status).toBe("done")
  })

  it("should allow fifty replies in 24 hours, twenty to the same conversation", async () => {
    await connect("lea")
    expect((await send("lea", "reply", "c-1")).status).toBe("done")
    await later("1 hour")
    await door.admin`insert into platform.connector_sends select gen_random_uuid(), org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, state, reserved_at, settled_at from platform.connector_sends s, generate_series(1, 19) where connector = ${CONNECTOR}`
    // Une espace autour ne fait pas une autre conversation.
    const same = await refused("lea", "reply", " c-1 ")
    expect(same).toMatchObject({ message: expect.stringContaining("this account has reached its limit of 20 « reply » sends to the same recipient in 24 hours."), details: { limit: "per_target" } })
    expect((await send("lea", "reply", "c-2")).status).toBe("done")
    await later("1 minute")
    await past("lea", 29)
    expect((await refused("lea", "reply", "c-3")).message).toContain("this account has reached its limit of 50 « reply » sends in 24 hours.")
  })

  it("should count one recipient for a phone number however it is written, and leave any other id as it is", async () => {
    register({ intervalMs: 0, kinds: { reply: { perTargetPerDay: 1 } } })
    await connect("lea")
    expect((await send("lea", "reply", "+33 6 12 34 56 78")).status).toBe("done")
    for (const same of ["+33612345678", "0033612345678", "00 33 6-12-34-56-78", "(+33) 6.12.34.56.78"]) expect((await refused("lea", "reply", same)).details, same).toMatchObject({ limit: "per_target" })
    // Un autre numéro, un numéro national, des chiffres sans préfixe, un identifiant : chacun compte pour soi.
    for (const other of ["+33612345679", "06 12 34 56 78", "0612345678", "33612345678", "33612345678@chat.example.net", "c-1", "c 1"]) expect((await send("lea", "reply", other)).status, other).toBe("done")
    expect((await refused("lea", "reply", "c-1")).details).toMatchObject({ limit: "per_target" })
    // Le service reçoit le numéro tel que l'appel l'a écrit.
    expect(sentTo[0]).toBe("+33 6 12 34 56 78")
  })

  it("should let one of two simultaneous sends go when one place is left", async () => {
    register({ intervalMs: 0 })
    await connect("lea")
    await past("lea", 49)
    const holder = await door.admin.reserve()
    let settled: PromiseSettledResult<unknown>[]
    try {
      // Les deux attendent le verrou de la personne, puis se suivent.
      await holder`begin`
      await holder`select pg_advisory_xact_lock(8101, hashtext(${`${CONNECTOR}/${door.o.people.lea.id}`}))`
      const both = Promise.allSettled([send("lea", "reply", "c-1"), send("lea", "reply", "c-2")])
      for (let tries = 0; tries < 100; tries++) {
        const [{ waiting }] = await door.admin<{ waiting: number }[]>`select count(*)::int as waiting from pg_locks where locktype = 'advisory' and classid = 8101 and not granted`
        if (waiting === 2) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder`commit`
      settled = await both
    } finally {
      holder.release()
    }
    expect(settled.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"])
    expect([sentTo.length, (await rows()).length]).toEqual([1, 50])
  })

  it("should keep the place of a send without an answer, and give back that of a refused one", async () => {
    register({ intervalMs: 0, kinds: { reply: { perDay: 1 } } })
    await connect("lea")
    answer = () => new Response(JSON.stringify({ error: "x" }), { status: 404, headers: { "content-type": "application/json" } })
    expect((await refusalOf(send("lea", "reply"))).message).toContain("No such conversation")
    expect(await rows()).toMatchObject([{ state: "refused", settled: true }])
    answer = () => Promise.reject(new TypeError("socket hang up"))
    expect((await refusalOf(send("lea", "reply"))).details).toMatchObject({ may_be_done: true })
    expect((await rows()).map((row) => row.state)).toEqual(["refused", "uncertain"])
    expect((await refused("lea", "reply")).details).toMatchObject({ limit: "per_day" })
  })

  it("should count a send whose server stopped before the end", async () => {
    register({ intervalMs: 0, kinds: { reply: { perDay: 1 } } })
    await connect("lea")
    let during: { state: string; settled: boolean }[] = []
    answer = async () => {
      during = await rows()
      return new Response("{}", { headers: { "content-type": "application/json" } })
    }
    await send("lea", "reply")
    // Pendant l'appel au tiers, la place est prise et l'issue déjà dite inconnue.
    expect(during).toMatchObject([{ state: "uncertain", settled: false }])
  })

  it("should start nothing again from zero after a disconnection, a deletion, a replacement or in another organisation, and count each account alone", async () => {
    register({ intervalMs: 0, kinds: { reply: { perDay: 2 } } })
    const id = await connect("lea")
    await past("lea", 2)
    // Un autre compte en service de la même personne, et celui d'une autre : leurs propres plafonds.
    const second = await connect("lea", "acc-second")
    expect((await send("lea", "reply", "c-1", second)).status).toBe("done")
    await connect("claire")
    expect((await send("claire", "reply")).status).toBe("done")
    await door.admin`update platform.accounts set status = 'disabled' where id = ${id}`
    expect((await refused("lea", "reply", "c-1", second)).details).toMatchObject({ limit: "per_day" })
    await door.admin`update platform.accounts set status = 'active' where id = ${id}`
    expect((await refused("lea", "reply", "c-1", id)).details).toMatchObject({ limit: "per_day" })
    // Supprimé, puis rebranché sous un autre identifiant chez le tiers.
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR} and owner_user_id = ${door.o.people.lea.id}`
    const again = await connect("lea", "acc-neuf")
    expect((await refused("lea", "reply", "c-1", again)).details).toMatchObject({ limit: "per_day" })
    // Le même compte du tiers, relié dans une autre organisation : les mêmes places.
    const other = await door.fx.buildReferenceOrg()
    await door.admin`update platform.connector_sends set org_id = ${other.org.id}, linked_id = 'acc-claire', user_id = ${door.o.people.claire.id} where connector = ${CONNECTOR}`
    expect((await refused("claire", "reply")).details).toMatchObject({ limit: "per_day" })
  })

  it("should follow the values the host gives at startup, a closed kind included", async () => {
    await connect("lea")
    register({ kinds: { reply: { perDay: 0 } } })
    const closed = await refused("lea", "reply")
    expect([closed.message, closed.details]).toEqual(["Nothing was sent: « reply » sends are closed on this application. Do not call again: tell the user.", { reason: "send_limit", limit: "closed" }])
    register({ kinds: { reply: { perDay: 1 } } })
    expect((await send("lea", "reply")).status).toBe("done")
    await later("1 minute")
    expect((await refused("lea", "reply")).details).toMatchObject({ limit: "per_day" })
  })

  it("should refuse before asking for approval, and keep an approval given while the account waits", async () => {
    await connect("lea")
    const asked = await call({ chat_id: "c-1", text: "Hello" })
    expect(asked.data.status).toBe("needs_confirmation")
    expect(await rows()).toEqual([])
    await past("lea", 1, { ago: "5 seconds" })
    const early = await call({ chat_id: "c-1", text: "Hello" }, asked.data.confirm_token)
    expect([early.isError, early.text]).toEqual([true, expect.stringContaining("waits 20 seconds between two sends")])
    await later("1 minute")
    expect((await call({ chat_id: "c-1", text: "Hello" }, asked.data.confirm_token)).isError).toBe(false)
    await past("lea", 50)
    const full = await call({ chat_id: "c-9", text: "Hello" })
    expect([full.isError, full.data.confirm_token, full.text]).toEqual([true, undefined, expect.stringContaining("limit of 50 « reply » sends in 24 hours")])
    expect(sentTo).toEqual(["c-1"])
  })

  it("should send nothing in an organisation that masks people, before approval as at the call, its gate broken too; other functions stay", async () => {
    await connect("lea")
    vi.stubEnv("PLATFORM_PSEUDONYM_KEY", randomBytes(32).toString("base64"))
    const person = { lastName: "Lovelace", firstNames: "Ada", emails: ["ada@example.invalid"] }
    let enabled: () => boolean = () => true
    registerSensitiveEntities([{ kind: "client", list: async () => [{ id: "c-1", values: person }], read: async () => person }], { enabled: async () => enabled() })
    try {
      const asked = await call({ chat_id: "c-1", text: "Hello" })
      expect([asked.isError, asked.data.confirm_token]).toEqual([true, undefined])
      expect(asked.text).toContain("so the real recipient cannot be shown here for approval. Tell the user to send this message from Hosted Chat itself.")
      const direct = await refused("lea", "reply")
      expect([direct.code, direct.details]).toEqual(["forbidden", { reason: "pseudonymized_recipient" }])
      // Allumée entre l'accord et l'envoi : rien ne part.
      enabled = () => false
      const approved = await call({ chat_id: "c-1", text: "Hello" })
      expect(approved.data.status).toBe("needs_confirmation")
      enabled = () => true
      expect((await call({ chat_id: "c-1", text: "Hello" }, approved.data.confirm_token)).isError).toBe(true)
      enabled = () => {
        throw new Error("host down")
      }
      expect(await refused("lea", "reply")).toMatchObject({ code: "internal", details: { reason: "pseudonymization_unavailable" } })
      expect([sentTo, await rows()]).toEqual([[], []])
      // Une fonction qui n'envoie rien ne change pas : elle demande l'accord.
      enabled = () => true
      const other = await call({ label: "Fees", lines: [{ debit: "15.00" }, { credit: "15" }] }, undefined, "post_entry")
      expect(other.data.status).toBe("needs_confirmation")
    } finally {
      registerSensitiveEntities(null)
      vi.stubEnv("PLATFORM_PSEUDONYM_KEY", undefined)
    }
  })

  it("should let no session write a send, read its third party id, nor settle that of another", async () => {
    await connect("lea")
    await send("lea", "reply")
    const [{ id }] = await door.admin<{ id: string }[]>`select id from platform.connector_sends where connector = ${CONNECTOR}`
    const code = (run: Promise<unknown>) => run.then(() => null, (error: { code?: string; cause?: { code?: string } }) => error.code ?? error.cause?.code)
    const { lea, claire, ada } = door.people
    expect(await code(lea.db.tx((sql) => sql`update platform.connector_sends set state = 'refused' where id = ${id}`))).toBe("42501")
    expect(await code(lea.db.tx((sql) => sql`select linked_id from platform.connector_sends`))).toBe("42501")
    expect(await code(lea.db.tx((sql) => sql`select platform.settle_send(${id}, 'refused')`))).toBe("42501")
    for (const other of [claire, ada]) expect(await other.db.tx((sql) => sql`select id from platform.connector_sends`)).toHaveLength(0)
    expect(await lea.db.tx((sql) => sql`select id from platform.connector_sends where id = ${id}`)).toHaveLength(1)
    await door.admin`update platform.connector_sends set state = 'uncertain', settled_at = null where id = ${id}`
    expect(await claire.db.tx((sql) => sql`select platform.settle_send(${id}, 'refused') as done`, "server")).toMatchObject([{ done: false }])
  })

  it("should keep the last 24 hours when the purge passes, and drop the lines of a forgotten person", async () => {
    await past("lea", 1, { ago: "23 hours" })
    await past("lea", 1, { ago: "100 days" })
    await door.admin`select platform.purge_connector_sends()`
    expect(await rows()).toHaveLength(1)
    const gone = await door.fx.createUser({ fullName: "Partie Loin" })
    await door.admin`update platform.connector_sends set user_id = ${gone.id} where connector = ${CONNECTOR}`
    await door.admin`select platform.forget_user(${gone.id})`
    expect(await rows()).toEqual([])
  })
})
