// @vitest-environment node
// Un connecteur privé où chacun connecte son compte (`connecteurs-prives.md` § Consentement d'une personne), sur une
// vraie base et par la vraie porte : son application OAuth saisie par un administrateur de l'organisation, départ, retour,
// appel et renouvellement par le réseau simulé des connecteurs privés (`fetch` lève s'il est appelé) ; ce qui ne doit
// jamais partir ailleurs que là où il a été confié : le secret de l'application, les jetons d'un compte, un code revenu par
// l'adresse d'un autre connecteur ; les états de l'application et des comptes quand une version change d'adresse ou de
// mode, dans les deux sens, sans rien détruire. Chaque test a son connecteur ; secrets et jetons tirés à l'exécution.
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { CONNECTOR_OPS } from "../../packages/plateforme/mcp/admin/tools/connector"
import { PRIVATE_CONNECTOR_OPS } from "../../packages/plateforme/mcp/admin/tools/private-connector"
import { runCall } from "../../packages/plateforme/server/calls"
import { orgConnectorAccountForms, setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { createAccount } from "../../packages/plateforme/server/connectors/accounts"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { completeConnectorConsent, startConnectorConsent } from "../../packages/plateforme/server/connectors/consent"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { exchangePlaces } from "../../packages/plateforme/server/connectors/exchange-slots"
import { forgetRecentProbes, probeAccount } from "../../packages/plateforme/server/connectors/probe"
import { TOKEN_EXCHANGE_LOCK } from "../../packages/plateforme/server/connectors/token-store"
import { connectorsWithUsableAccount } from "../../packages/plateforme/server/connectors/usable-accounts"
import { decryptApplicationSecret } from "../../packages/plateforme/server/connectors/vault"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { registerOrgLimits } from "../../packages/plateforme/server/limits"
import { setConnectorApplication } from "../../packages/plateforme/server/private-connectors/application"
import { orgConnectorApplications } from "../../packages/plateforme/server/private-connectors/application-view"
import { removePrivateConnector, restorePrivateConnector, savePrivateConnector } from "../../packages/plateforme/server/private-connectors/service"
import { consentConnector, TEST_APPLICATION } from "../factories/described-connector"
import { oauthProvider } from "../helpers/oauth-provider"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { newWire, type Wire, type WireRequest } from "../helpers/private-connector-wire"
import { ERP_BINDING, ERP_OAUTH, erpConsentDefinition, erpDefinition } from "../helpers/private-connectors"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { spyDb, SQL_SKIP_REASON, sqlConfigured, type SentQuery, type SqlReferenceOrg } from "../helpers/sql"
import { deferred, waitsForExchange } from "../helpers/verrou-consultatif"

const net = vi.hoisted(() => ({ wire: null as unknown as Wire }))
vi.mock("node:dns", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:dns")>()
  const { fakeLookup } = await import("../helpers/private-connector-wire")
  const lookup = (...args: Parameters<ReturnType<typeof fakeLookup>>) => fakeLookup(net.wire)(...args)
  return { ...original, lookup, default: { ...original, lookup } }
})
vi.mock("node:https", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:https")>()
  const { fakeRequest } = await import("../helpers/private-connector-wire")
  const request = (...args: Parameters<ReturnType<typeof fakeRequest>>) => fakeRequest(net.wire)(...args)
  return { ...original, request, default: { ...original, request } }
})

const VERSION = "20261222165359"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "a private connector each person connects to"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

type Caller = "ada" | "claire" | "lea" | "sam" | "ola"
type Person = { db: PlatformDb; identity: Identity; token: string; org: SqlReferenceOrg; id: string }
type Application = { clientId: string; clientSecret: string }
type Changed = Parameters<typeof erpConsentDefinition>[0]

