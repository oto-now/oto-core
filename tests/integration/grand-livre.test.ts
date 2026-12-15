// @vitest-environment node
// Le grand livre de la clé de l'hôte, sur une vraie base (`connecteurs-et-comptes.md` § Grand livre de la clé de l'hôte ;
// oto-now/oto-core#353, #70 ; migration `20261215154439`) : un appel d'une fonction à coût servi par la clé de l'hôte est
// réservé au pire cas avant l'appel au tiers, puis réglé au réel ; un refus du tiers à la première requête libère la
// réservation ; un envoi sans réponse se règle au pire cas (`unknown_outcome`), une réponse 2xx refusée ensuite aussi
// (`worst_case`) ; une consommation illisible se règle au pire cas ; une réservation orpheline se règle au pire cas au balayage ; un appel
// servi par la clé du client n'est pas inscrit ; `readUsage` ne rend que l'organisation demandée ; la table et ses
// fonctions sont au rôle du serveur seul, en session sans personne (42501 sinon).
import { randomBytes, randomUUID } from "crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { runCall } from "../../packages/plateforme/server/calls"
import { catalogFunctions } from "../../packages/plateforme/server/catalog/registry"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { readUsage, sweepUsage } from "../../packages/plateforme/server/connectors/ledger"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { withRunnerSession } from "../../packages/plateforme/server/sql"
import { describedConnector } from "../factories/described-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { codeOf, createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261215154439"
const pending = (await pendingMigrations()).includes(VERSION)

/** Le connecteur servi par la clé de l'hôte (`holder: host`, mode `platform`), réglé en jetons. */
const LLM = `t${hex(4)}`
const GENERATE = `${LLM}.generate`
/** Un connecteur à coût servi par la clé du client (`byo_org`). */
const CLIENT = `t${hex(4)}`
const ORIGIN = "https://acme.test"

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** La génération d'un texte : jetons d'entrée (borne fixe) et de sortie (bornés par `max_tokens`), lus dans `usage`. */
function llmConnector(name: string): ConnectorView {
  const generate: ConnectorFunctionDefinition = {
    name: `${name}.generate`,
    connector: name,
    class: "read",
    act: false,
    description: "Generate a text from a prompt.",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: { prompt: { type: "string", minLength: 1 }, max_tokens: { type: "integer", minimum: 1, maximum: 4000 } },
    },
    examples: [{ title: "A short text", input: { prompt: "Hello" } }],
    refusals: [],
    request: { method: "POST", path: "/generate", pathParams: [], query: {}, body: { prompt: "prompt", max_tokens: "max_tokens" }, headers: {} },
    cost: {
      per: "request",
      units: [
        { unit: "input_tokens", worst: 1000, settle: { path: "usage.input_tokens" } },
        { unit: "output_tokens", worst: { argument: "max_tokens", default: 500 }, settle: { path: "usage.output_tokens" } },
      ],
    },
  }
  // Une fonction longue, réglée en crédits : l'exécutant des travaux la court par le même chemin.
  const draft: ConnectorFunctionDefinition = {
    name: `${name}.draft`,
    connector: name,
    class: "read",
    act: false,
    background: true,
    timeoutMs: 60_000,
    description: "Draft a long text.",
    schema: { type: "object", additionalProperties: false, required: ["brief"], properties: { brief: { type: "string", minLength: 1 } } },
    examples: [{ title: "A brief", input: { brief: "A spring offer." } }],
    refusals: [],
    request: { method: "POST", path: "/drafts", pathParams: [], query: {}, body: { brief: "brief" }, headers: {} },
    cost: { per: "request", unit: "credits", settle: { path: "credits" } },
  }
  const base = describedConnector(name)
  // La sonde du connecteur de test garde sa lecture, sans coût.
  const probe = base.functions.filter((fn) => fn.name === `${name}.get_company`)
  return { ...base, label: "Llm", credential: [{ name: "api_key", label: "API key", secret: true, holder: "host" }], modes: ["platform"], functions: [...probe, generate, draft] }
}

/** Le connecteur de test, sa lecture de la société facturée en crédits, servie par la clé que le client a posée. */
function clientConnector(name: string): ConnectorView {
  const base = describedConnector(name)
  return { ...base, functions: base.functions.map((fn) => (fn.name === `${name}.get_company` ? { ...fn, cost: { per: "request", unit: "credits", settle: { path: "credits_used" } } } : fn)) }
}

type Person = { db: PlatformDb; identity: Identity }
type LedgerLine = { call_id: string; user_id: string | null; account_id: string; connector: string; function: string; unit: string; worst: number; quantity: number; state: string; settled_from: string | null }

