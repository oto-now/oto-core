// @vitest-environment node
// L'usage unique d'un jeton de confirmation (H86, `server/confirm-use.ts`), sur une vraie base et un tiers simulé : un
// jeton fait courir son appel une fois, même demandé deux fois ensemble par deux connexions ; déjà pris, il ne relance rien
// et la réponse dit ce que l'on sait ; ce qui a été montré est relu avant de courir ; la table ne garde que des empreintes,
// un état et des dates. Un appelant de confiance et un hôte sans clé gardent `confirm: true`. Le connecteur décrit porte un
// nom propre au passage, retiré à la fin ; `fetch` est simulé, aucun réseau.
import { createHash, randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as z from "zod/v4"
import { runCall, type CallDeps, type CallOutput } from "../../packages/plateforme/server/calls"
import { defineFunction, type CatalogFunction } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions } from "../../packages/plateforme/server/catalog/registry"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { GestureNotRecorded } from "../../packages/plateforme/server/journal-started"
import { describedConnector } from "../factories/described-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { codeOf, createSqlFixtures, spyDb, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261229133900"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SEND = `${CONNECTOR}_act.send`
const PURGE = `${CONNECTOR}_act.purge`
const ORIGIN = "https://acme.test"

/** Un envoi, et une suppression mise en file, toutes deux sensibles. */
function connector(): ConnectorDefinition {
  const text = { type: "string", minLength: 1 }
  return {
    ...describedConnector(CONNECTOR),
    probe: undefined,
    functions: [
      {
        name: `${CONNECTOR}.send`, connector: CONNECTOR, class: "sensitive", act: true, description: "Send one message.",
        schema: { type: "object", additionalProperties: false, required: ["to", "text"], properties: { to: text, text } },
        examples: [{ title: "One message", input: { to: "a@example.invalid", text: "Hello" } }], refusals: [],
        request: { method: "POST", path: "/messages", pathParams: [], query: {}, body: { to: "to", text: "text" }, headers: {} },
        confirm: { summary: "Send to {to}:\n{text}" },
      },
      {
        name: `${CONNECTOR}.purge`, connector: CONNECTOR, class: "sensitive", act: true, description: "Delete one archive for good.",
        schema: { type: "object", additionalProperties: false, required: ["archive_id"], properties: { archive_id: text } },
        examples: [{ title: "One archive", input: { archive_id: "arc-1" } }], refusals: [],
        request: { method: "DELETE", path: "/archives/{archive_id}", pathParams: ["archive_id"], query: {}, body: {}, headers: {} },
        timeoutMs: 60_000, background: true, confirm: { summary: "Purge archive {archive_id}: irreversible." },
      },
    ],
  }
}

type Session = { db: PlatformDb; identity: Identity }
type Asked = { text: string; token: string }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const digest = (token: string) => createHash("sha256").update(token, "utf8").digest("hex")
const timeout = () => Object.assign(new Error("timed out"), { name: "TimeoutError" })

