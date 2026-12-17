// @vitest-environment node
// Le retour commun du consentement d'une personne (`connecteurs-et-comptes.md` § Consentement d'une personne), sur une
// vraie base et par la vraie porte : avec `consentReturnOrigin`, une seule adresse de retour pour toutes les
// organisations ; le retour commun, servi sans session, renvoie à l'adresse de l'organisation d'où le consentement est
// parti, sans consommer la demande, et refuse un `state` sans demande en cours sans renvoyer nulle part ; l'origine
// retenue est celle de confiance de l'organisation, et n'est rendue que si son hôte est une de ses adresses ; un `state`
// rejoué sur une autre organisation y est refusé ; sans l'option, l'adresse de retour de chaque organisation, et pas de
// retour commun. À une adresse commune, pour l'organisation que l'hôte désigne, l'origine retenue est celle des liens que
// l'hôte donne, hors d'`org_domains`, et le consentement va jusqu'au bout. Deux organisations aux mêmes personnes ; un fournisseur OAuth simulé (`fetch` remplacé, aucun réseau),
// qui exige au code la même adresse de retour qu'à l'autorisation. Jetons et secrets tirés à l'exécution.
import { createHash, randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { startConnectorConsent } from "../../packages/plateforme/server/connectors/consent"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type OrgLinks, type ServedOrg } from "../../packages/plateforme/server/identity"
import { consentConnector, TEST_APPLICATION } from "../factories/described-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { spyDb, SQL_SKIP_REASON, sqlConfigured, testAdminSql, writesOf, type SqlReferenceOrg, type TestSql } from "../helpers/sql"

const VERSION = "20261210073911"
const pending = (await pendingMigrations()).includes(VERSION)
/** Le retour commun qui admet l'origine commune d'une organisation désignée par l'hôte. */
const DESIGNATED = "20261217052816"
const designatedPending = (await pendingMigrations()).includes(DESIGNATED)

const CONNECTOR = `t${hex(4)}`
const TOKEN_URL = "https://login.crm.example.test/token"
const API = "https://crm.example.test/v2"
/** L'origine de retour commune de l'hôte : elle ne sert aucune organisation. */
const COMMON = `https://consent-${hex(3)}.example.test`
const COMMON_RETURN = `${COMMON}/api/platform/connector-consent/return`

const secret = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const hashOf = (state: string) => createHash("sha256").update(state).digest("hex")

/** Le fournisseur simulé : un code par consentement, échangé contre des jetons à la même adresse de retour seule. */
function oauthProvider() {
  const codes = new Map<string, { who: string; redirectUri: string }>()
  const access = new Map<string, string>()
  const exchanged: string[] = []
  const fetcher: Fetch = async (url, init) => {
    const body = typeof init.body === "string" ? init.body : ""
    if (url === TOKEN_URL) {
      const form = new URLSearchParams(body)
      const code = codes.get(form.get("code") ?? "")
      codes.delete(form.get("code") ?? "")
      exchanged.push(form.get("redirect_uri") ?? "")
      if (!code || form.get("redirect_uri") !== code.redirectUri) return json({ error: "invalid_grant" }, 400)
      const token = secret("at")
      access.set(token, code.who)
      return json({ access_token: token, refresh_token: secret("rt"), expires_in: 3600, token_type: "Bearer" })
    }
    const who = access.get((new Headers(init.headers).get("authorization") ?? "").replace(/^Bearer /, ""))
    if (who && url === `${API}/me`) return json({ email: who })
    return json({ error: "unauthorized" }, 401)
  }
  return {
    fetcher,
    exchanged,
    /** La personne consent chez le tiers, qui renvoie à l'adresse de retour de l'adresse d'autorisation. */
    authorize(address: string, who: string): { redirectUri: string; query: Record<string, string> } {
      const url = new URL(address)
      const redirectUri = url.searchParams.get("redirect_uri") ?? ""
      const code = secret("code")
      codes.set(code, { who, redirectUri })
      return { redirectUri, query: { code, state: url.searchParams.get("state") ?? "" } }
    },
  }
}

