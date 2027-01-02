// Le montage de la suite de l'adresse de connexion (`application-oauth-d-une-organisation.md` § L'adresse de connexion) : un
// connecteur dont chaque organisation a son hôte chez le tiers, une organisation qui a saisi son application et son adresse,
// des personnes dans le domaine. Le tiers répond hôte par hôte sur le réseau simulé du transport gardé
// (`private-connector-wire.ts`) ; un `fetch` ordinaire échoue. Aucun réseau ; secrets et jetons tirés à l'exécution.
import { randomBytes } from "crypto"
import { vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { callFunction, setOrgOauthApplication } from "@otomata_tech/oto_platform/server"
import { completeConnectorConsent, startConnectorConsent } from "../../packages/plateforme/server/connectors/consent"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { openConnector } from "../../packages/plateforme/server/connectors/opening-changes"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { addressedConsentConnector, TERMS } from "../factories/described-connector"
import { clientOf, DOMAIN, type Client, type Person } from "./application-d-une-organisation"
import { hex } from "./plateforme"
import type { Wire, WireRequest } from "./private-connector-wire"
import { createLocalFixtures } from "./session-locale"
import { testAdminSql } from "./sql"

export const ADDRESSED = "adresse"
export const ACME = "https://acme.my.salesforce.com"
export const SANDBOX = "https://acme--essai.sandbox.my.salesforce.com"
/** Ce que l'administratrice relit : les adresses du tiers, l'adresse à saisir à leur tête. */
export const ADDRESSED_BOUND_TO = "token={login_url}/services/oauth2/token authorize={login_url}/services/oauth2/authorize revoke={login_url}/services/oauth2/revoke identity={login_url}/services/oauth2/userinfo"

type Answer = ReturnType<Wire["answer"]>
/** Ce que le tiers dit à chaque hôte ; `instance` absent (`undefined`) : la réponse de jeton n'en porte pas. */
type Said = { organization: unknown; onCode: unknown; onRenewal: unknown }

const drawn = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`
export const hostOf = ({ url }: WireRequest) => new URL(url).origin
export const pathOf = ({ url }: WireRequest) => new URL(url).pathname

/** Le tiers simulé : une organisation par hôte, des jetons qui ne valent qu'à l'hôte et au client qui les a rendus. */
function addressedProvider() {
  const said: Record<string, Said> = Object.fromEntries([ACME, SANDBOX].map((origin) => [origin, { organization: `org-${hex(4)}`, onCode: origin, onRenewal: `${origin}/` }]))
  const [codes, refresh, access] = [new Map<string, string>(), new Map<string, string>(), new Map<string, string>()]
  const state = { revocation: 200, subject: "id", override: null as ((request: WireRequest) => Answer | null) | null }
  const token = (origin: string, form: URLSearchParams): Answer => {
    const code = form.get("grant_type") === "authorization_code"
    const [from, given] = code ? [codes, form.get("code") ?? ""] : [refresh, form.get("refresh_token") ?? ""]
    const who = from.get(given)
    if (who === undefined) return { status: 400, body: { error: "invalid_grant" } }
    from.delete(given)
    const [accessToken, refreshToken] = [drawn("at"), drawn("rt")]
    access.set(accessToken, who)
    refresh.set(refreshToken, who)
    const instance = code ? said[origin].onCode : said[origin].onRenewal
    return { status: 200, body: { access_token: accessToken, refresh_token: refreshToken, expires_in: 3600, scope: "offline_access contacts.read id", token_type: "Bearer", ...(instance === undefined ? {} : { instance_url: instance }) } }
  }
  const answer = (request: WireRequest): Answer => {
    const [origin, path] = [hostOf(request), pathOf(request)]
    const forced = state.override?.(request)
    if (forced) return forced
    if (!(origin in said)) return { status: 200, body: {} }
    if (path === "/services/oauth2/token") return token(origin, new URLSearchParams(request.body ?? ""))
    if (path === "/services/oauth2/revoke") return { status: state.revocation, body: {} }
    const who = access.get((request.headers.authorization ?? "").replace(/^Bearer /, ""))
    if (who === undefined) return { status: 401, body: { error: "unauthorized" } }
    const { organization } = said[origin]
    return { status: 200, body: path === "/services/oauth2/userinfo" ? { user_id: `${state.subject}-${who}`, preferred_username: who, ...(organization === undefined ? {} : { organization_id: organization }) } : { items: [], has_more: false } }
  }
  /** La personne consent chez le tiers, à l'adresse d'autorisation donnée. */
  const authorize = (address: string, who: string) => {
    const code = drawn("code")
    codes.set(code, who)
    return { code, state: new URL(address).searchParams.get("state") ?? "" }
  }
  return { said, state, answer, authorize }
}

/** Le connecteur du montage, ce que l'administratrice relit, et l'adresse ou la région qu'elle saisit. */
export type AddressedGiven = { connector: (name: string) => ConnectorView; boundTo: (connector: string) => string; address: string }
const BY_ADDRESS: AddressedGiven = { connector: addressedConsentConnector, boundTo: () => ADDRESSED_BOUND_TO, address: ACME }

export async function addressedSetup(wire: () => Wire, given: AddressedGiven = BY_ADDRESS) {
  const NAME = `t${hex(4)}`
  const savedKey = process.env.PLATFORM_VAULT_KEY
  process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
  const fx = createLocalFixtures()
  const admin = testAdminSql()
  registerConnectors([{ ...given.connector(NAME), terms: TERMS }], { onOpening: [NAME], orgApplications: { [ADDRESSED]: { label: "Tiers", connectors: [NAME] } } })
  await admin`insert into platform.connectors (name, label) values (${NAME}, 'Crm') on conflict (name) do nothing`
  const staffUser = await fx.createUser({ fullName: "Sol Équipe" })
  await fx.makeStaff(staffUser.id)
  let provider = addressedProvider()

  const as = async (host: string, user: { id: string; email: string }): Promise<Person> => {
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, host, { userId: user.id, email: user.email }), token: (await fx.sessionFor(user)).accessToken, host, email: user.email }
  }
  const originOf = (person: Person) => `https://${person.host}`

  /** Une administratrice pose l'application de son organisation, son adresse avec elle. */
  const setApplication = (ada: Person, client: Client, address: string | undefined = given.address, more: Record<string, unknown> = {}) =>
    setOrgOauthApplication(ada.db, ada.identity, { provider: ADDRESSED, client_id: client.clientId, client_secret: client.clientSecret, bound_to: given.boundTo(NAME), ...(address === undefined ? {} : { address }), ...more })

  async function organisation() {
    const org = await fx.buildReferenceOrg()
    await fx.grantPlatformAccess(org.org.id, staffUser.id, staffUser.id)
    const [staff, ada, lea, claire] = [await as(org.host, staffUser), await as(org.host, org.people.ada), await as(org.host, org.people.lea), await as(org.host, org.people.claire)]
    await openConnector(staff.db, staff.identity, { connector: NAME, application: "org", domains: [DOMAIN] })
    return { orgId: org.org.id, staff, ada, lea, claire }
  }

  const start = (person: Person) => startConnectorConsent(person.db, person.identity, { connector: NAME }, { origin: originOf(person), linkOrigin: originOf(person) })
  const back = (person: Person, url: string, who = person.email) => completeConnectorConsent(person.db, person.identity, provider.authorize(url, who), { origin: originOf(person), privateKey: null })

  type AccountState = { id: string; status: string; provider_grant: string | null; secret_ciphertext: string | null; token_ciphertext: string | null }
  type ApplicationState = { id: string; address: string | null; provider_org_id: string | null; bound_to: string; client_secret_ciphertext: string }

  return {
    NAME,
    admin,
    verifyToken: fx.verifyToken,
    organisation,
    setApplication,
    start,
    back,
    provider: () => provider,
    /** Un tiers neuf, un `fetch` ordinaire qui échoue et des logs muets, avant chaque essai. */
    fresh() {
      provider = addressedProvider()
      wire().answer = (request) => provider.answer(request)
      const plain = vi.fn(() => Promise.reject(new Error("fetch must never carry a request to an address that was typed")))
      vi.stubGlobal("fetch", plain)
      const spies = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
      return { plain, logged: () => JSON.stringify(spies.flatMap((spy) => spy.mock.calls)) }
    },
    connect: async (person: Person, who = person.email) => (await back(person, (await start(person)).url, who)).account,
    accountsOf: (person: Person) => admin<AccountState[]>`
      select id, status, provider_grant, secret_ciphertext, token_ciphertext from platform.accounts
       where org_id = ${person.identity.org.id} and connector = ${NAME} and owner_user_id = ${person.identity.user.id}`,
    applicationOf: async (person: Person) => (await admin<ApplicationState[]>`
      select id, address, provider_org_id, bound_to, client_secret_ciphertext from platform.org_oauth_applications where org_id = ${person.identity.org.id} and provider = ${ADDRESSED}`)[0],
    /** Le jeton d'accès gardé est échu : le prochain appel renouvelle. */
    expire: (person: Person) => admin`update platform.accounts set token_expires_at = now() - interval '1 hour' where org_id = ${person.identity.org.id} and connector = ${NAME}`,
    call: (person: Person) => callFunction(person.db, person.identity, { function: `${NAME}.list_contacts` }, { origin: originOf(person) }),
    async disconnect(person: Person, id: string): Promise<number> {
      const request = new Request(`${originOf(person)}/api/platform/admin/accounts/${id}/disconnection`, { method: "DELETE", headers: { origin: originOf(person), "x-forwarded-proto": "https" } })
      return (await handlePlateforme(request, { accessToken: person.token, host: person.host, verifyToken: fx.verifyToken, defer: () => {} })).status
    },
    async clear() {
      const orgs = (await admin<{ org_id: string }[]>`select org_id from platform.platform_grants where user_id = ${staffUser.id}`).map((row) => row.org_id)
      await admin`delete from platform.pending_revocations where org_id = any(${orgs}::uuid[])`
      await admin`delete from platform.accounts where org_id = any(${orgs}::uuid[]) and connector = ${NAME}`
      await admin`delete from platform.connector_openings where org_id = any(${orgs}::uuid[]) and connector = ${NAME}`
      await admin`delete from platform.org_oauth_applications where org_id = any(${orgs}::uuid[]) and provider = ${ADDRESSED}`
    },
    async close() {
      registerConnectors([])
      if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
      else process.env.PLATFORM_VAULT_KEY = savedKey
      try {
        await fx.cleanup()
        await admin`delete from platform.connectors where name = ${NAME}`
      } finally {
        await admin.end({ timeout: 5 })
      }
    },
  }
}

export type AddressedSetup = Awaited<ReturnType<typeof addressedSetup>>
export type AddressedOrganisation = Awaited<ReturnType<AddressedSetup["organisation"]>>
export { clientOf }
