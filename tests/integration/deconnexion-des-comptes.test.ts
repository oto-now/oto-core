// @vitest-environment node
// Déconnecter et supprimer un compte à consentement (`connecteurs-et-comptes.md` § Déconnecter et supprimer), sur une vraie
// base et par la vraie porte, dans deux organisations : l'autorisation révoquée chez le tiers avec le dernier compte qui y
// tient, jamais avant ; l'effacement chez nous quoi que réponde le tiers ; une réponse et un journal qui n'en disent rien ;
// les droits du geste ; deux déconnexions simultanées, un consentement pendant une déconnexion ; le compte d'un membre
// parti ; l'autorisation retirée par son titulaire. Un fournisseur simulé révoque comme les grands comptes : tous les jetons
// de la personne d'un coup. `fetch` remplacé, aucun réseau ; jetons tirés à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { callFunction, setAccountRule } from "@otomata_tech/oto_platform/server"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { deleteAccount } from "../../packages/plateforme/server/connectors/departed-accounts"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PROVIDER_GRANT_LOCK } from "../../packages/plateforme/server/connectors/provider-grant"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { removeMember } from "../../packages/plateforme/server/members"
import { consentConnector, describedConnector, MANAGE_URL, REVOKE_URL, REVOCABLE_APPLICATION, revocableConsentConnector } from "../factories/described-connector"
import { outcomes } from "../helpers/issues-du-journal"
import { oauthProvider } from "../helpers/oauth-provider"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type TestSql } from "../helpers/sql"
import { deferred, waitsForAdvisoryLock, waitsForExchange } from "../helpers/verrou-consultatif"

const VERSION = "20261229170900"
const pending = (await pendingMigrations()).includes(VERSION)
/** Deux connecteurs du même groupe chez le même fournisseur, chacun avec son client, puis un qui ne dit pas comment révoquer, et un à clé. */
const [CALENDAR, SHEETS, PLAIN, KEYED] = [1, 2, 3, 4].map(() => `t${hex(4)}`)
const NAMES = [CALENDAR, SHEETS, PLAIN, KEYED]
const APPLICATION = { ...REVOCABLE_APPLICATION, name: "Acme assistant" }
const SECOND = { ...APPLICATION, clientId: "client-second", clientSecret: "secret-second" }
const SAID = { provider: "Crm", application: APPLICATION.name, manageUrl: MANAGE_URL }
const FLOOR_MS = 1_500

type Person = { db: PlatformDb; identity: Identity; token: string; host: string }

