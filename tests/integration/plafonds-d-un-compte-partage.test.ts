// @vitest-environment node
// Les plafonds d'envoi d'un compte hébergé partagé (`connecteurs-et-comptes.md` § Plafonds d'envoi), sur une vraie base et par
// la vraie porte : un seul décompte par compte du tiers, quelle que soit la personne qui envoie ; le droit relu en base au
// moment de réserver ; ce que dit le refus ; ce qui suit la personne qui tient le compte ; l'oubli de l'une ou de l'autre.
// Tiers faux, aucun réseau.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { listOrgAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { HostSendLimits } from "../../packages/plateforme/server/connectors/send-declaration"
import { limitedSend } from "../../packages/plateforme/server/connectors/send-limits"
import { listSends } from "../../packages/plateforme/server/connectors/sends"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { sendingConnector, sharedSendingConnector } from "../factories/sending-connector"
import { connectDeps } from "../helpers/mcp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229170900"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the send limits of a shared hosted account"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
const LOOSE: HostSendLimits = { intervalMs: 0, kinds: { reply: { perDay: 2, perTargetPerDay: 20 } } }
type Level = "read" | "write" | "sensitive" | "manage"
type Row = { sender: string | null; holder: string | null; state: string; linked_id: string; target: boolean; message: boolean }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let account: string
  const sentTo: string[] = []
  let answer: () => Response | Promise<Response>

  const idOf = (caller: Caller) => door.o.people[caller].id
  const register = (host: HostSendLimits = LOOSE, connector: ConnectorView = sharedSendingConnector(CONNECTOR)) =>
    registerConnectors([connector], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) }, sendLimits: { [CONNECTOR]: host } })
  const connect = async (caller: Caller, linkedId = `acc-${caller}`) =>
    (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${idOf(caller)}, ${`Compte ${linkedId}`}, 'reel', ${linkedId}, now() - interval '3 days') returning id`)[0].id
  const share = (to: Caller, level: Level = "sensitive", id = account) =>
    door.admin`insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${door.o.org.id}, ${id}, ${idOf(to)}, ${level})`
  const unshare = (from: Caller) => door.admin`delete from platform.access_rules where account_id = ${account} and subject_user_id = ${idOf(from)}`
  const send = (caller: Caller, to = "c-1", id = account) =>
    callFunction(door.people[caller].db, door.people[caller].identity, { function: `${CONNECTOR}_act.reply`, arguments: { chat_id: to, text: "Hello" }, confirm: true, account: id }, { origin: door.origin })
  const refused = async (caller: Caller, to?: string, id?: string) => {
    const before = sentTo.length
    const error = await refusalOf(send(caller, to, id))
    expect(sentTo).toHaveLength(before)
    return error
  }
  const rows = () =>
    door.admin<Row[]>`
      select user_id as sender, holder_user_id as holder, state, linked_id, target_ciphertext is not null as target, message_ciphertext is not null as message
        from platform.connector_sends where connector = ${CONNECTOR} order by reserved_at, id`
  const later = (by: string) => door.admin`update platform.connector_sends set reserved_at = reserved_at - ${by}::interval, settled_at = settled_at - ${by}::interval where connector = ${CONNECTOR}`
  const codeOf = (run: Promise<unknown>) => run.then(() => null, (error: { code?: string; cause?: { code?: string } }) => error.code ?? error.cause?.code)
  /** `reserve_send` au rôle du serveur, sans réserver ; `shared` absent : la forme d'origine. */
  const judge = (caller: Caller, shared?: boolean, id = account) =>
    codeOf(
      door.people[caller].db.tx(
        (sql) =>
          shared === undefined
            ? sql`select * from platform.reserve_send(null::uuid, ${id}::uuid, 'x.y', 'reply', '{d}'::text[], 0::bigint, 0::bigint, 5, null::integer)`
            : sql`select * from platform.reserve_send(null::uuid, ${id}::uuid, 'x.y', 'reply', '{d}'::text[], 0::bigint, 0::bigint, 5, null::integer, ${shared}::boolean)`,
        "server",
      ),
    )
  /** Court `run` pendant que le verrou de Lea est tenu, attend que `waiting` envois l'attendent, fait `meanwhile`, puis le rend. */
  const behindTheLock = async <T,>(waiting: number, run: () => Promise<T>, meanwhile?: () => Promise<unknown>): Promise<T> => {
    const other = await door.admin.reserve()
    try {
      await other`begin`
      await other`select pg_advisory_xact_lock(8101, hashtext(${`${CONNECTOR}/${idOf("lea")}`}))`
      const running = run()
      running.catch(() => {})
      let seen = 0
      for (let tries = 0; tries < 200 && seen < waiting; tries++) {
        seen = (await door.admin<{ count: number }[]>`select count(*)::int as count from pg_locks where locktype = 'advisory' and classid = 8101 and not granted`)[0].count
        if (seen < waiting) await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(seen).toBe(waiting)
      await meanwhile?.()
      await other`commit`
      return await running
    } finally {
      // Un échec avant `commit` ne laisse pas le verrou tenu.
      await other`rollback`
      other.release()
    }
  }

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    register()
    door = await connectorDoor(CONNECTOR, "Hosted Chat")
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
    account = await connect("lea")
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should count the sends of everyone who uses the account together, and keep who sent and who holds it", async () => {
    await share("claire")
    await share("paul")
    expect((await send("lea")).status).toBe("done")
    expect((await send("claire", "c-2")).status).toBe("done")
    expect(await rows()).toMatchObject([
      { sender: idOf("lea"), holder: idOf("lea"), state: "sent", message: true },
      { sender: idOf("claire"), holder: idOf("lea"), state: "sent", target: true, message: true },
    ])
    for (const caller of ["lea", "claire", "paul"] as const) expect((await refused(caller, "c-3")).details, caller).toMatchObject({ reason: "send_limit", limit: "per_day" })
    // Dans une autre organisation, le même compte du tiers : les mêmes places.
    const other = await door.fx.buildReferenceOrg()
    await door.admin`update platform.connector_sends set org_id = ${other.org.id} where connector = ${CONNECTOR}`
    expect((await refused("paul", "c-3")).details).toMatchObject({ limit: "per_day" })
  })

  it("should tell a person who borrows the account the limit and the time, never who sent nor how many", async () => {
    await share("claire")
    await send("lea")
    await send("lea")
    const borrowed = await refused("claire", "c-9")
    expect(borrowed.message).toMatch(/^Nothing was sent: this account has reached its daily sending limit, which is shared by everyone who uses it\. The next one can go from \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC: call again then, not before\.$/)
    expect(Object.keys(borrowed.details ?? {}).sort()).toEqual(["limit", "reason", "retry_at"])
    expect(borrowed.message).not.toContain(door.people.lea.identity.user.name)
    expect((await refused("lea", "c-9")).message).toContain("this account has reached its limit of 2 « reply » sends in 24 hours.")
    register({ intervalMs: 0, kinds: { reply: { perDay: 50, perTargetPerDay: 1 } } })
    expect((await refused("claire", "c-1")).message).toContain("this account has reached its daily sending limit to this recipient, which is shared by everyone who uses it.")
    expect((await send("claire", "c-9")).status).toBe("done")
  })

  it("should let one of two people go when they send at the same moment and one place is left", async () => {
    await share("claire")
    await send("lea", "c-0")
    const settled = await behindTheLock(2, () => Promise.allSettled([send("lea", "c-1"), send("claire", "c-2")]))
    expect(settled.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"])
    expect([sentTo.length, (await rows()).length]).toEqual([2, 2])
  })

  it("should never block two people who cross on two accounts of the same person", async () => {
    register({ intervalMs: 0, kinds: { reply: { perDay: 100, perTargetPerDay: 100 } } })
    const second = await connect("lea", "acc-second")
    await share("claire")
    await share("claire", "sensitive", second)
    const crossed = Array.from({ length: 12 }, (_, at) => send(at % 2 ? "lea" : "claire", `c-${at}`, at % 4 < 2 ? account : second))
    expect((await Promise.allSettled(crossed)).filter((one) => one.status === "rejected")).toEqual([])
    expect(sentTo).toHaveLength(12)
  })

  it("should follow the person who holds the account when it is replaced, and leave the account of the person who sent alone", async () => {
    await share("claire")
    await send("claire")
    await send("claire")
    await door.admin`delete from platform.accounts where id = ${account}`
    const replaced = await connect("lea", "acc-neuf")
    expect((await refused("lea", "c-5", replaced)).details).toMatchObject({ limit: "per_day" })
    const own = await connect("claire")
    expect((await send("claire", "c-5", own)).status).toBe("done")
  })

  it("should ask in the database the level the call asks, and no wider", async () => {
    expect(await judge("claire", true)).toBe("42501")
    for (const [level, expected] of [["read", "42501"], ["write", "42501"], ["sensitive", null], ["manage", null]] as const) {
      await share("claire", level)
      expect(await judge("claire", true), level).toBe(expected)
      // La forme d'origine, et un connecteur dont les comptes ne se partagent jamais : la personne qui tient le compte, elle seule.
      expect(await judge("claire"), level).toBe("42501")
      expect(await judge("claire", false), level).toBe("42501")
      await unshare("claire")
    }
    expect([await judge("lea"), await judge("lea", false), await judge("lea", true)]).toEqual([null, null, null])
    // Ni l'administrateur sans partage, ni un compte désactivé, sans liaison ou d'organisation.
    expect(await judge("ada", true)).toBe("42501")
    await share("claire")
    await door.admin`update platform.accounts set status = 'disabled' where id = ${account}`
    for (const caller of ["lea", "claire"] as const) expect(await judge(caller, true)).toBe("42501")
    const [{ id }] = await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, label, mode) values (${door.o.org.id}, ${CONNECTOR}, 'org', 'Commun', 'reel') returning id`
    expect(await judge("ada", true, id)).toBe("42501")
  })

  it("should refuse the account of a person who left the organisation, whatever the share", async () => {
    const gone = await door.fx.createUser({ fullName: "Partie Loin" })
    await door.admin`update platform.accounts set owner_user_id = ${gone.id} where id = ${account}`
    await share("claire")
    expect(await judge("claire", true)).toBe("42501")
    expect((await refused("claire")).code).not.toBe("rate_limited")
  })

  it("should refuse an old share of a connector whose accounts are never shared, by the service as in the database", async () => {
    await share("claire")
    register(LOOSE, sendingConnector(CONNECTOR))
    await refused("claire")
    expect(await rows()).toEqual([])
    expect((await send("lea")).status).toBe("done")
    // La réservation seule, sans le refus qui la précède dans un appel : la base refuse aussi.
    await later("1 minute")
    const { db, identity } = door.people.claire
    const ran = vi.fn(async () => "ran")
    const lent = { db, identity, account: { id: account, owner: { kind: "user", userId: idOf("lea") } } } as never
    const alone = (connector: ReturnType<typeof sendingConnector>) => {
      const fn = connector.functions.find((one) => one.name === `${CONNECTOR}.reply`)
      return limitedSend({ context: lent, connector, fn: fn as never, args: { chat_id: "c-5", text: "Hello" } }, ran)
    }
    expect((await refusalOf(alone(sendingConnector(CONNECTOR)))).code).toBe("forbidden")
    expect(ran).not.toHaveBeenCalled()
    expect(await alone(sharedSendingConnector(CONNECTOR))).toBe("ran")
  })

  it("should send nothing once the share is withdrawn, between approval and the call as while waiting for a place", async () => {
    await share("claire")
    const { db, identity } = door.people.claire
    const connectors = () => loadOpenConnectors(db, door.o.org.id)
    const mcp = await connectDeps({ db, org: identity.org, caller: { kind: "member", identity }, userAgent: "unit-test", journal: [], activeConnectors: connectors, adoptedConnectors: connectors, origin: door.origin })
    const ctx = (await mcp.openContext("Réponds à Ada")).code
    const call = async (confirm?: string) => mcp.call("call", { ctx, function: `${CONNECTOR}_act.reply`, account, arguments: { chat_id: "c-1", text: "Hello" }, ...(confirm ? { confirm } : {}) })
    const asked = (await call()).result.structuredContent as { status?: string; confirm_token?: string }
    expect(asked.status).toBe("needs_confirmation")
    await unshare("claire")
    expect((await call(asked.confirm_token)).isError).toBe(true)
    await share("claire")
    const late = await behindTheLock(1, () => refusalOf(send("claire")), () => unshare("claire"))
    expect(late.code).toBe("forbidden")
    expect([sentTo, await rows()]).toEqual([[], []])
  })

  it("should still record the outcome of a send whose share is withdrawn while it leaves, for the person who sent only", async () => {
    await share("claire")
    answer = async () => {
      await unshare("claire")
      return new Response(JSON.stringify({ id: "m-1" }), { headers: { "content-type": "application/json" } })
    }
    expect((await send("claire")).status).toBe("done")
    expect(await rows()).toMatchObject([{ state: "sent", message: true }])
    const [{ id }] = await door.admin<{ id: string }[]>`update platform.connector_sends set state = 'uncertain', settled_at = null where connector = ${CONNECTOR} returning id`
    const settle = (caller: Caller) => door.people[caller].db.tx((sql) => sql`select platform.settle_send(${id}, 'refused') as done`, "server")
    expect(await settle("lea")).toMatchObject([{ done: false }])
    expect(await settle("claire")).toMatchObject([{ done: true }])
  })

  it("should list a send to the person who made it and to the one who holds the account, with the name of who sent, and mark the account for those who can send from it", async () => {
    await share("claire")
    await share("paul", "write")
    await send("claire", "chat-ada")
    const listed = async (caller: Caller) => (await listSends(door.people[caller].db, door.people[caller].identity, CONNECTOR)).sends
    expect(await listed("claire")).toMatchObject([{ account: { id: account }, target: "chat-ada", messageId: "m-1", result: "sent" }])
    expect((await listed("claire"))[0]).not.toHaveProperty("by")
    expect(await listed("lea")).toMatchObject([{ account: { id: account }, target: "chat-ada", messageId: "m-1", result: "sent", by: { name: door.people.claire.identity.user.name } }])
    // Ni l'administrateur, ni une autre personne à qui le compte est partagé, par le service comme dans la base au rôle du serveur ; ni l'équipe plateforme.
    const staff = await door.fx.createUser({ fullName: "Sol Équipe" })
    await door.fx.makeStaff(staff.id)
    for (const other of ["ada", "paul"] as const) expect(await listed(other), other).toEqual([])
    for (const db of [door.people.ada.db, door.people.paul.db, door.fx.as(staff as never)]) {
      expect(await db.tx((sql) => sql`select id from platform.connector_sends where connector = ${CONNECTOR}`, "server")).toHaveLength(0)
    }
    // La personne qui emprunte ne lit que les siens.
    await send("lea", "chat-bob")
    expect((await listed("claire")).map((one) => one.target)).toEqual(["chat-ada"])
    expect((await listed("lea")).map((one) => [one.target, one.by?.name])).toEqual([["chat-bob", undefined], ["chat-ada", door.people.claire.identity.user.name]])
    // Le partage retiré : chacune garde ce qu'elle lisait.
    await unshare("claire")
    expect([(await listed("lea")).length, (await listed("claire")).length]).toEqual([2, 1])
    const marked = async (caller: Caller) => (await listOrgAccounts(door.people[caller].db, door.people[caller].identity)).find((one) => one.id === account)?.sends
    await share("claire")
    expect([await marked("lea"), await marked("claire"), await marked("paul"), await marked("ada")]).toEqual([true, true, undefined, undefined])
  })

  it("should say an account no longer shared to the person who borrowed it, deleted or not, and a deleted account to the one who held it only", async () => {
    await share("claire")
    await send("claire")
    await send("lea", "c-2")
    const lost = async (caller: Caller) => (await listSends(door.people[caller].db, door.people[caller].identity, CONNECTOR)).sends.map((one) => [one.account?.id ?? null, one.unshared])
    expect(await lost("claire")).toEqual([[account, undefined]])
    await unshare("claire")
    expect(await lost("claire")).toEqual([[null, true]])
    expect(await lost("lea")).toEqual([[account, undefined], [account, undefined]])
    await door.admin`delete from platform.accounts where id = ${account}`
    expect(await lost("claire")).toEqual([[null, true]])
    expect(await lost("lea")).toEqual([[null, undefined], [null, undefined]])
  })

  it("should list a send to the holder without a name once the person who sent is forgotten", async () => {
    const gone = await door.fx.createUser({ fullName: "Partie Loin" })
    await share("claire")
    await send("claire", "chat-ada")
    await door.admin`update platform.connector_sends set user_id = ${gone.id} where connector = ${CONNECTOR}`
    const listed = async () => (await listSends(door.people.lea.db, door.people.lea.identity, CONNECTOR)).sends
    expect(await listed()).toMatchObject([{ target: "chat-ada", by: { name: null } }])
    await door.admin`select platform.forget_user(${gone.id})`
    expect(await listed()).toMatchObject([{ target: null, messageId: null, by: { name: null } }])
  })

  it("should say before approval that the holder can see a send made with their account, and nothing of it on one's own", async () => {
    await share("claire")
    const summary = async (caller: Caller, name = "reply") => {
      const { db, identity } = door.people[caller]
      const asked = await callFunction(db, identity, { function: `${CONNECTOR}_act.${name}`, arguments: { chat_id: "c-1", text: "Hello" }, account }, { origin: door.origin })
      expect(asked.status).toBe("needs_confirmation")
      return JSON.stringify(asked)
    }
    const line = `This account belongs to ${door.people.lea.identity.user.name}, who can see what you send with it.`
    expect(await summary("claire")).toContain(line)
    expect(await summary("lea")).not.toContain("who can see what you send")
    expect(sentTo).toEqual([])
  })

  it("should keep the count of the account for 24 hours when the person who sent is forgotten, without them, and erase all when the holder is", async () => {
    const gone = await door.fx.createUser({ fullName: "Partie Loin" })
    await share("claire")
    await send("claire", "c-1")
    await send("claire", "c-2")
    // Un envoi que les plafonds ne lisent plus part tout de suite.
    await door.admin`insert into platform.connector_sends (id, org_id, user_id, holder_user_id, account_id, connector, linked_id, function, kind, target_digest, state, reserved_at, settled_at)
      values (gen_random_uuid(), ${door.o.org.id}, ${idOf("claire")}, ${idOf("lea")}, ${account}, ${CONNECTOR}, 'acc-lea', 'x.y', 'reply', 'x', 'sent', now() - interval '30 hours', now())`
    await door.admin`update platform.connector_sends set user_id = ${gone.id} where connector = ${CONNECTOR}`
    await door.admin`select platform.forget_user(${gone.id})`
    const kept = { sender: null, holder: idOf("lea"), state: "sent", target: false, message: false }
    expect(await rows()).toMatchObject([kept, kept])
    expect((await refused("lea", "c-3")).details).toMatchObject({ limit: "per_day" })
    await door.admin`select platform.purge_connector_sends()`
    expect(await rows()).toHaveLength(2)
    await later("25 hours")
    await door.admin`select platform.purge_connector_sends()`
    expect(await rows()).toEqual([])
    await send("claire")
    await door.admin`update platform.connector_sends set holder_user_id = ${gone.id} where connector = ${CONNECTOR}`
    await door.admin`select platform.forget_user(${gone.id})`
    expect(await rows()).toEqual([])
  })
})