const thisMonth = () => new Date().toISOString().slice(0, 7)

const suite = !sqlConfigured ? `the ledger of the host's key (${SQL_SKIP_REASON})` : pending ? `the ledger of the host's key (${pendingReason([VERSION])})` : "the ledger of the host's key: held, settled, released, swept, read"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let other: SqlReferenceOrg
  let claire: Person
  let ada: Person
  let stranger: Person
  let llmAccount: string
  let otherAccount: string
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const person = async (org: SqlReferenceOrg, user: { id: string; email: string }): Promise<Person> => {
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }) }
  }
  const lines = (orgId: string, connector = LLM) =>
    fx.admin<LedgerLine[]>`
      select call_id, user_id, account_id, connector, function, unit, worst::float8 as worst, quantity::float8 as quantity, state, settled_from
        from platform.usage_ledger where org_id = ${orgId} and connector = ${connector} order by held_at, unit`
  const generate = (who: Person, args: Record<string, unknown>, label = "Llm Acme") =>
    callFunction(who.db, who.identity, { function: GENERATE, arguments: args, account: label }, { origin: ORIGIN })
  const clean = () => fx.admin`delete from platform.usage_ledger where org_id in (${o.org.id}, ${other.org.id})`

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    registerConnectors([llmConnector(LLM), clientConnector(CLIENT)], { hostCredentials: { [LLM]: () => ({ api_key: `hk_${randomBytes(12).toString("hex")}` }) } })
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${LLM}, 'Llm'), (${CLIENT}, 'Crm')`
    o = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg()
    for (const org of [o, other]) {
      // Adopté par l'administrateur : la clé de l'hôte sert l'organisation.
      await fx.addActivation(org.org.id, LLM)
      await fx.addActivation(org.org.id, CLIENT)
    }
    llmAccount = await fx.createAccount(o.org.id, { connector: LLM, ownerKind: "org", label: "Llm Acme", mode: "reel" })
    otherAccount = await fx.createAccount(other.org.id, { connector: LLM, ownerKind: "org", label: "Llm Other", mode: "reel" })
    // Une fonction facturée exige l'écriture sur le compte qui la sert (garde de dépense) : les personnes qui appellent l'ont.
    await fx.addRule({ orgId: o.org.id, accountId: llmAccount, userId: o.people.claire.id, level: "write" })
    await fx.addRule({ orgId: other.org.id, accountId: otherAccount, userId: other.people.claire.id, level: "write" })
    claire = await person(o, o.people.claire)
    ada = await person(o, o.people.ada)
    stranger = await person(other, other.people.claire)
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      await admin`delete from platform.connectors where name in (${LLM}, ${CLIENT})`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await clean()
  })

  it("should hold the worst case before the call to the third party, then settle what its answer reads", async () => {
    const seen: LedgerLine[][] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        seen.push(await lines(o.org.id))
        return json({ text: "Bonjour", usage: { input_tokens: 120, output_tokens: 40 } })
      }),
    )
    await generate(claire, { prompt: "Hello", max_tokens: 300 })
    // Pendant l'appel : réservé au pire cas, une ligne par unité.
    expect(seen[0].map(({ unit, worst, quantity, state }) => ({ unit, worst, quantity, state }))).toEqual([
      { unit: "input_tokens", worst: 1000, quantity: 1000, state: "held" },
      { unit: "output_tokens", worst: 300, quantity: 300, state: "held" },
    ])
    const after = await lines(o.org.id)
    expect(after.map(({ user_id, account_id, connector, function: fn, unit, quantity, state, settled_from }) => ({ user_id, account_id, connector, fn, unit, quantity, state, settled_from }))).toEqual([
      { user_id: o.people.claire.id, account_id: llmAccount, connector: LLM, fn: GENERATE, unit: "input_tokens", quantity: 120, state: "settled", settled_from: "response" },
      { user_id: o.people.claire.id, account_id: llmAccount, connector: LLM, fn: GENERATE, unit: "output_tokens", quantity: 40, state: "settled", settled_from: "response" },
    ])
    expect(new Set(after.map((line) => line.call_id)).size).toBe(1)
    const usage = await readUsage(o.org.id, { month: thisMonth() })
    expect(usage).toEqual({
      month: thisMonth(),
      rows: [
        { connector: LLM, function: GENERATE, person: o.people.claire.id, account: llmAccount, unit: "input_tokens", quantity: 120, calls: 1 },
        { connector: LLM, function: GENERATE, person: o.people.claire.id, account: llmAccount, unit: "output_tokens", quantity: 40, calls: 1 },
      ],
      held: [],
    })
  })

  it("should release the reservation of a call the third party refused at its first request", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "overloaded" }, 503)))
    await expect(generate(claire, { prompt: "Hello" })).rejects.toBeInstanceOf(PlatformError)
    expect(await lines(o.org.id)).toEqual([])
    expect((await readUsage(o.org.id, { month: thisMonth() })).rows).toEqual([])
  })

  it("should settle at its worst case, unknown_outcome, a call sent without an answer, and a 2xx answer refused afterwards at its worst case", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))))
    await expect(generate(claire, { prompt: "Hello", max_tokens: 300 })).rejects.toBeInstanceOf(PlatformError)
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>busy</html>", { status: 200, headers: { "content-type": "text/html" } })))
    await expect(generate(claire, { prompt: "Hello", max_tokens: 300 })).rejects.toBeInstanceOf(PlatformError)
    expect((await lines(o.org.id)).map(({ unit, quantity, state, settled_from }) => ({ unit, quantity, state, settled_from }))).toEqual([
      { unit: "input_tokens", quantity: 1000, state: "settled", settled_from: "unknown_outcome" },
      { unit: "output_tokens", quantity: 300, state: "settled", settled_from: "unknown_outcome" },
      { unit: "input_tokens", quantity: 1000, state: "settled", settled_from: "worst_case" },
      { unit: "output_tokens", quantity: 300, state: "settled", settled_from: "worst_case" },
    ])
  })

  it("should settle at the worst case a successful call whose consumption is unreadable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ text: "Bonjour", usage: { input_tokens: "many" } })))
    await generate(claire, { prompt: "Hello" })
    expect((await lines(o.org.id)).map(({ unit, quantity, state, settled_from }) => ({ unit, quantity, state, settled_from }))).toEqual([
      { unit: "input_tokens", quantity: 1000, state: "settled", settled_from: "unreadable" },
      { unit: "output_tokens", quantity: 500, state: "settled", settled_from: "unreadable" },
    ])
  })

  it("should settle an orphan reservation at its worst case at the sweep, show it held until then, and never settle it twice", async () => {
    const orphan = randomUUID()
    await withRunnerSession((sql) => sql`
      select platform.hold_usage(${orphan}::uuid, ${o.org.id}::uuid, ${o.people.claire.id}::uuid, ${llmAccount}::uuid, ${LLM}, ${GENERATE},
        ${["input_tokens", "output_tokens"]}::text[], ${[1000, 200]}::numeric[], 600)`)
    expect(await withRunnerSession(sweepUsage)).toBe(0)
    const before = await readUsage(o.org.id, { month: thisMonth() })
    expect(before.rows).toEqual([])
    expect(before.held).toEqual([
      { connector: LLM, function: GENERATE, unit: "input_tokens", quantity: 1000 },
      { connector: LLM, function: GENERATE, unit: "output_tokens", quantity: 200 },
    ])
    // Le processus qui la tenait est tombé : son échéance passe.
    await fx.admin`update platform.usage_ledger set expires_at = now() - interval '1 second' where call_id = ${orphan}`
    expect(await withRunnerSession(sweepUsage)).toBe(2)
    expect((await lines(o.org.id)).map(({ quantity, state, settled_from }) => ({ quantity, state, settled_from }))).toEqual([
      { quantity: 1000, state: "settled", settled_from: "swept" },
      { quantity: 200, state: "settled", settled_from: "swept" },
    ])
    // Une réponse arrivée après le balayage ne règle rien de nouveau.
    const [late] = await withRunnerSession((sql) => sql<{ n: number }[]>`
      select platform.settle_usage(${orphan}::uuid, ${["input_tokens"]}::text[], ${[5]}::numeric[], ${["response"]}::text[]) as n`)
    expect(late.n).toBe(0)
    const after = await readUsage(o.org.id, { month: thisMonth() })
    expect(after.held).toEqual([])
    expect(after.rows.map(({ unit, quantity, calls }) => ({ unit, quantity, calls }))).toEqual([
      { unit: "input_tokens", quantity: 1000, calls: 1 },
      { unit: "output_tokens", quantity: 200, calls: 1 },
    ])
  })

  it("should settle a long function run by the runner of the jobs, and still hand its answers to the job", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ text: "Draft.", credits: 12 })))
    const answered: (readonly unknown[])[] = []
    // Ce que fait l'exécutant (`runJobs`) d'un travail réclamé : `runCall` sous son auteur, avec `job`. Une quantité lue
    // au-dessus du pire cas (une offre plus chère que le barème publié) se règle telle quelle.
    const job = { beforeSend: async () => {}, answered: (answers: readonly unknown[]) => void answered.push(answers) }
    const deps = { db: claire.db, identity: claire.identity, ctxCode: null, origin: ORIGIN, activeConnectors: () => loadOpenConnectors(claire.db, o.org.id), functions: catalogFunctions(), job }
    await runCall(deps, { function: `${LLM}.draft`, arguments: { brief: "A spring offer." }, confirm: true, account: "Llm Acme" })
    expect(answered).toEqual([[{ text: "Draft.", credits: 12 }]])
    expect((await lines(o.org.id)).map(({ function: fn, unit, worst, quantity, state, settled_from }) => ({ fn, unit, worst, quantity, state, settled_from }))).toEqual([
      { fn: `${LLM}.draft`, unit: "credits", worst: 1, quantity: 12, state: "settled", settled_from: "response" },
    ])
  })

  it("should settle at its worst case a long function whose submission timed out after it was sent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }))))
    const job = { beforeSend: async () => {}, answered: () => undefined }
    const deps = { db: claire.db, identity: claire.identity, ctxCode: null, origin: ORIGIN, activeConnectors: () => loadOpenConnectors(claire.db, o.org.id), functions: catalogFunctions(), job }
    await expect(runCall(deps, { function: `${LLM}.draft`, arguments: { brief: "A spring offer." }, confirm: true, account: "Llm Acme" })).rejects.toMatchObject({ code: "upstream_error" })
    expect((await lines(o.org.id)).map(({ unit, quantity, state, settled_from }) => ({ unit, quantity, state, settled_from }))).toEqual([
      { unit: "credits", quantity: 1, state: "settled", settled_from: "unknown_outcome" },
    ])
  })

  it("should not write a call served by the key the client set", async () => {
    const label = `Crm ${hex(3)}`
    const id = await fx.createAccount(o.org.id, { connector: CLIENT, ownerKind: "org", label, mode: "reel" })
    await setAccountSecret(ada.db, ada.identity, { account_id: id, input: { secret: { api_key: `k_${randomBytes(12).toString("hex")}` } } })
    await fx.addRule({ orgId: o.org.id, accountId: id, userId: o.people.claire.id, level: "write" })
    vi.stubGlobal("fetch", vi.fn(async () => json({ name: "Contoso", scopes: ["read"], credits_used: 3 })))
    await callFunction(claire.db, claire.identity, { function: `${CLIENT}.get_company`, arguments: {}, account: label }, { origin: ORIGIN })
    expect(await lines(o.org.id, CLIENT)).toEqual([])
  })

  it("should read only the organisation asked, the month asked, and nothing held outside the current month", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ usage: { input_tokens: 7, output_tokens: 3 } })))
    await generate(stranger, { prompt: "Hello" }, "Llm Other")
    await generate(claire, { prompt: "Hello" })
    await generate(claire, { prompt: "Hello" })
    await withRunnerSession((sql) => sql`
      select platform.hold_usage(${randomUUID()}::uuid, ${other.org.id}::uuid, null, ${otherAccount}::uuid, ${LLM}, ${GENERATE},
        ${["input_tokens"]}::text[], ${[1000]}::numeric[], 600)`)
    const mine = await readUsage(o.org.id, { month: thisMonth() })
    expect(mine.rows.map(({ person, account, unit, quantity, calls }) => ({ person, account, unit, quantity, calls }))).toEqual([
      { person: o.people.claire.id, account: llmAccount, unit: "input_tokens", quantity: 14, calls: 2 },
      { person: o.people.claire.id, account: llmAccount, unit: "output_tokens", quantity: 6, calls: 2 },
    ])
    expect(mine.held).toEqual([])
    const theirs = await readUsage(other.org.id, { month: thisMonth() })
    expect(theirs.rows.map(({ person, account, quantity }) => ({ person, account, quantity }))).toEqual([
      { person: other.people.claire.id, account: otherAccount, quantity: 7 },
      { person: other.people.claire.id, account: otherAccount, quantity: 3 },
    ])
    expect(theirs.held).toEqual([{ connector: LLM, function: GENERATE, unit: "input_tokens", quantity: 1000 }])
    const past = await readUsage(other.org.id, { month: "2020-01" })
    expect(past).toEqual({ month: "2020-01", rows: [], held: [] })
  })

  it("should refuse a malformed month or organisation, and an unknown organisation", async () => {
    await expect(readUsage(o.org.id, { month: "2026-13" })).rejects.toMatchObject({ code: "invalid_arguments" })
    await expect(readUsage("acme", { month: thisMonth() })).rejects.toMatchObject({ code: "invalid_arguments" })
    await expect(readUsage(randomUUID(), { month: thisMonth() })).rejects.toMatchObject({ code: "not_found" })
  })

  it("should refuse the hold of an account of another organisation", async () => {
    const code = await codeOf(
      withRunnerSession((sql) => sql`
        select platform.hold_usage(${randomUUID()}::uuid, ${o.org.id}::uuid, null, ${otherAccount}::uuid, ${LLM}, ${GENERATE},
          ${["input_tokens"]}::text[], ${[1]}::numeric[], 600)`),
    )
    expect(code).toBe("42501")
  })

  it("should show a person no row of the table, and refuse her its functions and any write, under her session as under the server's (42501)", async () => {
    await fx.admin`
      insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, settled_from, expires_at, settled_at)
      values (${randomUUID()}, ${o.org.id}, ${o.people.claire.id}, ${llmAccount}, ${LLM}, ${GENERATE}, 'input_tokens', 10, 10, 'settled', 'response', now(), now())`
    const tries = (session?: "server"): (() => Promise<string | null>)[] => [
      () => codeOf(ada.db.tx((sql) => sql`select * from platform.read_usage(${o.org.id}::uuid, ${`${thisMonth()}-01`}::date)`, session)),
      () => codeOf(ada.db.tx((sql) => sql`select platform.sweep_usage()`, session)),
      () => codeOf(ada.db.tx((sql) => sql`select platform.release_usage(${randomUUID()}::uuid)`, session)),
      () => codeOf(ada.db.tx((sql) => sql`select platform.settle_usage(${randomUUID()}::uuid, ${["input_tokens"]}::text[], ${[0]}::numeric[], ${["response"]}::text[])`, session)),
      () => codeOf(
        ada.db.tx(
          (sql) => sql`
            select platform.hold_usage(${randomUUID()}::uuid, ${o.org.id}::uuid, ${o.people.ada.id}::uuid, ${llmAccount}::uuid, ${LLM}, ${GENERATE},
              ${["input_tokens"]}::text[], ${[0]}::numeric[], 600)`,
          session,
        ),
      ),
      () => codeOf(ada.db.tx((sql) => sql`update platform.usage_ledger set quantity = 0 where org_id = ${o.org.id}`, session)),
      () => codeOf(ada.db.tx((sql) => sql`delete from platform.usage_ledger where org_id = ${o.org.id}`, session)),
    ]
    const codes: (string | null)[] = []
    for (const attempt of [...tries(), ...tries("server")]) codes.push(await attempt())
    expect(codes).toEqual(Array(14).fill("42501"))
    // La lecture fermée, comme celle du lexique : aucune ligne.
    for (const session of [undefined, "server" as const]) {
      expect(await ada.db.tx((sql) => sql`select call_id from platform.usage_ledger where org_id = ${o.org.id}`, session)).toHaveLength(0)
    }
    expect((await lines(o.org.id)).map(({ quantity }) => quantity)).toEqual([10])
  })

  it("should refuse a quantity or a worst case that is NaN or Infinity (23514)", async () => {
    const insert = (worst: string, quantity: string) =>
      codeOf(fx.admin`
        insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, expires_at)
        values (${randomUUID()}, ${o.org.id}, null, ${llmAccount}, ${LLM}, ${GENERATE}, 'input_tokens', ${worst}::numeric, ${quantity}::numeric, 'held', now())`)
    const codes: (string | null)[] = []
    for (const value of ["NaN", "Infinity"]) codes.push(await insert(value, "1"), await insert("1", value))
    expect(codes).toEqual(Array(4).fill("23514"))
    expect(await lines(o.org.id)).toEqual([])
  })

  it("should forget a person in the ledger and keep the quantities", async () => {
    const gone = await fx.createUser()
    await fx.admin`
      insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, settled_from, expires_at, settled_at)
      values (${randomUUID()}, ${o.org.id}, ${gone.id}, ${llmAccount}, ${LLM}, ${GENERATE}, 'input_tokens', 10, 4, 'settled', 'response', now(), now())`
    await fx.admin`select platform.forget_user(${gone.id})`
    expect((await lines(o.org.id)).map(({ user_id, quantity }) => ({ user_id, quantity }))).toEqual([{ user_id: null, quantity: 4 }])
  })
})