const drawn = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`
const drawApplication = (): Application => ({ clientId: drawn("client"), clientSecret: drawn("shh") })
const newNamespace = () => `custom_t${hex(4)}`
const hashOf = (state: string) => createHash("sha256").update(state).digest("hex")
const stateIn = (address: string) => new URL(address).searchParams.get("state") ?? ""
const formOf = (request: { body: string | undefined }) => new URLSearchParams(request.body ?? "")
const PRODUCTS = [{ id: "pr_1", name: "Chaise" }]

/** Le refus d'une promesse, qui doit être un `PlatformError`. */
async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let other: SqlReferenceOrg
  let provider: ReturnType<typeof oauthProvider>
  let application: Application
  const people = {} as Record<Caller, Person>
  const savedVaultKey = process.env.PLATFORM_VAULT_KEY
  const forbidden = vi.fn(() => {
    throw new Error("fetch must never carry a request of a private connector")
  })
  const originOf = (caller: Caller) => `https://${people[caller].org.host}`
  const mail = (caller: Caller) => `${caller}@contoso.test`
  const said = () => JSON.stringify(vi.mocked(console.error).mock.calls)

  // ------------------------------------------------------------ Porte, connecteur, application, consentement

  async function gate(caller: Caller, method: string, path: string, body?: unknown): Promise<Response> {
    const { token, org } = people[caller]
    const tasks: (() => Promise<void>)[] = []
    const origin = `https://${org.host}`
    const request = new Request(`${origin}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin, "x-forwarded-proto": "https", "content-type": "application/json" },
    })
    const response = await handlePlateforme(request, { accessToken: token, host: org.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) })
    for (const task of tasks) await task()
    return response
  }

  /** Enregistre une définition et rend la clé interne du connecteur. */
  async function publish(document: unknown, as: Caller = "sam"): Promise<string> {
    const { db, identity } = people[as]
    const saved = await savePrivateConnector(db, identity, document)
    if (saved.kind !== "saved") throw new Error(`not saved (${JSON.stringify(saved)})`)
    return saved.view.key
  }

  const applicationsOf = (caller: Caller) => orgConnectorApplications(people[caller].db, people[caller].identity, { origin: originOf(caller) })
  const applicationOf = async (key: string, caller: Caller = "ada") => (await applicationsOf(caller)).find((item) => item.connector === key)

  /** Saisit l'application à l'écran, pour la liaison qu'il montre. */
  async function register(key: string, given: Application = application, caller: Caller = "ada"): Promise<void> {
    const response = await gate(caller, "POST", `admin/connector-applications/${key}`, { client_id: given.clientId, client_secret: given.clientSecret, bound_to: (await applicationOf(key, caller))?.boundTo })
    expect([response.status, response.ok ? null : await response.text()]).toEqual([200, null])
  }

  /** Un connecteur à consentement neuf, son application saisie. */
  async function ready(changed: Changed = {}): Promise<{ namespace: string; key: string }> {
    const namespace = newNamespace()
    const key = await publish(erpConsentDefinition(changed, namespace))
    await register(key)
    return { namespace, key }
  }

  async function start(caller: Caller, connector: string): Promise<{ status: number; url: string; error?: { code: string; message: string; details?: Record<string, unknown> } }> {
    const response = await gate(caller, "POST", "connector-consent", { connector, return_to: "/mes-comptes" })
    const answer = (await response.json()) as { data?: { url: string }; error?: { code: string; message: string } }
    return { status: response.status, url: answer.data?.url ?? "", error: answer.error }
  }

  /** Le retour du tiers à une adresse de retour, sous la session de la personne : ce que l'écran de départ lit. */
  async function back(caller: Caller, returnTo: string, query: Record<string, string>): Promise<Record<string, string>> {
    const path = new URL(returnTo).pathname.replace("/api/platform/", "")
    const response = await gate(caller, "GET", `${path}?${new URLSearchParams(query).toString()}`)
    expect(response.status).toBe(302)
    return Object.fromEntries(new URL(response.headers.get("location") ?? "").searchParams)
  }

  const redirectOf = (address: string) => new URL(address).searchParams.get("redirect_uri") ?? ""

  /** Départ, consentement chez le tiers, retour à l'adresse de retour du connecteur. */
  async function connect(caller: Caller, connector: string, as = mail(caller)): Promise<Record<string, string>> {
    const { url, error } = await start(caller, connector)
    if (error) throw new Error(`the consent did not start: ${error.message}`)
    return back(caller, redirectOf(url), provider.authorize(url, as))
  }

  type AccountRow = { id: string; label: string; status: string; status_reason: string | null; secret_origin: string | null; owner_kind: string; granted_scopes: string[] | null; secret_ciphertext: string | null; token_ciphertext: string | null }
  const accountsOf = (key: string) => fx.admin<AccountRow[]>`
    select id, label, status, status_reason, secret_origin, owner_kind, granted_scopes, secret_ciphertext, token_ciphertext
      from platform.accounts where connector = ${key} order by created_at, id`
  const expire = (key: string) => fx.admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where connector = ${key}`

  const callAs = (caller: Caller, namespace: string, options: { account?: string; db?: PlatformDb } = {}) => {
    const { db: own, identity } = people[caller]
    const db = options.db ?? own
    return runCall(
      { db, identity, ctxCode: null, origin: originOf(caller), activeConnectors: () => loadOpenConnectors(db, identity.org.id) },
      { function: `${namespace}.search_produits`, arguments: { q: "chaise" }, ...(options.account ? { account: options.account } : {}) },
    )
  }
  const op = (caller: Caller, name: keyof typeof CONNECTOR_OPS, input: Record<string, unknown>) => {
    const { db, identity } = people[caller]
    return CONNECTOR_OPS[name].run({ deps: { db } as AdminDeps, identity, input: { org: identity.org.slug, ...input }, ctx: "" })
  }
  /** Une clé posée sur un compte neuf, à la personne ou à l'organisation. */
  async function keyedAccount(key: string, owner: "user" | "org", label: string): Promise<string> {
    const { db, identity } = people.ada
    const { id } = await createAccount(db, identity, { connector: key, owner_kind: owner, label, mode: "reel" })
    await setAccountSecret(db, identity, { account_id: id, input: { secret: { token: drawn("key") } } })
    return id
  }
  const sentTo = (address: string): WireRequest[] => net.wire.requests.filter((request) => request.url === address)
  const consentsOf = (key: string) => fx.admin<{ secret_origin: string | null; client_id: string | null }[]>`select secret_origin, client_id from platform.connector_consents where connector = ${key}`

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    registerConnectors([])
    net.wire = newWire()
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg()
    const sam = await fx.createUser({ fullName: "Sam Staff" })
    await fx.makeStaff(sam.id)
    await fx.grantPlatformAccess(o.org.id, sam.id, null)
    await fx.grantPlatformAccess(other.org.id, sam.id, null)
    const seat = async (caller: Caller, person: { id: string; email: string }, org: SqlReferenceOrg) => {
      const db = fx.as(person)
      const identity = await resolveIdentity(db, org.host, { userId: person.id, email: person.email })
      people[caller] = { db, identity, org, id: person.id, token: (await fx.sessionFor(person)).accessToken }
    }
    await seat("ada", o.people.ada, o)
    await seat("claire", o.people.claire, o)
    await seat("lea", o.people.lea, o)
    await seat("sam", sam, o)
    await seat("ola", other.people.ada, other)
  }, 180_000)

  beforeEach(() => {
    application = drawApplication()
    provider = oauthProvider({
      application,
      tokenUrl: ERP_OAUTH.token,
      scope: "produits.read openid",
      resources: (url, who) => {
        if (url === ERP_OAUTH.identity) return { sub: who, email: who }
        // À toute adresse de l'API : une version peut la déplacer.
        return new URL(url).pathname === "/api/produits" ? { data: PRODUCTS } : undefined
      },
    })
    net.wire = newWire()
    net.wire.answer = (request) => {
      if (request.headers["x-erp-key"]) return { status: 200, body: { data: PRODUCTS } }
      return provider.answer({ url: request.url, body: request.body ?? "", authorization: request.headers.authorization ?? null })
    }
    vi.stubGlobal("fetch", forbidden)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  afterEach(() => {
    // Quoi que le test ait fait, ni le client ni le secret de l'application, ni un jeton, ne sont au log.
    const logged = said()
    for (const value of [application.clientId, application.clientSecret, ...provider.issued()]) expect(logged).not.toContain(value)
    expect(forbidden).not.toHaveBeenCalled()
    registerConnectors([])
    registerOrgLimits(null)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    forbidden.mockClear()
  })

  afterAll(async () => {
    if (savedVaultKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedVaultKey
    if (o) await fx.admin`delete from platform.admin_journal where org_id in (${o.org.id}, ${other.org.id})`
    await fx?.cleanup()
  }, 180_000)

  // ------------------------------------------------------------ L'application

  it("should let an administrator register, replace and remove the application, never giving its secret back nor writing it to the journal", async () => {
    const namespace = newNamespace()
    const key = await publish(erpConsentDefinition({}, namespace))
    expect(await applicationOf(key)).toEqual({
      connector: key,
      label: "ERP",
      state: "missing",
      clientId: null,
      updatedAt: null,
      sentTo: "auth.exemple.test",
      otherAddresses: [
        { role: "authorize", host: "login.exemple.test" },
        { role: "api", host: "erp.exemple.test" },
        { role: "identity", host: "id.exemple.test" },
      ],
      boundTo: ERP_BINDING,
      redirectUri: `${originOf("ada")}/api/platform/connector-consent/private-callback/${key}`,
    })
    const posted = await gate("ada", "POST", `admin/connector-applications/${key}`, { client_id: ` ${application.clientId}\n`, client_secret: application.clientSecret, bound_to: ERP_BINDING })
    const text = await posted.text()
    expect([posted.status, JSON.parse(text).data.application]).toEqual([200, expect.objectContaining({ connector: key, state: "ready", clientId: application.clientId, updatedAt: expect.any(String) })])
    expect(text).not.toContain(application.clientSecret)
    const [stored] = await fx.admin<{ id: string; client_id: string; client_secret_ciphertext: string; secret_origin: string }[]>`
      select c.id, a.client_id, a.client_secret_ciphertext, a.secret_origin from platform.private_connector_applications a
        join platform.private_connectors c on c.id = a.private_connector_id where c.name = ${key}`
    expect([stored.client_id, stored.secret_origin, decryptApplicationSecret(stored.id, stored.client_secret_ciphertext)]).toEqual([application.clientId, ERP_BINDING, application.clientSecret])

    const next = drawApplication()
    await register(key, next)
    expect((await applicationOf(key))?.clientId).toBe(next.clientId)
    const removed = await gate("ada", "DELETE", `admin/connector-applications/${key}`)
    expect([removed.status, (await removed.json()).data.application]).toEqual([200, expect.objectContaining({ connector: key, state: "missing", clientId: null })])
    const again = await gate("ada", "DELETE", `admin/connector-applications/${key}`)
    expect([again.status, (await again.json()).error.code]).toEqual([404, "not_found"])

    // Le journal dit le geste et le connecteur, ni le client ni le secret.
    const lines = await fx.admin`select to_jsonb(j) as line from platform.journal j where org_id = ${o.org.id} and tool like '%connector-applications%'`
    expect(lines.length).toBeGreaterThanOrEqual(4)
    expect(JSON.stringify(lines)).toContain(key)
    for (const value of [application.clientId, application.clientSecret, next.clientId, next.clientSecret]) {
      expect(JSON.stringify(lines)).not.toContain(value)
      expect(said()).not.toContain(value)
    }
  })

  it("should refuse the application to a member, a team lead and the administrator of another organisation, by the service then by the database alone", async () => {
    const { key } = await ready()
    const kept = await applicationOf(key)
    const input = { client_id: drawn("client"), client_secret: drawn("shh"), bound_to: ERP_BINDING }
    for (const [caller, status] of [["lea", 403], ["claire", 403], ["ola", 404]] as const) {
      const [set, removed] = [await gate(caller, "POST", `admin/connector-applications/${key}`, input), await gate(caller, "DELETE", `admin/connector-applications/${key}`)]
      expect([caller, set.status, removed.status]).toEqual([caller, status, status])
      const texts = (await set.text()) + (await removed.text())
      for (const value of [input.client_id, input.client_secret, application.clientId]) expect(texts).not.toContain(value)
      expect(await applicationsOf(caller)).toEqual([])
    }
    const [{ id }] = await fx.admin<{ id: string }[]>`select id from platform.private_connectors where name = ${key}`
    for (const caller of ["lea", "claire", "ola"] as const) {
      const { db } = people[caller]
      // Sous le rôle du serveur, dont la politique relit le droit de la personne : la base refuse seule.
      const inserted = db.tx((sql) => sql`
        insert into platform.private_connector_applications (private_connector_id, org_id, client_id, client_secret_ciphertext, secret_origin)
        values (${id}, ${o.org.id}, 'x', 'x', ${ERP_BINDING}) on conflict (private_connector_id) do update set client_id = excluded.client_id`, "server")
      await expect(inserted).rejects.toMatchObject({ code: "42501" })
      expect(await db.tx((sql) => sql`delete from platform.private_connector_applications where private_connector_id = ${id} returning 1`, "server")).toHaveLength(0)
      // Sous la session d'une personne : aucune écriture, quel que soit son rôle.
      await expect(db.tx((sql) => sql`delete from platform.private_connector_applications where private_connector_id = ${id}`)).rejects.toMatchObject({ code: "42501" })
    }
    expect(await applicationOf(key)).toEqual(kept)
  })

  it("should let no person's session read the client nor the ciphertext, only the binding the state is told from", async () => {
    const { key } = await ready()
    const column = (caller: Caller, name: "client_id" | "client_secret_ciphertext" | "secret_origin") =>
      people[caller].db.tx((sql) => sql<Record<string, string>[]>`select ${sql(`a.${name}`)} from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id where c.name = ${key}`)
    for (const caller of ["ada", "lea"] as const) {
      await expect(column(caller, "client_id")).rejects.toMatchObject({ code: "42501" })
      await expect(column(caller, "client_secret_ciphertext")).rejects.toMatchObject({ code: "42501" })
      expect(await column(caller, "secret_origin")).toEqual([{ secret_origin: ERP_BINDING }])
    }
    expect(await column("ola", "secret_origin")).toEqual([])
    const [privileges] = await fx.admin`
      select has_any_column_privilege('anon', 'platform.private_connector_applications', 'select') as anon,
             has_column_privilege('authenticated', 'platform.private_connector_applications', 'client_id', 'select') as client,
             has_column_privilege('authenticated', 'platform.private_connector_applications', 'client_secret_ciphertext', 'select') as secret`
    expect(privileges).toEqual({ anon: false, client: false, secret: false })
    // Ni dans une demande de consentement, que la politique laisse lire à tout membre une fois échue.
    await start("lea", key)
    await fx.admin`update platform.connector_consents set expires_at = now() - interval '1 minute' where connector = ${key}`
    const started = (caller: Caller, name: "client_id" | "secret_origin" | "connector") =>
      people[caller].db.tx((sql) => sql<Record<string, string>[]>`select ${sql(name)} from platform.connector_consents where connector = ${key}`)
    for (const caller of ["claire", "lea"] as const) {
      await expect(started(caller, "client_id")).rejects.toMatchObject({ code: "42501" })
      await expect(started(caller, "secret_origin")).rejects.toMatchObject({ code: "42501" })
      expect(await started(caller, "connector")).toEqual([{ connector: key }])
    }
    // Un membre lit l'état seul, par le formulaire du compte.
    const forms = await orgConnectorAccountForms(people.lea.db, people.lea.identity)
    expect(forms.find((form) => form.connector === key)).toMatchObject({ consent: true, fields: [], application: "ready" })
    expect(JSON.stringify(forms)).not.toContain(application.clientId)
  })

  it("should refuse an application entered for addresses that changed since the screen was read, keeping the former one, and one for a connector that takes a key", async () => {
    const { namespace, key } = await ready()
    await publish(erpConsentDefinition({ auth: { token_url: "https://auth2.exemple.test/token" } }, namespace))
    const next = drawApplication()
    const stale = await gate("ada", "POST", `admin/connector-applications/${key}`, { client_id: next.clientId, client_secret: next.clientSecret, bound_to: ERP_BINDING })
    const text = await stale.text()
    expect([stale.status, JSON.parse(text).error.code]).toEqual([409, "conflict"])
    expect(text).not.toContain(next.clientSecret)
    expect(await applicationOf(key)).toMatchObject({ state: "stale", clientId: application.clientId, sentTo: "auth2.exemple.test" })

    const keyed = await publish(erpDefinition(newNamespace()))
    const refused = await gate("ada", "POST", `admin/connector-applications/${keyed}`, { client_id: next.clientId, client_secret: next.clientSecret, bound_to: "https://erp.exemple.test" })
    expect([refused.status, await applicationOf(keyed)]).toEqual([400, undefined])
    for (const bad of [{}, { client_id: "a", bound_to: ERP_BINDING }, { client_id: "a b", client_secret: "c", bound_to: ERP_BINDING }]) {
      expect((await gate("ada", "POST", `admin/connector-applications/${key}`, bad)).status).toBe(400)
    }
  })

  it("should delete the application with the connector: reopened, it asks for a new one", async () => {
    const { namespace, key } = await ready()
    const { db, identity } = people.sam
    await removePrivateConnector(db, identity, namespace)
    expect(await fx.admin`select 1 from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id where c.name = ${key}`).toHaveLength(0)
    expect((await gate("ada", "DELETE", `admin/connector-applications/${key}`)).status).toBe(404)
    expect((await savePrivateConnector(db, identity, erpConsentDefinition({}, namespace))).kind).toBe("saved")
    expect(await applicationOf(key)).toMatchObject({ state: "missing", clientId: null })
  })

  it("should keep no application on a connector removed while it was entered, first entry or replacement", async () => {
    for (const replaced of [false, true]) {
      const namespace = newNamespace()
      const key = await publish(erpConsentDefinition({}, namespace))
      if (replaced) await register(key)
      const { db, identity } = people.ada
      const removing = meanwhile(db, (query) => String(query.detail).includes("insert into platform.private_connector_applications"), () =>
        removePrivateConnector(people.sam.db, people.sam.identity, namespace))
      const refused = await refusal(setConnectorApplication(removing, identity, { connector: key, client_id: application.clientId, client_secret: application.clientSecret, bound_to: ERP_BINDING }))
      expect([refused.code, refused.message]).toEqual(["conflict", "ERP was removed meanwhile: nothing was saved."])
      expect(await fx.admin`select 1 from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id where c.name = ${key}`).toHaveLength(0)
      await publish(erpConsentDefinition({}, namespace))
      expect(await applicationOf(key)).toMatchObject({ state: "missing" })
    }
  })

  it("should let an administrator remove the application of a connector that takes a key again", async () => {
    const { namespace, key } = await ready()
    await publish(erpDefinition(namespace))
    const removed = await gate("ada", "DELETE", `admin/connector-applications/${key}`)
    expect([removed.status, (await removed.json()).data]).toEqual([200, { application: null }])
    expect(await fx.admin`select 1 from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id where c.name = ${key}`).toHaveLength(0)
    expect((await gate("ada", "DELETE", `admin/connector-applications/${key}`)).status).toBe(404)
  })

  // ------------------------------------------------------------ Connexion, appel, renouvellement

  it("should connect, call and renew: the account under the connector's key and binding, the resource in the three requests, the refresh token rotated, the same account connected again", async () => {
    const { namespace, key } = await ready()
    const { status, url } = await start("lea", key)
    const asked = new URL(url)
    expect([status, asked.origin + asked.pathname]).toEqual([200, ERP_OAUTH.authorize])
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      client_id: application.clientId,
      redirect_uri: `${originOf("lea")}/api/platform/connector-consent/private-callback/${key}`,
      resource: ERP_OAUTH.api,
      code_challenge_method: "S256",
    })
    expect(url).not.toContain(application.clientSecret)
    expect(await consentsOf(key)).toEqual([{ secret_origin: ERP_BINDING, client_id: application.clientId }])

    const label = `${mail("lea")} (${namespace})`
    expect(await back("lea", redirectOf(url), provider.authorize(url, mail("lea")))).toEqual({ consent: "connected", account: label })
    const [account] = await accountsOf(key)
    expect(account).toMatchObject({ label, status: "active", owner_kind: "user", secret_origin: ERP_BINDING, granted_scopes: ["produits.read", "openid"] })

    const result = await callAs("lea", namespace)
    expect(result.data).toMatchObject({ account: { id: account.id }, result: { items: PRODUCTS } })
    expect(net.wire.requests.at(-1)).toMatchObject({ url: `${ERP_OAUTH.api}/produits?q=chaise`, headers: { authorization: `Bearer ${provider.latest()[0]}` } })

    const [, firstRefresh] = provider.latest()
    await expire(key)
    await callAs("lea", namespace)
    const exchanges = sentTo(ERP_OAUTH.token).map(formOf)
    expect(exchanges.map((form) => [form.get("grant_type"), form.get("resource"), form.get("client_id")])).toEqual([
      ["authorization_code", ERP_OAUTH.api, application.clientId],
      ["refresh_token", ERP_OAUTH.api, application.clientId],
    ])
    expect(exchanges[1].get("refresh_token")).toBe(firstRefresh)
    await expire(key)
    await callAs("lea", namespace)
    expect(sentTo(ERP_OAUTH.token).map(formOf).at(-1)?.get("refresh_token")).not.toBe(firstRefresh)

    expect(await connect("lea", key)).toEqual({ consent: "connected", account: label })
    expect((await accountsOf(key)).map((row) => row.id)).toEqual([account.id])
    // Rien du secret ni des jetons au journal.
    const journal = JSON.stringify(await fx.admin`select to_jsonb(j) as line from platform.journal j where org_id = ${o.org.id}`)
    for (const value of [application.clientSecret, application.clientId, ...provider.issued()]) expect(journal).not.toContain(value)
  })

  it("should ask to connect again once the application was replaced by another client, never presenting the former refresh token twice", async () => {
    const { namespace, key } = await ready()
    await connect("lea", key)
    const next = drawApplication()
    provider.replaceApplication(next)
    await register(key, next)
    await expire(key)
    const refused = await refusal(callAs("lea", namespace))
    expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", "reconnect"])
    expect(formOf(sentTo(ERP_OAUTH.token).at(-1)!).get("client_id")).toBe(next.clientId)
    expect((await accountsOf(key)).map((row) => row.status)).toEqual(["error"])
    await connect("lea", key)
    expect((await callAs("lea", namespace)).data).toMatchObject({ result: { items: PRODUCTS } })
    const logged = said()
    for (const value of [next.clientId, next.clientSecret]) expect(logged).not.toContain(value)
  })

  it("should name the check an administrator has to do when the third party refuses the application", async () => {
    const { key } = await ready()
    provider.replaceApplication(drawApplication())
    const { url } = await start("lea", key)
    expect(await back("lea", redirectOf(url), provider.authorize(url, mail("lea")))).toEqual({ consent: "failed", reason: "upstream_error" })
    expect(await accountsOf(key)).toEqual([])
  })

  // ------------------------------------------------------------ Sans application qui serve

  it("should start nothing without an application, or with one entered for other addresses, and name the administrators and the screen", async () => {
    const namespace = newNamespace()
    const key = await publish(erpConsentDefinition({}, namespace))
    const screen = `${originOf("lea")}/admin/connectors`
    const check = async (reason: "application_missing" | "application_stale") => {
      const { db, identity } = people.lea
      const refused = await refusal(startConnectorConsent(db, identity, { connector: key }, { origin: originOf("lea") }))
      expect([refused.code, refused.details]).toEqual(["not_enabled", expect.objectContaining({ reason, url: screen, administrators: [{ name: expect.any(String) }] })])
      expect((await start("lea", key)).url).toBe("")
      expect([await consentsOf(key), net.wire.requests]).toEqual([[], []])
      // L'appel, `connector.connect` et la page de connexion disent la même chose.
      const call = await refusal(callAs("lea", namespace))
      expect([call.code, call.details?.reason, call.details?.gesture, call.details?.url]).toEqual(["not_enabled", reason, "admin_application", screen])
      expect(call.message).toContain("never in this conversation")
      const plan = await runCall(
        { db, identity, ctxCode: null, origin: originOf("lea"), activeConnectors: () => loadOpenConnectors(db, identity.org.id) },
        { function: "connector.connect", arguments: { connector: key } },
      )
      expect(plan.data.result).toMatchObject({ reason, url: screen, gesture: "admin_application" })
      const step = await connectionStep(db, identity, { connector: key }, { origin: originOf("lea") })
      expect(step).toMatchObject({ kind: "authorize", application: { state: reason === "application_missing" ? "missing" : "stale", url: screen, administrators: [{ name: expect.any(String) }] } })
    }
    await check("application_missing")
    await register(key)
    await publish(erpConsentDefinition({ auth: { authorize_url: "https://login2.exemple.test/authorize" } }, namespace))
    await check("application_stale")
  })

  it("should refuse a call once the application is removed, sending nothing, and serve again once it is back", async () => {
    const { namespace, key } = await ready()
    await connect("lea", key)
    expect((await gate("ada", "DELETE", `admin/connector-applications/${key}`)).status).toBe(200)
    const before = net.wire.requests.length
    const refused = await refusal(callAs("lea", namespace))
    expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", "application_missing"])
    expect(net.wire.requests).toHaveLength(before)
    await register(key)
    expect((await callAs("lea", namespace)).data).toMatchObject({ result: { items: PRODUCTS } })
  })

  // ------------------------------------------------------------ Changements entre le départ et le retour, et après

  it("should not send the code when the token address or the client changed between the start and the return", async () => {
    const { namespace, key } = await ready()
    const moved = await start("lea", key)
    const granted = provider.authorize(moved.url, mail("lea"))
    await publish(erpConsentDefinition({ auth: { token_url: "https://auth2.exemple.test/token" } }, namespace))
    // Même ressaisie pour la nouvelle adresse, l'ancien départ ne s'y échange pas.
    await register(key)
    expect(await back("lea", redirectOf(moved.url), granted)).toEqual({ consent: "failed", reason: "definition_changed" })

    const swapped = await start("lea", key)
    await register(key, drawApplication())
    expect(await back("lea", redirectOf(swapped.url), provider.authorize(swapped.url, mail("lea")))).toEqual({ consent: "failed", reason: "application_changed" })

    const removed = await start("lea", key)
    await gate("ada", "DELETE", `admin/connector-applications/${key}`)
    expect(await back("lea", redirectOf(removed.url), provider.authorize(removed.url, mail("lea")))).toEqual({ consent: "failed", reason: "application_missing" })
    expect([net.wire.requests, await accountsOf(key)]).toEqual([[], []])
  })

  it("should hold no request of a private connector that lacks its binding and client, by the database, then refuse it on return, sending nothing", async () => {
    const { key } = await ready()
    const { db, identity } = people.lea
    const state = drawn("state")
    const without = (sql: Parameters<Parameters<PlatformDb["tx"]>[0]>[0]) => sql`
      insert into platform.connector_consents (state_hash, org_id, user_id, connector, expires_at)
      values (${hashOf(state)}, ${identity.org.id}, ${identity.user.id}, ${key}, now() + interval '10 minutes')`
    await expect(db.tx(without)).rejects.toMatchObject({ code: "23514" })
    // Le service seul, comme si la contrainte manquait : la demande consommée revient sans ce que son départ a retenu.
    const { url } = await start("lea", key)
    const blanked = (value: unknown) => (Array.isArray(value) && value[0]?.client_id ? [{ ...value[0], secret_origin: null, client_id: null }] : value)
    const blank: PlatformDb = { tx: (fn, session) => db.tx(fn, session).then((value) => blanked(value) as typeof value) }
    const refused = await refusal(completeConnectorConsent(blank, identity, provider.authorize(url, mail("lea")), { origin: originOf("lea"), privateKey: key }))
    expect([refused.code, refused.message.startsWith("This connection request is unknown")]).toEqual(["invalid_arguments", true])
    expect([net.wire.requests, await accountsOf(key)]).toEqual([[], []])
  })

  it("should stop serving an account once an address changed, the sign-in page alone included, neither renewing nor calling", async () => {
    for (const auth of [{ authorize_url: "https://login2.exemple.test/authorize" }, { token_url: "https://auth2.exemple.test/token" }, { identity: { url: "https://id2.exemple.test/me", path: "email", scopes: ["openid"] } }]) {
      const { namespace, key } = await ready()
      await connect("ada", key)
      await expire(key)
      await publish(erpConsentDefinition({ auth }, namespace))
      expect((await applicationOf(key))?.state).toBe("stale")
      const before = net.wire.requests.length
      const unregistered = await refusal(callAs("ada", namespace))
      expect([unregistered.code, unregistered.details?.reason]).toEqual(["not_enabled", "application_stale"])
      // L'application ressaisie, le compte reste à reconnecter : son consentement valait pour les anciennes adresses.
      await register(key)
      const refused = await refusal(callAs("ada", namespace))
      expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", "reconnect"])
      expect(net.wire.requests).toHaveLength(before)
      const listed = await op("ada", "accounts", { connector: key })
      expect(listed.data).toEqual({ accounts: [expect.objectContaining({ status: "active", outdated: "origin" })] })
    }
  })

  it("should send nothing when the hosts of the API and of the token are swapped", async () => {
    const { namespace, key } = await ready({ connector: { base_url: "https://a.exemple.test/api" }, auth: { token_url: ERP_OAUTH.token } })
    await connect("lea", key)
    await publish(erpConsentDefinition({ connector: { base_url: "https://auth.exemple.test/api" }, auth: { token_url: "https://a.exemple.test/token" } }, namespace))
    const before = net.wire.requests.length
    expect((await applicationOf(key))?.state).toBe("stale")
    expect((await refusal(callAs("lea", namespace))).details?.reason).toBe("application_stale")
    expect(net.wire.requests).toHaveLength(before)
  })

  /**
   * `db` où `change` passe une fois, juste avant la première requête que `at` reconnaît : hors de la transaction de cette
   * requête, comme le geste d'une autre personne (`db.tx` reprendrait sinon la transaction ouverte, ou la refuserait).
   */
  const meanwhile = (db: PlatformDb, at: (query: SentQuery) => boolean, change: () => Promise<unknown>) => {
    let done = false
    const outside = AsyncLocalStorage.snapshot()
    return spyDb(db, {
      before: async (query) => {
        if (done || !at(query)) return
        done = true
        await outside(change)
      },
    }).db
  }
  /** La lecture du secret d'un compte à son ouverture, après celle de la fonction et de la résolution. */
  const opensAccount = (query: SentQuery) => String(query.detail).includes("secret_origin") && String(query.detail).includes("account_secret(")

  it("should send nothing when the version changes between the reading of the function and the opening of the account, for a consent and for a key", async () => {
    const consent = await ready()
    await connect("lea", consent.key)
    const moved = async () => {
      await publish(erpConsentDefinition({ connector: { base_url: "https://erp2.exemple.test/api" } }, consent.namespace))
      await register(consent.key)
      await connect("lea", consent.key)
    }
    let count = 0
    const db = meanwhile(people.lea.db, opensAccount, async () => {
      await moved()
      count = net.wire.requests.length
    })
    const refused = await refusal(callAs("lea", consent.namespace, { db }))
    expect([refused.code, count > 0, net.wire.requests.length - count]).toEqual([expect.stringMatching(/^(conflict|not_enabled)$/), true, 0])

    const namespace = newNamespace()
    const key = await publish(erpDefinition(namespace))
    const id = await keyedAccount(key, "org", "ERP Acme")
    const secret = drawn("key")
    const change = async () => {
      await publish({ ...erpDefinition(namespace), connector: { ...erpDefinition(namespace).connector, base_url: "https://erp2.exemple.test/api" } })
      await setAccountSecret(people.ada.db, people.ada.identity, { account_id: id, input: { secret: { token: secret } } })
    }
    const before = net.wire.requests.length
    const keyed = await refusal(callAs("ada", namespace, { db: meanwhile(people.ada.db, opensAccount, change) }))
    expect([keyed.code, net.wire.requests.length]).toEqual([expect.stringMatching(/^(conflict|not_enabled)$/), before])
    // Rappelée, la fonction neuve part avec la clé neuve, à la nouvelle adresse seule.
    await callAs("ada", namespace)
    expect(net.wire.requests.slice(before).map((request) => [request.url, request.headers["x-erp-key"]])).toEqual([["https://erp2.exemple.test/api/produits?q=chaise", secret]])
  })

  it("should send a secret only where it was entrusted, wherever in the call the version and the account change", async () => {
    // Le changement passe avant chacune des requêtes de l'appel, tour à tour : la fonction, le compte et l'application lus
    // sous deux versions ne doivent jamais mêler le secret de l'une et l'adresse de l'autre.
    const [here, there] = ["https://erp.exemple.test/api", "https://erp2.exemple.test/api"]
    const sweep = async (caller: Caller, namespace: string, put: (base: string) => Promise<string>) => {
      const outcomes = new Set<string>()
      for (let at = 0; ; at += 1) {
        const allowed = new Set([`${here} ${await put(here)}`])
        const before = net.wire.requests.length
        let [seen, sentBySetup] = [0, 0]
        const db = meanwhile(people[caller].db, () => (seen += 1) === at + 1, async () => {
          const from = net.wire.requests.length
          allowed.add(`${there} ${await put(there)}`)
          sentBySetup = net.wire.requests.length - from
        })
        const outcome = await callAs(caller, namespace, { db }).then(() => "done", (error: unknown) => (error instanceof PlatformError ? `${error.code} ${String(error.details?.reason)}` : String(error)))
        outcomes.add(outcome)
        const products = net.wire.requests.slice(before).filter((request) => request.url.includes("/produits"))
        for (const request of products) expect(allowed).toContain(`${request.url.split("/produits")[0]} ${request.headers["x-erp-key"] ?? request.headers.authorization}`)
        expect([at, outcome, products.length]).toEqual([at, outcome, outcome === "done" ? 1 : 0])
        expect(net.wire.requests.length - before - products.length).toBe(sentBySetup)
        if (seen <= at) break
        expect(at).toBeLessThan(80)
      }
      return [...outcomes].sort()
    }

    const keyed = newNamespace()
    const key = await publish(erpDefinition(keyed))
    const id = await keyedAccount(key, "org", "ERP balayé")
    const byKey = await sweep("ada", keyed, async (base) => {
      const secret = drawn("key")
      await savePrivateConnector(people.sam.db, people.sam.identity, { ...erpDefinition(keyed), connector: { ...erpDefinition(keyed).connector, base_url: base } })
      await setAccountSecret(people.ada.db, people.ada.identity, { account_id: id, input: { secret: { token: secret } } })
      return secret
    })
    expect(byKey).toEqual(["conflict definition_changed", "done", "not_enabled reconnect"])

    const consent = await ready()
    const byConsent = await sweep("lea", consent.namespace, async (base) => {
      await savePrivateConnector(people.sam.db, people.sam.identity, erpConsentDefinition({ connector: { base_url: base } }, consent.namespace))
      await register(consent.key)
      await connect("lea", consent.key)
      return `Bearer ${provider.latest()[0]}`
    })
    expect(byConsent).toEqual(["conflict definition_changed", "done", "not_enabled reconnect"])
  })

  it("should test an account under one version: its key never goes to the address of another, saved meanwhile", async () => {
    const namespace = newNamespace()
    const erp = erpDefinition(namespace)
    const probed = (base: string) => ({
      ...erp,
      connector: { ...erp.connector, base_url: base, probe: { function: "search_produits", non_empty: ["data"] } },
      functions: [{ ...erp.functions[0], input: { type: "object", additionalProperties: false, properties: { q: { type: "string" } } } }],
    })
    const [here, there] = ["https://erp.exemple.test/api", "https://erp2.exemple.test/api"]
    const key = await publish(probed(here))
    const id = await keyedAccount(key, "org", "ERP sondé")
    const put = async (base: string) => {
      const secret = drawn("key")
      await savePrivateConnector(people.sam.db, people.sam.identity, probed(base))
      await setAccountSecret(people.ada.db, people.ada.identity, { account_id: id, input: { secret: { token: secret } } })
      return secret
    }
    // Le changement passe avant chacune des requêtes de la sonde, tour à tour : aucune fenêtre n'est nommée, donc aucune oubliée.
    const used = new Set<string>()
    for (let at = 0; ; at += 1) {
      forgetRecentProbes()
      const allowed = [`${here} ${await put(here)}`]
      const before = net.wire.requests.length
      let seen = 0
      const db = meanwhile(people.ada.db, () => (seen += 1) === at + 1, async () => {
        allowed.push(`${there} ${await put(there)}`)
      })
      const healthy = await probeAccount(db, people.ada.identity, { account_id: id }, { origin: originOf("ada") }).then((probe) => probe.healthy, () => false)
      const sent = net.wire.requests.slice(before).map((request) => `${request.url.split("/produits")[0]} ${request.headers["x-erp-key"]}`)
      expect([at, sent.length]).toEqual([at, healthy ? 1 : 0])
      for (const pair of sent) {
        expect(allowed).toContain(pair)
        used.add(pair.split(" ")[0])
      }
      if (seen <= at) break
      expect([at < 40, allowed.length]).toEqual([true, 2])
    }
    // Les deux versions ont servi : le balayage a bien couvert l'avant et l'après.
    expect([...used].sort()).toEqual([there, here].sort())
  })

  it("should never send to the former address the tokens of an account connected again during a call, read again after a 401 or under the lock of its renewal", async () => {
    const reconnectElsewhere = async (namespace: string, key: string) => {
      await publish(erpConsentDefinition({ auth: { authorize_url: "https://login2.exemple.test/authorize" } }, namespace))
      await register(key)
      await connect("lea", key)
    }
    // Relu : l'appel parti sous l'ancienne définition reçoit un 401 après la reconnexion.
    const first = await ready()
    await connect("lea", first.key)
    const [asked, answer] = [deferred(), deferred()]
    let held = false
    net.wire.pause = async (request) => {
      if (held || !request.url.startsWith(`${ERP_OAUTH.api}/produits`)) return
      held = true
      asked.resolve()
      await answer.promise
      provider.unauthorizedOnce()
    }
    const running = refusal(callAs("lea", first.namespace))
    await asked.promise
    await reconnectElsewhere(first.namespace, first.key)
    const fresh = provider.latest()
    const before = net.wire.requests.length
    answer.resolve()
    const refused = await running
    expect([refused.code, refused.details?.reason]).toEqual(["conflict", "definition_changed"])
    expect(net.wire.requests).toHaveLength(before)
    expect((await accountsOf(first.key)).map((row) => row.status)).toEqual(["active"])
    expect((await callAs("lea", first.namespace)).data).toMatchObject({ result: { items: PRODUCTS } })
    expect(net.wire.requests.at(-1)?.headers.authorization).toBe(`Bearer ${fresh[0]}`)

    // Sous le verrou : le renouvellement attend derrière un autre échange pendant la reconnexion.
    const second = await ready()
    await connect("lea", second.key)
    const [{ id }] = await accountsOf(second.key)
    await expire(second.key)
    const [locked, release] = [deferred(), deferred()]
    const holding = fx.admin.begin(async (sql) => {
      await sql`select pg_catalog.pg_advisory_xact_lock(${TOKEN_EXCHANGE_LOCK}, pg_catalog.hashtext(${id}::text))`
      locked.resolve()
      await release.promise
    })
    await locked.promise
    const waiting = refusal(callAs("lea", second.namespace))
    expect(await waitsForExchange()).toBe(true)
    await reconnectElsewhere(second.namespace, second.key)
    const sent = net.wire.requests.length
    release.resolve()
    await holding
    const late = await waiting
    expect([late.code, late.details?.reason, net.wire.requests.length]).toEqual(["conflict", "definition_changed", sent])
  })

  it("should read the application again under the lock of a renewal: replaced meanwhile, the new client is sent, never the former; removed, nothing", async () => {
    const { namespace, key } = await ready()
    await connect("lea", key)
    const [{ id }] = await accountsOf(key)
    const during = async (change: () => Promise<unknown>, run: () => Promise<unknown>) => {
      await expire(key)
      const [locked, release] = [deferred(), deferred()]
      const holding = fx.admin.begin(async (sql) => {
        await sql`select pg_catalog.pg_advisory_xact_lock(${TOKEN_EXCHANGE_LOCK}, pg_catalog.hashtext(${id}::text))`
        locked.resolve()
        await release.promise
      })
      await locked.promise
      const running = run().then((value) => value, (error: unknown) => error)
      expect(await waitsForExchange()).toBe(true)
      await change()
      release.resolve()
      await holding
      return running
    }
    const next = drawApplication()
    const before = sentTo(ERP_OAUTH.token).length
    // Le tiers admet encore les deux clients : seul ce qui part est jugé.
    await during(() => register(key, next), () => callAs("lea", namespace))
    expect(sentTo(ERP_OAUTH.token).slice(before).map((request) => formOf(request).get("client_id"))).toEqual([next.clientId])

    await register(key)
    await connect("lea", key)
    const sent = net.wire.requests.length
    const refused = await during(() => gate("ada", "DELETE", `admin/connector-applications/${key}`), () => callAs("lea", namespace))
    expect([(refused as PlatformError).code, (refused as PlatformError).details?.reason, net.wire.requests.length]).toEqual(["not_enabled", "application_missing", sent])
  })

  it("should renew the accounts of the private connectors of an organisation one at a time, the others served meanwhile and after", async () => {
    const [one, two] = [await ready(), await ready()]
    for (const { key } of [one, two]) {
      await connect("lea", key)
      await expire(key)
    }
    const [asked, answer] = [deferred(), deferred()]
    let held = false
    net.wire.pause = async (request) => {
      if (held || request.url !== ERP_OAUTH.token) return
      held = true
      asked.resolve()
      await answer.promise
    }
    const before = sentTo(ERP_OAUTH.token).length
    const first = callAs("lea", one.namespace)
    await asked.promise
    const second = callAs("lea", two.namespace)
    expect([await waitsForExchange(), exchangePlaces()]).toEqual([true, { taken: 1, waiting: 1 }])
    const during = sentTo(ERP_OAUTH.token).length - before
    answer.resolve()
    for (const served of await Promise.all([first, second])) expect(served.data).toMatchObject({ result: { items: PRODUCTS } })
    expect([during, sentTo(ERP_OAUTH.token).length - before, exchangePlaces()]).toEqual([1, 2, { taken: 0, waiting: 0 }])
  })

  // ------------------------------------------------------------ Adresses internes, adresses de retour, isolement

  it("should refuse an internal address for the code, the identity and the renewal, sending nothing there", async () => {
    const { namespace, key } = await ready()
    for (const host of ["auth.exemple.test", "id.exemple.test"]) {
      net.wire.addresses = { [host]: "10.0.0.7" }
      const { url } = await start("lea", key)
      expect(await back("lea", redirectOf(url), provider.authorize(url, mail("lea")))).toEqual({ consent: "failed", reason: "not_enabled" })
      expect(net.wire.requests.filter((request) => new URL(request.url).host === host)).toEqual([])
      expect(await accountsOf(key)).toEqual([])
    }
    net.wire.addresses = {}
    await connect("lea", key)
    await expire(key)
    net.wire.addresses = { "auth.exemple.test": "169.254.169.254" }
    const before = net.wire.requests.length
    const refused = await refusal(callAs("lea", namespace))
    expect([refused.code, net.wire.requests.length]).toEqual(["not_enabled", before])
    expect((await accountsOf(key)).map((row) => row.status)).toEqual(["active"])
  })

  it("should exchange a code only when it came back by the return address of its own connector, at the organisation's address", async () => {
    const instance = `t${hex(4)}`
    await fx.admin`insert into platform.connectors (name, label) values (${instance}, 'Crm')`
    registerConnectors([consentConnector(instance)], { oauthApplications: { [instance]: TEST_APPLICATION } })
    try {
      await fx.addActivation(o.org.id, instance)
      const [one, two] = [await ready(), await ready()]
      const consent = `${originOf("lea")}/api/platform/connector-consent`
      const cases: [string, string][] = [
        [one.key, `${consent}/callback`],
        [one.key, `${consent}/private-callback/${two.key}`],
        [one.key, `${consent}/private-callback/custom_zzzzzzzz`],
        [instance, `${consent}/private-callback/${one.key}`],
      ]
      for (const [connector, address] of cases) {
        const { url } = await start("lea", connector)
        expect(await back("lea", address, provider.authorize(url, mail("lea")))).toEqual({ consent: "failed", reason: "invalid_arguments" })
        // La demande est consommée : revenir ensuite par la bonne adresse ne l'échange pas non plus.
        expect(await back("lea", redirectOf(url), { state: stateIn(url), code: "x" })).toMatchObject({ consent: "failed", reason: "invalid_arguments" })
      }
      expect([net.wire.requests, await accountsOf(one.key), await accountsOf(instance)]).toEqual([[], [], []])
      // Sous l'adresse des connecteurs de l'instance, aucune adresse d'un privé : un tiers qui admet les sous-chemins y enverrait un code.
      expect((await gate("lea", "GET", `connector-consent/callback/${one.key}?state=x&code=x`)).status).toBe(404)
      // Une clé qui n'en est pas une ne va jamais au log : elle vient de la requête.
      const { url } = await start("lea", one.key)
      await back("lea", `${consent}/private-callback/x%0A[platform]%20FORGED`, provider.authorize(url, mail("lea")))
      expect([said().includes("came back by an unknown address"), said().includes("FORGED")]).toEqual([true, false])
    } finally {
      registerConnectors([])
      await fx.admin`delete from platform.connector_consents where connector = ${instance}`
      await fx.admin`delete from platform.connector_activations where connector = ${instance}`
      await fx.admin`delete from platform.connectors where name = ${instance}`
    }
  })

  it("should give each private connector its own common return address, which sends back with the same key only", async () => {
    const instance = `t${hex(4)}`
    const common = `https://consent-${hex(3)}.example.test`
    await fx.admin`insert into platform.connectors (name, label) values (${instance}, 'Crm')`
    registerConnectors([consentConnector(instance)], { oauthApplications: { [instance]: TEST_APPLICATION }, consentReturnOrigin: common })
    const returnOf = (path: string, query: Record<string, string>) =>
      handlePlateforme(new Request(`${common}/api/platform/connector-consent/${path}?${new URLSearchParams(query).toString()}`), { accessToken: null, host: new URL(common).host, verifyToken: fx.verifyToken, defer: () => {} })
    try {
      await fx.addActivation(o.org.id, instance)
      const [one, two] = [await ready(), await ready()]
      expect((await applicationOf(one.key))?.redirectUri).toBe(`${common}/api/platform/connector-consent/private-return/${one.key}`)
      const { url } = await start("lea", one.key)
      expect(redirectOf(url)).toBe(`${common}/api/platform/connector-consent/private-return/${one.key}`)
      const granted = provider.authorize(url, mail("lea"))
      for (const path of ["return", `private-return/${two.key}`, "private-return/custom_zzzzzzzz"]) {
        const refused = await returnOf(path, granted)
        expect([path, refused.status, refused.headers.get("location")]).toEqual([path, 400, null])
      }
      // Sous l'adresse commune des connecteurs de l'instance, rien ne répond pour un privé sans session.
      expect((await returnOf(`return/${one.key}`, granted)).status).toBe(401)
      const sent = await returnOf(`private-return/${one.key}`, granted)
      const location = new URL(sent.headers.get("location") ?? "")
      expect([sent.status, location.origin, location.pathname]).toEqual([302, originOf("lea"), `/api/platform/connector-consent/private-callback/${one.key}`])
      expect(await back("lea", location.toString(), Object.fromEntries(location.searchParams))).toEqual({ consent: "connected", account: `${mail("lea")} (${one.namespace})` })
      expect(formOf(sentTo(ERP_OAUTH.token)[0]).get("redirect_uri")).toBe(redirectOf(url))

      // Un connecteur de l'instance garde l'adresse sans clé ; à celle d'un privé, sa demande n'est pas retrouvée.
      const shared = await start("lea", instance)
      expect(redirectOf(shared.url)).toBe(`${common}/api/platform/connector-consent/return`)
      const query = { state: stateIn(shared.url), code: "x" }
      expect((await returnOf(`private-return/${one.key}`, query)).status).toBe(400)
      expect((await returnOf("return", query)).headers.get("location")).toContain(`${originOf("lea")}/api/platform/connector-consent/callback?`)
    } finally {
      registerConnectors([])
      await fx.admin`delete from platform.connector_consents where connector = ${instance}`
      await fx.admin`delete from platform.connector_activations where connector = ${instance}`
      await fx.admin`delete from platform.connectors where name = ${instance}`
    }
  })

  it("should keep apart two organisations that serve the same namespace, and refuse a state replayed or started by someone else", async () => {
    const { namespace, key } = await ready()
    const otherStaff = { ...people.sam, identity: await resolveIdentity(people.sam.db, other.host, { userId: people.sam.id, email: people.sam.identity.user.email ?? "" }) }
    const theirs = await savePrivateConnector(otherStaff.db, otherStaff.identity, erpConsentDefinition({}, namespace))
    if (theirs.kind !== "saved") throw new Error("their connector was not saved")
    const theirKey = theirs.view.key
    // Leur application n'est pas posée : celle d'Acme ne sert pas la leur.
    expect(await applicationsOf("ola")).toEqual([expect.objectContaining({ connector: theirKey, state: "missing", clientId: null })])
    expect((await start("ola", theirKey)).url).toBe("")
    expect((await start("ola", key)).url).toBe("")
    await connect("lea", key)
    const refused = await refusal(callAs("ola", namespace))
    expect([refused.details?.reason, refused.message.includes(mail("lea"))]).toEqual(["application_missing", false])

    const { url } = await start("lea", key)
    const granted = provider.authorize(url, mail("lea"))
    const before = net.wire.requests.length
    expect(await back("claire", redirectOf(url), granted)).toEqual({ consent: "failed", reason: "invalid_arguments" })
    expect(await back("ola", redirectOf(url), granted)).toEqual({ consent: "failed", reason: "invalid_arguments" })
    expect(net.wire.requests).toHaveLength(before)
    expect(await back("lea", redirectOf(url), granted)).toMatchObject({ consent: "connected" })
    const once = net.wire.requests.length
    expect(await back("lea", redirectOf(url), granted)).toEqual({ consent: "failed", reason: "invalid_arguments" })
    expect(net.wire.requests).toHaveLength(once)
    expect(await fx.admin`select 1 from platform.connector_consents where state_hash = ${hashOf(stateIn(url))}`).toHaveLength(0)
  })

  // ------------------------------------------------------------ Le passage d'une clé à un consentement, et retour

  it("should put the keyed accounts aside when each person now connects their own, without ambiguity with the new one, and serve them again when the version comes back", async () => {
    const namespace = newNamespace()
    const key = await publish(erpDefinition(namespace))
    const mine = await keyedAccount(key, "user", "ERP Ada")
    const shared = await keyedAccount(key, "org", "ERP commun")
    // Un compte d'équipe jamais rempli ne doit pas rester choisi.
    const { db, identity } = people.ada
    const team = await createAccount(db, identity, { connector: key, owner_kind: "team", team_id: o.teams.ventes, label: "ERP Ventes", mode: "reel" })
    const before = await accountsOf(key)
    expect((await callAs("ada", namespace, { account: "ERP commun" })).data).toMatchObject({ account: { id: shared } })

    await publish(erpConsentDefinition({}, namespace))
    const sent = net.wire.requests.length
    const listed = await op("ada", "accounts", { connector: key })
    expect((listed.data as { accounts: { id: string; status: string; outdated?: string }[] }).accounts.map((account) => [account.id, account.outdated])).toEqual(expect.arrayContaining([[mine, "mode"], [shared, "mode"], [team.id, "mode"]]))
    expect((await connectorsWithUsableAccount(db, identity)).has(key)).toBe(false)
    expect((await refusal(callAs("ada", namespace))).details?.reason).toBe("application_missing")
    await register(key)
    const none = await refusal(callAs("ada", namespace))
    expect([none.code, none.details?.gesture, none.details?.url]).toEqual(["not_enabled", "oauth", `${originOf("ada")}/connect/${key}?space=me`])
    // Se connecter ouvre un autre compte : le refus ne demande pas de reconnecter celui-ci.
    expect([none.message.startsWith("Account « ERP Ada » no longer serves: the connector now connects by each person's own sign-in, no longer by a key."), none.message.includes("must be connected again")]).toEqual([true, false])
    const named = await refusal(callAs("ada", namespace, { account: "ERP commun" }))
    expect([named.code, named.message.includes("no longer by a key"), named.message.includes("/connect/")]).toEqual(["not_enabled", true, true])
    expect(net.wire.requests).toHaveLength(sent)
    // Rien n'est écrit sur les anciens comptes.
    expect(await accountsOf(key)).toEqual(before)

    await connect("ada", key)
    const label = `${mail("ada")} (${namespace})`
    expect((await callAs("ada", namespace)).data).toMatchObject({ account: { label } })
    expect((await connectorsWithUsableAccount(db, identity)).has(key)).toBe(true)

    // La version à clé reprise : les clés servent de nouveau sans geste, le compte du consentement est mis de côté.
    expect((await restorePrivateConnector(people.sam.db, people.sam.identity, namespace, 1)).kind).toBe("saved")
    expect((await callAs("ada", namespace, { account: "ERP Ada" })).data).toMatchObject({ account: { id: mine } })
    const aside = await refusal(callAs("ada", namespace, { account: label }))
    expect([aside.code, aside.message.includes("no longer a person's sign-in")]).toEqual(["not_enabled", true])
    expect((await accountsOf(key)).slice(0, 3)).toEqual(before)
  })

  it("should tell the platform team, before the save, what a change of mode or address does to accounts and application", async () => {
    const namespace = newNamespace()
    const recap = async (document: unknown) => (await PRIVATE_CONNECTOR_OPS.save_private_connector.run({ deps: { db: people.sam.db } as AdminDeps, identity: people.sam.identity, input: { org: o.org.slug, definition: JSON.stringify(document) }, ctx: "" })).text
    const created = await recap(erpConsentDefinition({}, namespace))
    expect(created).toContain("each person then connects their own account")
    expect(created).toContain("an administrator of the organisation must register its OAuth application in the Connectors screen")
    expect(created).toContain("token endpoint https://auth.exemple.test, sign-in page https://login.exemple.test, API https://erp.exemple.test, identity https://id.exemple.test")

    const key = await publish(erpDefinition(namespace))
    await keyedAccount(key, "org", "ERP récapitulé")
    const toConsent = await recap(erpConsentDefinition({}, namespace))
    expect(toConsent).toContain("The connector changes from a key (https://erp.exemple.test) to each person's own sign-in")
    expect(toConsent).toContain("1 account connected by a key will no longer serve (kept, they serve again if this version is taken back, except one its owner connects again under the same name: its key is replaced)")
    await publish(erpConsentDefinition({}, namespace))
    await register(key)
    await connect("ada", key)
    expect(await recap(erpConsentDefinition({ auth: { token_url: "https://auth2.exemple.test/token" } }, namespace))).toContain("The addresses change from token endpoint https://auth.exemple.test")
    expect(await recap(erpDefinition(namespace))).toContain("The connector changes from each person's own sign-in")
    const removal = await PRIVATE_CONNECTOR_OPS.remove_private_connector.run({ deps: { db: people.sam.db } as AdminDeps, identity: people.sam.identity, input: { org: o.org.slug, namespace }, ctx: "" })
    expect(removal.text).toContain("Its OAuth application, if it has one, is deleted")
    // Jamais la forme gardée en base, ni le client.
    for (const text of [created, toConsent, removal.text]) expect([text.includes("oauth2_user token="), text.includes(application.clientId)]).toEqual([false, false])
  })

  it("should tell the application step from the state of the application, not from a change of address", async () => {
    const recap = (op: keyof typeof PRIVATE_CONNECTOR_OPS, input: Record<string, unknown>) =>
      PRIVATE_CONNECTOR_OPS[op].run({ deps: { db: people.sam.db } as AdminDeps, identity: people.sam.identity, input: { org: o.org.slug, ...input }, ctx: "" })
    const saving = (document: unknown) => recap("save_private_connector", { definition: JSON.stringify(document) })
    const STEP = "must register its OAuth application"
    const { namespace, key } = await ready()
    const relabelled = erpConsentDefinition({ connector: { label: "ERP bis" } }, namespace)
    const same = await saving(relabelled)
    expect([same.text.includes(STEP), same.data]).toEqual([false, expect.objectContaining({ application: "ready" })])

    // Une version à clé, puis le retour : l'application conservée sert aussitôt, rien n'est à enregistrer.
    await publish(erpDefinition(namespace))
    const id = await keyedAccount(key, "org", "ERP repris")
    const back = await saving(erpConsentDefinition({}, namespace))
    expect([back.text.includes("The connector changes from a key"), back.text.includes(STEP)]).toEqual([true, false])
    // Reprendre une version le dit de même, avec les comptes mis de côté.
    const restored = await recap("restore_private_connector", { namespace, version: 1 })
    expect(restored.text).toContain("1 account connected by a key will no longer serve")
    expect([restored.text.includes(STEP), restored.data]).toEqual([false, expect.objectContaining({ namespace, version: 1, application: "ready", origin: expect.objectContaining({ accounts: 1, mode: { from: "key", to: "consent" } }) })])
    expect((await accountsOf(key)).map((row) => row.id)).toEqual([id])

    // Des adresses pour lesquelles l'application n'a pas été saisie : à enregistrer de nouveau.
    const moved = await saving(erpConsentDefinition({ auth: { token_url: "https://auth2.exemple.test/token" } }, namespace))
    expect([moved.text.includes(`${STEP} again`), moved.data]).toEqual([true, expect.objectContaining({ application: "stale" })])

    // Retiré, il a perdu son application : la même définition la redemande, sans qu'aucune adresse ait changé.
    await publish(erpConsentDefinition({}, namespace))
    await removePrivateConnector(people.sam.db, people.sam.identity, namespace)
    for (const reopened of [await saving(erpConsentDefinition({}, namespace)), await recap("restore_private_connector", { namespace, version: 1 })]) {
      expect(reopened.text).toContain(", removed)")
      expect([reopened.text.includes(STEP), reopened.data]).toEqual([true, expect.objectContaining({ application: "missing" })])
    }
  })

  it("should keep showing an administrator the application of a connector back to a key, until it is removed", async () => {
    const { namespace, key } = await ready()
    await publish(erpDefinition(namespace))
    expect(await applicationOf(key)).toEqual(expect.objectContaining({ state: "unused", clientId: application.clientId, sentTo: null, otherAddresses: [], redirectUri: null }))
    expect(await applicationOf(key, "lea")).toBeUndefined()
    const removed = await gate("ada", "DELETE", `admin/connector-applications/${key}`)
    expect([removed.status, await applicationOf(key)]).toEqual([200, undefined])
    expect(await fx.admin`select 1 from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id where c.name = ${key}`).toHaveLength(0)
  })

  it("should tell the platform team before saving that the token address changes on the same host, though nothing is to be entered again", async () => {
    const { namespace } = await ready()
    const recap = async (document: unknown) =>
      PRIVATE_CONNECTOR_OPS.save_private_connector.run({ deps: { db: people.sam.db } as AdminDeps, identity: people.sam.identity, input: { org: o.org.slug, definition: JSON.stringify(document) }, ctx: "" })
    const token = new URL(ERP_OAUTH.token)
    const next = `${token.origin}/v2${token.pathname}`
    const moved = await recap(erpConsentDefinition({ auth: { token_url: next } }, namespace))
    expect(moved.text).toContain(`The token address changes on the same host, from ${ERP_OAUTH.token} to ${next}`)
    expect(moved.data).toMatchObject({ token_address: { from: ERP_OAUTH.token, to: next }, application: "ready" })
    // Rien à signaler sans changement, ni quand l'hôte change : les comptes et l'application se redemandent alors.
    for (const [document, said] of [
      [erpConsentDefinition({ connector: { label: "ERP bis" } }, namespace), "Changed in the connector itself: label"],
      [erpConsentDefinition({ auth: { token_url: "https://auth2.exemple.test/token" } }, namespace), "The addresses change from"],
    ] as const) {
      const { text, data } = await recap(document)
      expect([text.includes(said), text.includes("The token address changes"), Object.hasOwn(data as object, "token_address")]).toEqual([true, false, false])
    }
  })

  it("should serve a new key once the connector takes one again, even on an account left in error by its sign-in", async () => {
    const { namespace, key } = await ready()
    await connect("ada", key)
    await expire(key)
    provider.revokeAll()
    await refusal(callAs("ada", namespace))
    const [failed] = await accountsOf(key)
    expect(failed.status).toBe("error")

    await publish(erpDefinition(namespace))
    const { db, identity } = people.ada
    // Sur un compte neuf, l'ancien ne gêne pas.
    const fresh = await keyedAccount(key, "org", "ERP neuf")
    expect((await callAs("ada", namespace)).data).toMatchObject({ account: { id: fresh } })
    // Sur l'ancien compte : sa clé posée, il sert, sans erreur ni droits d'avant.
    const secret = drawn("key")
    await setAccountSecret(db, identity, { account_id: failed.id, input: { secret: { token: secret } } })
    expect((await accountsOf(key)).find((row) => row.id === failed.id)).toMatchObject({ status: "active", status_reason: null, granted_scopes: null, token_ciphertext: null, secret_origin: "https://erp.exemple.test" })
    expect((await callAs("ada", namespace, { account: failed.label })).data).toMatchObject({ account: { id: failed.id } })
    expect(net.wire.requests.at(-1)?.headers["x-erp-key"]).toBe(secret)
    // L'application reste, et ne sert plus : l'écran ne la montre que pour la retirer.
    expect(await applicationOf(key)).toMatchObject({ state: "unused" })
  })

  it("should not count the accounts put aside against the limit of accounts per owner, in both directions", async () => {
    const limited = () => registerOrgLimits({ read: ({ id }) => (id === o.org.id ? { accounts_per_owner_max: 1 } : null) })
    const namespace = newNamespace()
    const key = await publish(erpDefinition(namespace))
    await keyedAccount(key, "user", "ERP plafond")
    limited()
    const { db, identity } = people.ada
    const full = await refusal(createAccount(db, identity, { connector: key, owner_kind: "user", label: "Une autre", mode: "reel" }))
    expect([full.code, full.details?.reason]).toEqual(["forbidden", "limit"])

    await publish(erpConsentDefinition({}, namespace))
    await register(key)
    expect(await connect("ada", key)).toMatchObject({ consent: "connected" })
    expect(await connect("ada", key, "ada.bis@contoso.test")).toEqual({ consent: "failed", reason: "forbidden" })

    // Dans l'autre sens : le compte du consentement ne tient pas la place d'une clé, la clé d'avant la bascule oui.
    await publish(erpDefinition(namespace))
    expect((await refusal(createAccount(db, identity, { connector: key, owner_kind: "user", label: "Une autre", mode: "reel" }))).details?.reason).toBe("limit")
    await fx.admin`delete from platform.accounts where connector = ${key} and label = 'ERP plafond'`
    expect(await createAccount(db, identity, { connector: key, owner_kind: "user", label: "Une autre", mode: "reel" })).toMatchObject({ label: "Une autre" })
  })

  it("should count again an account put aside once it is taken back, by a key or by a sign-in, under the limit of accounts per owner", async () => {
    const limited = () => registerOrgLimits({ read: ({ id }) => (id === o.org.id ? { accounts_per_owner_max: 1 } : null) })
    const { db, identity } = people.ada
    const keyOn = (id: string) => setAccountSecret(db, identity, { account_id: id, input: { secret: { token: drawn("key") } } })

    // D'un consentement à une clé : le compte à clé tient la place, l'ancien n'en reçoit pas une seconde.
    const { namespace, key } = await ready()
    await connect("ada", key)
    const [former] = await accountsOf(key)
    await publish(erpDefinition(namespace))
    limited()
    const fresh = await createAccount(db, identity, { connector: key, owner_kind: "user", label: "ERP à clé", mode: "reel" })
    const refused = await refusal(keyOn(former.id))
    expect([refused.code, refused.details?.reason]).toEqual(["forbidden", "limit"])
    expect((await accountsOf(key)).find((row) => row.id === former.id)).toEqual(former)
    // Le compte qui tient la place prend sa clé, et la place rendue laisse reprendre l'ancien.
    await keyOn(fresh.id)
    await fx.admin`delete from platform.accounts where id = ${fresh.id}`
    await keyOn(former.id)

    // D'une clé à un consentement : l'ancien compte, reconnecté sous le même nom, attend de même une place.
    await publish(erpConsentDefinition({}, namespace))
    expect(await connect("ada", key, "ada.bis@contoso.test")).toMatchObject({ consent: "connected" })
    const kept = (await accountsOf(key)).find((row) => row.id === former.id)
    expect(await connect("ada", key)).toEqual({ consent: "failed", reason: "forbidden" })
    expect((await accountsOf(key)).find((row) => row.id === former.id)).toEqual(kept)
    await fx.admin`delete from platform.accounts where connector = ${key} and id <> ${former.id}`
    expect(await connect("ada", key)).toMatchObject({ consent: "connected" })
    expect((await accountsOf(key)).map((row) => [row.id, row.secret_origin])).toEqual([[former.id, ERP_BINDING]])
    expect((await callAs("ada", namespace)).data).toMatchObject({ account: { id: former.id } })
  })

  it("should connect each person under the application the host gives, with nothing to enter, for its own connector and organisation only", async () => {
    const namespace = newNamespace()
    const document = erpConsentDefinition({}, namespace)
    const key = await publish(document)
    // Le même connecteur dans une autre organisation : sa clé est autre, l'application de l'hôte n'est pas pour lui.
    const foreign = await savePrivateConnector(people.sam.db, await resolveIdentity(people.sam.db, other.host, { userId: people.sam.id, email: people.sam.identity.user.email ?? "" }), document)
    if (foreign.kind !== "saved") throw new Error(`not saved (${JSON.stringify(foreign)})`)
    registerConnectors([], { privateOauthApplications: { [key]: { ...application, boundTo: ERP_BINDING } } })

    expect(await connect("lea", key)).toMatchObject({ consent: "connected" })
    expect((await callAs("lea", namespace)).data).toMatchObject({ result: { items: PRODUCTS } })
    await expire(key)
    await callAs("lea", namespace)
    expect(sentTo(ERP_OAUTH.token).map(formOf).map((form) => [form.get("grant_type"), form.get("client_id")])).toEqual([
      ["authorization_code", application.clientId],
      ["refresh_token", application.clientId],
    ])
    // Rien à l'écran, rien en base, et une saisie est refusée.
    expect(await applicationOf(key)).toBeUndefined()
    const entered = await gate("ada", "POST", `admin/connector-applications/${key}`, { client_id: "a", client_secret: randomUUID(), bound_to: ERP_BINDING })
    expect(entered.status).toBe(400)
    expect(await fx.admin`select 1 from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id where c.name = ${key}`).toHaveLength(0)

    // Ailleurs : ni servi sous cette clé, ni application pour le sien.
    expect(await start("ola", key)).toMatchObject({ status: 400, url: "" })
    expect((await gate("ola", "POST", `admin/connector-applications/${key}`, { client_id: "a", client_secret: randomUUID(), bound_to: ERP_BINDING })).status).toBe(404)
    expect((await start("ola", foreign.view.key)).error).toMatchObject({ code: "not_enabled", details: { reason: "application_missing" } })
  })

  it("should no longer send the host's application once an address changed, or once the connector is removed", async () => {
    const namespace = newNamespace()
    const key = await publish(erpConsentDefinition({}, namespace))
    registerConnectors([], { privateOauthApplications: { [key]: { ...application, boundTo: ERP_BINDING } } })
    await connect("lea", key)
    await publish(erpConsentDefinition({ auth: { authorize_url: "https://login2.exemple.test/authorize" } }, namespace))
    const before = net.wire.requests.length
    expect((await start("lea", key)).error).toMatchObject({ code: "not_enabled", details: { reason: "application_missing" } })
    await removePrivateConnector(people.sam.db, people.sam.identity, namespace)
    expect(await start("lea", key)).toMatchObject({ status: 400, url: "" })
    expect(net.wire.requests).toHaveLength(before)
  })

  it("should leave a connector of the instance as it was: its application given by the host, no binding kept, no application to enter", async () => {
    const instance = `t${hex(4)}`
    await fx.admin`insert into platform.connectors (name, label) values (${instance}, 'Crm')`
    registerConnectors([consentConnector(instance)], { oauthApplications: { [instance]: TEST_APPLICATION } })
    try {
      await fx.addActivation(o.org.id, instance)
      const { url } = await start("lea", instance)
      expect([redirectOf(url), new URL(url).searchParams.get("client_id")]).toEqual([`${originOf("lea")}/api/platform/connector-consent/callback`, TEST_APPLICATION.clientId])
      expect(await consentsOf(instance)).toEqual([{ secret_origin: null, client_id: null }])
      expect((await applicationsOf("ada")).some((item) => item.connector === instance)).toBe(false)
      const refused = await gate("ada", "POST", `admin/connector-applications/${instance}`, { client_id: "a", client_secret: randomUUID(), bound_to: ERP_BINDING })
      expect(refused.status).toBe(404)
      const forms = await orgConnectorAccountForms(people.ada.db, people.ada.identity)
      expect(forms.find((form) => form.connector === instance)).not.toHaveProperty("application")
    } finally {
      registerConnectors([])
      await fx.admin`delete from platform.connector_consents where connector = ${instance}`
      await fx.admin`delete from platform.connector_activations where connector = ${instance}`
      await fx.admin`delete from platform.connectors where name = ${instance}`
    }
  })
})
