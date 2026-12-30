// @vitest-environment node
// Les fichiers qu'une personne ouvre à l'application (`connecteurs-et-comptes.md` § Fichiers choisis par la personne), sur
// une vraie base et par la vraie porte, contre un tiers simulé qui, comme un droit limité aux fichiers choisis, ne liste et
// ne rend que ceux-là : les comptes et la configuration de la page, la liste paginée, le contrôle d'un choix, les droits
// (le compte d'un autre, même partagé, répond comme un inconnu), le compte à reconnecter ou désactivé, le débit, une
// configuration absente ; ni jeton, ni nom de fichier, ni identifiant au journal ou dans une erreur. `fetch` remplacé, aucun
// réseau ; jetons tirés à l'exécution.
import { randomBytes, randomUUID } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { activateConnector, deactivateConnector, disableAccount, filePickerStep, setAccountRule, updateAccount } from "@otomata_tech/oto_platform/server"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { isPlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { filePickerOf, REVOCABLE_APPLICATION, REVOKE_URL, revocableConsentConnector } from "../factories/described-connector"
import { outcomes } from "../helpers/issues-du-journal"
import { oauthProvider } from "../helpers/oauth-provider"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type TestSql } from "../helpers/sql"

/** Un connecteur dont l'hôte a donné le sélecteur, un autre du même tiers sans sélecteur. */
const [FILES, PLAIN] = [1, 2].map(() => `t${hex(4)}`)
const NAMES = [FILES, PLAIN]
const API = "https://crm.example.test/v2/contacts"
// Des identifiants qu'un UUID ne peut pas contenir : le journal retire de sa cible, l'identifiant du compte, chaque valeur retenue.
const OPENED = [
  { id: "file-1", name: "Salaires confidentiels.xlsx", kind: "sheet", meta: { updated: "2026-12-01T08:00:00Z" } },
  { id: "file-2", name: "Plan secret.pdf", kind: "pdf", meta: { updated: "2026-12-02T08:00:00Z" } },
  { id: "file-3", name: "Sans date.txt" },
]

/** Le tiers dit aussi par un 403 qu'un fichier n'est pas ouvert à l'application. */
const withClosedRow = (connector: ConnectorView): ConnectorView => ({
  ...connector,
  errors: [{ status: 403, code: "not_found", message: "Not opened.", retryable: false, body: { path: "error.reason", equals: ["notOpened"] } }, ...connector.errors],
})

type Person = { db: PlatformDb; identity: Identity; token: string; host: string }
type Answer = { status: number; body: { data?: unknown; error?: { code: string; message: string; details?: Record<string, unknown> } } }

