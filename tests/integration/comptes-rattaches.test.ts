// @vitest-environment node
// Le compte de l'hôte et le compte rattaché (`accountIdentity`), sur une vraie base et par la vraie porte : départ
// (`POST hosted-link`) et retour (`GET hosted-link/callback`) sous le jeton de personnes jetables, leurs lignes de
// journal ; les gardes du branchement (identifiant d'une autre personne, dans toute organisation ; provenance ;
// ambiguïté ; session morte ou indisponible ; rejeu ; indice forgé) ; la reconnexion et la liaison dans une deuxième
// organisation ; l'appel, qui assemble la clé de l'hôte et l'identifiant du compte ; le refus de `createAccount` et
// de `setAccountSecret` ; le cliquet des droits sur `linked_id`. Un faux port du branchement tient lieu du tiers, et
// `fetch` remplacé de son API : aucun réseau. Clé et identifiants tirés à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { activateConnector, callFunction, createAccount, setAccountRule, setAccountSecret } from "@otomata_tech/oto_platform/server"
import { readNode } from "../../packages/plateforme/server/nodes/read"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { probeAccount } from "../../packages/plateforme/server/connectors/probe"
import { startHostedLink } from "../../packages/plateforme/server/connectors/hosted-link"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import type { Tx } from "../../packages/plateforme/server/sql"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { accepted, AGREEMENT, agreementOf, fakeHostedLinks, hostedConnector, type FakeHostedAccount } from "../factories/described-connector"
import { forgetAgreements, forgetAgreementsOf } from "../helpers/accords"
import { outcomes } from "../helpers/issues-du-journal"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { codeOf, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type TestSql } from "../helpers/sql"

const VERSION = "20261017090000"
const pending = (await pendingMigrations()).includes(VERSION)

const CONNECTOR = `t${hex(4)}`
const API = "https://crm.example.test/v2"
const LABEL = "Hosted Crm"
type Caller = "ada" | "lea" | "claire"
type Task = () => Promise<void>

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const accountId = (name: string) => `${name}-${hex(4)}`

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

