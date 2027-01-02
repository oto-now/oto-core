// @vitest-environment node
// Le consentement d'une personne à un connecteur `oauth2_user`, sur une vraie base et par la vraie porte : départ
// (`POST connector-consent`) et retour (`GET connector-consent/callback`) sous le jeton de personnes jetables, leurs
// lignes de journal ; le code échangé avec la preuve PKCE, l'identité lue, les jetons chiffrés sur le compte
// personnel, jamais en clair en base ni au journal ; un `state` inconnu, rejoué, échu ou d'une autre personne refusé ;
// l'appel par `callFunction` sur le compte de la personne sans le nommer ; le renouvellement à l'échéance et après un
// 401, la rotation du jeton de rafraîchissement, un seul renouvellement pour deux appels simultanés ; un renouvellement refusé qui passe le compte à reconnecter, et la
// reconnexion ; un compte désactivé reconnecté seulement sous les contrôles de sa réactivation, un compte neuf sous les
// capacités de l'hôte ; le compte partagé, qui suit le chemin de tout compte personnel ; le compte fait à la main et la saisie
// d'un secret refusés ; un connecteur à niveaux d'accès (droits de `full` demandés) dont l'identité se lit à une
// adresse complète, et son refus quand la réponse ne dit pas qui a consenti. Un fournisseur OAuth simulé tient lieu du
// tiers : `fetch` remplacé, aucun réseau. Jetons et secrets tirés à l'exécution.
import { createHash, randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { callFunction, createAccount, disableAccount, registerOrgLimits, setAccountSecret, setAccountRule } from "@otomata_tech/oto_platform/server"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { startConnectorConsent } from "../../packages/plateforme/server/connectors/consent"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { decryptCredential, decryptToken } from "../../packages/plateforme/server/connectors/vault"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { consentConnector, leveledConsentConnector, TEST_APPLICATION } from "../factories/described-connector"
import { outcomes } from "../helpers/issues-du-journal"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { oauthProvider } from "../helpers/oauth-provider"
import { hex } from "../helpers/plateforme"
import { assistantFunctions } from "../../packages/plateforme/server/catalog/registry"
import { connectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import type { OAuthApplication } from "../../packages/plateforme/server/connectors/definition"
import { usablePredicate } from "../../packages/plateforme/server/connectors/usable-accounts"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type TestSql } from "../helpers/sql"
import { deferred, waitsForExchange } from "../helpers/verrou-consultatif"

const VERSION = "20261016090000"
const pending = (await pendingMigrations()).includes(VERSION)

const CONNECTOR = `t${hex(4)}`
/** Le connecteur à niveaux d'accès, son identité lue à une adresse complète. */
const LEVELED = `t${hex(4)}`
const TOKEN_URL = "https://login.crm.example.test/token"
const IDENTITY_URL = "https://id.crm.example.test/v1/userinfo"
const API = "https://crm.example.test/v2"
type Caller = "ada" | "lea" | "claire"
type Task = () => Promise<void>

/** Le fournisseur OAuth simulé, aux adresses des deux connecteurs de la suite. */
function crmProvider() {
  let identityWithoutEmail = false
  const provider = oauthProvider({
    application: TEST_APPLICATION,
    tokenUrl: TOKEN_URL,
    scope: "offline_access contacts.read",
    resources: (url, who) => {
      if (url === `${API}/me`) return { email: who, scopes: ["contacts.read"] }
      if (url === IDENTITY_URL) return identityWithoutEmail ? { sub: who } : { sub: who, email: who }
      return url.startsWith(`${API}/contacts`) ? { items: [{ id: "c-1", owner: who }], has_more: false } : undefined
    },
  })
  return {
    ...provider,
    /** L'adresse d'identité répond sans dire l'adresse de qui a consenti. */
    identityWithoutEmail: () => {
      identityWithoutEmail = true
    },
  }
}

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

const suite = !sqlConfigured ? `person's consent (${SQL_SKIP_REASON})` : pending ? `person's consent (${pendingReason([VERSION])})` : "person's consent to an oauth2_user connector"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let admin: TestSql
  let o: SqlReferenceOrg
  let provider: ReturnType<typeof crmProvider>
  const tokens = new Map<Caller, string>()
  const people = new Map<Caller, { db: PlatformDb; identity: Identity }>()
  const savedKey = process.env.PLATFORM_VAULT_KEY
  const origin = () => `https://${o.host}`
  const who = (caller: Caller) => `${caller}@contoso.test`
  const label = (caller: Caller) => `${who(caller)} (${CONNECTOR})`

  const register = (withApplication = true, leveled: OAuthApplication = { ...TEST_APPLICATION, restrictedLevels: true }) =>
    registerConnectors([consentConnector(CONNECTOR), leveledConsentConnector(LEVELED)], withApplication ? { oauthApplications: { [CONNECTOR]: TEST_APPLICATION, [LEVELED]: leveled } } : {})

  async function gate(caller: Caller, method: string, path: string, body?: unknown): Promise<Response> {
    return gateFrom(origin(), caller, { method, path, body })
  }

  /** La porte appelée depuis `from` : l'origine de l'écran, ou celle d'un autre site pour un envoi forgé. */
  async function gateFrom(from: string, caller: Caller, { method, path, body }: { method: string; path: string; body?: unknown }): Promise<Response> {
    const tasks: Task[] = []
    const request = new Request(`${origin()}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: from, "x-forwarded-proto": "https", "content-type": "application/json", "user-agent": "consentement-test" },
    })
    const response = await handlePlateforme(request, { accessToken: tokens.get(caller) ?? null, host: o.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) })
    for (const task of tasks) await task()
    return response
  }

  async function start(caller: Caller, body: unknown = { connector: CONNECTOR }): Promise<{ status: number; url: string; error?: { code: string; message: string } }> {
    const response = await gate(caller, "POST", "connector-consent", body)
    const answer = (await response.json()) as { data?: { url: string }; error?: { code: string; message: string } }
    return { status: response.status, url: answer.data?.url ?? "", error: answer.error }
  }

  async function back(caller: Caller, query: Record<string, string>): Promise<URL> {
    const response = await gate(caller, "GET", `connector-consent/callback?${new URLSearchParams(query).toString()}`)
    expect(response.status).toBe(302)
    return new URL(response.headers.get("location") ?? "")
  }

  /** Départ, consentement chez le tiers, retour : l'adresse où le navigateur revient. */
  async function connect(caller: Caller, as = who(caller)): Promise<URL> {
    const { url } = await start(caller)
    return back(caller, provider.authorize(url, as))
  }

  const accountOf = async (caller: Caller, connector = CONNECTOR) =>
    (
      await admin<{ id: string; label: string; owner_kind: string; owner_user_id: string; mode: string; status: string; status_reason: string | null; granted_scopes: string[] | null; secret_ciphertext: string; token_ciphertext: string; secret_fields: string[] }[]>`
        select id, label, owner_kind, owner_user_id, mode, status, status_reason, granted_scopes, secret_ciphertext, token_ciphertext, secret_fields
          from platform.accounts where org_id = ${o.org.id} and connector = ${connector} and owner_user_id = ${o.people[caller].id}`
    )[0]
  const call = (caller: Caller, account?: string) => {
    const person = people.get(caller)
    if (!person) throw new Error(`no person ${caller}`)
    return callFunction(person.db, person.identity, { function: `${CONNECTOR}.list_contacts`, account }, { origin: origin() })
  }
  const journal = async (tool: string) =>
    outcomes(await admin<{ method: string; target: string | null; is_error: boolean; error: string | null; args: unknown }[]>`
      select method, target, is_error, error, args from platform.journal where org_id = ${o.org.id} and tool = ${tool} order by id`)

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    register()
    fx = createLocalFixtures()
    admin = testAdminSql()
    await admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Crm')`
    o = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, CONNECTOR)
    for (const caller of ["ada", "lea", "claire"] as const) {
      const user = o.people[caller]
      tokens.set(caller, (await fx.sessionFor(user)).accessToken)
      const db = fx.as(user)
      people.set(caller, { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) })
    }
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    try {
      await fx?.cleanup()
      await admin`delete from platform.connectors where name in (${CONNECTOR}, ${LEVELED})`
    } finally {
      await admin?.end({ timeout: 5 })
    }
  }, 180_000)

  beforeEach(() => {
    provider = crmProvider()
    vi.stubGlobal("fetch", provider.fetcher)
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    register()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should refuse to start a consent for a connector an administrator blocked, naming the administrators, keeping nothing (closed)", async () => {
    await admin`update platform.connector_activations set state = 'inactive' where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    try {
      const before = await admin`select 1 from platform.connector_consents where org_id = ${o.org.id}`
      const { status, url, error } = await start("lea", { connector: CONNECTOR })
      expect([status, url, error?.code]).toEqual([403, "", "not_enabled"])
      const { db, identity } = people.get("lea")!
      const refused = await refusal(startConnectorConsent(db, identity, { connector: CONNECTOR }, { origin: origin() }))
      expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", "closed"])
      expect(refused.details?.administrators).toEqual([{ name: expect.any(String) }])
      // Ni état de consentement gardé, ni appel au tiers.
      expect(await admin`select 1 from platform.connector_consents where org_id = ${o.org.id}`).toHaveLength(before.length)
      expect(provider.issued()).toEqual([])
    } finally {
      await admin`update platform.connector_activations set state = 'active' where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    }
    // Débloqué, le même consentement repart.
    expect((await start("lea", { connector: CONNECTOR })).status).toBe(200)
  })

  it("should refuse the return of a consent started before an administrator blocked the connector, writing neither account nor token (closed)", async () => {
    const block = (state: "active" | "inactive") => admin`update platform.connector_activations set state = ${state} where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    const accounts = () => admin`select id from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    const before = (await accounts()).length
    try {
      // Bloqué entre le départ et le retour : refusé avant d'échanger le code, rien n'est demandé au tiers.
      const { url } = await start("lea", { connector: CONNECTOR, return_to: "/mes-comptes" })
      const granted = provider.authorize(url, who("lea"))
      const sent = provider.sent.length
      await block("inactive")
      const location = await back("lea", granted)
      expect([location.pathname, Object.fromEntries(location.searchParams)]).toEqual(["/mes-comptes", { consent: "failed", reason: "not_enabled" }])
      expect(provider.sent.slice(sent)).toEqual([])
      expect(provider.issued()).toEqual([])

      // Bloqué pendant l'échange du code : le jeton reçu n'est pas rangé, l'écriture relit le blocage.
      await block("active")
      const { url: second } = await start("lea", { connector: CONNECTOR })
      const granting = provider.authorize(second, who("lea"))
      let blocked = false
      vi.stubGlobal("fetch", (async (address, init) => {
        if (!blocked) {
          blocked = true
          await block("inactive")
        }
        return provider.fetcher(address, init)
      }) satisfies Fetch)
      const late = await back("lea", granting)
      expect([blocked, late.searchParams.get("consent"), late.searchParams.get("reason")]).toEqual([true, "failed", "not_enabled"])
      expect(provider.issued()).not.toEqual([])
      expect(await accounts()).toHaveLength(before)
      const all = JSON.stringify(await admin`select to_jsonb(a) as row from platform.accounts a where org_id = ${o.org.id}`)
      for (const value of provider.issued()) expect(all).not.toContain(value)
      expect((await journal("GET connector-consent/callback")).slice(-2).map((line) => line.is_error)).toEqual([true, true])
    } finally {
      await block("active")
    }
  })

  it("should start a consent for the signed-in person: the host's client, the return address, the scopes, a state and PKCE, only the state's hash kept", async () => {
    const { status, url } = await start("lea", { connector: CONNECTOR, return_to: "/dossiers/42?tab=pieces" })
    const address = new URL(url)
    const query = Object.fromEntries(address.searchParams)
    expect([status, address.origin + address.pathname]).toEqual([200, "https://login.crm.example.test/authorize"])
    expect(query).toMatchObject({
      response_type: "code",
      client_id: TEST_APPLICATION.clientId,
      redirect_uri: `${origin()}/api/platform/connector-consent/callback`,
      scope: "offline_access contacts.read",
      code_challenge_method: "S256",
      prompt: "select_account",
    })
    expect([query.state, query.code_challenge]).toEqual([expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)])
    const rows = await admin<{ state_hash: string; user_id: string; connector: string; return_to: string }[]>`
      select state_hash, user_id, connector, return_to from platform.connector_consents where org_id = ${o.org.id}`
    expect(rows).toContainEqual({ state_hash: createHash("sha256").update(query.state).digest("hex"), user_id: o.people.lea.id, connector: CONNECTOR, return_to: "/dossiers/42?tab=pieces" })
    expect(JSON.stringify(rows)).not.toContain(query.state)
    const lines = await journal("POST connector-consent")
    expect(lines.at(-1)).toMatchObject({ target: CONNECTOR, is_error: false })
  })

  it("should connect the person's own account on return: code exchanged with the PKCE proof, identity read, tokens encrypted, never in clear", async () => {
    const { url } = await start("lea", { connector: CONNECTOR, return_to: "/dossiers/42?tab=pieces" })
    const location = await back("lea", provider.authorize(url, who("lea")))
    expect([location.origin, location.pathname, Object.fromEntries(location.searchParams)]).toEqual([
      origin(),
      "/dossiers/42",
      { tab: "pieces", consent: "connected", account: label("lea") },
    ])
    const account = await accountOf("lea")
    expect(account).toMatchObject({ label: label("lea"), owner_kind: "user", owner_user_id: o.people.lea.id, mode: "reel", status: "active", granted_scopes: ["offline_access", "contacts.read"], secret_fields: ["refresh_token"] })
    const [accessToken, refreshToken] = provider.latest()
    expect([decryptToken(account.id, account.token_ciphertext), decryptCredential(account.id, account.secret_ciphertext)]).toEqual([accessToken, { fields: { refresh_token: refreshToken } }])
    const everything = JSON.stringify(await admin`select to_jsonb(a) as row from platform.accounts a where id = ${account.id}`) + JSON.stringify(await journal("GET connector-consent/callback"))
    for (const value of provider.issued()) expect(everything).not.toContain(value)
    expect((await journal("GET connector-consent/callback")).at(-1)).toMatchObject({ target: label("lea"), is_error: false, args: null })
    const state = new URL(url).searchParams.get("state") ?? ""
    expect(await admin`select 1 from platform.connector_consents where state_hash = ${createHash("sha256").update(state).digest("hex")}`).toHaveLength(0)
  })

  it("should refuse a replayed, unknown, expired state, or one another person started, saving nothing", async () => {
    const before = provider.sent.length
    const errorsBefore = (await journal("GET connector-consent/callback")).filter((line) => line.is_error).length
    const unknown = await back("lea", { state: randomBytes(32).toString("base64url"), code: "x" })
    const { url } = await start("ada")
    const granted = provider.authorize(url, who("ada"))
    const elsewhere = await back("lea", granted)
    const { url: late } = await start("claire")
    await admin`update platform.connector_consents set expires_at = now() - interval '1 second' where user_id = ${o.people.claire.id}`
    const expired = await back("claire", provider.authorize(late, who("claire")))
    const first = await back("ada", granted)
    const replayed = await back("ada", granted)
    for (const refused of [unknown, elsewhere, expired, replayed]) {
      expect([refused.pathname, refused.searchParams.get("consent"), refused.searchParams.get("reason")]).toEqual(["/admin/connectors", "failed", "invalid_arguments"])
    }
    expect(first.searchParams.get("consent")).toBe("connected")
    // Une seule requête au tiers : l'échange du code d'ada, puis la lecture de son identité.
    expect(provider.sent.slice(before).map((request) => request.url)).toEqual([TOKEN_URL, `${API}/me`])
    expect(await accountOf("claire")).toBeUndefined()
    expect((await journal("GET connector-consent/callback")).filter((line) => line.is_error)).toHaveLength(errorsBefore + 4)
  })

  it("should say on return that the person refused, with the screen they left", async () => {
    const { url } = await start("claire", { connector: CONNECTOR, return_to: "/mes-comptes" })
    const location = await back("claire", { state: new URL(url).searchParams.get("state") ?? "", error: "access_denied" })
    expect([location.pathname, Object.fromEntries(location.searchParams)]).toEqual(["/mes-comptes", { consent: "failed", reason: "invalid_arguments" }])
    expect(provider.sent).toEqual([])
  })

  it("should run a function on the person's own account without naming it, and refuse whoever has not connected one", async () => {
    await connect("lea")
    const result = await call("lea")
    const [accessToken] = provider.latest()
    expect([result.status, result.account?.label, provider.sent.at(-1)?.authorization]).toEqual(["done", label("lea"), `Bearer ${accessToken}`])
    const none = await refusal(call("claire"))
    const link = `${origin()}/connect/${CONNECTOR}?space=me`
    expect([none.code, none.message]).toEqual([
      "not_enabled",
      `No ${CONNECTOR} account of yours is connected: each person connects their own to ${CONNECTOR}. Ask the user to authorize Crm, then call again: open ${link}`,
    ])
    expect(none.details).toEqual({ reason: "no_account", gesture: "oauth", connector: CONNECTOR, space: "me", url: link })
  })

  it("should show the stable link's button without writing anything, start the consent only on a same-origin POST, and come back to the page with its outcome; the link holds no secret and its space is checked again", async () => {
    const claire = people.get("claire")
    if (!claire) throw new Error("no claire")
    const none = await refusal(call("claire"))
    const link = new URL(String(none.details?.url))
    // Rien de secret dans le lien : son connecteur et son espace, ni `state`, ni code, ni client.
    expect([link.pathname, [...link.searchParams.entries()]]).toEqual([`/connect/${CONNECTOR}`, [["space", "me"]]])
    const requests = async () => (await admin`select 1 from platform.connector_consents where org_id = ${o.org.id} and user_id = ${o.people.claire.id}`).length
    const before = await requests()
    // La page ouverte (un GET) montre le bouton, sans poser de demande ni appeler le tiers.
    const sent = provider.sent.length
    const step = await connectionStep(claire.db, claire.identity, { connector: CONNECTOR, space: "me" }, { origin: origin() })
    expect(step).toEqual({ kind: "authorize", gesture: "oauth", connector: CONNECTOR, label: "Crm", space: "me" })
    expect([await requests(), provider.sent.length]).toEqual([before, sent])
    // Le bouton : un POST d'une autre origine est refusé, sans demande posée.
    const forged = await gateFrom("https://evil.example.test", "claire", { method: "POST", path: "connector-consent", body: { connector: CONNECTOR, return_to: `${link.pathname}${link.search}` } })
    expect([forged.status, await requests()]).toEqual([403, before])
    // De la même origine : la demande posée, le navigateur part chez le tiers, cette page pour retour.
    const { status, url } = await start("claire", { connector: CONNECTOR, return_to: `${link.pathname}${link.search}` })
    expect([status, await requests()]).toEqual([200, before + 1])
    const address = new URL(url)
    expect(address.origin + address.pathname).toBe("https://login.crm.example.test/authorize")
    expect(address.searchParams.get("redirect_uri")).toBe(`${origin()}/api/platform/connector-consent/callback`)
    // Le retour ramène sur la page, qui dit l'issue ; la demande servie ne ressert pas.
    const granted = provider.authorize(url, who("claire"))
    const returned = await back("claire", granted)
    expect([returned.origin, returned.pathname, Object.fromEntries(returned.searchParams)]).toEqual([
      origin(),
      `/connect/${CONNECTOR}`,
      { space: "me", consent: "connected", account: label("claire") },
    ])
    expect(Object.fromEntries((await back("claire", granted)).searchParams)).toMatchObject({ consent: "failed", reason: "invalid_arguments" })
    expect((await call("claire")).status).toBe("done")
    // L'espace du lien n'est jamais cru : un compte d'organisation ou d'équipe, refusé nommément ; une équipe inconnue
    // de l'organisation de l'adresse (celle d'une autre organisation comprise), introuvable.
    expect(await refusal(connectionStep(claire.db, claire.identity, { connector: CONNECTOR, space: "org" }, { origin: origin() }))).toMatchObject({
      code: "forbidden",
      details: { reason: "space", space: "org" },
    })
    expect((await refusal(connectionStep(claire.db, claire.identity, { connector: CONNECTOR, space: "team:hors-de-l-organisation" }, { origin: origin() }))).code).toBe("not_found")
    expect((await refusal(connectionStep(claire.db, claire.identity, { connector: CONNECTOR, space: "team:../x" }, { origin: origin() }))).code).toBe("invalid_arguments")
    await admin`delete from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people.claire.id}`
  })

  it("should renew at expiry and once after a 401, keeping the rotated refresh token and the last test; a refused renewal asks to connect again, and reconnecting restores the account and forgets its last test", async () => {
    await connect("lea")
    const { id } = await accountOf("lea")
    // Un dernier test raté, gardé tant que la connexion ne change pas : un renouvellement du jeton ne l'efface pas.
    await admin`update platform.accounts set health = jsonb_build_object('last_probe', jsonb_build_object('at', now(), 'healthy', false, 'code', 'credential_rejected', 'reason', 'refused', 'balance', null)) where id = ${id}`
    await admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where id = ${id}`
    await call("lea")
    provider.unauthorizedOnce()
    await call("lea")
    const renewed = await accountOf("lea")
    const live = provider.latest()
    expect(provider.sent.filter((request) => request.url === TOKEN_URL).map((request) => new URLSearchParams(request.body).get("grant_type"))).toEqual(["authorization_code", "refresh_token", "refresh_token"])
    expect([decryptToken(id, renewed.token_ciphertext), decryptCredential(id, renewed.secret_ciphertext)]).toEqual([live[0], { fields: { refresh_token: live[1] } }])
    expect((await admin<{ kept: boolean }[]>`select health ? 'last_probe' as kept from platform.accounts where id = ${id}`)[0].kept).toBe(true)

    provider.revokeAll()
    await admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where id = ${id}`
    const revoked = await refusal(call("lea"))
    const reason = "Crm no longer accepts its authorization (expired or revoked)"
    const link = `${origin()}/connect/${CONNECTOR}?space=me`
    expect([revoked.code, revoked.message]).toEqual(["not_enabled", `Your ${CONNECTOR} account « ${label("lea")} » must be connected again: ${reason}. Ask the user to authorize Crm, then call again: open ${link}`])
    expect(revoked.details).toMatchObject({ reason: "reconnect", gesture: "oauth", url: link })
    expect(await accountOf("lea")).toMatchObject({ status: "error", status_reason: reason })
    // Un consentement révoqué passe à reconnecter, jamais purgé : ses jetons restent sur le compte (oto-core#69).
    const kept = await accountOf("lea")
    expect([kept.secret_ciphertext, kept.token_ciphertext]).toEqual([renewed.secret_ciphertext, renewed.token_ciphertext])
    const sent = provider.sent.length
    expect((await refusal(call("lea"))).message).toBe(revoked.message)
    expect(provider.sent.length).toBe(sent)

    await connect("lea")
    expect(await accountOf("lea")).toMatchObject({ id, status: "active", status_reason: null })
    expect((await admin<{ kept: boolean }[]>`select health ? 'last_probe' as kept from platform.accounts where id = ${id}`)[0].kept).toBe(false)
    expect((await call("lea")).status).toBe("done")
  })

  it("should renew once for two calls at the same time on an expired token: the rotated refresh token presented once, both calls served", async () => {
    await connect("lea")
    const { id } = await accountOf("lea")
    await admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where id = ${id}`
    const [asked, answer] = [deferred(), deferred()]
    // Le fournisseur fait tourner le jeton de rafraîchissement : présenté une seconde fois, il serait refusé (`invalid_grant`).
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === TOKEN_URL) {
        asked.resolve()
        await answer.promise
      }
      return provider.fetcher(url, init)
    })
    const first = call("lea")
    await asked.promise
    const second = call("lea")
    const waited = await waitsForExchange()
    answer.resolve()
    const served = await Promise.all([first, second])
    const grants = provider.sent.filter((request) => request.url === TOKEN_URL).map((request) => new URLSearchParams(request.body).get("grant_type"))
    expect([waited, served.map((result) => result.status), grants]).toEqual([true, ["done", "done"], ["authorization_code", "refresh_token"]])
    expect(await accountOf("lea")).toMatchObject({ status: "active", status_reason: null })
  })

  it("should leave an account disabled during a call disabled, with its reason, when its renewal is then refused", async () => {
    await connect("lea")
    const { id } = await accountOf("lea")
    await admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where id = ${id}`
    provider.revokeAll()
    const [asked, answer] = [deferred(), deferred()]
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === TOKEN_URL) {
        asked.resolve()
        await answer.promise
      }
      return provider.fetcher(url, init)
    })
    try {
      const refused = refusal(call("lea"))
      await asked.promise
      // Le compte, résolu actif, est désactivé pendant le renouvellement (un siège retiré) ; puis le tiers le refuse.
      await admin`update platform.accounts set status = 'disabled', status_reason = 'seat_removed' where id = ${id}`
      answer.resolve()
      expect((await refused).code).toBe("not_enabled")
      expect(await accountOf("lea")).toMatchObject({ status: "disabled", status_reason: "seat_removed" })
    } finally {
      await admin`update platform.accounts set status = 'active', status_reason = null where id = ${id}`
    }
  })

  it("should reconnect a disabled account only under the checks of its enabling: refused at the host's limit, keeping it disabled with its tokens", async () => {
    await connect("lea")
    const lea = people.get("lea")
    if (!lea) throw new Error("people missing")
    const { id } = await accountOf("lea")
    const stored = () =>
      admin<{ status: string; status_reason: string | null; secret_ciphertext: string; token_ciphertext: string }[]>`
        select status, status_reason, secret_ciphertext, token_ciphertext from platform.accounts where id = ${id}`
    // Un second compte actif de la même personne, puis la limite d'un compte par personne : le compte désactivé n'y compte
    // pas, et sa reconnexion la passerait.
    await connect("lea", who("lea").replace("@", ".bis@"))
    await disableAccount(lea.db, lea.identity, { account_id: id })
    const [before] = await stored()
    expect(before.status).toBe("disabled")
    try {
      registerOrgLimits({ read: ({ id: org }) => (org === o.org.id ? { accounts_per_owner_max: 1 } : null) })
      const { url } = await start("lea", { connector: CONNECTOR, return_to: "/mes-comptes" })
      const location = await back("lea", provider.authorize(url, who("lea")))
      expect([location.pathname, Object.fromEntries(location.searchParams)]).toEqual(["/mes-comptes", { consent: "failed", reason: "forbidden" }])
      // Ni réactivé ni touché : son état, sa raison et ses jetons restent ; le jeton neuf n'est rangé nulle part.
      expect(await stored()).toEqual([before])
      const all = JSON.stringify(await admin`select to_jsonb(a) as row from platform.accounts a where org_id = ${o.org.id}`)
      for (const value of provider.issued().slice(-2)) expect(all).not.toContain(value)

      // De même quand l'hôte n'admet plus de compte personnel.
      registerOrgLimits({ read: ({ id: org }) => (org === o.org.id ? { account_owner_kinds: ["org"] } : null) })
      const { url: again } = await start("lea", { connector: CONNECTOR, return_to: "/mes-comptes" })
      expect(Object.fromEntries((await back("lea", provider.authorize(again, who("lea")))).searchParams)).toEqual({ consent: "failed", reason: "forbidden" })
      expect(await stored()).toEqual([before])
    } finally {
      registerOrgLimits(null)
      await admin`delete from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people.lea.id} and id <> ${id}`
    }
    // Sous les limites, consentir de nouveau reprend le même compte, actif.
    expect(Object.fromEntries((await connect("lea")).searchParams)).toEqual({ consent: "connected", account: label("lea") })
    expect(await stored()).toEqual([expect.objectContaining({ status: "active", status_reason: null })])
  })

  it("should create the account of a new consent only under the host's capacities, like an account created by hand", async () => {
    await connect("lea")
    const other = who("lea").replace("@", ".ter@")
    const accounts = async () => (await admin<{ label: string }[]>`
      select label from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people.lea.id} order by label`).map((row) => row.label)
    const before = await accounts()
    try {
      // Au plafond d'un compte par personne : le consentement d'un second compte est refusé, rien n'est rangé.
      registerOrgLimits({ read: ({ id: org }) => (org === o.org.id ? { accounts_per_owner_max: 1 } : null) })
      expect(Object.fromEntries((await connect("lea", other)).searchParams)).toEqual({ consent: "failed", reason: "forbidden" })
      expect(await accounts()).toEqual(before)
      // Sans compte personnel admis : de même.
      registerOrgLimits({ read: ({ id: org }) => (org === o.org.id ? { account_owner_kinds: ["org"] } : null) })
      expect(Object.fromEntries((await connect("lea", other)).searchParams)).toEqual({ consent: "failed", reason: "forbidden" })
      expect(await accounts()).toEqual(before)
      // Le compte déjà actif, lui, se reconnecte au plafond : il y compte déjà.
      registerOrgLimits({ read: ({ id: org }) => (org === o.org.id ? { accounts_per_owner_max: 1 } : null) })
      expect(Object.fromEntries((await connect("lea")).searchParams)).toEqual({ consent: "connected", account: label("lea") })
    } finally {
      registerOrgLimits(null)
      await admin`delete from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people.lea.id} and lower(label) = lower(${`${other} (${CONNECTOR})`})`
    }
  })

  it("should reconnect an active account without reading the host's capacities, even when their source fails", async () => {
    await connect("lea")
    const { id } = await accountOf("lea")
    const read = vi.fn(() => {
      throw new Error("source down")
    })
    try {
      registerOrgLimits({ read })
      expect(Object.fromEntries((await connect("lea")).searchParams)).toEqual({ consent: "connected", account: label("lea") })
      expect(await accountOf("lea")).toMatchObject({ id, status: "active" })
      expect(read).not.toHaveBeenCalled()
    } finally {
      registerOrgLimits(null)
    }
  })

  it("should save nothing when the source of the host's capacities fails during the consent of a new account (internal)", async () => {
    const other = who("lea").replace("@", ".quater@")
    const accounts = () => admin`select id from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people.lea.id}`
    const before = (await accounts()).length
    try {
      registerOrgLimits({
        read: () => {
          throw new Error("source down")
        },
      })
      expect(Object.fromEntries((await connect("lea", other)).searchParams)).toEqual({ consent: "failed", reason: "internal" })
      expect(await accounts()).toHaveLength(before)
      const all = JSON.stringify(await admin`select to_jsonb(a) as row from platform.accounts a where org_id = ${o.org.id}`)
      for (const value of provider.issued()) expect(all).not.toContain(value)
    } finally {
      registerOrgLimits(null)
    }
  })

  it("should let only one of two simultaneous consents of new accounts pass when the person is one account below the limit", async () => {
    await connect("lea")
    const labels = [who("lea").replace("@", ".quinque@"), who("lea").replace("@", ".sex@")]
    const accounts = async () =>
      (await admin<{ label: string }[]>`
        select label from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people.lea.id} and status <> 'disabled'`).map((row) => row.label)
    const active = (await accounts()).length
    try {
      registerOrgLimits({ read: ({ id: org }) => (org === o.org.id ? { accounts_per_owner_max: active + 1 } : null) })
      const outcomes = await Promise.all(labels.map((as) => connect("lea", as).then((location) => Object.fromEntries(location.searchParams))))
      expect(outcomes.map((outcome) => outcome.consent).sort()).toEqual(["connected", "failed"])
      expect(outcomes.find((outcome) => outcome.consent === "failed")).toEqual({ consent: "failed", reason: "forbidden" })
      expect(await accounts()).toHaveLength(active + 1)
    } finally {
      registerOrgLimits(null)
      await admin`delete from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people.lea.id} and lower(label) = any(${labels.map((as) => `${as} (${CONNECTOR})`.toLowerCase())}::text[])`
    }
  })

  it("should share the account of a consent like any personal account: used by whoever receives it when named, renewed by its owner only", async () => {
    await connect("lea")
    const lea = people.get("lea")
    if (!lea) throw new Error("people missing")
    const { id } = await accountOf("lea")
    await setAccountRule(lea.db, lea.identity, { accountId: id, subject: { kind: "user", id: o.people.claire.id }, level: "write" })
    expect(await admin`select level from platform.access_rules where account_id = ${id}`).toHaveLength(1)

    // Comme tout compte personnel partagé (H83) : il ne sert à qui le reçoit que nommé ; sans nom, son appel cherche le sien.
    const unnamed = await refusal(call("claire"))
    expect(unnamed.message).toMatch(new RegExp(`^No ${CONNECTOR} account of yours is connected`))
    const named = await call("claire", label("lea"))
    expect([named.status, named.account?.id, provider.sent.at(-1)?.authorization]).toEqual(["done", id, `Bearer ${provider.latest()[0]}`])

    // Un renouvellement refusé pendant son appel : seule la personne du compte peut le reconnecter ; ensuite, le refus
    // ordinaire d'un compte nommé en erreur.
    provider.revokeAll()
    await admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where id = ${id}`
    const revoked = await refusal(call("claire", label("lea")))
    const reason = "Crm no longer accepts its authorization (expired or revoked)"
    expect(revoked.code).toBe("not_enabled")
    expect(revoked.message).toContain(`The ${CONNECTOR} account « ${label("lea")} » must be connected again: ${reason}. Only its owner, `)
    expect(revoked.message).toContain(`, can connect it again; ask the user to pass them the link and call again once it is done: open ${origin()}/connect/${CONNECTOR}?space=me`)
    expect(revoked.details).toMatchObject({ reason: "reconnect", gesture: "oauth", url: `${origin()}/connect/${CONNECTOR}?space=me` })
    expect((await refusal(call("claire", label("lea")))).message).toBe(`Account « ${label("lea")} » is in error. Ask its owner to fix it, or name another account.`)
  })

  it("should refuse to create the account of a consent by hand, for any owner, and to set its secret", async () => {
    await connect("lea")
    const lea = people.get("lea")
    const ada = people.get("ada")
    if (!lea || !ada) throw new Error("people missing")
    const { id } = await accountOf("lea")
    const forOrg = await refusal(createAccount(ada.db, ada.identity, { connector: CONNECTOR, owner_kind: "org", label: `Crm ${hex(3)}`, mode: "reel" }))
    const own = await refusal(createAccount(lea.db, lea.identity, { connector: CONNECTOR, owner_kind: "user", label: `Crm ${hex(3)}`, mode: "reel" }))
    const secretSet = await refusal(setAccountSecret(lea.db, lea.identity, { account_id: id, input: { settings: { region: null } } }))
    expect([forOrg.code, own.code, secretSet.code]).toEqual(["invalid_arguments", "invalid_arguments", "invalid_arguments"])
    expect(own.message).toBe(`Accounts of ${CONNECTOR} are not created by hand: each person connects their own by consenting (Connect my account), then may share it like any personal account.`)
  })

  it("should connect a connector with access levels: the scopes of full and of the identity address asked, the identity read at its address with the new token", async () => {
    const { url } = await start("ada", { connector: LEVELED })
    expect(new URL(url).searchParams.get("scope")).toBe("offline_access contacts.write entries.write openid email")
    const location = await back("ada", provider.authorize(url, who("ada")))
    expect(Object.fromEntries(location.searchParams)).toEqual({ consent: "connected", account: `${who("ada")} (${LEVELED})` })
    expect(provider.sent.map((request) => [request.url, request.authorization])).toEqual([
      [TOKEN_URL, null],
      [IDENTITY_URL, `Bearer ${provider.latest()[0]}`],
    ])
    // Les droits accordés sont ceux que dit la réponse de jeton, gardés comme pour tout consentement.
    expect(await accountOf("ada", LEVELED)).toMatchObject({ label: `${who("ada")} (${LEVELED})`, owner_kind: "user", status: "active", granted_scopes: ["offline_access", "contacts.read"] })
  })

  describe("the access level of a consent", () => {
    const levelOf = async (caller: Caller) =>
      (await admin<{ access_level: string | null }[]>`select access_level from platform.accounts where org_id = ${o.org.id} and connector = ${LEVELED} and owner_user_id = ${o.people[caller].id}`)[0]?.access_level
    const connectAt = async (caller: Caller, level?: string) => {
      const { url } = await start(caller, { connector: LEVELED, ...(level === undefined ? {} : { level }) })
      const location = await back(caller, provider.authorize(url, who(caller)))
      expect(location.searchParams.get("consent")).toBe("connected")
      return new URL(url).searchParams.get("scope")
    }
    const callAs = (caller: Caller, name: string, args: Record<string, unknown> = {}) => {
      const person = people.get(caller)
      if (!person) throw new Error(`no person ${caller}`)
      return callFunction(person.db, person.identity, { function: `${LEVELED}.${name}`, arguments: args }, { origin: origin() })
    }
    const RENAME = { contact_id: "c-1", name: "Ada" }

    it("should ask for the scopes of the chosen level, keep it, serve a read and refuse a write before anything is sent", async () => {
      expect(await connectAt("lea", "read")).toBe("offline_access contacts.read openid email")
      expect(await levelOf("lea")).toBe("read")
      expect((await callAs("lea", "list_contacts")).status).toBe("done")
      const sent = provider.sent.length
      const error = await refusal(callAs("lea", "rename_contact", RENAME))
      expect([error.code, error.details?.refusal, error.details?.level, error.details?.reason]).toEqual(["not_enabled", "access_level_denied", "read", "access_level"])
      for (const inner of ["rename_contact", "contacts.write", ...provider.issued()]) expect(`${error.message} ${JSON.stringify(error.details)}`).not.toContain(inner)
      expect(provider.sent).toHaveLength(sent)
      // La recherche le dit avant l'appel : la fonction reste visible, marquée.
      const { db, identity } = people.get("lea")!
      const missing = await usablePredicate(db, identity, assistantFunctions(), "test")
      const marks = ["list_contacts", "rename_contact"].map((name) => assistantFunctions().find((fn) => fn.name === `${LEVELED}.${name}`))
      expect(marks.map((fn) => (fn && missing ? missing(fn) : "absent"))).toEqual([null, "level"])
    })

    it("should keep the level of the request: the return's query changes nothing, and only a new consent widens the account", async () => {
      await connectAt("lea", "read")
      const { url } = await start("lea", { connector: LEVELED, level: "read" })
      await back("lea", { ...provider.authorize(url, who("lea")), level: "full", access_level: "full" })
      expect(await levelOf("lea")).toBe("read")
      expect(await connectAt("lea", "full")).toBe("offline_access contacts.write entries.write openid email")
      expect(await levelOf("lea")).toBe("full")
      await connectAt("lea", "read")
      expect(await levelOf("lea")).toBe("read")
    })

    it("should refuse to start without a level once an account was connected for less, and a level that does not exist or has no meaning here", async () => {
      await connectAt("lea", "read")
      const unnamed = await start("lea", { connector: LEVELED })
      expect([unnamed.status, unnamed.url, unnamed.error?.code]).toEqual([400, "", "invalid_arguments"])
      for (const body of [{ connector: LEVELED, level: "admin" }, { connector: LEVELED, level: "constructor" }, { connector: CONNECTOR, level: "read" }]) {
        const refused = await start("lea", body)
        expect([refused.status, refused.url, refused.error?.code]).toEqual([400, "", "invalid_arguments"])
      }
      expect(await levelOf("lea")).toBe("read")
    })

    it("should offer no level, and refuse a restricted one, when the host does not say its application declared their scopes", async () => {
      register(true, TEST_APPLICATION)
      const forms = connectorAccountForms().filter((form) => form.connector === LEVELED)
      expect(forms.map((form) => form.levels)).toEqual([undefined])
      const refused = await start("claire", { connector: LEVELED, level: "read" })
      expect([refused.status, refused.url, refused.error?.code]).toEqual([400, "", "invalid_arguments"])
      expect(new URL((await start("claire", { connector: LEVELED })).url).searchParams.get("scope")).toBe("offline_access contacts.write entries.write openid email")
      register()
      expect(connectorAccountForms().find((form) => form.connector === LEVELED)?.levels).toEqual(["read", "full"])
      expect(() => registerConnectors([consentConnector(CONNECTOR)], { oauthApplications: { [CONNECTOR]: { ...TEST_APPLICATION, restrictedLevels: true } } })).toThrow("restrictedLevels is true or absent")
    })

    it("should leave an account connected before levels at full, and refuse one whose level is no longer declared, sending nothing", async () => {
      await connectAt("lea", "full")
      await admin`update platform.accounts set access_level = null where org_id = ${o.org.id} and connector = ${LEVELED} and owner_user_id = ${o.people.lea.id}`
      const before = await refusal(callAs("lea", "rename_contact", RENAME)).catch(() => null)
      expect(before?.details?.refusal).not.toBe("access_level_denied")
      await admin`update platform.accounts set access_level = 'support' where org_id = ${o.org.id} and connector = ${LEVELED} and owner_user_id = ${o.people.lea.id}`
      const sent = provider.sent.length
      const error = await refusal(callAs("lea", "list_contacts"))
      expect([error.code, error.details?.reason, provider.sent.length]).toEqual(["not_enabled", "reconnect", sent])
    })
  })

  it("should refuse an identity address whose answer does not say who consented, saving nothing", async () => {
    provider.identityWithoutEmail()
    const { url } = await start("claire", { connector: LEVELED })
    const location = await back("claire", provider.authorize(url, who("claire")))
    expect([location.pathname, Object.fromEntries(location.searchParams)]).toEqual(["/admin/connectors", { consent: "failed", reason: "upstream_error" }])
    expect(provider.sent.map((request) => request.url)).toEqual([TOKEN_URL, IDENTITY_URL])
    expect(await accountOf("claire", LEVELED)).toBeUndefined()
  })

  it("should refuse a consent and a call without the host's OAuth application, by name", async () => {
    await connect("lea")
    register(false)
    const started = await start("lea")
    const called = await refusal(call("lea"))
    const message = "Connecting Crm needs the OAuth application of this application, which is not configured. Ask whoever runs this application to configure it."
    expect([started.status, started.error, called.code, called.message]).toEqual([403, { code: "not_enabled", message }, "not_enabled", message])
  })
})