describe.skipIf(!sqlConfigured)(sqlConfigured ? "the files a person opens to the application" : `picked files (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let admin: TestSql
  let here: SqlReferenceOrg
  let lea: Person
  let ada: Person
  let elsewhere: Person
  let provider: ReturnType<typeof oauthProvider>
  let logged: () => string
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const register = (filePickers = { [FILES]: filePickerOf(FILES) }) =>
    registerConnectors([withClosedRow(revocableConsentConnector(FILES)), revocableConsentConnector(PLAIN)], {
      oauthApplications: { [FILES]: REVOCABLE_APPLICATION, [PLAIN]: REVOCABLE_APPLICATION },
      filePickers,
    })

  const personOf = async (org: SqlReferenceOrg, name: "ada" | "lea"): Promise<Person> => {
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

  const answered = async (response: Response): Promise<Answer> => ({ status: response.status, body: (await response.json()) as Answer["body"] })
  const list = (person: Person, account: string, cursor?: string) => gate(person, "GET", `connector-files?${new URLSearchParams({ account, ...(cursor === undefined ? {} : { cursor }) })}`).then(answered)
  const check = (person: Person, account: string, ids: unknown) => gate(person, "POST", "connector-files/check", { account, ids }).then(answered)
  const codeOf = (answer: Answer) => [answer.status, answer.body.error?.code]
  const asked = () => provider.sent.filter((request) => request.url.startsWith(API)).map((request) => request.url)
  const step = (person: Person, connector: string) => filePickerStep(person.db, person.identity, { connector })
  const refused = (promise: Promise<unknown>) => promise.then(() => "served", (error: unknown) => (isPlatformError(error) ? `${error.code}: ${error.message}` : error))

  /** La personne connecte son compte du fournisseur `who` ; rend l'identifiant du compte rangé. */
  async function connect(person: Person, connector: string, who = `p-${hex(4)}@contoso.test`): Promise<string> {
    const started = (await (await gate(person, "POST", "connector-consent", { connector })).json()) as { data: { url: string } }
    const back = await gate(person, "GET", `connector-consent/callback?${new URLSearchParams(provider.authorize(started.data.url, who)).toString()}`)
    expect(new URL(back.headers.get("location") ?? "").searchParams.get("consent")).toBe("connected")
    const [row] = await admin<{ id: string }[]>`
      select id from platform.accounts where org_id = ${person.identity.org.id} and connector = ${connector} and owner_user_id = ${person.identity.user.id} order by created_at desc limit 1`
    return row.id
  }

  /** Le tiers : deux fichiers par page, et un fichier par son identifiant s'il est ouvert. */
  const resources = (address: string, who: string): unknown => {
    if (!address.startsWith(API)) return { sub: `id-${who}`, email: who }
    const url = new URL(address)
    const id = url.pathname.slice(new URL(API).pathname.length + 1)
    if (id) return OPENED.some((file) => file.id === id) ? { id, name: "Nom relu", email: "present" } : undefined
    const start = Number(url.searchParams.get("cursor") ?? 0)
    const more = start + 2 < OPENED.length
    return { items: OPENED.slice(start, start + 2), has_more: more, next_cursor: more ? String(start + 2) : null }
  }

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    register()
    fx = createLocalFixtures()
    admin = testAdminSql()
    for (const name of NAMES) await admin`insert into platform.connectors (name, label) values (${name}, 'Crm')`
    const there = await fx.buildReferenceOrg()
    here = await fx.buildReferenceOrg()
    for (const org of [here, there]) for (const name of NAMES) await fx.addActivation(org.org.id, name)
    lea = await personOf(here, "lea")
    ada = await personOf(here, "ada")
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
    register()
    provider = oauthProvider({ application: REVOCABLE_APPLICATION, tokenUrl: "https://login.crm.example.test/token", revokeUrl: REVOKE_URL, scope: "offline_access contacts.read", resources })
    vi.stubGlobal("fetch", provider.fetcher)
    const spies = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
    logged = () => JSON.stringify(spies.flatMap((spy) => spy.mock.calls))
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await admin`delete from platform.accounts where connector = any(${NAMES}::text[])`
  })

  it("should give the page the caller's own accounts and the public picker, without asking the provider anything", async () => {
    const mine = await connect(lea, FILES, "lea@contoso.test")
    await connect(lea, PLAIN)
    const theirs = await connect(ada, FILES)
    await setAccountRule(ada.db, ada.identity, { accountId: theirs, subject: { kind: "org" }, level: "read" })
    const before = provider.sent.length
    const view = await step(lea, FILES)
    expect(view).toEqual({
      connector: FILES,
      label: "Crm",
      accounts: [{ id: mine, label: `lea@contoso.test (${FILES})`, email: "lea@contoso.test", state: "active" }],
      picker: { clientId: "client-test", apiKey: "browser-key-test", appId: "123456789" },
    })
    expect(provider.sent).toHaveLength(before)
    for (const secret of [...provider.issued(), REVOCABLE_APPLICATION.clientSecret]) expect(JSON.stringify(view)).not.toContain(secret)

    await updateAccount(lea.db, lea.identity, { account_id: mine, input: { label: "Mes fichiers" } })
    expect((await step(lea, FILES)).accounts).toEqual([{ id: mine, label: "Mes fichiers", email: null, state: "active" }])
  })

  it("should list the opened files page by page", async () => {
    const id = await connect(lea, FILES)
    const first = await list(lea, id)
    expect(first).toEqual({
      status: 200,
      body: {
        data: {
          files: [
            { id: "file-1", name: "Salaires confidentiels.xlsx", mimeType: "sheet", modifiedAt: "2026-12-01T08:00:00Z" },
            { id: "file-2", name: "Plan secret.pdf", mimeType: "pdf", modifiedAt: "2026-12-02T08:00:00Z" },
          ],
          next: "2",
        },
      },
    })
    expect(await list(lea, id, "2")).toEqual({ status: 200, body: { data: { files: [{ id: "file-3", name: "Sans date.txt", mimeType: null, modifiedAt: null }], next: null } } })
    expect(asked().map((url) => new URL(url).searchParams.get("limit"))).toEqual(["2", "2"])
  })

  it("should answer which picked files the account opens, each asked once", async () => {
    const id = await connect(lea, FILES)
    const picked = ["file-1", "g-1", "file-3", "g-2", "g-3", "g-4", "file-2", "file-1"]
    expect(await check(lea, id, picked)).toEqual({ status: 200, body: { data: { accessible: ["file-1", "file-3", "file-2"] } } })
    expect(asked()).toHaveLength(7)
  })

  it("should answer for another person's account, shared or not, as for an unknown one, and ask the provider nothing", async () => {
    const theirs = await connect(ada, FILES)
    await setAccountRule(ada.db, ada.identity, { accountId: theirs, subject: { kind: "org" }, level: "manage" })
    const outside = await connect(elsewhere, FILES)
    const plain = await connect(lea, PLAIN)
    const before = provider.sent.length
    for (const id of [theirs, outside, plain, randomUUID()]) {
      const unknown = { status: 404, body: { error: expect.objectContaining({ code: "not_found", message: `Unknown account ${id}.` }) } }
      expect(await list(lea, id)).toEqual(unknown)
      expect(await check(lea, id, ["file-1"])).toEqual(unknown)
    }
    expect(provider.sent).toHaveLength(before)
  })

  it("should refuse malformed ids, too many of them and a malformed account, and ask the provider nothing", async () => {
    const id = await connect(lea, FILES)
    const before = provider.sent.length
    const ids = [[], ["../me"], ["a/b"], ["file-1?x=1"], [""], Array.from({ length: 51 }, (_, index) => `f-${index}`), "file-1"]
    for (const bad of ids) expect(codeOf(await check(lea, id, bad)), JSON.stringify(bad)).toEqual([400, "invalid_arguments"])
    expect(codeOf(await list(lea, "x"))).toEqual([400, "invalid_arguments"])
    expect(codeOf(await list(lea, id, ""))).toEqual([400, "invalid_arguments"])
    expect(provider.sent).toHaveLength(before)
  })

  it("should send the person to connect again when the consent no longer holds, and say it on the page", async () => {
    const id = await connect(lea, FILES)
    await admin`update platform.accounts set status = 'error', status_reason = 'withdrawn' where id = ${id}`
    const before = provider.sent.length
    for (const answer of [await list(lea, id), await check(lea, id, ["file-1"])]) {
      expect(answer.body.error).toMatchObject({ code: "not_enabled", details: { reason: "reconnect", connector: FILES } })
    }
    expect(provider.sent).toHaveLength(before)
    expect((await step(lea, FILES)).accounts.map((account) => account.state)).toEqual(["reconnect"])
  })

  it("should find out during the check that the consent was withdrawn, and never call a file closed for it", async () => {
    const id = await connect(lea, FILES)
    provider.revokeAll()
    provider.unauthorizedOnce()
    const answer = await check(lea, id, ["file-1"])
    expect(answer.body.error).toMatchObject({ code: "not_enabled", details: { reason: "reconnect" } })
    expect((await step(lea, FILES)).accounts.map((account) => account.state)).toEqual(["reconnect"])
  })

  it("should refuse a disabled account", async () => {
    const id = await connect(lea, FILES)
    await disableAccount(lea.db, lea.identity, { account_id: id })
    for (const answer of [await list(lea, id), await check(lea, id, ["file-1"])]) expect(answer.body.error).toMatchObject({ code: "not_enabled", details: { reason: "disabled" } })
    expect((await step(lea, FILES)).accounts.map((account) => account.state)).toEqual(["disabled"])
  })

  it("should fail the whole check on a throttled or broken provider, never answer that a file is closed", async () => {
    const id = await connect(lea, FILES)
    for (const [status, code] of [[429, "rate_limited"], [503, "upstream_error"]] as const) {
      vi.stubGlobal("fetch", (async (address, init) =>
        address === `${API}/file-2` ? new Response(JSON.stringify({ error: { message: "Plan secret.pdf" } }), { status, headers: { "retry-after": "0", "content-type": "application/json" } }) : provider.fetcher(address, init)) satisfies Fetch)
      const answer = await check(lea, id, ["file-1", "file-2"])
      expect(answer.body.error?.code).toBe(code)
      expect(JSON.stringify(answer)).not.toContain("Plan secret")
    }
  })

  it("should call a file closed on a 403 the connector names so, and fail the whole check on any other 403", async () => {
    const id = await connect(lea, FILES)
    const forbid = (reason: string) =>
      vi.stubGlobal("fetch", (async (address, init) =>
        address === `${API}/file-2` ? new Response(JSON.stringify({ error: { reason } }), { status: 403, headers: { "content-type": "application/json" } }) : provider.fetcher(address, init)) satisfies Fetch)
    forbid("notOpened")
    expect(await check(lea, id, ["file-1", "file-2"])).toEqual({ status: 200, body: { data: { accessible: ["file-1"] } } })
    forbid("domainPolicy")
    expect((await check(lea, id, ["file-1", "file-2"])).body.error?.code).toBe("upstream_error")
  })

  it("should serve nothing when the host gave no picker, nor for a blocked connector", async () => {
    const id = await connect(lea, FILES)
    register({})
    const before = provider.sent.length
    expect(await refused(step(lea, FILES))).toBe(`not_found: No file picker for ${FILES}.`)
    expect(await refused(step(lea, "nothing"))).toBe("not_found: No file picker for nothing.")
    expect(codeOf(await list(lea, id))).toEqual([404, "not_found"])
    expect(codeOf(await check(lea, id, ["file-1"]))).toEqual([404, "not_found"])

    register()
    await deactivateConnector(ada.db, ada.identity, { connector: FILES })
    try {
      expect(await refused(step(lea, FILES))).toMatch(/^not_enabled: /)
      expect((await list(lea, id)).body.error?.code).toBe("not_enabled")
      expect((await check(lea, id, ["file-1"])).body.error?.code).toBe("not_enabled")
    } finally {
      await activateConnector(ada.db, ada.identity, { connector: FILES })
    }
    expect(provider.sent).toHaveLength(before)
  })

  it("should keep tokens, file names and file ids out of the journal and the logs", async () => {
    const id = await connect(lea, FILES)
    await list(lea, id)
    await check(lea, id, ["file-1", "picked-unknown"])
    await check(lea, id, ["picked/malformed"])
    const lines = await admin<{ tool: string; target: string | null; args: unknown; is_error: boolean; error: string | null }[]>`
      select tool, target, args, is_error, error from platform.journal where method = 'api' and org_id = ${here.org.id} and tool like '%connector-files%' and (target = ${id} or args::text like '%_withheld%') order by id desc limit 2`
    expect(outcomes(lines)).toEqual([
      { tool: "POST connector-files/check", target: null, args: { _withheld: true }, is_error: true, error: "invalid_arguments" },
      { tool: "POST connector-files/check", target: id, args: { account: id, ids: 2 }, is_error: false, error: null },
    ])
    const everything = JSON.stringify(lines) + logged()
    for (const secret of [...provider.issued(), ...OPENED.flatMap((file) => [file.id, file.name]), "Nom relu", "picked-unknown", "picked/malformed"]) expect(everything).not.toContain(secret)
  })
})
