// @vitest-environment node
// La ligne « commencé » d'un geste (`server/journal-started.ts`) : écrite avant lui, achevée par la ligne de son issue ;
// sans elle, rien ne part ; restée seule, elle se lit « commencé, fin inconnue », jamais réussie ni refusée. Les portes
// MCP des membres et de l'administration, l'API et l'appel par l'hôte, sur une base réelle (O de la fixture de référence).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { listActivities } from "../../packages/plateforme/server/activities"
import { adminJournalEntry, flushAdminJournal, startAdminGesture } from "../../packages/plateforme/server/admin/context"
import { listAdminLog } from "../../packages/plateforme/server/admin/journal"
import { lastConnections } from "../../packages/plateforme/server/connect"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { lastProcedure } from "../../packages/plateforme/server/connectors/resolution"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { homeContents } from "../../packages/plateforme/server/home-contents"
import type { Identity } from "../../packages/plateforme/server/identity"
import { lastHostSignature, writeJournal } from "../../packages/plateforme/server/journal"
import { isShownLine } from "../../packages/plateforme/server/journal-marks"
import { getConversation, listConversations } from "../../packages/plateforme/server/journal-read"
import type { Tx } from "../../packages/plateforme/server/sql"
import { usageSummary } from "../../packages/plateforme/server/usage"
import { connectDeps } from "../helpers/mcp"
import { connectAdminMcp } from "../helpers/mcp-admin"
import { seedAdminFixture, type AdminFixtureSql } from "../helpers/mcp-admin-sql"
import { ACCOUNTS, ORG, PEOPLE, referenceTables, teamOf } from "../helpers/reference-org"
import { seedReferenceTables, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import type { Row, Tables } from "../helpers/simulated-db"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"
import "../helpers/mail-simule"

const CTX = "7K3Q-M2XA"
const DRAFT_ID = "sim_1a2b3c4d"
const NOTHING_DONE = /Nothing was done: a call that writes, sends or deletes is recorded in the journal before it runs/

/** `db` dont le journal, et lui seul, ne s'écrit pas. */
function withoutJournal(db: PlatformDb): PlatformDb {
  const refusing = (sql: Tx): Tx =>
    new Proxy(sql, {
      apply(target, self, args) {
        const [strings] = args as [unknown]
        if (Array.isArray(strings) && /insert into platform\.(admin_)?journal/.test(strings.join("?"))) throw new Error("journal down")
        return Reflect.apply(target, self, args)
      },
    })
  return { tx: (fn, session) => db.tx((sql) => fn(refusing(sql)), session) }
}

describe.skipIf(!sqlConfigured)(portable("the started line of a gesture"), { timeout: 60_000 }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  const draft = (): Row => ({ id: DRAFT_ID, org_id: ORG.id, account_id: ACCOUNTS.ventes.id, connector: "mail", payload: { to: "sophie@valbrune.test", subject: "Votre rendez-vous", body: "Bonjour Sophie, …" }, status: "draft", sent_at: null })

  function tables(): Tables {
    const all = referenceTables()
    all.ctx = [{ code: CTX, org_id: ORG.id, user_id: PEOPLE.claire.id, rules_version: 1, host: null }]
    all.orgs[0].rules_version = 1
    for (const row of all.accounts) Object.assign(row, { mode: "simule", status: "active" })
    all.connector_activations = [{ org_id: ORG.id, connector: "mail", state: "active" }]
    all.sim_outbox = [draft()]
    return all
  }

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceTables(seed, tables())
  }, 180_000)
  afterAll(async () => {
    await seed?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    vi.restoreAllMocks()
    vi.spyOn(console, "error").mockImplementation(() => {})
    await seed.admin`delete from platform.journal where org_id = ${ref.org.id}`
    await seed.admin`delete from platform.sim_outbox where org_id = ${ref.org.id}`
    await ref.write({ sim_outbox: [draft()] })
  })

  const claire = (): Identity => ref.identityOf("claire", { teams: [teamOf("ventes", "claire")] })
  /** Une session de Claire dont les lignes d'issue s'empilent : ne pas les écrire, c'est arrêter le serveur avant elles. */
  async function session(wrap: (db: PlatformDb) => PlatformDb = (db) => db) {
    const db = wrap(await ref.db("claire"))
    const identity = claire()
    const activeConnectors = () => loadOpenConnectors(db, ref.org.id)
    const mcp = await connectDeps({ db, org: identity.org, caller: { kind: "member", identity }, userAgent: "unit-test", journal: [], activeConnectors, adoptedConnectors: activeConnectors, origin: "https://acme.test" })
    const sending = { function: "mail.send_draft", account: ACCOUNTS.ventes.label, arguments: { id: ref.id(DRAFT_ID) } }
    return { ...mcp, run: (fields: Record<string, unknown> = {}) => mcp.call("call", { ctx: ref.id(CTX), ...sending, ...fields }), sending }
  }
  type Line = { method: string; tool: string; target: string | null; args: Record<string, unknown> | null; is_error: boolean; team_id: string | null; account_id: string | null; error: string | null }
  const lines = async () => [...(await seed.admin<Line[]>`select method, tool, target, args, is_error, team_id, account_id, error from platform.journal where org_id = ${ref.org.id} order by id`)]
  const sent = async () => (await seed.admin`select 1 from platform.sim_outbox where org_id = ${ref.org.id} and status = 'sent'`).length

  it("should open a line before a sensitive call, once confirmed only, with the names of its arguments and none of their values", async () => {
    const { run, flush } = await session()
    expect((await run()).result.structuredContent).toMatchObject({ status: "needs_confirmation" })
    // Le récapitulatif n'est pas un geste.
    expect(await lines()).toEqual([])
    expect((await run({ confirm: true })).isError).toBe(false)
    const [started] = await lines()
    expect(started).toMatchObject({ method: "tools/call:started", target: "mail.send_draft", is_error: false, team_id: null, error: null })
    expect(started.args).toEqual({ ctx: ref.id(CTX), function: "mail.send_draft", account: expect.any(String), arguments: { id: "[withheld]" }, confirm: true, _started: expect.any(String) })
    expect(JSON.stringify(started)).not.toContain(ref.id(DRAFT_ID))

    await flush()
    const all = await lines()
    expect(all.map((line) => line.method)).toEqual(["tools/call:started", "tools/call", "tools/call"])
    expect(all[2].args?._started).toBe(started.args?._started)
    expect(all[1].args).not.toHaveProperty("_started")
  })

  it("should open no line for a call refused before it runs, nor for a read", async () => {
    const { run, call } = await session()
    expect((await run({ function: "mail.unknown", confirm: true })).isError).toBe(true)
    expect((await run({ arguments: { wrong: "x" }, confirm: true })).isError).toBe(true)
    expect((await run({ ctx: "ZZZZ-ZZZZ", confirm: true })).isError).toBe(true)
    await call("read", { ctx: ref.id(CTX), path: "journal" })
    await call("find", { ctx: ref.id(CTX), query: "rendez-vous" })
    expect(await lines()).toEqual([])
  })

  it("should run nothing when the line cannot be opened, and say so: call, write, feedback, host call", async () => {
    const { run, call } = await session(withoutJournal)
    const refused = await run({ confirm: true })
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(NOTHING_DONE)])
    expect(await sent()).toBe(0)

    const nodes = async () => (await seed.admin<{ n: number }[]>`select count(*)::int as n from platform.nodes where org_id = ${ref.org.id}`)[0].n
    const tickets = async () => (await seed.admin<{ n: number }[]>`select count(*)::int as n from platform.feedback where org_id = ${ref.org.id}`)[0].n
    const before = [await nodes(), await tickets()]
    const written = await call("write", { ctx: ref.id(CTX), path: "ventes/essai", title: "Essai", summary: "R.", ops: [{ op: "append", text: "x" }] })
    expect(written.text).toMatch(NOTHING_DONE)
    const reported = await call("feedback", { ctx: ref.id(CTX), type: "gap", text: "Un manque." })
    expect(reported.text).toMatch(NOTHING_DONE)
    expect([await nodes(), await tickets()]).toEqual(before)

    const input = { function: "mail.send_draft", account: ACCOUNTS.ventes.label, arguments: { id: ref.id(DRAFT_ID) }, confirm: true }
    await expect(callFunction(withoutJournal(await ref.db("claire")), claire(), input, { origin: "https://acme.test" })).rejects.toThrow(NOTHING_DONE)
    expect(await sent()).toBe(0)
  })

  it("should read a gesture that nothing ended as started, end unknown, then as done once its outcome is written", async () => {
    const { run, call, deps, journal } = await session()
    await run({ confirm: true })
    expect(await sent()).toBe(1)
    const code = ref.id(CTX)

    // Le serveur s'arrête ici : l'issue n'est pas écrite.
    const own = await getConversation(deps.db, claire(), code)
    expect(own?.summary).toMatchObject({ calls: 1, errors: 0, unfinished: 1 })
    expect(own?.calls).toMatchObject([{ tool: "call", target: "mail.send_draft", isError: false, unfinished: true, error: null, durationMs: null }])
    expect(JSON.stringify(own)).not.toContain("_started")
    const text = (await call("read", { ctx: code, path: "journal", section: code })).text
    expect(text).toContain("call mail.send_draft")
    expect(text).toContain("STARTED, end unknown")
    expect(text).toContain("1 started, end unknown")
    expect(text).not.toMatch(/ · OK| · ERROR/)

    const ada = ref.identityOf("ada")
    const adaDb = await ref.db("ada")
    expect((await usageSummary(adaDb, ada, { period: 30 })).totals).toMatchObject({ calls: 0, errors: 0, unfinished: 1 })
    expect((await listConversations(adaDb, ada, { periodDays: 1, errorsOnly: true })).total).toBe(0)
    // L'administrateur la lit sans une valeur ; un autre membre, même responsable de l'équipe, ne la lit pas.
    expect(JSON.stringify(await getConversation(adaDb, ada, code))).not.toContain(ref.id(DRAFT_ID))
    expect(await getConversation(await ref.db("marc"), ref.identityOf("marc"), code)).toBeNull()

    await writeJournal(deps.db, journal.filter((line) => line.target === "mail.send_draft"))
    const ended = await getConversation(deps.db, claire(), code)
    expect(ended?.summary).toMatchObject({ calls: 1, errors: 0 })
    expect(ended?.summary).not.toHaveProperty("unfinished")
    expect(ended?.calls[0]).not.toHaveProperty("unfinished")
    expect((await usageSummary(adaDb, ada, { period: 30 })).totals).toMatchObject({ calls: 1, errors: 0, unfinished: 0 })
  })

  it("should end the line of a gesture made outside any conversation, and show it only while nothing ends it", async () => {
    const input = { function: "mail.send_draft", account: ACCOUNTS.ventes.label, arguments: { id: ref.id(DRAFT_ID) }, confirm: true }
    expect((await callFunction(await ref.db("claire"), claire(), input, { origin: "https://acme.test" })).status).toBe("done")
    expect((await lines()).map((line) => line.method)).toEqual(["api:started", "api"])
    const shown = async () => (await seed.admin.begin((sql) => sql<{ method: string }[]>`select j.method from platform.journal j where j.org_id = ${ref.org.id} and ${isShownLine(sql, "journal")} order by j.id`)).map((line) => line.method)
    expect(await shown()).toEqual(["api"])
    // Un autre geste sans conversation, au même moment, n'achève pas celui-ci.
    await seed.admin`update platform.journal set args = args || '{"_started": "other"}' where org_id = ${ref.org.id} and method = 'api'`
    expect(await shown()).toEqual(["api:started", "api"])
  })

  it("should leave every other reading of the journal as it was, whatever the started lines", async () => {
    const [db, adaDb, ada, code] = [await ref.db("claire"), await ref.db("ada"), ref.identityOf("ada"), ref.id(CTX)]
    const line = (tool: string, target: string, method = "tools/call") => ({ org_id: ref.org.id, user_id: claire().user.id, ctx: method === "api" ? null : code, host: "a@1", user_agent: "u", method, tool: method === "api" ? tool : `${claire().org.prefix}_${tool}`, target, args: { publish: true } })
    const of = (page: string) => [line("context", page), line("read", page), line("write", page), line("call", "table.write"), line("POST nodes", page, "api")]
    const [first, second] = ["ventes/devis", "ventes/tarifs"]
    await seed.admin`update platform.nodes set kind = 'procedure' where org_id = ${ref.org.id} and path = any(${[first, second]})`
    const readings = async () => {
      const summary = await usageSummary(adaDb, ada, { period: 30 })
      return JSON.parse(JSON.stringify({
        usage: { ...summary, totals: { ...summary.totals, unfinished: undefined } },
        activities: await listActivities(db, claire(), { periodDays: 1 }),
        viewed: await homeContents(db, claire(), { tab: "viewed", scope: "org" }),
        connections: await lastConnections(db, claire()),
        signature: await lastHostSignature(db, claire(), "u"),
        procedure: await lastProcedure(db, claire(), code),
      }, (key, value) => (key === "since" || key === "until" ? undefined : value)))
    }
    await writeJournal(db, [{ ...line("", ""), method: "initialize", tool: null, target: null, ctx: null }, ...of(first)])
    const before = await readings()
    expect([before.viewed.items.length, before.usage.totals.calls, before.procedure?.path, before.signature]).toEqual([1, 4, first, "a@1"])
    await writeJournal(db, of(second).map((row, i) => ({ ...row, method: `${row.method}:started`, started: `mark${i}` })))
    expect(await readings()).toEqual(before)
    // Témoin : les mêmes lignes, achevées, changent chacune de ces lectures.
    await writeJournal(db, of(second))
    const after = await readings()
    for (const reading of ["usage", "activities", "viewed", "procedure"]) expect(after[reading], reading).not.toEqual(before[reading])
  })

  it("should never keep the mark a caller sends as an argument", async () => {
    const db = await ref.db("claire")
    await writeJournal(db, [{ org_id: ref.org.id, user_id: claire().user.id, method: "tools/call", args: { path: "guide", _started: "sent" } }])
    expect((await lines()).map((line) => line.args)).toEqual([{ path: "guide" }])
  })
})