const suite = !sqlConfigured ? `disconnecting an account (${SQL_SKIP_REASON})` : pending ? `disconnecting an account (${pendingReason([VERSION])})` : "disconnecting and deleting a consent's account"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let admin: TestSql
  let here: SqlReferenceOrg
  let there: SqlReferenceOrg
  let lea: Person
  let ada: Person
  let claire: Person
  let elsewhere: Person
  let provider: ReturnType<typeof oauthProvider>
  let logged: () => string
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const register = () =>
    registerConnectors([revocableConsentConnector(CALENDAR), revocableConsentConnector(SHEETS), consentConnector(PLAIN), describedConnector(KEYED)], {
      oauthApplications: { [CALENDAR]: APPLICATION, [SHEETS]: SECOND, [PLAIN]: APPLICATION },
    })

  const personOf = async (org: SqlReferenceOrg, name: "ada" | "lea" | "claire"): Promise<Person> => {
    const user = org.people[name]
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }), token: (await fx.sessionFor(user)).accessToken, host: org.host }
  }

  async function gate(person: Person, method: string, path: string, body?: unknown): Promise<Response> {
    const tasks: (() => Promise<void>)[] = []
    const request = new Request(`https://${person.host}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: `https://${person.host}`, "x-forwarded-proto": "https", "content-type": "application/json" },
    })
    const response = await handlePlateforme(request, { accessToken: person.token, host: person.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) })
    for (const task of tasks) await task()
    return response
  }

  const accountOf = async (person: Person, connector: string) =>
    (
      await admin<{ id: string; status: string; status_reason: string | null; provider_grant: string | null; secret_ciphertext: string | null; token_ciphertext: string | null }[]>`
        select id, status, status_reason, provider_grant, secret_ciphertext, token_ciphertext from platform.accounts
         where org_id = ${person.identity.org.id} and connector = ${connector} and owner_user_id = ${person.identity.user.id}`
    )[0]

  /** La personne connecte son compte du fournisseur `who` ; rend l'identifiant du compte rangé. */
  async function connect(person: Person, connector: string, who: string): Promise<string> {
    const started = (await (await gate(person, "POST", "connector-consent", { connector })).json()) as { data: { url: string } }
    const back = await gate(person, "GET", `connector-consent/callback?${new URLSearchParams(provider.authorize(started.data.url, who)).toString()}`)
    expect(new URL(back.headers.get("location") ?? "").searchParams.get("consent")).toBe("connected")
    return (await accountOf(person, connector)).id
  }

  const send = async (person: Person, method: string, path: string) => {
    const response = await gate(person, method, path, method === "POST" ? {} : undefined)
    return { status: response.status, body: (await response.json()) as { data?: unknown; error?: { code: string; message: string } } }
  }
  const disconnect = (person: Person, id: string) => send(person, "DELETE", `admin/accounts/${id}/disconnection`)
  const withdraw = (person: Person, id: string) => send(person, "POST", `admin/accounts/${id}/provider-revocation`)
  const revocations = () => provider.sent.filter((request) => request.url === REVOKE_URL)
  const exists = async (id: string) => (await admin`select 1 from platform.accounts where id = ${id}`).length === 1
  const runs = (person: Person, connector: string) => callFunction(person.db, person.identity, { function: `${connector}.list_contacts` }, { origin: `https://${person.host}` }).then((result) => result.status)
  /** Le tiers répond ainsi à son adresse de révocation, comme d'habitude ailleurs. */
  const revocationAnswers = (answer: () => Promise<Response>) => {
    const asked: string[] = []
    vi.stubGlobal("fetch", (async (address, init) => {
      if (address !== REVOKE_URL) return provider.fetcher(address, init)
      asked.push(address)
      return answer()
    }) satisfies Fetch)
    return asked
  }

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    register()
    fx = createLocalFixtures()
    admin = testAdminSql()
    for (const name of NAMES) await admin`insert into platform.connectors (name, label) values (${name}, 'Crm')`
    ;[here, there] = [await fx.buildReferenceOrg(), await fx.buildReferenceOrg()]
    for (const org of [here, there]) for (const name of NAMES) await fx.addActivation(org.org.id, name)
    lea = await personOf(here, "lea")
    ada = await personOf(here, "ada")
    claire = await personOf(here, "claire")
    elsewhere = await personOf(there, "lea")
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    try {
      await fx?.cleanup()
      await admin`delete from platform.connectors where name = any(${NAMES}::text[])`
    } finally {
      await admin?.end({ timeout: 5 })
    }
  }, 180_000)

  beforeEach(() => {
    provider = oauthProvider({
      application: APPLICATION,
      second: SECOND,
      tokenUrl: "https://login.crm.example.test/token",
      revokeUrl: REVOKE_URL,
      scope: "offline_access contacts.read",
      resources: (url, who) => (url.startsWith("https://crm.example.test/v2/contacts") ? { items: [], has_more: false } : { sub: `id-${who}`, email: who }),
    })
    vi.stubGlobal("fetch", provider.fetcher)
    const spies = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
    logged = () => JSON.stringify(spies.flatMap((spy) => spy.mock.calls))
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await admin`delete from platform.accounts where connector = any(${NAMES}::text[])`
  })

  it("should keep the authorization while an account of another organisation lives on it, then revoke it with the last one, with the same answer", async () => {
    const who = `p-${hex(4)}@contoso.test`
    const first = await connect(lea, CALENDAR, who)
    const last = await connect(elsewhere, SHEETS, who)
    const shared = await setAccountRule(lea.db, lea.identity, { accountId: first, subject: { kind: "org" }, level: "read" })
    const [one, two] = [await accountOf(lea, CALENDAR), await accountOf(elsewhere, SHEETS)]
    expect([one.provider_grant === two.provider_grant, one.provider_grant]).toEqual([true, expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)])

    const timed = async (person: Person, id: string) => {
      const start = Date.now()
      return { answer: await disconnect(person, id), ms: Date.now() - start }
    }
    const kept = await timed(lea, first)
    expect(revocations()).toEqual([])
    expect([await exists(first), await runs(elsewhere, SHEETS)]).toEqual([false, "done"])
    expect(await admin`select 1 from platform.access_rules where id = ${shared.data.id}`).toHaveLength(0)

    const [, refreshToken] = provider.latest()
    const revoked = await timed(elsewhere, last)
    expect(revocations().map((request) => [request.body, request.authorization])).toEqual([[`token=${refreshToken}`, null]])
    expect(await exists(last)).toBe(false)
    // La même réponse, et une durée qui ne dit rien.
    expect(kept.answer).toEqual({ status: 200, body: { data: SAID } })
    expect(revoked.answer).toEqual(kept.answer)
    for (const { ms } of [kept, revoked]) expect(ms).toBeGreaterThanOrEqual(FLOOR_MS - 5)

    // Qui et quand au journal, l'issue au seul log ; ni jeton, ni compte du tiers, ni empreinte nulle part.
    const lines = await admin<{ org_id: string; user_id: string; target: string; is_error: boolean; args: unknown }[]>`
      select org_id, user_id, target, is_error, args from platform.journal where method = 'api' and tool = 'DELETE admin/accounts/disconnection' and target = any(${[first, last]}::text[]) order by id`
    expect(outcomes(lines)).toEqual([
      { org_id: here.org.id, user_id: lea.identity.user.id, target: first, is_error: false, args: null },
      { org_id: there.org.id, user_id: elsewhere.identity.user.id, target: last, is_error: false, args: null },
    ])
    expect(logged()).toContain(`account ${first} erased by ${lea.identity.user.id}, revocation at the provider not asked`)
    expect(logged()).toContain(`account ${last} erased by ${elsewhere.identity.user.id}, revocation at the provider confirmed`)
    const everything = JSON.stringify([kept, revoked, lines]) + logged()
    for (const secret of [...provider.issued(), who, one.provider_grant ?? "?"]) expect(everything).not.toContain(secret)
  })

  it("should have its started line in the journal before the provider is asked, for both gestures", async () => {
    const kept = await connect(lea, CALENDAR, `a-${hex(4)}@contoso.test`)
    const gone = await connect(claire, CALENDAR, `b-${hex(4)}@contoso.test`)
    const seen: unknown[] = []
    revocationAnswers(async () => {
      seen.push(...(await admin`select tool, target from platform.journal where method = 'api:started' and target = any(${[kept, gone]}::text[]) order by id`))
      return new Response("{}")
    })
    expect([(await withdraw(lea, kept)).status, seen.splice(0)]).toEqual([200, [{ tool: "POST admin/accounts/provider-revocation", target: kept }]])
    expect((await disconnect(claire, gone)).status).toBe(200)
    expect(seen).toContainEqual({ tool: "DELETE admin/accounts/disconnection", target: gone })
  })

  it("should not count an account of another person at the provider, nor one that holds no token any more", async () => {
    const mine = await connect(lea, CALENDAR, `a-${hex(4)}@contoso.test`)
    await connect(elsewhere, CALENDAR, `b-${hex(4)}@contoso.test`)
    await connect(lea, SHEETS, `c-${hex(4)}@contoso.test`)
    await disconnect(lea, mine)
    expect(revocations()).toHaveLength(1)
    expect([await runs(elsewhere, CALENDAR), await runs(lea, SHEETS)]).toEqual(["done", "done"])
  })

  it("should erase the account whatever the provider answers: a refusal once, a breakdown twice, with the same answer", async () => {
    const answers: [string, number, () => Promise<Response>][] = [
      ["a refusal", 1, async () => new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 })],
      ["a breakdown", 2, async () => new Response("down", { status: 503 })],
      ["no network", 2, async () => Promise.reject(new TypeError("fetch failed"))],
    ]
    for (const [name, times, answer] of answers) {
      const id = await connect(lea, CALENDAR, `p-${hex(4)}@contoso.test`)
      const asked = revocationAnswers(answer)
      expect(await disconnect(lea, id), name).toEqual({ status: 200, body: { data: SAID } })
      expect([asked.length, await exists(id)], name).toEqual([times, false])
      expect(logged()).toContain(`account ${id} erased by ${lea.identity.user.id}, revocation at the provider unconfirmed`)
      vi.stubGlobal("fetch", provider.fetcher)
    }
    for (const token of provider.issued()) expect(logged()).not.toContain(token)
  })

  it("should give up on a silent provider after two short attempts, and erase the account", async () => {
    const id = await connect(lea, CALENDAR, `p-${hex(4)}@contoso.test`)
    let asked = 0
    vi.stubGlobal("fetch", (async (address, init) => {
      if (address !== REVOKE_URL) return provider.fetcher(address, init)
      asked++
      return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError"))))
    }) satisfies Fetch)
    const start = Date.now()
    expect((await disconnect(lea, id)).status).toBe(200)
    expect([asked, await exists(id), Date.now() - start < 12_000]).toEqual([2, false, true])
  })

  it("should erase without revoking an account connected before the fingerprint, and one whose connector does not say how", async () => {
    const old = await connect(lea, CALENDAR, `p-${hex(4)}@contoso.test`)
    await admin`update platform.accounts set provider_grant = null where id = ${old}`
    expect((await disconnect(lea, old)).body.data).toEqual(SAID)
    const plain = await connect(lea, PLAIN, `p-${hex(4)}@contoso.test`)
    expect((await accountOf(lea, PLAIN)).provider_grant).toBeNull()
    expect((await disconnect(lea, plain)).body.data).toEqual({ provider: "Crm", application: APPLICATION.name })
    expect([revocations(), await exists(old), await exists(plain)]).toEqual([[], false, false])
  })

  it("should revoke once when the last two accounts are disconnected together", async () => {
    for (let round = 0; round < 3; round++) {
      const who = `p-${hex(4)}@contoso.test`
      const ids = [await connect(lea, CALENDAR, who), await connect(elsewhere, SHEETS, who)]
      const before = revocations().length
      const answers = await Promise.all([disconnect(lea, ids[0]), disconnect(elsewhere, ids[1])])
      expect(answers.map((answer) => answer.body.data)).toEqual([SAID, SAID])
      expect([revocations().length - before, await exists(ids[0]), await exists(ids[1])]).toEqual([1, false, false])
    }
  })

  it("should make a second disconnection wait for the first one's answer from the provider", async () => {
    const who = `p-${hex(4)}@contoso.test`
    const first = await connect(lea, CALENDAR, who)
    const answer = deferred()
    const asked = deferred()
    revocationAnswers(async () => {
      asked.resolve()
      await answer.promise
      return new Response("{}", { status: 200 })
    })
    const leaving = disconnect(lea, first)
    await asked.promise
    // Un second compte de la même autorisation, posé en base pendant que le tiers est joint : il attend, puis se voit seul.
    const other = await fx.createAccount(there.org.id, { ownerKind: "user", ownerUserId: elsewhere.identity.user.id, connector: SHEETS, label: "Second" })
    await admin`update platform.accounts set mode = 'reel', provider_grant = (select provider_grant from platform.accounts where id = ${first}) where id = ${other}`
    const second = disconnect(elsewhere, other)
    const waited = await waitsForExchange()
    expect([waited, await exists(other)]).toEqual([true, true])
    answer.resolve()
    expect([(await leaving).status, (await second).status, await exists(first), await exists(other)]).toEqual([200, 200, false, false])
  })

  it("should make a consent wait for a disconnection of the same authorization, then write its account; written first, it keeps the authorization", async () => {
    const who = `p-${hex(4)}@contoso.test`
    const first = await connect(lea, CALENDAR, who)
    const answer = deferred()
    const asked = deferred()
    revocationAnswers(async () => {
      asked.resolve()
      await answer.promise
      return new Response("{}", { status: 200 })
    })
    const leaving = disconnect(lea, first)
    await asked.promise
    const arriving = connect(elsewhere, SHEETS, who)
    const waited = await waitsForAdvisoryLock(admin, PROVIDER_GRANT_LOCK)
    const early = await accountOf(elsewhere, SHEETS)
    answer.resolve()
    await leaving
    const arrived = await arriving
    expect([waited, early, await exists(arrived)]).toEqual([true, undefined, true])

    vi.stubGlobal("fetch", provider.fetcher)
    const again = await connect(lea, CALENDAR, who)
    await disconnect(lea, again)
    expect([revocations(), await runs(elsewhere, SHEETS)]).toEqual([[], "done"])
  })

  it("should be open to whoever manages the account only, and refuse an account that holds no consent", async () => {
    const id = await connect(lea, CALENDAR, `p-${hex(4)}@contoso.test`)
    // Ni l'administrateur, ni un membre, ni une autre organisation ne voient le compte personnel de quelqu'un.
    for (const person of [ada, claire, elsewhere]) {
      expect((await disconnect(person, id)).body.error?.code).toBe("not_found")
      expect((await withdraw(person, id)).body.error?.code).toBe("not_found")
    }
    await setAccountRule(lea.db, lea.identity, { accountId: id, subject: { kind: "user", id: claire.identity.user.id }, level: "write" })
    expect((await disconnect(claire, id)).body.error?.code).toBe("forbidden")
    expect([await exists(id), revocations()]).toEqual([true, []])
    // À qui la gestion est confiée : la déconnexion, jamais le retrait de l'autorisation d'un autre.
    await admin`update platform.access_rules set level = 'manage' where account_id = ${id}`
    expect((await withdraw(claire, id)).body.error?.code).toBe("forbidden")
    expect((await disconnect(claire, id)).body.data).toEqual(SAID)
    expect([await exists(id), revocations().length]).toEqual([false, 1])

    const [team] = await admin<{ id: string }[]>`insert into platform.accounts (org_id, connector, owner_kind, label, mode) values (${here.org.id}, ${KEYED}, 'org', 'Key', 'reel') returning id`
    expect((await disconnect(ada, team.id)).body.error?.code).toBe("invalid_arguments")
    expect(await exists(team.id)).toBe(true)
  })

  it("should reserve the functions of the base to the server's role", async () => {
    const id = await connect(lea, CALENDAR, `p-${hex(4)}@contoso.test`)
    const coded = (run: Promise<unknown>) => run.then(() => "done", (error: { code?: string }) => error.code)
    expect(await coded(lea.db.tx((sql) => sql`select * from platform.account_disconnection(${id})`))).toBe("42501")
    expect(await coded(lea.db.tx((sql) => sql`select platform.delete_disconnected_account(${id})`))).toBe("42501")
    expect(await coded(lea.db.tx((sql) => sql`select platform.forget_provider_grant(${id}, 'x')`))).toBe("42501")
    expect(await coded(lea.db.tx((sql) => sql`select provider_grant from platform.accounts where id = ${id}`))).toBe("42501")
    // Sous le rôle du serveur, l'appelant compte toujours.
    for (const person of [ada, claire, elsewhere]) {
      expect(await person.db.tx((sql) => sql`select * from platform.account_disconnection(${id})`, "server")).toHaveLength(0)
      expect(await person.db.tx((sql) => sql`select platform.delete_disconnected_account(${id}) as deleted`, "server")).toEqual([{ deleted: false }])
      expect(await coded(person.db.tx((sql) => sql`select platform.forget_provider_grant(${id}, 'x')`, "server"))).toBe("42501")
    }
    expect((await accountOf(lea, CALENDAR)).secret_ciphertext).not.toBeNull()
  })

  it("should withdraw the whole authorization for its holder: every account on it stays, without tokens, to connect again", async () => {
    const who = `p-${hex(4)}@contoso.test`
    const id = await connect(lea, CALENDAR, who)
    const other = await connect(elsewhere, SHEETS, who)
    // Le tiers ne confirme pas : rien ne change.
    revocationAnswers(async () => new Response("down", { status: 503 }))
    expect((await withdraw(lea, id)).body.data).toEqual({ provider: "Crm", confirmed: false, manageUrl: MANAGE_URL })
    expect([(await accountOf(lea, CALENDAR)).status, (await accountOf(elsewhere, SHEETS)).secret_ciphertext !== null]).toEqual(["active", true])

    vi.stubGlobal("fetch", provider.fetcher)
    expect((await withdraw(lea, id)).body.data).toEqual({ provider: "Crm", confirmed: true, manageUrl: MANAGE_URL })
    const gone = { status: "error", status_reason: "its Crm authorization was withdrawn", provider_grant: null, secret_ciphertext: null, token_ciphertext: null }
    expect([await accountOf(lea, CALENDAR), await accountOf(elsewhere, SHEETS)]).toEqual([{ id, ...gone }, { id: other, ...gone }])
    const refused = await runs(lea, CALENDAR).catch((error: unknown) => error)
    expect(refused instanceof PlatformError && refused.code).toBe("not_enabled")

    // Reconnecté, le même compte resert.
    expect(await connect(lea, CALENDAR, who)).toBe(id)
    expect(await runs(lea, CALENDAR)).toBe("done")
  })

  it("should erase nothing from a process that does not declare the connector while the account holds an authorization, whether it is shared or not, then finish from one that does", async () => {
    const undeclared = () => registerConnectors([consentConnector(PLAIN), describedConnector(KEYED)], { oauthApplications: { [PLAIN]: APPLICATION } })
    const who = `p-${hex(4)}@contoso.test`
    const id = await connect(lea, CALENDAR, who)
    const former = await connect(claire, CALENDAR, `q-${hex(4)}@contoso.test`)
    try {
      undeclared()
      const alone = await disconnect(lea, id)
      expect(alone).toMatchObject({ status: 403, body: { error: { code: "not_enabled", details: { reason: "revocation_unavailable" } } } })
      register()
      const other = await connect(elsewhere, SHEETS, who)
      undeclared()
      expect(await disconnect(lea, id)).toEqual(alone)
      await removeMember(ada.db, ada.identity, claire.identity.user.id)
      await expect(deleteAccount(ada.db, ada.identity, former)).rejects.toMatchObject({ code: "not_enabled" })
      expect([await exists(id), await exists(former), await exists(other), revocations()]).toEqual([true, true, true, []])

      // Sans empreinte, rien n'est tenu : le compte part, comme avant.
      const old = await fx.createAccount(there.org.id, { ownerKind: "user", ownerUserId: elsewhere.identity.user.id, connector: CALENDAR, label: "Old" })
      await admin`update platform.accounts set mode = 'reel' where id = ${old}`
      expect([(await disconnect(elsewhere, old)).status, await exists(old)]).toEqual([200, false])

      register()
      await deleteAccount(ada.db, ada.identity, former)
      expect([(await disconnect(lea, id)).body.data, (await disconnect(elsewhere, other)).body.data]).toEqual([SAID, SAID])
      expect([await exists(id), await exists(former), await exists(other), revocations().length]).toEqual([false, false, false, 2])
    } finally {
      register()
      await fx.addMember(here.org.id, claire.identity.user.id, {})
    }
  })

  it("should erase nothing either while the client the provider asks for is missing, or once the access is no longer a consent", async () => {
    const id = await connect(lea, CALENDAR, `p-${hex(4)}@contoso.test`)
    const former = await connect(claire, CALENDAR, `q-${hex(4)}@contoso.test`)
    await removeMember(ada.db, ada.identity, claire.identity.user.id)
    const base = revocableConsentConnector(CALENDAR)
    const asksForTheClient = { ...base, auth: { ...base.auth, revoke: { url: REVOKE_URL, token: "refresh_token", clientAuth: "body" } } as typeof base.auth }
    try {
      registerConnectors([asksForTheClient])
      expect((await disconnect(lea, id)).body.error).toMatchObject({ code: "not_enabled", details: { reason: "revocation_unavailable" } })
      await expect(deleteAccount(ada.db, ada.identity, former)).rejects.toMatchObject({ code: "not_enabled" })
      registerConnectors([describedConnector(CALENDAR)])
      expect((await disconnect(lea, id)).body.error?.code).toBe("invalid_arguments")
      await expect(deleteAccount(ada.db, ada.identity, former)).rejects.toMatchObject({ code: "not_enabled" })
      expect([await exists(id), await exists(former), revocations()]).toEqual([true, true, []])
    } finally {
      register()
      await fx.addMember(here.org.id, claire.identity.user.id, {})
    }
  })

  it("should name the provider the authorization is withdrawn at, when the host gives it", async () => {
    registerConnectors([revocableConsentConnector(CALENDAR)], { oauthApplications: { [CALENDAR]: { ...APPLICATION, provider: "Contoso" } } })
    try {
      expect((await withdraw(lea, await connect(lea, CALENDAR, `p-${hex(4)}@contoso.test`))).body.data).toEqual({ provider: "Contoso", confirmed: true, manageUrl: MANAGE_URL })
      expect((await disconnect(lea, (await accountOf(lea, CALENDAR)).id)).body.data).toEqual({ ...SAID, provider: "Contoso" })
    } finally {
      register()
    }
  })

  it("should revoke with the account of a former member too, the last one only, the answer unchanged", async () => {
    const who = `p-${hex(4)}@contoso.test`
    const other = await connect(lea, SHEETS, who)
    const id = await connect(claire, CALENDAR, who)
    await removeMember(ada.db, ada.identity, claire.identity.user.id)
    const label = `${who} (${CALENDAR})`
    try {
      expect((await disconnect(ada, id)).body.error?.code).toMatch(/not_found|forbidden/)
      expect(await deleteAccount(ada.db, ada.identity, id)).toEqual({ id, label })
      expect([await exists(id), revocations()]).toEqual([false, []])
    } finally {
      await fx.addMember(here.org.id, claire.identity.user.id, {})
    }
    await disconnect(lea, other)
    expect(revocations()).toHaveLength(1)

    const alone = await connect(claire, CALENDAR, who)
    await removeMember(ada.db, ada.identity, claire.identity.user.id)
    try {
      expect(await deleteAccount(ada.db, ada.identity, alone)).toEqual({ id: alone, label })
      expect([await exists(alone), revocations().length]).toEqual([false, 2])
    } finally {
      await fx.addMember(here.org.id, claire.identity.user.id, {})
    }
  })
})