const SUITE = "single use of a confirmation token"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let ada: Session
  let account: string
  let sent: string[]
  let answer: () => Promise<Response> | Response

  const sessionOf = async (user: { id: string; email: string }): Promise<Session> => {
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) }
  }
  type Options = { byToken?: boolean; functions?: CatalogFunction[]; db?: PlatformDb; begin?: () => Promise<void> }
  const call = (fn: string, args: Record<string, unknown>, confirm?: boolean | string, { byToken = true, functions = catalogFunctions(), db = ada.db, begin }: Options = {}): Promise<CallOutput> => {
    const deps: CallDeps = { db, identity: ada.identity, ctxCode: null, origin: ORIGIN, activeConnectors: () => loadOpenConnectors(ada.db, o.org.id), functions, confirmByToken: byToken, begin }
    return runCall(deps, { function: fn, arguments: args, ...(fn.startsWith(CONNECTOR) ? { account } : {}), ...(confirm === undefined ? {} : { confirm }) })
  }
  const asked = (output: CallOutput): Asked => {
    if (output.data.status !== "needs_confirmation" || !output.data.confirm_token) throw new Error(`expected a summary with its token, got: ${output.text}`)
    return { text: output.text, token: output.data.confirm_token }
  }
  const refusal = async (run: Promise<unknown>): Promise<PlatformError> => {
    const error = await run.then((value) => new Error(`expected a refusal, got ${JSON.stringify(value)}`), (reason: unknown) => reason)
    if (!(error instanceof PlatformError)) throw error
    return error
  }
  /** Les arguments d'un envoi neuf : aucun essai ne voit l'appel identique d'un autre. */
  const message = () => ({ to: "a@example.invalid", text: `Hello ${hex(6)}` })
  const row = async (token: string) => (await fx.admin<Record<string, unknown>[]>`select * from platform.confirmation_uses where token_digest = ${digest(token)}`)[0]

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Crm')`
    o = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, CONNECTOR)
    ada = await sessionOf(o.people.ada)
    registerConnectors([connector()], { backgroundRunner: "process" })
    account = await fx.createAccount(o.org.id, { connector: CONNECTOR, ownerKind: "org", label: `Crm ${hex(3)}`, mode: "reel" })
    await setAccountSecret(ada.db, ada.identity, { account_id: account, input: { secret: { api_key: `k_${hex(12)}` } } })
  }, 180_000)

  beforeEach(() => {
    sent = []
    answer = () => json({ id: "m-1" })
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
      sent.push(typeof init?.body === "string" ? init.body : "")
      return answer()
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    registerConnectors([])
    vi.unstubAllEnvs()
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      await admin`delete from platform.connectors where name = ${CONNECTOR}`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  it("should run the call once, then refuse the token, saying it was carried out and when", async () => {
    const args = message()
    const { token } = asked(await call(SEND, args))
    expect((await call(SEND, args, token)).data).toMatchObject({ result: { id: "m-1" } })
    const again = await refusal(call(SEND, args, token))
    expect(again.code).toBe("conflict")
    expect(again.details).toMatchObject({ reason: "confirm_token_used", state: "done" })
    expect(again.message).toMatch(/^Nothing was run: this confirm_token was used on \d{4}-\d\d-\d\d \d\d:\d\d UTC, and the call was carried out\. A token runs its call once\./)
    expect(sent).toHaveLength(1)
  })

  it("should send once when the same token comes twice together, on two connections", async () => {
    const other = await sessionOf(o.people.ada)
    for (let round = 0; round < 5; round += 1) {
      sent = []
      const args = message()
      const { token } = asked(await call(SEND, args))
      const both = await Promise.allSettled([call(SEND, args, token), call(SEND, args, token, { db: other.db })])
      expect(both.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"])
      expect(sent).toHaveLength(1)
    }
  })

  it("should say a call is still running, and not invite to start it again", async () => {
    const args = message()
    const { token } = asked(await call(SEND, args))
    let release = () => {}
    answer = () => new Promise<Response>((resolve) => (release = () => resolve(json({ id: "m-1" }))))
    const first = call(SEND, args, token)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    const second = await refusal(call(SEND, args, token))
    expect(second.details).toMatchObject({ state: "running" })
    expect(second.message).toContain("it may still be running. Do not call again")
    release()
    await first
    expect(sent).toHaveLength(1)
  })

  it("should keep the outcome unknown after a timeout, and never invite to run again", async () => {
    const args = message()
    const { token } = asked(await call(SEND, args))
    answer = () => Promise.reject(timeout())
    const lost = await refusal(call(SEND, args, token))
    expect(lost.details).toMatchObject({ may_be_done: true })
    const again = await refusal(call(SEND, args, token))
    expect(again.details).toMatchObject({ state: "unknown" })
    expect(again.message).toContain("the action MAY have been carried out. Do not call again before checking")
    expect(again.message).not.toMatch(/retry|without confirm|new summary|confirm: /i)
    // Un appel neuf, sans jeton, reste possible : son récapitulatif dit l'appel déjà confirmé.
    const fresh = await call(SEND, args)
    expect(fresh.data).toMatchObject({ already_confirmed: { state: "unknown" } })
    expect(fresh.text).toContain("its outcome is unknown, it MAY have been carried out: check first.")
    expect(sent).toHaveLength(1)
  })

  it("should read as unknown a call that never reported its end", async () => {
    const args = message()
    const { token } = asked(await call(SEND, args))
    await call(SEND, args, token)
    await fx.admin`update platform.confirmation_uses set state = 'running', settled_at = null, claimed_at = now() - interval '11 minutes' where token_digest = ${digest(token)}`
    expect((await refusal(call(SEND, args, token))).details).toMatchObject({ state: "unknown" })
  })

  it("should give a new summary and a new token after a refusal of the service, the old one never running", async () => {
    const args = message()
    const { token } = asked(await call(SEND, args))
    answer = () => json({}, 400)
    const refused = await refusal(call(SEND, args, token))
    expect(refused.details?.may_be_done).toBeUndefined()
    answer = () => json({ id: "m-1" })
    const again = asked(await call(SEND, args, token))
    expect(again.token).not.toBe(token)
    expect(again.text).not.toContain("already confirmed")
    expect(sent).toHaveLength(1)
    await call(SEND, args, again.token)
    expect(sent).toHaveLength(2)
  })

  it("should give each summary its own token, and send once when two summaries of the same call are confirmed", async () => {
    const args = message()
    const [a, b] = [asked(await call(SEND, args)), asked(await call(SEND, args))]
    expect(a.token).not.toBe(b.token)
    await call(SEND, args, a.token)
    const second = asked(await call(SEND, args, b.token))
    expect(second.text).toMatch(/^Nothing was run: what this call would do has changed/)
    expect(second.text).toMatch(/An identical call was already confirmed on .* UTC: it was carried out\. Confirm only if the user wants it done again\./)
    expect(sent).toHaveLength(1)
    // La personne le veut une seconde fois : ce récapitulatif-là, confirmé, part.
    await call(SEND, args, second.token)
    expect(sent).toHaveLength(2)

    const pair = message()
    const tokens = [asked(await call(SEND, pair)).token, asked(await call(SEND, pair)).token]
    const other = await sessionOf(o.people.ada)
    sent = []
    await Promise.allSettled([call(SEND, pair, tokens[0]), call(SEND, pair, tokens[1], { db: other.db })])
    expect(sent).toHaveLength(1)
  })

  it("should run nothing for other arguments or an expired token", async () => {
    const args = message()
    const { token } = asked(await call(SEND, args))
    asked(await call(SEND, { ...args, text: `${args.text}!` }, token))
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date(Date.now() + 600_000))
      asked(await call(SEND, args, token))
    } finally {
      vi.useRealTimers()
    }
    expect(sent).toEqual([])
  })

  it("should serve the new summary, and run nothing, when what was shown has changed", async () => {
    let shown = "3 rows"
    const run = vi.fn(async () => ({ text: "Deleted." }))
    const remove = defineFunction({
      name: "test.remove", connector: "test", class: "sensitive", origin: "erp", description: "Deletes the open rows.",
      schema: z.strictObject({ table: z.string() }), examples: [{ table: "suivi" }], refusals: [],
      summarize: async () => ({ text: `Delete ${shown}.` }), run,
    })
    const args = { table: hex(6) }
    const { token } = asked(await call("test.remove", args, undefined, { functions: [remove] }))
    shown = "4 rows"
    const changed = asked(await call("test.remove", args, token, { functions: [remove] }))
    expect(changed.text).toContain("Here is the new summary.\n\nDelete 4 rows.")
    expect(run).not.toHaveBeenCalled()
    await call("test.remove", args, changed.token, { functions: [remove] })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("should say a failure without a name may have been carried out, not to retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const broken = defineFunction({
      name: "test.broken", connector: "test", class: "sensitive", origin: "erp", description: "Fails midway.",
      schema: z.strictObject({ id: z.string() }), examples: [{ id: "1" }], refusals: [],
      summarize: async () => ({ text: "Break." }), run: async () => { throw new Error("socket hang up") },
    })
    const args = { id: hex(6) }
    const { token } = asked(await call("test.broken", args, undefined, { functions: [broken] }))
    const failed = await refusal(call("test.broken", args, token, { functions: [broken] }))
    expect([failed.code, failed.message]).toEqual(["upstream_error", expect.stringMatching(/^The call failed after it started: the action MAY have been carried out\. Do not call again/)])
    expect(failed.message).not.toContain("socket")
    expect((await refusal(call("test.broken", args, token, { functions: [broken] }))).details).toMatchObject({ state: "unknown" })
  })

  it("should run nothing when the claim cannot be written, and keep the answer when only its outcome cannot", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const failing = (target: string) => spyDb(ada.db, { fail: (query) => (query.target === target ? { code: "57014" } : null) }).db
    const args = message()
    const { token } = asked(await call(SEND, args))
    await refusal(call(SEND, args, token, { db: failing("claim_confirmation") }))
    expect(sent).toEqual([])
    expect((await call(SEND, args, token, { db: failing("settle_confirmation") })).data).toMatchObject({ result: { id: "m-1" } })
    expect((await row(token)).state).toBe("running")
    await refusal(call(SEND, args, token))
    expect(sent).toHaveLength(1)
  })

  it("should queue a long function once, and send back to its job", async () => {
    const args = { archive_id: hex(6) }
    const { token } = asked(await call(PURGE, args))
    expect((await call(PURGE, args, token)).data).toMatchObject({ status: "queued" })
    const again = await refusal(call(PURGE, args, token))
    expect(again.details).toMatchObject({ state: "queued" })
    expect(again.message).toContain("Read that job: its id is in the first answer.")
    expect(await fx.admin`select 1 from platform.jobs where org_id = ${o.org.id}`).toHaveLength(1)
  })

  it("should use up no token, and say nothing was done, when the journal cannot record the gesture", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const begin = async () => {
      throw new GestureNotRecorded()
    }
    for (const [fn, args] of [[SEND, message()], [PURGE, { archive_id: `arc-${hex(4)}` }]] as const) {
      const { token } = asked(await call(fn, args))
      const refused = await refusal(call(fn, args, token, { begin }))
      expect([fn, refused.message]).toEqual([fn, expect.stringMatching(/^Nothing was done: .*Retry in a moment\.$/)])
      expect(refused.details?.may_be_done).toBeUndefined()
      expect(await row(token)).toBeUndefined()
      // Le journal revenu, le même accord vaut encore, une fois ; une fonction mise en file n'ouvre sa ligne qu'une fois.
      const opened = vi.fn(async () => {})
      expect((await call(fn, args, token, { begin: opened })).data.status).not.toBe("needs_confirmation")
      expect([fn, opened.mock.calls.length]).toEqual([fn, 1])
    }
    expect(sent).toHaveLength(1)
  })

  it("should keep only digests, a state and dates, closed to a session, and drop expired rows at the next claim", async () => {
    const args = message()
    const { token } = asked(await call(SEND, args))
    await call(SEND, args, token)
    const kept = await row(token)
    expect(Object.keys(kept).sort()).toEqual(["call_digest", "claimed_at", "expires_at", "settled_at", "state", "token_digest"])
    expect(kept.state).toBe("done")
    const text = JSON.stringify(kept)
    for (const secret of [token, args.to, args.text, ada.identity.user.id, o.org.id, account]) expect(text).not.toContain(secret)

    expect(await ada.db.tx((sql) => sql`select 1 from platform.confirmation_uses`)).toHaveLength(0)
    expect(await codeOf(ada.db.tx((sql) => sql`select platform.claim_confirmation(${digest("a")}, ${digest("b")}, null)`))).toBe("42501")
    expect(await codeOf(ada.db.tx((sql) => sql`delete from platform.confirmation_uses`))).toBe("42501")

    await fx.admin`update platform.confirmation_uses set expires_at = now() - interval '1 second' where token_digest = ${digest(token)}`
    const next = message()
    await call(SEND, next, asked(await call(SEND, next)).token)
    expect(await row(token)).toBeUndefined()
  })

  it("should leave confirm: true to a trusted caller and to a host without a key, with no row and no reread", async () => {
    const before = await fx.admin`select 1 from platform.confirmation_uses`
    const spied = spyDb(ada.db)
    const args = message()
    await call(SEND, args, true, { byToken: false, db: spied.db })
    await call(SEND, args, true, { byToken: false, db: spied.db })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const key = process.env.PLATFORM_VAULT_KEY
    const local = defineFunction({
      name: "test.local", connector: "test", class: "sensitive", origin: "erp", description: "Runs locally.",
      schema: z.strictObject({}), examples: [{}], refusals: [], summarize: async () => ({ text: "Run." }), run: async () => ({ text: "Done." }),
    })
    vi.stubEnv("PLATFORM_VAULT_KEY", "")
    try {
      expect((await call("test.local", {}, undefined, { functions: [local], db: spied.db })).data).not.toHaveProperty("confirm_token")
      expect((await call("test.local", {}, true, { functions: [local], db: spied.db })).text).toBe("Done.")
    } finally {
      vi.stubEnv("PLATFORM_VAULT_KEY", key)
    }
    expect(sent).toHaveLength(2)
    expect(spied.sent.filter((query) => query.target?.includes("confirmation"))).toEqual([])
    expect(await fx.admin`select 1 from platform.confirmation_uses`).toHaveLength(before.length)
  })

  it("should show a long text whole in the text of the summary", async () => {
    const args = { to: "a@example.invalid", text: `${"word ".repeat(1500)}${hex(6)} the end` }
    expect(asked(await call(SEND, args)).text).toContain(args.text)
  })
})