describe.skipIf(!sqlConfigured)(portable("the started line of an administration gesture"), { timeout: 60_000 }, () => {
  let seed: SeededData
  let admin: AdminFixtureSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    admin = await seedAdminFixture(seed)
  }, 180_000)
  afterAll(async () => {
    await seed?.cleanup()
  }, 180_000)

  type Line = { method: string; tool: string; op: string | null; org_id: string | null; target: string | null; args: Record<string, unknown> | null }
  const lines = async (code: string) => [...(await seed.admin<Line[]>`select method, tool, op, org_id, target, args from platform.admin_journal where ctx = ${code} order by id`)]
  const teams = async () => (await seed.admin`select 1 from platform.teams where org_id = ${admin.orgs.acme.id}`).length

  it("should open a line before a gesture, not before a read nor a first step, and read it as started until it ends", async () => {
    const session = await connectAdminMcp(await admin.deps("sam"))
    const { code } = await session.openAdmin()
    const org = admin.orgs.acme.slug
    await session.call("admin_org", { ctx: code, op: "get", org })
    await session.call("admin_team", { ctx: code, op: "delete", org, team: "conseil" })
    expect((await lines(code)).map((line) => line.tool)).toEqual(["admin_context"])

    const before = await teams()
    expect((await session.call("admin_team", { ctx: code, op: "create", org, name: "Équipe Été" })).isError).toBe(false)
    expect(await teams()).toBe(before + 1)
    const started = (await lines(code))[1]
    expect(started).toMatchObject({ method: "tools/call:started", tool: "admin_team", op: "create", org_id: admin.orgs.acme.id, target: `org:${org}` })
    expect(started.args).toMatchObject({ op: "create", org, name: "[withheld]" })

    const log = await session.call("admin_journal", { ctx: code, op: "admin_log", code })
    expect(log.text).toContain("STARTED, end unknown")
    expect(log.structured).toMatchObject({ rows: [{ op: "create", is_error: null, unfinished: true }, { op: "ctx", is_error: false }] })
    await session.flush()
    expect((await session.call("admin_journal", { ctx: code, op: "admin_log", code })).text).not.toContain("STARTED")
  })

  it("should open a line before a platform access is renewed, without the reason it gives", async () => {
    const session = await connectAdminMcp(await admin.deps("sam"))
    const { code } = await session.openAdmin()
    const org = admin.orgs.acme.slug
    const renewed = await session.call("admin_org", { ctx: code, op: "grant_access", org, email: (await admin.deps("sam")).caller.email, reason: "Suite du réglage" })
    expect([renewed.isError, renewed.text]).toEqual([false, expect.stringContaining("platform access")])
    const [, started] = await lines(code)
    expect(started).toMatchObject({ method: "tools/call:started", op: "grant_access", org_id: admin.orgs.acme.id, args: { reason: "[withheld]" } })
    expect(JSON.stringify(started)).not.toContain("Suite du réglage")
    await session.flush()
  })

  it("should read a gesture without a session as done in the log of every session, once its outcome is written", async () => {
    const { db, caller } = await admin.deps("sam")
    const line = { ...adminJournalEntry(caller, { method: "tools/call", userAgent: null }), tool: "admin_team", op: "create", ctx: null, target: `nul-${Date.now()}` }
    const mine = async () => (await listAdminLog(db, caller, { days: 1, opsOf: () => ["create"] })).entries.filter((entry) => entry.target === line.target).map((entry) => [entry.method, entry.unfinished ?? false])
    const started = await startAdminGesture(db, caller, line)
    expect(await mine()).toEqual([["tools/call:started", true]])
    await flushAdminJournal(db, caller, [{ ...line, started }])
    expect(await mine()).toEqual([["tools/call", false]])
  })

  it("should do nothing when the line cannot be opened, and say so", async () => {
    const deps = await admin.deps("sam")
    const { code } = await (await connectAdminMcp(deps)).openAdmin()
    const session = await connectAdminMcp({ ...deps, db: withoutJournal(deps.db) })
    const before = await teams()
    const refused = await session.call("admin_team", { ctx: code, op: "create", org: admin.orgs.acme.slug, name: "Équipe Hiver" })
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(NOTHING_DONE)])
    expect(await teams()).toBe(before)
  })
})