const suite = !sqlConfigured ? `hosted accounts (${SQL_SKIP_REASON})` : pending ? `hosted accounts (${pendingReason([VERSION])})` : "host account and hosted accounts linked by a person"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let admin: TestSql
  let o: SqlReferenceOrg
  let o2: SqlReferenceOrg
  let outside: SqlReferenceOrg
  let fake: ReturnType<typeof fakeHostedLinks>
  let sent: { url: string; key: string | null }[]
  const KEY = `hk_${randomBytes(16).toString("hex")}`
  const tokens = new Map<Caller, string>()
  const people = new Map<string, { db: PlatformDb; identity: Identity }>()
  const origin = (org: SqlReferenceOrg) => `https://${org.host}`
  const who = (caller: Caller) => `${caller}@contoso.test`
  const label = (caller: Caller) => `${who(caller)} (${CONNECTOR})`
  const person = (caller: Caller, org: SqlReferenceOrg) => {
    const found = people.get(`${caller}@${org.org.id}`)
    if (!found) throw new Error(`no person ${caller}`)
    return found
  }

  /** `opened` : les organisations à qui l'hôte donne sa clé (un connecteur qu'il paie) ; sans elle, à toutes. */
  const register = (options: { host?: boolean; port?: boolean; opened?: readonly string[]; onOpening?: readonly string[] } = {}) =>
    registerConnectors([hostedConnector(CONNECTOR)], {
      ...(options.host === false
        ? {}
        : { hostCredentials: { [CONNECTOR]: ({ org }) => (!options.opened || options.opened.includes(org.slug) ? { api_key: KEY } : null) } }),
      ...(options.port === false ? {} : { hostedLinks: { [CONNECTOR]: fake.port } }),
      agreement: AGREEMENT,
      onOpening: options.onOpening ?? [],
    })

  async function gate(caller: Caller, org: SqlReferenceOrg, path: string, body?: unknown): Promise<Response> {
    return gateFrom(origin(org), caller, org, { path, body })
  }

  /** La porte appelée depuis `from` : l'origine de l'écran, ou celle d'un autre site pour un envoi forgé. */
  async function gateFrom(from: string, caller: Caller, org: SqlReferenceOrg, { path, body }: { path: string; body?: unknown }): Promise<Response> {
    const method = body === undefined ? "GET" : "POST"
    const tasks: Task[] = []
    const request = new Request(`${origin(org)}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: from, "x-forwarded-proto": "https", "content-type": "application/json", "user-agent": "comptes-rattaches-test" },
    })
    const response = await handlePlateforme(request, { accessToken: tokens.get(caller) ?? null, host: org.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) })
    for (const task of tasks) await task()
    return response
  }

  async function start(caller: Caller, org = o, body: unknown = { connector: CONNECTOR, terms: accepted(CONNECTOR) }): Promise<{ status: number; url: string; error?: { code: string; message: string } }> {
    const response = await gate(caller, org, "hosted-link", body)
    const answer = (await response.json()) as { data?: { url: string }; error?: { code: string; message: string } }
    return { status: response.status, url: answer.data?.url ?? "", error: answer.error }
  }

  async function back(caller: Caller, query: Record<string, string>, org = o): Promise<URL> {
    const response = await gate(caller, org, `hosted-link/callback?${new URLSearchParams(query).toString()}`)
    expect(response.status).toBe(302)
    return new URL(response.headers.get("location") ?? "")
  }

  /** La dernière demande de la personne dans l'organisation : son identifiant et sa date, posée par la base. */
  const lastRequest = async (caller: Caller, org = o) =>
    (
      await admin<{ id: string; created_at: Date; kind: string; consumed_at: Date | null }[]>`
        select id, created_at, kind, consumed_at from platform.hosted_link_requests
         where org_id = ${org.org.id} and user_id = ${o.people[caller].id} order by created_at desc limit 1`
    )[0]

  /** Une date ISO à `minutes` de la demande. */
  const near = (request: { created_at: Date }, minutes: number) => new Date(request.created_at.getTime() + minutes * 60_000).toISOString()

  /** Départ, compte créé chez le tiers juste après la demande, retour : l'adresse où le navigateur revient. */
  async function connect(caller: Caller, id: string, org = o, extra: FakeHostedAccount[] = []): Promise<URL> {
    await start(caller, org)
    const request = await lastRequest(caller, org)
    fake.state.accounts = [...extra, { id, createdAt: near(request, 1), probe: "alive", who: who(caller) }]
    return back(caller, { request: request.id, account_id: id }, org)
  }

  const accountsOf = (caller: Caller, org = o) =>
    admin<{ id: string; label: string; owner_kind: string; mode: string; status: string; linked_id: string | null }[]>`
      select id, label, owner_kind, mode, status, linked_id from platform.accounts
       where org_id = ${org.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people[caller].id} order by created_at`
  const linkedRows = (id: string) => admin<{ org_id: string; owner_user_id: string }[]>`select org_id, owner_user_id from platform.accounts where connector = ${CONNECTOR} and linked_id = ${id}`
  const journal = async (tool: string, org = o) =>
    outcomes(await admin<{ method: string; target: string | null; is_error: boolean; error: string | null; args: unknown }[]>`
      select method, target, is_error, error, args from platform.journal where org_id = ${org.org.id} and tool = ${tool} order by id`)
  const outcome = (location: URL) => [location.pathname, location.searchParams.get("hosted"), location.searchParams.get("reason") ?? location.searchParams.get("account")]

  beforeAll(async () => {
    fake = fakeHostedLinks()
    register()
    fx = createLocalFixtures()
    admin = testAdminSql()
    await admin`insert into platform.connectors (name, label) values (${CONNECTOR}, ${LABEL})`
    o = await fx.buildReferenceOrg()
    o2 = await fx.buildReferenceOrg(o.people)
    outside = await fx.buildReferenceOrg()
    for (const org of [o, o2]) {
      await fx.addActivation(org.org.id, CONNECTOR)
      for (const caller of ["ada", "lea", "claire"] as const) {
        const user = o.people[caller]
        tokens.set(caller, (await fx.sessionFor(user)).accessToken)
        const db = fx.as(user)
        people.set(`${caller}@${org.org.id}`, { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }) })
      }
    }
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    try {
      await fx?.cleanup()
      // Les identifiants que la suppression des organisations de test a mis en attente de suppression chez le tiers.
      await admin`delete from platform.hosted_releases where connector = ${CONNECTOR}`
      await forgetAgreements(admin, CONNECTOR)
      await admin`delete from platform.connectors where name = ${CONNECTOR}`
    } finally {
      await admin?.end({ timeout: 5 })
    }
  }, 180_000)

  beforeEach(async () => {
    fake = fakeHostedLinks()
    register()
    sent = []
    const fetcher: Fetch = async (url, init) => {
      sent.push({ url, key: new Headers(init.headers).get("x-api-key") })
      if (url.includes("/contacts")) return json({ items: [{ id: "c-1" }], has_more: false })
      return url.endsWith("/entries") ? json({ id: "e-1" }) : json({}, 404)
    }
    vi.stubGlobal("fetch", fetcher)
    vi.spyOn(console, "error").mockImplementation(() => {})
    // Chaque cas part de zéro : ni compte ni demande du connecteur.
    await admin`delete from platform.hosted_link_requests where connector = ${CONNECTOR}`
    await admin`delete from platform.accounts where connector = ${CONNECTOR}`
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should refuse to start a link for a connector an administrator blocked, naming the administrators, keeping nothing (closed)", async () => {
    await admin`update platform.connector_activations set state = 'inactive' where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    try {
      const { status, url, error } = await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR) })
      expect([status, url, error?.code]).toEqual([403, "", "not_enabled"])
      const { db, identity } = people.get(`lea@${o.org.id}`)!
      const refused = await refusal(startHostedLink(db, identity, { connector: CONNECTOR, terms: accepted(CONNECTOR) }, { origin: origin(o) }))
      expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", "closed"])
      expect(refused.details?.administrators).toEqual([{ name: expect.any(String) }])
      // Ni demande datée, ni lien demandé au tiers.
      expect(await admin`select 1 from platform.hosted_link_requests where connector = ${CONNECTOR}`).toHaveLength(0)
      expect(fake.calls).toEqual([])
      // Bloqué ici seulement : la même personne branche le connecteur dans sa seconde organisation.
      expect((await start("lea", o2, { connector: CONNECTOR, terms: accepted(CONNECTOR) })).status).toBe(200)
    } finally {
      await admin`update platform.connector_activations set state = 'active' where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    }
  })

  it("should answer for a connector that is not open to the organisation as for an unknown name, at the departure and at the return", async () => {
    await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR) })
    const request = await lastRequest("lea")
    fake.state.accounts = [{ id: accountId("lea"), createdAt: near(request, 1), probe: "alive", who: who("lea") }]
    fake.calls.length = 0
    register({ onOpening: [CONNECTOR] })
    const asked = async (connector: string) => {
      const { status, url, error } = await start("lea", o, { connector, terms: accepted(CONNECTOR) })
      return { status, url, error: JSON.stringify(error).replaceAll(connector, "<name>") }
    }
    const closed = await asked(CONNECTOR)
    expect(closed).toEqual(await asked("nowhere"))
    expect(closed).toMatchObject({ status: 400, url: "", error: expect.stringContaining("invalid_arguments") })
    const location = await back("lea", { request: request.id, account_id: fake.state.accounts[0].id })
    expect([location.searchParams.get("hosted"), location.searchParams.get("reason")]).toEqual(["failed", "invalid_arguments"])
    expect([fake.calls, await accountsOf("lea")]).toEqual([[], []])
    await admin`insert into platform.connector_openings (org_id, connector, application) values (${o.org.id}, ${CONNECTOR}, 'host')`
    try {
      expect((await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR) })).status).toBe(200)
    } finally {
      await admin`delete from platform.connector_openings where connector = ${CONNECTOR}`
    }
  })

  it("should refuse the return of a link started before an administrator blocked the connector, linking nothing (closed)", async () => {
    const block = (state: "active" | "inactive") => admin`update platform.connector_activations set state = ${state} where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    try {
      // Bloqué entre le départ et le retour : refusé avant tout appel au tiers.
      await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR), return_to: "/mes-comptes" })
      const request = await lastRequest("lea")
      fake.state.accounts = [{ id: accountId("lea"), createdAt: near(request, 1), probe: "alive", who: who("lea") }]
      await block("inactive")
      const location = await back("lea", { request: request.id, account_id: fake.state.accounts[0].id })
      expect([location.pathname, location.searchParams.get("hosted"), location.searchParams.get("reason")]).toEqual(["/mes-comptes", "failed", "not_enabled"])
      expect(fake.calls.map((call) => call.method)).toEqual(["createLink"])

      // Bloqué pendant la sonde : l'écriture relit le blocage, rien n'est lié.
      await block("active")
      const probe = fake.port.probe.bind(fake.port)
      vi.spyOn(fake.port, "probe").mockImplementation(async (id) => {
        await block("inactive")
        return probe(id)
      })
      const late = await back("lea", { request: request.id, account_id: fake.state.accounts[0].id })
      expect([late.searchParams.get("hosted"), late.searchParams.get("reason")]).toEqual(["failed", "not_enabled"])
      expect(fake.calls.map((call) => call.method)).toContain("probe")
      expect(await accountsOf("lea")).toEqual([])
      expect((await lastRequest("lea")).consumed_at).toBeNull()
    } finally {
      await block("active")
    }
  })

  it("should keep a connector paid by the host's key visible, but refuse its link and its call until an administrator adopts it", async () => {
    await admin`delete from platform.connector_activations where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    try {
      const lea = person("lea", o)
      const ada = person("ada", o)
      // Visible : lu comme toute fonction d'un connecteur ouvert.
      expect((await readNode(lea.db, lea.identity, { path: `${CONNECTOR}.list_contacts` })).text).toContain(`connector ${CONNECTOR}`)
      // Ni branchement, ni appel : le refus nomme les administrateurs, par leur nom seulement.
      const { status, error } = await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR) })
      expect([status, error?.code]).toEqual([403, "not_enabled"])
      const unlinked = await refusal(startHostedLink(lea.db, lea.identity, { connector: CONNECTOR, terms: accepted(CONNECTOR) }, { origin: origin(o) }))
      expect(unlinked.details).toMatchObject({ reason: "not_adopted", administrators: [{ name: expect.any(String) }] })
      expect(JSON.stringify(unlinked.details)).not.toContain(o.people.ada.id)
      const uncalled = await refusal(callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) }))
      expect([uncalled.code, uncalled.details?.reason, uncalled.details?.gesture]).toEqual(["not_enabled", "connector_off", "admin_activation"])
      expect(uncalled.details?.administrators).toEqual([{ name: expect.any(String) }])
      expect(fake.calls).toEqual([])
      expect(sent).toEqual([])

      // Adopté par un administrateur : la personne branche son compte et l'appelle.
      await activateConnector(ada.db, ada.identity, { connector: CONNECTOR })
      await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR) })
      const request = await lastRequest("lea")
      const id = accountId("lea")
      fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "alive", who: who("lea") }]
      expect((await back("lea", { request: request.id, account_id: fake.state.accounts[0].id })).searchParams.get("hosted")).toBe("connected")
      const result = await callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) })
      expect([result.status, result.account?.label]).toEqual(["done", label("lea")])
    } finally {
      await admin`insert into platform.connector_activations (org_id, connector, state) values (${o.org.id}, ${CONNECTOR}, 'active')
        on conflict (org_id, connector) do update set state = 'active'`
    }
  })

  it("should not reach the third party on the host's key when testing an account of a blocked, or not adopted, connector", async () => {
    const lea = person("lea", o)
    await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR) })
    const request = await lastRequest("lea")
    fake.state.accounts = [{ id: accountId("lea"), createdAt: near(request, 1), probe: "alive", who: who("lea") }]
    expect((await back("lea", { request: request.id, account_id: fake.state.accounts[0].id })).searchParams.get("hosted")).toBe("connected")
    const [account] = await accountsOf("lea")
    const reached = () => [fake.calls.length, sent.length]
    try {
      for (const [row, reason] of [
        [() => admin`update platform.connector_activations set state = 'inactive' where org_id = ${o.org.id} and connector = ${CONNECTOR}`, "closed"],
        [() => admin`delete from platform.connector_activations where org_id = ${o.org.id} and connector = ${CONNECTOR}`, "not_adopted"],
      ] as const) {
        await row()
        const before = reached()
        const refused = await refusal(probeAccount(lea.db, lea.identity, { account_id: account.id }, { origin: origin(o) }))
        expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", reason])
        expect(reached()).toEqual(before)
      }
    } finally {
      await admin`insert into platform.connector_activations (org_id, connector, state) values (${o.org.id}, ${CONNECTOR}, 'active')
        on conflict (org_id, connector) do update set state = 'active'`
    }
  })

  it("should start a link for the signed-in person: a dated request, the package's return address, a create link, nothing from the client", async () => {
    const { status, url } = await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR), return_to: "/dossiers/42?tab=pieces" })
    const request = await lastRequest("lea")
    const [created] = fake.calls
    expect([status, url, created.method]).toEqual([200, fake.state.url, "createLink"])
    expect(created.input).toEqual({ requestId: request.id, kind: "create", returnUrl: `${origin(o)}/api/platform/hosted-link/callback?request=${request.id}`, expiresAt: expect.any(Date) })
    const expiresAt = (created.input as { expiresAt: Date }).expiresAt.getTime()
    expect(Math.abs(expiresAt - request.created_at.getTime() - 3_600_000)).toBeLessThan(1_000)
    expect(request.kind).toBe("create")
    expect((await journal("POST hosted-link")).at(-1)).toMatchObject({ target: CONNECTOR, is_error: false })
    // Une adresse de retour fournie par le client est refusée, jamais suivie.
    const forged = await start("lea", o, { connector: CONNECTOR, redirect_uri: "https://evil.example.test" })
    expect([forged.status, forged.error?.code]).toEqual([400, "invalid_arguments"])
    expect(fake.calls).toHaveLength(1)
  })

  it("should link the only live account created during the request on the person's own account, then call with the host's key and its id", async () => {
    const id = accountId("lea")
    await start("lea", o, { connector: CONNECTOR, terms: accepted(CONNECTOR), return_to: "/dossiers/42?tab=pieces" })
    const request = await lastRequest("lea")
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "alive", who: who("lea") }]
    const location = await back("lea", { request: request.id, account_id: id })
    expect([location.origin, location.pathname, Object.fromEntries(location.searchParams)]).toEqual([origin(o), "/dossiers/42", { tab: "pieces", hosted: "connected", account: label("lea") }])
    expect(await accountsOf("lea")).toEqual([{ id: expect.any(String), label: label("lea"), owner_kind: "user", mode: "reel", status: "active", linked_id: id }])
    expect((await lastRequest("lea")).consumed_at).not.toBeNull()
    expect((await journal("GET hosted-link/callback")).at(-1)).toMatchObject({ target: label("lea"), is_error: false, args: null })
    // Le retour crée le compte : inscrit avant de partir, sans rien de ce que le tiers a passé.
    const begun = await admin<{ args: unknown }[]>`select args from platform.journal where org_id = ${o.org.id} and tool = 'GET hosted-link/callback' and method = 'api:started' order by id`
    expect(begun.at(-1)?.args).toEqual({ _started: expect.any(String) })

    // Son propre compte sert sans être nommé (§ Compte rattaché, À l'appel).
    const lea = person("lea", o)
    const result = await callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) })
    expect([result.status, result.account?.label, sent.at(-1)]).toEqual(["done", label("lea"), { url: `${API}/${id}/contacts?view=full`, key: KEY }])
    // La clé de l'hôte n'est ni en base ni au journal.
    const everything = JSON.stringify(await admin`select to_jsonb(a) as row from platform.accounts a where connector = ${CONNECTOR}`) + JSON.stringify(await journal("GET hosted-link/callback"))
    expect(everything).not.toContain(KEY)
  })

  it("should take the person's own account unnamed, and serve it shared to another only named", async () => {
    const lea = person("lea", o)
    const claire = person("claire", o)
    const none = await refusal(callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) }))
    const link = `${origin(o)}/connect/${CONNECTOR}?space=me`
    const yours = `No ${CONNECTOR} account of yours is connected: each person connects their own to ${CONNECTOR}.`
    const action = ` Ask the user to link their ${LABEL} account, then call again: open ${link}`
    expect([none.code, none.message]).toEqual(["not_enabled", yours + action])
    expect(none.details).toEqual({ reason: "no_account", gesture: "hosted_link", connector: CONNECTOR, space: "me", url: link })
    const id = accountId("lea")
    await connect("lea", id)
    const own = await callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) })
    expect([own.status, own.account?.label, sent.at(-1)?.url]).toEqual(["done", label("lea"), `${API}/${id}/contacts?view=full`])

    // Partagé (décision du 16/10, n° 10) : le compte d'un autre se nomme ; sans nom, l'appel de claire cherche le sien.
    const [account] = await accountsOf("lea")
    await setAccountRule(lea.db, lea.identity, { accountId: account.id, subject: { kind: "user", id: o.people.claire.id }, level: "write" })
    // Le refus nomme le compte partagé et sa propriétaire (partage des comptes, #68), sans le prendre.
    const unnamed = await refusal(callFunction(claire.db, claire.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) }))
    const shared = ` Personal accounts shared with you, used only when named: « ${label("lea")} » (owner Léa Roux, live). Show them to the user and ask which one to use; do not pick one yourself. Then call again with account: "<label>".`
    expect([unnamed.code, unnamed.message, unnamed.details]).toEqual([
      "not_enabled",
      yours + shared + action,
      { reason: "no_account", gesture: "hosted_link", connector: CONNECTOR, space: "me", url: link, shared_accounts: [{ id: account.id, label: label("lea"), owner: "Léa Roux", description: null }] },
    ])
    const named = await callFunction(claire.db, claire.identity, { function: `${CONNECTOR}.list_contacts`, account: label("lea") }, { origin: origin(o) })
    expect([named.status, named.account?.label, sent.at(-1)?.url]).toEqual(["done", label("lea"), `${API}/${id}/contacts?view=full`])
  })

  it("should never link the id of another person, active or disabled, in any organisation, even named by the hint", async () => {
    const theirs = accountId("claire")
    await connect("claire", theirs)
    await start("lea")
    const request = await lastRequest("lea")
    fake.state.accounts = [{ id: theirs, createdAt: near(request, 1), probe: "alive" }]
    const hinted = await back("lea", { request: request.id, account_id: theirs })
    const unhinted = await back("lea", { request: request.id })
    await admin`update platform.accounts set status = 'disabled' where linked_id = ${theirs}`
    const disabled = await back("lea", { request: request.id, account_id: theirs })
    // Rattaché par une personne d'une organisation dont lea n'est pas membre : la RLS ne le voit pas, la garde si.
    const foreign = accountId("outsider")
    await admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${outside.org.id}, ${CONNECTOR}, 'user', ${outside.people.marc.id}, ${`Outsider ${hex(3)}`}, 'reel', 'active', ${foreign})`
    fake.state.accounts = [{ id: foreign, createdAt: near(request, 1), probe: "alive" }]
    const elsewhere = await back("lea", { request: request.id, account_id: foreign })
    expect([outcome(hinted), outcome(unhinted), outcome(disabled), outcome(elsewhere)]).toEqual([
      ["/admin/connectors", "failed", "forbidden"],
      ["/admin/connectors", "failed", "no_candidate"],
      ["/admin/connectors", "failed", "forbidden"],
      ["/admin/connectors", "failed", "forbidden"],
    ])
    expect(await accountsOf("lea")).toEqual([])
    expect((await linkedRows(theirs)).map((row) => row.owner_user_id)).toEqual([o.people.claire.id])
    // Le refus ne dit ni à qui est le compte, ni combien la clé en porte.
    const lines = (await journal("GET hosted-link/callback")).filter((line) => line.is_error)
    expect(lines.at(-1)?.error).toBe(`forbidden: This ${LABEL} account cannot be connected by you.`)
    expect(JSON.stringify(lines)).not.toMatch(/claire|outsider|\b[0-9]+ accounts?\b/i)
  })

  it("should require provenance: created at most 5 minutes before the request; a missing or unreadable date refuses", async () => {
    await start("lea")
    const request = await lastRequest("lea")
    const id = accountId("lea")
    const tryWith = async (createdAt: string | null) => {
      fake.state.accounts = [{ id, createdAt, probe: "alive", who: who("lea") }]
      return outcome(await back("lea", { request: request.id, account_id: id }))
    }
    expect(await tryWith(near(request, -10))).toEqual(["/admin/connectors", "failed", "no_candidate"])
    expect(await tryWith(null)).toEqual(["/admin/connectors", "failed", "no_candidate"])
    expect(await tryWith("1697000000000")).toEqual(["/admin/connectors", "failed", "no_candidate"])
    expect(await tryWith("last tuesday")).toEqual(["/admin/connectors", "failed", "no_candidate"])
    expect(await accountsOf("lea")).toEqual([])
    expect(await tryWith(near(request, -4))).toEqual(["/admin/connectors", "connected", label("lea")])
  })

  it("should reconnect a dead session of the person's own id, then link it back whatever its date, forgetting its last test", async () => {
    const id = accountId("lea")
    await connect("lea", id)
    fake.state.accounts = [{ id, createdAt: "2020-01-01T00:00:00Z", probe: "dead" }]
    await admin`update platform.accounts set status = 'error', status_reason = 'session lost', health = jsonb_build_object('last_probe', jsonb_build_object('at', now(), 'healthy', false, 'code', 'account_not_ready', 'reason', 'dead', 'balance', null)) where linked_id = ${id}`
    fake.calls.length = 0
    const { url } = await start("lea")
    const request = await lastRequest("lea")
    expect([url, request.kind, fake.calls.map((call) => call.method)]).toEqual([fake.state.url, "reconnect", ["probe", "createLink"]])
    expect(fake.calls[1].input).toMatchObject({ kind: "reconnect", linkedId: id })
    fake.state.accounts = [{ id, createdAt: "2020-01-01T00:00:00Z", probe: "alive", who: who("lea") }]
    expect(outcome(await back("lea", { request: request.id }))).toEqual(["/admin/connectors", "connected", label("lea")])
    expect(await accountsOf("lea")).toMatchObject([{ status: "active", linked_id: id }])
    expect((await admin<{ kept: boolean }[]>`select health ? 'last_probe' as kept from platform.accounts where linked_id = ${id}`)[0].kept).toBe(false)
  })

  it("should link an id already the person's in a second organisation in one gesture, without the third party's link", async () => {
    const id = accountId("lea")
    await connect("lea", id)
    fake.calls.length = 0
    // La page de connexion ouverte dans la seconde organisation (un GET) dit le compte déjà relié ailleurs, sans rien
    // relier, poser ni demander au tiers : un lien forgé n'y relie rien.
    const lea2 = person("lea", o2)
    const requestsIn = async (org: SqlReferenceOrg) => (await admin`select 1 from platform.hosted_link_requests where org_id = ${org.org.id} and user_id = ${o.people.lea.id}`).length
    const before = await requestsIn(o2)
    // L'accord vaut par organisation : celui donné dans la première ne sert pas ici.
    await forgetAgreementsOf(admin, [o2.org.id])
    expect(await connectionStep(lea2.db, lea2.identity, { connector: CONNECTOR, space: "me" }, { origin: origin(o2) })).toEqual({
      kind: "authorize",
      gesture: "hosted_link",
      connector: CONNECTOR,
      label: LABEL,
      space: "me",
      elsewhere: [o.org.name],
      terms: expect.objectContaining({ version: agreementOf(CONNECTOR).version }),
    })
    expect([await requestsIn(o2), fake.calls.length, (await linkedRows(id)).length]).toEqual([before, 0, 1])
    // Le relier ne se fait que par le POST du bouton, de la même origine : d'une autre, refusé sans rien relier.
    const forged = await gateFrom("https://evil.example.test", "lea", o2, { path: "hosted-link", body: { connector: CONNECTOR, terms: accepted(CONNECTOR), return_to: "/mes-comptes" } })
    expect([forged.status, await requestsIn(o2), fake.calls.length, (await linkedRows(id)).length]).toEqual([403, before, 0, 1])
    const { url } = await start("lea", o2, { connector: CONNECTOR, terms: accepted(CONNECTOR), return_to: "/mes-comptes" })
    const location = new URL(url)
    expect([location.origin, location.pathname, Object.fromEntries(location.searchParams)]).toEqual([origin(o2), "/mes-comptes", { hosted: "connected", account: label("lea") }])
    expect(fake.calls.map((call) => call.method)).toEqual(["probe"])
    expect((await linkedRows(id)).map((row) => row.org_id).sort()).toEqual([o.org.id, o2.org.id].sort())
    expect((await lastRequest("lea", o2)).consumed_at).not.toBeNull()
    // Le compte sert dans les deux organisations : un accord dans chacune, aucun débranché.
    const agreements = await admin<{ org_id: string; disconnected_at: Date | null }[]>`
      select g.org_id, g.disconnected_at from platform.terms_agreements g join platform.accounts a on g.id = any (a.terms_agreements) where a.linked_id = ${id}`
    expect(agreements.map((row) => row.org_id).sort()).toEqual([o.org.id, o2.org.id].sort())
    expect(agreements.map((row) => row.disconnected_at)).toEqual([null, null])
  })

  it("should say an account still linked in an organisation the person left, unnamed, before the click that links it here", async () => {
    // Léa relie son compte dans une troisième organisation, puis la quitte : le compte y reste relié, mais elle n'en lit
    // plus le nom (RLS de `orgs`). La page de la seconde le dit quand même, sans le nom.
    const left = await fx.buildReferenceOrg(o.people)
    await fx.addActivation(left.org.id, CONNECTOR)
    const id = accountId("lea")
    await connect("lea", id, left)
    expect((await linkedRows(id)).map((row) => row.org_id)).toEqual([left.org.id])
    await admin`delete from platform.team_members where user_id = ${o.people.lea.id} and team_id in (select id from platform.teams where org_id = ${left.org.id})`
    await admin`delete from platform.members where org_id = ${left.org.id} and user_id = ${o.people.lea.id}`
    const lea2 = person("lea", o2)
    const step = await connectionStep(lea2.db, lea2.identity, { connector: CONNECTOR, space: "me" }, { origin: origin(o2) })
    expect(step).toMatchObject({ kind: "authorize", gesture: "hosted_link" })
    expect(step.kind === "authorize" ? step.elsewhere?.filter((name) => name === null) : null).toEqual([null])
    expect(step.kind === "authorize" ? step.elsewhere?.filter((name) => name !== null) : null).not.toContain(left.org.name)
  })

  it("should refuse a dead session, and say unavailable for a session it cannot read, a port that throws, or an invalid link", async () => {
    await start("lea")
    const request = await lastRequest("lea")
    const id = accountId("lea")
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "dead" }]
    const dead = await back("lea", { request: request.id, account_id: id })
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "unavailable" }]
    const unavailable = await back("lea", { request: request.id, account_id: id })
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "throws" }]
    const thrown = await back("lea", { request: request.id, account_id: id })
    fake.state.fail = "listAccounts"
    const listing = await back("lea", { request: request.id, account_id: id })
    expect([outcome(dead), outcome(unavailable), outcome(thrown), outcome(listing)]).toEqual([
      ["/admin/connectors", "failed", "candidates_dead"],
      ["/admin/connectors", "failed", "upstream_error"],
      ["/admin/connectors", "failed", "upstream_error"],
      ["/admin/connectors", "failed", "upstream_error"],
    ])
    expect((await lastRequest("lea")).consumed_at).toBeNull()
    // Rien de ce que le tiers a dit : ni au journal, ni au log serveur, où seul le nom de l'erreur passe.
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls) + JSON.stringify(await journal("GET hosted-link/callback"))
    expect(logged).not.toMatch(/secret-key-123|api\.example\.test|exploded/)
    expect(logged).toContain("hostedLinks.listAccounts failed (TypeError)")

    fake.state.fail = "createLink"
    const failed = await start("claire")
    fake.state.fail = null
    fake.state.url = "http://link.example.test/plain"
    const plain = await start("claire")
    expect([failed.status, failed.error?.code, plain.error?.code]).toEqual([502, "upstream_error", "upstream_error"])
    expect(JSON.stringify(failed)).not.toContain("secret-key-123")
    // Une demande sans lien ne reste pas ouverte : elle couvrirait les comptes des autres.
    expect(await lastRequest("claire")).toBeUndefined()
  })

  it("should refuse a replayed return, a request of another person, an expired one, and a request id that is not one", async () => {
    const id = accountId("lea")
    await connect("lea", id)
    const already = (await journal("GET hosted-link/callback")).length
    const consumed = await lastRequest("lea")
    const replayed = await back("lea", { request: consumed.id })
    await start("claire")
    const claires = await lastRequest("claire")
    const another = await back("lea", { request: claires.id })
    await admin`update platform.hosted_link_requests set expires_at = now() - interval '1 second' where id = ${claires.id}`
    const expired = await back("claire", { request: claires.id })
    const malformed = await back("lea", { request: "../../etc" })
    expect([outcome(replayed), outcome(another), outcome(expired), outcome(malformed)]).toEqual([
      ["/admin/connectors", "failed", "not_found"],
      ["/admin/connectors", "failed", "not_found"],
      ["/admin/connectors", "failed", "expired"],
      ["/admin/connectors", "failed", "not_found"],
    ])
    expect(await accountsOf("claire")).toEqual([])
    expect((await journal("GET hosted-link/callback")).slice(already).map((line) => line.error?.split(":")[0])).toEqual([
      "not_found",
      "not_found",
      "invalid_arguments",
      "not_found",
    ])
  })

  it("should consume every open request of the person for this connector when one links", async () => {
    await start("lea")
    const first = await lastRequest("lea")
    await connect("lea", accountId("lea"))
    const rows = await admin<{ consumed_at: Date | null }[]>`select consumed_at from platform.hosted_link_requests where user_id = ${o.people.lea.id} and connector = ${CONNECTOR}`
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.consumed_at !== null)).toBe(true)
    expect(outcome(await back("lea", { request: first.id }))).toEqual(["/admin/connectors", "failed", "not_found"])
  })

  it("should take the hint only as a restriction: whitelisted before any call, never in an address, never lifting a guard", async () => {
    await start("lea")
    const request = await lastRequest("lea")
    const [one, two] = [accountId("one"), accountId("two")]
    fake.state.accounts = [
      { id: one, createdAt: near(request, 1), probe: "alive", who: who("lea") },
      { id: two, createdAt: near(request, 2), probe: "alive", who: "someone@contoso.test" },
    ]
    fake.calls.length = 0
    for (const hint of ["..", "a/b", "%2F", "a?b", "a#b", "x".repeat(129)]) {
      await admin`update platform.hosted_link_requests set return_count = 0 where id = ${request.id}`
      expect(outcome(await back("lea", { request: request.id, account_id: hint }))).toEqual(["/admin/connectors", "failed", "invalid_arguments"])
    }
    expect(fake.calls).toEqual([])
    const absent = await back("lea", { request: request.id, account_id: accountId("absent") })
    const unnamed = await back("lea", { request: request.id })
    expect([outcome(absent), outcome(unnamed)]).toEqual([
      ["/admin/connectors", "failed", "no_candidate"],
      ["/admin/connectors", "failed", "no_candidate"],
    ])
    expect(fake.calls.filter((call) => call.method === "probe")).toEqual([])
    const hinted = await back("lea", { request: request.id, account_id: one })
    expect(outcome(hinted)).toEqual(["/admin/connectors", "connected", label("lea")])
    expect(hinted.toString()).not.toContain(one)
    expect(await accountsOf("lea")).toMatchObject([{ linked_id: one }])
  })

  it("should link the account the return names while another person's request is open, and refuse it unnamed at the write", async () => {
    await start("claire")
    const claires = await lastRequest("claire")
    await start("lea")
    const request = await lastRequest("lea")
    const id = accountId("lea")
    // Au point d'écriture : sans que le serveur dise l'identifiant nommé au retour, la demande de l'autre refuse.
    const lea = person("lea", o)
    const at = (run: (sql: Tx) => Promise<{ refusal: string | null }[]>) => lea.db.tx(run, "server")
    expect(await at((sql) => sql<{ refusal: string | null }[]>`select refusal from platform.link_hosted_account(${request.id}::uuid, ${id}, now(), ${label("lea")}, null::integer, false)`)).toEqual([{ refusal: "ambiguous_candidates" }])
    expect(await at((sql) => sql<{ refusal: string | null }[]>`select refusal from platform.link_hosted_account(${request.id}::uuid, ${id}, now(), ${label("lea")}, null::integer, null::boolean)`)).toEqual([{ refusal: "ambiguous_candidates" }])
    expect(await at((sql) => sql<{ refusal: string | null }[]>`select refusal from platform.link_hosted_account(${request.id}::uuid, ${id}, now(), ${label("lea")}, null::integer)`)).toEqual([{ refusal: "ambiguous_candidates" }])
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "alive", who: who("lea") }]
    expect(outcome(await back("lea", { request: request.id, account_id: id }))).toEqual(["/admin/connectors", "connected", label("lea")])
    // Le compte de Léa n'est plus à prendre, et la demande de Claire reste ouverte.
    expect(outcome(await back("claire", { request: claires.id, account_id: id }))).toEqual(["/admin/connectors", "failed", "forbidden"])
    expect((await lastRequest("claire")).consumed_at).toBeNull()
  })

  it("should require the account id on a first link, and link two people who connect at the same time, each to their own", async () => {
    await start("lea")
    await start("claire", o2)
    const [leas, claires] = [await lastRequest("lea"), await lastRequest("claire", o2)]
    const [hers, theirs] = [accountId("lea"), accountId("claire")]
    fake.state.accounts = [
      { id: hers, createdAt: near(leas, 1), probe: "alive", who: who("lea") },
      { id: theirs, createdAt: near(claires, 1), probe: "alive", who: who("claire") },
    ]
    expect(outcome(await back("lea", { request: leas.id }))).toEqual(["/admin/connectors", "failed", "no_candidate"])
    expect((await journal("GET hosted-link/callback")).at(-1)?.error?.split(":")[0]).toBe("not_found")
    expect([await accountsOf("lea"), (await lastRequest("lea")).consumed_at]).toEqual([[], null])
    const both = await Promise.all([back("lea", { request: leas.id, account_id: hers }), back("claire", { request: claires.id, account_id: theirs }, o2)])
    expect(both.map(outcome)).toEqual([
      ["/admin/connectors", "connected", label("lea")],
      ["/admin/connectors", "connected", label("claire")],
    ])
    expect([await linkedRows(hers), await linkedRows(theirs)]).toEqual([
      [{ org_id: o.org.id, owner_user_id: o.people.lea.id }],
      [{ org_id: o2.org.id, owner_user_id: o.people.claire.id }],
    ])
  })

  it("should close a request at its fifth refused return, and leave the other requests open", async () => {
    await start("claire")
    await start("lea")
    const request = await lastRequest("lea")
    const id = accountId("lea")
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "alive", who: who("lea") }]
    // Cinq retours simultanés, chacun compté avant l'appel au tiers.
    const refused = await Promise.all(Array.from({ length: 5 }, (_, n) => back("lea", { request: request.id, account_id: accountId(`absent-${n}`) })))
    expect(new Set(refused.map((location) => location.searchParams.get("reason")))).toEqual(new Set(["no_candidate"]))
    fake.calls.length = 0
    expect(outcome(await back("lea", { request: request.id, account_id: id }))).toEqual(["/admin/connectors", "failed", "expired"])
    expect([fake.calls, await linkedRows(id)]).toEqual([[], []])
    const [open] = await admin<{ open: boolean; return_count: number }[]>`
      select expires_at > now() as open, return_count from platform.hosted_link_requests where id = ${(await lastRequest("claire")).id}`
    expect(open).toEqual({ open: true, return_count: 0 })
    // La personne recommence : une demande neuve relie.
    expect(outcome(await connect("lea", id))).toEqual(["/admin/connectors", "connected", label("lea")])
  })

  it("should not count a return the third party could not answer, and link once it does", async () => {
    await start("lea")
    const request = await lastRequest("lea")
    const id = accountId("lea")
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "unavailable" }]
    for (let n = 0; n < 6; n += 1) expect(outcome(await back("lea", { request: request.id, account_id: id }))).toEqual(["/admin/connectors", "failed", "upstream_error"])
    fake.state.accounts = [{ id, createdAt: near(request, 1), probe: "alive", who: who("lea") }]
    expect(outcome(await back("lea", { request: request.id, account_id: id }))).toEqual(["/admin/connectors", "connected", label("lea")])
  })

  it("should count a return only for the person of the request, and never for authenticated", async () => {
    await start("claire")
    const claires = await lastRequest("claire")
    const lea = person("lea", o)
    expect(await lea.db.tx((sql) => sql`select platform.take_hosted_return(${claires.id}::uuid) as refusal`, "server")).toEqual([{ refusal: "not_found" }])
    await lea.db.tx((sql) => sql`select platform.settle_hosted_return(${claires.id}::uuid, true)`, "server")
    expect(await admin`select return_count from platform.hosted_link_requests where id = ${claires.id}`).toEqual([{ return_count: 0 }])
    for (const call of ["take_hosted_return($1::uuid)", "settle_hosted_return($1::uuid, false)"]) {
      expect(await codeOf(fx.as(o.people.claire).tx((sql) => sql.unsafe(`select platform.${call}`, [claires.id])))).toBe("42501")
    }
  })

  it("should let only one of two concurrent links of the same id win", async () => {
    const id = accountId("lea")
    await start("lea")
    const first = await lastRequest("lea")
    await start("lea")
    const second = await lastRequest("lea")
    fake.state.accounts = [{ id, createdAt: near(first, 1), probe: "alive", who: who("lea") }]
    const both = await Promise.all([back("lea", { request: first.id, account_id: id }), back("lea", { request: second.id, account_id: id })])
    // La seconde attend la première sans interblocage, puis trouve sa demande consommée.
    expect(both.map((location) => location.searchParams.get("reason") ?? location.searchParams.get("hosted")).sort()).toEqual(["connected", "not_found"])
    expect(await linkedRows(id)).toHaveLength(1)
  })

  it("should refuse a link onto a label another account of the same person holds, writing nothing (N6)", async () => {
    // Le libellé est unique pour un même propriétaire (oto-core#103) : un compte de Léa d'un autre connecteur le tient.
    const [holder] = await admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status)
      values (${o.org.id}, 'mail', 'user', ${o.people.lea.id}, ${label("lea")}, 'simule', 'active') returning id`
    try {
      const location = await connect("lea", accountId("lea"))
      expect(outcome(location)).toEqual(["/admin/connectors", "failed", "conflict"])
      expect(await admin`select 1 from platform.accounts where connector = ${CONNECTOR} and linked_id is not null`).toHaveLength(0)
    } finally {
      await admin`delete from platform.accounts where id = ${holder.id}`
    }
  })

  it("should refuse to set linked_id or a host field by hand, and refuse a call on an account not linked yet", async () => {
    const ada = person("ada", o)
    const withId = await refusal(createAccount(ada.db, ada.identity, { connector: CONNECTOR, owner_kind: "org", label: `Crm ${hex(3)}`, mode: "reel", linked_id: "x" }))
    expect([withId.code, withId.message]).toEqual(["invalid_arguments", "linked_id is never set by hand: it is written only when a person connects their own account (Connect my account)."])
    const manual = await createAccount(ada.db, ada.identity, { connector: CONNECTOR, owner_kind: "org", label: `Crm ${hex(3)}`, mode: "reel", terms: accepted(CONNECTOR) })
    const idInput = await refusal(setAccountSecret(ada.db, ada.identity, { account_id: manual.id, input: { linked_id: "x" } }))
    const hostField = await refusal(setAccountSecret(ada.db, ada.identity, { account_id: manual.id, input: { secret: { api_key: "mine" } } }))
    expect([idInput.code, hostField.code, hostField.message]).toEqual(["invalid_arguments", "invalid_arguments", `Field api_key of ${CONNECTOR} is provided by this application, never set on an account.`])
    const notLinked = await refusal(callFunction(ada.db, ada.identity, { function: `${CONNECTOR}.list_contacts`, account: manual.label }, { origin: origin(o) }))
    const link = `${origin(o)}/connect/${CONNECTOR}?space=me`
    expect([notLinked.code, notLinked.message]).toEqual(["not_enabled", `Account « ${manual.label} » is not connected to ${LABEL} yet. Ask the user to link their ${LABEL} account, then call again: open ${link}`])
    expect(notLinked.details).toMatchObject({ reason: "reconnect", gesture: "hosted_link", url: link })
    expect(sent).toEqual([])
  })

  it("should refuse a call and a link without the host's key, and a link without the host's port, by name", async () => {
    await connect("lea", accountId("lea"))
    register({ host: false })
    const lea = person("lea", o)
    const called = await refusal(callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) }))
    const started = await start("lea")
    const message = `${LABEL} needs the API key of this application, which is not configured. Ask whoever runs this application to configure it.`
    expect([called.code, called.message, started.status, started.error]).toEqual(["not_enabled", message, 403, { code: "not_enabled", message }])
    register({ port: false })
    const portless = await start("lea")
    expect([portless.status, portless.error?.code]).toEqual([403, "not_enabled"])
    expect(sent).toEqual([])
  })

  it("should refuse the call and the link of an organisation the host keeps its key from, by name, and serve the one it opens", async () => {
    await connect("lea", accountId("lea"))
    register({ opened: [o2.org.slug] })
    const lea = person("lea", o)
    const called = await refusal(callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.list_contacts` }, { origin: origin(o) }))
    const started = await start("lea")
    const message = `${LABEL} is not open to ${o.org.name} with the key of this application. Ask whoever runs this application to open it.`
    const opened = await start("lea", o2)
    register()
    expect([called.code, called.message, started.status, started.error, opened.status]).toEqual(["not_enabled", message, 403, { code: "not_enabled", message, details: { reason: "host_closed" } }, 200])
  })

  it("should keep linked_id out of reach of authenticated: no read, no insert, no update, and no update of a request", async () => {
    const id = accountId("lea")
    await connect("lea", id)
    const [account] = await accountsOf("lea")
    const lea = fx.as(o.people.lea)
    expect(await codeOf(lea.tx((sql) => sql`update platform.accounts set linked_id = 'forged' where id = ${account.id}`))).toBe("42501")
    expect(await codeOf(lea.tx((sql) => sql`select linked_id from platform.accounts where id = ${account.id}`))).toBe("42501")
    expect(
      await codeOf(
        lea.tx((sql) => sql`
          insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
          values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`Forged ${hex(3)}`}, 'reel', 'active', 'forged')`),
      ),
    ).toBe("42501")
    expect(await codeOf(lea.tx((sql) => sql`update platform.hosted_link_requests set consumed_at = null where user_id = ${o.people.lea.id}`))).toBe("42501")
    expect(await linkedRows(id)).toHaveLength(1)
    expect(await linkedRows("forged")).toHaveLength(0)
  })

  it("should serve a function that engages under its _act name: read under it, called under it and journaled so, refused under the plain name", async () => {
    await connect("lea", accountId("lea"))
    const lea = person("lea", o)
    const served = `${CONNECTOR}_act.post_entry`
    const read = await readNode(lea.db, lea.identity, { path: served })
    expect(read.text.split("\n")[0]).toBe(`Function ${served} (connector ${CONNECTOR}, origin connecteur, class sensitive: two-step confirmation)`)
    const unread = await refusal(readNode(lea.db, lea.identity, { path: `${CONNECTOR}.post_entry` }))
    expect(unread.code).toBe("not_found")

    const args = { label: "Fees", lines: [{ debit: "15.00" }, { credit: "15" }] }
    const done = await callFunction(lea.db, lea.identity, { function: served, arguments: args, confirm: true, account: label("lea") }, { origin: origin(o) })
    expect([done.status, sent.at(-1)?.url]).toEqual(["done", expect.stringMatching(/\/entries$/)])
    const plain = await refusal(callFunction(lea.db, lea.identity, { function: `${CONNECTOR}.post_entry`, arguments: args, confirm: true, account: label("lea") }, { origin: origin(o) }))
    expect([plain.code, plain.message]).toEqual(["not_found", `Unknown function ${CONNECTOR}.post_entry: it engages or destroys, so it is served as ${served}. Call ${served}.`])
    expect(sent.filter((request) => request.url.endsWith("/entries"))).toHaveLength(1)
    const lines = await admin<{ target: string | null; is_error: boolean }[]>`
      select target, is_error from platform.journal where org_id = ${o.org.id} and method = 'api' and tool = 'call' and target like ${`%post_entry`} order by id`
    expect(lines.slice(-2)).toEqual([{ target: served, is_error: false }, { target: `${CONNECTOR}.post_entry`, is_error: true }])
  })
})