const suite = !sqlConfigured ? `common consent return (${SQL_SKIP_REASON})` : pending ? `common consent return (${pendingReason([VERSION])})` : "common return of a person's consent"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let admin: TestSql
  let a: SqlReferenceOrg
  let b: SqlReferenceOrg
  let provider: ReturnType<typeof oauthProvider>
  const tokens = new Map<string, string>()
  const savedKey = process.env.PLATFORM_VAULT_KEY
  const originOf = (org: SqlReferenceOrg) => `https://${org.host}`
  const register = (common: boolean) =>
    registerConnectors([consentConnector(CONNECTOR)], { oauthApplications: { [CONNECTOR]: TEST_APPLICATION }, ...(common ? { consentReturnOrigin: COMMON } : {}) })

  /** La porte à une adresse (`host`), sous la session de lea ou sans session ; `designated` : l'organisation que l'hôte désigne et ses liens. */
  async function gate(
    host: string,
    path: string,
    options: { method?: string; body?: unknown; session?: boolean; designated?: { servedOrg: ServedOrg; links: OrgLinks } } = {},
  ): Promise<Response> {
    const { method = "GET", body, session = true, designated = {} } = options
    const request = new Request(`https://${host}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: `https://${host}`, "x-forwarded-proto": "https", "content-type": "application/json" },
    })
    return handlePlateforme(request, { accessToken: session ? (tokens.get("lea") ?? null) : null, host, verifyToken: fx.verifyToken, defer: () => {}, ...designated })
  }

  /** Le départ du consentement de lea dans une organisation : l'adresse d'autorisation. */
  async function start(org: SqlReferenceOrg): Promise<string> {
    const response = await gate(org.host, "connector-consent", { method: "POST", body: { connector: CONNECTOR } })
    const answer = (await response.json()) as { data?: { url: string } }
    expect(response.status).toBe(200)
    return answer.data?.url ?? ""
  }

  /** Le retour commun, sans session, à l'origine commune : la réponse telle quelle. */
  const commonReturn = (query: Record<string, string>) => gate(new URL(COMMON).host, `connector-consent/return?${new URLSearchParams(query).toString()}`, { session: false })

  /** Le retour à l'adresse d'une organisation, sous la session de lea : l'adresse où le navigateur revient. */
  async function callback(org: SqlReferenceOrg, query: string): Promise<URL> {
    const response = await gate(org.host, `connector-consent/callback${query}`)
    expect(response.status).toBe(302)
    return new URL(response.headers.get("location") ?? "")
  }

  const pendingRequest = async (state: string) =>
    (await admin<{ org_id: string; origin: string | null }[]>`select org_id, origin from platform.connector_consents where state_hash = ${hashOf(state)}`)[0]

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    register(true)
    fx = createLocalFixtures()
    admin = testAdminSql()
    await admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Crm')`
    a = await fx.buildReferenceOrg()
    b = await fx.buildReferenceOrg(a.people)
    for (const org of [a, b]) await fx.addActivation(org.org.id, CONNECTOR)
    tokens.set("lea", (await fx.sessionFor(a.people.lea)).accessToken)
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    try {
      await fx?.cleanup()
      await admin`delete from platform.connectors where name = ${CONNECTOR}`
    } finally {
      await admin?.end({ timeout: 5 })
    }
  }, 180_000)

  beforeEach(() => {
    register(true)
    provider = oauthProvider()
    vi.stubGlobal("fetch", provider.fetcher)
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should give every organisation one return address, the common one, each request retaining its organisation's origin", async () => {
    const [fromA, fromB] = [await start(a), await start(b)]
    const [left, right] = [provider.authorize(fromA, "lea@contoso.test"), provider.authorize(fromB, "lea@contoso.test")]
    expect([left.redirectUri, right.redirectUri]).toEqual([COMMON_RETURN, COMMON_RETURN])
    expect(await pendingRequest(left.query.state)).toEqual({ org_id: a.org.id, origin: originOf(a) })
    expect(await pendingRequest(right.query.state)).toEqual({ org_id: b.org.id, origin: originOf(b) })
  })

  it("should send a consent started on an organisation back to that organisation's address, without consuming it, then connect the account there", async () => {
    const { query } = provider.authorize(await start(b), "lea@contoso.test")
    const response = await commonReturn(query)
    const location = new URL(response.headers.get("location") ?? "")
    expect([response.status, location.origin, location.pathname, Object.fromEntries(location.searchParams)]).toEqual([302, originOf(b), "/api/platform/connector-consent/callback", query])
    expect(response.headers.get("cache-control")).toBe("private, no-store")
    // Le retour commun ne consomme rien : le retour à l'adresse de l'organisation, sous la session, le fait.
    expect(await pendingRequest(query.state)).toMatchObject({ org_id: b.org.id })
    const back = await callback(b, location.search)
    expect([back.origin, back.searchParams.get("consent")]).toEqual([originOf(b), "connected"])
    // Le code échangé à la même adresse de retour qu'à l'autorisation : la commune.
    expect(provider.exchanged).toEqual([COMMON_RETURN])
    expect(await pendingRequest(query.state)).toBeUndefined()
    const [account] = await admin`select 1 from platform.accounts where org_id = ${b.org.id} and connector = ${CONNECTOR} and owner_user_id = ${a.people.lea.id}`
    expect(account).toBeDefined()
  })

  it("should refuse a state started on one organisation when replayed on another, consuming nothing there", async () => {
    const { query } = provider.authorize(await start(a), "lea@contoso.test")
    // Le retour commun ne suit que la demande : vers a, d'où le consentement est parti.
    expect(new URL((await commonReturn(query)).headers.get("location") ?? "").origin).toBe(originOf(a))
    const replayed = await callback(b, `?${new URLSearchParams(query).toString()}`)
    expect([replayed.origin, replayed.searchParams.get("consent"), replayed.searchParams.get("reason")]).toEqual([originOf(b), "failed", "invalid_arguments"])
    expect(provider.exchanged).toEqual([])
    expect(await pendingRequest(query.state)).toMatchObject({ org_id: a.org.id })
  })

  it("should answer a state without a pending request in plain text, redirecting nowhere", async () => {
    const { query } = provider.authorize(await start(a), "lea@contoso.test")
    await admin`update platform.connector_consents set expires_at = now() - interval '1 second' where state_hash = ${hashOf(query.state)}`
    for (const asked of [query, { code: "x", state: randomBytes(32).toString("base64url") }, { code: "x" }, { state: "not-a-state" }]) {
      const response = await commonReturn(asked)
      expect([response.status, response.headers.get("location"), response.headers.get("content-type")]).toEqual([400, null, "text/plain; charset=utf-8"])
      expect(await response.text()).toContain("unknown, already used or expired")
    }
  })

  /** Une demande posée à la main pour lea dans `a`, avec cette origine : son `state`. */
  async function requestWith(origin: string): Promise<string> {
    const state = randomBytes(32).toString("base64url")
    await admin`
      insert into platform.connector_consents (state_hash, org_id, user_id, connector, origin, expires_at)
      values (${hashOf(state)}, ${a.org.id}, ${a.people.lea.id}, ${CONNECTOR}, ${origin}, now() + interval '10 minutes')`
    return state
  }

  /** Le code de l'erreur de la base, ou « accepted ». */
  const databaseCode = (work: Promise<unknown>) =>
    work.then(
      () => "accepted",
      (error: { code?: string }) => error.code ?? "unknown",
    )

  it("should refuse a host with userinfo, or any retained origin other than https and a host name (hôte avec userinfo refusé)", async () => {
    for (const origin of [`https://user@${a.host}`, `http://${a.host}`, `https://${a.host}/api`, `https://${a.host.toUpperCase()}`, `https://${a.host}?x=1`]) {
      expect([origin, await databaseCode(requestWith(origin))]).toEqual([origin, "23514"])
    }
    // Le poste local seul garde `http`.
    expect(await databaseCode(requestWith("http://localhost:3000"))).toBe("accepted")
  })

  it("should send back only to an address of the request's organisation", async () => {
    // Une origine bien écrite, mais d'une autre organisation : le retour commun ne la rend pas.
    const elsewhere = await commonReturn({ code: "x", state: await requestWith(originOf(b)) })
    expect([elsewhere.status, elsewhere.headers.get("location")]).toEqual([400, null])
    const own = await commonReturn({ code: "x", state: await requestWith(originOf(a)) })
    expect([own.status, new URL(own.headers.get("location") ?? "").origin]).toEqual([302, originOf(a)])
  })

  it("should refuse to start a consent without the organisation's trusted origin when a common return is declared, before any write", async () => {
    const lea = a.people.lea
    const identity = await resolveIdentity(fx.as(lea), a.host, { userId: lea.id, email: lea.email })
    const before = await admin`select count(*)::int as n from platform.connector_consents where org_id = ${a.org.id} and user_id = ${lea.id}`
    const { db, sent } = spyDb(fx.as(lea))
    const error = await startConnectorConsent(db, identity, { connector: CONNECTOR }, { origin: originOf(a) }).then(
      () => null,
      (reason: unknown) => reason,
    )
    expect(error instanceof PlatformError ? error.code : error).toBe("internal")
    // Le refus tombe avant la transaction de la demande : aucune écriture (le départ n'a fait que lire le connecteur),
    // aucune demande posée, et l'erreur de l'appelant est journalisée.
    expect(writesOf(sent)).toEqual([])
    expect(await admin`select count(*)::int as n from platform.connector_consents where org_id = ${a.org.id} and user_id = ${lea.id}`).toEqual(before)
    expect(console.error).toHaveBeenCalledWith("[platform] startConnectorConsent: a common consent return is declared, but no trusted organisation origin (linkOrigin) was given")
    expect(provider.exchanged).toEqual([])
  })

  it.skipIf(designatedPending)("should connect at a shared address, for the organisation the host designates, back to the origin of its links", async () => {
    // L'adresse commune de l'hôte : aucune organisation ne l'a dans `org_domains`.
    const shared = `https://desk-${hex(3)}.example.test`
    const designated = { servedOrg: () => ({ slug: b.org.slug }), links: () => ({ origin: shared, params: { espace: b.org.slug } }) }
    const response = await gate(new URL(shared).host, "connector-consent", { method: "POST", body: { connector: CONNECTOR }, designated })
    expect(response.status).toBe(200)
    const { query } = provider.authorize(((await response.json()) as { data: { url: string } }).data.url, "lea@contoso.test")
    expect(await pendingRequest(query.state)).toEqual({ org_id: b.org.id, origin: shared })
    const returned = await commonReturn(query)
    const location = new URL(returned.headers.get("location") ?? "")
    expect([returned.status, location.origin, location.pathname]).toEqual([302, shared, "/api/platform/connector-consent/callback"])
    const back = await gate(new URL(shared).host, `connector-consent/callback${location.search}`, { designated })
    const landing = new URL(back.headers.get("location") ?? "")
    expect([back.status, landing.origin, landing.searchParams.get("consent")]).toEqual([302, shared, "connected"])
    expect(provider.exchanged).toEqual([COMMON_RETURN])
  })

  it.skipIf(designatedPending)("should send back to an origin that serves no organisation, never to another organisation's", async () => {
    const shared = `https://desk-${hex(3)}.example.test`
    const own = await commonReturn({ code: "x", state: await requestWith(shared) })
    expect([own.status, new URL(own.headers.get("location") ?? "").origin]).toEqual([302, shared])
    const other = await commonReturn({ code: "x", state: await requestWith(originOf(b)) })
    expect([other.status, other.headers.get("location")]).toEqual([400, null])
  })

  it("should keep each organisation's own return address without the option, and serve no common return then", async () => {
    register(false)
    const { redirectUri, query } = provider.authorize(await start(a), "lea@contoso.test")
    expect(redirectUri).toBe(`${originOf(a)}/api/platform/connector-consent/callback`)
    // Sans origine commune, la route n'existe pas : sans session, la porte la refuse comme toute autre (401).
    expect((await commonReturn(query)).status).toBe(401)
    const back = await callback(a, `?${new URLSearchParams(query).toString()}`)
    expect(back.searchParams.get("consent")).toBe("connected")
    expect(provider.exchanged).toEqual([redirectUri])
  })
})
