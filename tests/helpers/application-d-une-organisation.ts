// Le montage des suites de l'application OAuth d'une organisation (`application-oauth-d-une-organisation.md`) : deux
// connecteurs d'un même tiers, « sur ouverture », un troisième du même tiers toujours ouvert, l'application de l'hôte et
// celles des organisations chez un fournisseur simulé (`oauth-projects.ts`), deux organisations, l'équipe plateforme qui
// ouvre, une administratrice qui saisit, des personnes dans le domaine et une hors du domaine. Les gestes passent par les
// vrais services et la vraie porte. Aucun réseau, aucun nom d'un vrai tiers ; secrets tirés à l'exécution.
import { randomBytes } from "crypto"
import { expect, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { callFunction, setOrgOauthApplication } from "@otomata_tech/oto_platform/server"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { openConnector } from "../../packages/plateforme/server/connectors/opening-changes"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { REVOKE_URL, revocableConsentConnector, TERMS } from "../factories/described-connector"
import { oauthProjects, projectOf } from "./oauth-projects"
import { hex } from "./plateforme"
import { createLocalFixtures } from "./session-locale"
import { testAdminSql, type SqlReferenceOrg } from "./sql"

export const VERSION = "20261231133000"
export const PROVIDER = "tiers"
/** Le domaine des personnes de test (`createUser`) : celui de l'ouverture. */
export const DOMAIN = "example.invalid"
export const TOKEN_URL = "https://login.crm.example.test/token"

/** Les adresses que l'administratrice relit avant de saisir. */
export const BOUND_TO = `token=${TOKEN_URL} authorize=https://login.crm.example.test/authorize revoke=${REVOKE_URL}`

export type Person = { db: PlatformDb; identity: Identity; token: string; host: string; email: string }
export type Client = { clientId: string; clientSecret: string }

/** Un client du projet `project`, son secret tiré. */
export const clientOf = (project: string): Client => ({ clientId: `${project}-${hex(4)}`, clientSecret: `s-${randomBytes(12).toString("hex")}` })

/** Le connecteur de test, et une fonction en tâche de fond. */
function connector(name: string, clientAuth: "none" | "body"): ConnectorView {
  const base = revocableConsentConnector(name)
  const [first] = base.functions
  const prepare = { ...first, name: `${name}.prepare`, class: "read" as const, act: false, schema: { type: "object" as const, additionalProperties: false as const, properties: {} }, examples: [{ title: "One call", input: {} }], refusals: [], request: { method: "GET" as const, path: "/contacts", pathParams: [], query: {}, body: {}, headers: {} }, timeoutMs: 6_000, background: true }
  const auth = base.auth as unknown as { revoke: object }
  return { ...base, terms: TERMS, auth: { ...auth, revoke: { ...auth.revoke, clientAuth } } as unknown as ConnectorView["auth"], functions: [...base.functions, prepare as unknown as ConnectorView["functions"][number]] }
}

/** `reserved` : des connecteurs « sur ouverture » de plus, au nom fixé (ceux que la base ferme à l'équipe plateforme). */
export async function applicationsSetup({ clientAuth = "none" as "none" | "body", reserved = [] as string[] } = {}) {
  const [CALENDAR, DRIVE, ALWAYS] = [1, 2, 3].map(() => `t${hex(4)}`)
  const NAMES = [CALENDAR, DRIVE, ALWAYS, ...reserved]
  const hostClient = clientOf("900")
  const savedKey = process.env.PLATFORM_VAULT_KEY
  process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
  const fx = createLocalFixtures()
  const admin = testAdminSql()

  const family = { label: "Tiers", connectors: NAMES, domainClaim: "hd", revocationGroup: (clientId: string) => (/^\d+-[0-9a-z]+$/.test(clientId) ? projectOf(clientId) : null) }
  const register = (options: Parameters<typeof registerConnectors>[1] = {}) =>
    registerConnectors(NAMES.map((name) => connector(name, clientAuth)), {
      oauthApplications: Object.fromEntries(NAMES.map((name) => [name, { ...hostClient, revocationGroup: projectOf(hostClient.clientId), name: "Host assistant", provider: "Tiers" }])),
      backgroundRunner: "process",
      onOpening: [CALENDAR, DRIVE, ...reserved],
      orgApplications: { [PROVIDER]: family },
      ...options,
    })
  register()
  for (const name of NAMES) await admin`insert into platform.connectors (name, label) values (${name}, 'Crm') on conflict (name) do nothing`

  const as = async (org: { host: string }, user: { id: string; email: string; name?: string | null }): Promise<Person> => {
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }), token: (await fx.sessionFor(user)).accessToken, host: org.host, email: user.email }
  }
  const staffUser = await fx.createUser({ fullName: "Sol Équipe" })
  await fx.makeStaff(staffUser.id)

  /** Une organisation de référence, l'équipe plateforme avec un accès en cours, et une membre d'un autre domaine. */
  async function organisation() {
    const org: SqlReferenceOrg = await fx.buildReferenceOrg()
    await fx.grantPlatformAccess(org.org.id, staffUser.id, staffUser.id)
    const guest = await fx.createUser({ fullName: "Gil Invité", email: `g-${hex(4)}@partner.test` })
    await fx.addMember(org.org.id, guest.id)
    const [staff, ada, lea, claire, outsider] = [await as(org, staffUser), await as(org, org.people.ada), await as(org, org.people.lea), await as(org, org.people.claire), await as(org, guest)]
    return { org, staff, ada, lea, claire, outsider }
  }

  let provider: ReturnType<typeof oauthProjects>
  let logged: () => string
  /** Un tiers neuf et des logs relevés, avant chaque essai. */
  function fresh() {
    provider = oauthProjects({
      tokenUrl: TOKEN_URL,
      revokeUrl: REVOKE_URL,
      scope: "offline_access contacts.read openid",
      resources: (url, who) => (url.startsWith("https://crm.example.test/v2/contacts") ? { items: [], has_more: false } : { sub: `id-${who}`, email: who }),
    })
    provider.know(hostClient)
    vi.stubGlobal("fetch", provider.fetcher)
    const spies = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
    logged = () => JSON.stringify(spies.flatMap((spy) => spy.mock.calls))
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
  const start = async (person: Person, name: string) => (await (await gate(person, "POST", "connector-consent", { connector: name })).json()) as { data?: { url: string }; error?: { code: string; message: string; details?: Record<string, unknown> } }
  /** Le retour du tiers ; rend ce que l'écran en lit (`connected`, ou la raison). */
  async function comeBack(person: Person, url: string, who: string): Promise<string | null> {
    const { code, state } = provider.authorize(url, who)
    const back = await gate(person, "GET", `connector-consent/callback?${new URLSearchParams({ code, state }).toString()}`)
    return new URL(back.headers.get("location") ?? "").searchParams.get("consent")
  }

  type AccountState = { id: string; label: string; status: string; provider_grant: string | null; application_id: string | null; secret_ciphertext: string | null; token_ciphertext: string | null }
  const accountsOf = (person: Person, name: string) => admin<AccountState[]>`
    select id, label, status, provider_grant, application_id, secret_ciphertext, token_ciphertext from platform.accounts
     where org_id = ${person.identity.org.id} and connector = ${name} and owner_user_id = ${person.identity.user.id} order by created_at`

  /** La personne connecte le compte `who` du tiers ; rend le compte rangé. */
  async function connect(person: Person, name: string, who = person.email): Promise<AccountState> {
    const started = await start(person, name)
    if (!started.data) throw new Error(`consent not started: ${JSON.stringify(started.error)}`)
    expect(await comeBack(person, started.data.url, who)).toBe("connected")
    // Le dernier écrit : une reconnexion garde son compte.
    const [found] = await admin<AccountState[]>`
      select id, label, status, provider_grant, application_id, secret_ciphertext, token_ciphertext from platform.accounts
       where org_id = ${person.identity.org.id} and connector = ${name} and owner_user_id = ${person.identity.user.id} order by secret_updated_at desc limit 1`
    return found
  }

  const openTo = (staff: Person, name: string, application: "host" | "org", domains = [DOMAIN]) => openConnector(staff.db, staff.identity, { connector: name, application, ...(application === "org" ? { domains } : {}) })
  /** Une administratrice pose l'application de son organisation ; le tiers la connaît. */
  async function setApplication(ada: Person, client: Client) {
    provider.know(client)
    await setOrgOauthApplication(ada.db, ada.identity, { provider: PROVIDER, client_id: client.clientId, client_secret: client.clientSecret, bound_to: BOUND_TO })
    return client
  }

  return {
    CALENDAR,
    DRIVE,
    ALWAYS,
    NAMES,
    hostClient,
    fx,
    admin,
    staffUser,
    register,
    family,
    organisation,
    fresh,
    provider: () => provider,
    logged: () => logged(),
    gate,
    start,
    comeBack,
    connect,
    accountsOf,
    openTo,
    setApplication,
    call: (person: Person, name: string, more: { account?: string; function?: string } = {}) =>
      callFunction(person.db, person.identity, { function: `${name}.${more.function ?? "list_contacts"}`, ...(more.account ? { account: more.account } : {}) }, { origin: `https://${person.host}` }),
    disconnect: async (person: Person, id: string) => (await gate(person, "DELETE", `admin/accounts/${id}/disconnection`)).status,
    revocations: () => provider.sent.filter((request) => request.url === REVOKE_URL).length,
    /** Vide ce que les essais ont rangé, l'application et l'ouverture comprises, dans les seules organisations de la suite. */
    async clear() {
      const orgs = (await admin<{ org_id: string }[]>`select org_id from platform.platform_grants where user_id = ${staffUser.id}`).map((row) => row.org_id)
      await admin`delete from platform.jobs where org_id = any(${orgs}::uuid[]) and function like any(${NAMES.map((name) => `${name}.%`)}::text[])`
      await admin`delete from platform.pending_revocations where org_id = any(${orgs}::uuid[]) and connector = any(${NAMES}::text[])`
      await admin`delete from platform.accounts where org_id = any(${orgs}::uuid[]) and connector = any(${NAMES}::text[])`
      await admin`delete from platform.connector_openings where org_id = any(${orgs}::uuid[]) and connector = any(${NAMES}::text[])`
      await admin`delete from platform.org_oauth_applications where provider = ${PROVIDER} and org_id = any(${orgs}::uuid[])`
    },
    async close() {
      registerConnectors([])
      if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
      else process.env.PLATFORM_VAULT_KEY = savedKey
      try {
        await fx.cleanup()
        await admin`delete from platform.connectors where name = any(${NAMES.filter((name) => !reserved.includes(name))}::text[])`
      } finally {
        await admin.end({ timeout: 5 })
      }
    },
  }
}

export type ApplicationsSetup = Awaited<ReturnType<typeof applicationsSetup>>
export type Organisation = Awaited<ReturnType<ApplicationsSetup["organisation"]>>
