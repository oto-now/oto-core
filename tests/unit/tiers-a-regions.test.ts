// @vitest-environment node
// Un tiers à régions (`application-oauth-d-une-organisation.md` § Un tiers à régions), sans base ni réseau : ce que la déclaration
// refuse, la liaison de chaque région, les droits joints, l'organisation du tiers lue à sa propre adresse et portée par les
// appels, et une révocation refusée en 200.
import { afterEach, describe, expect, it, vi } from "vitest"
import { applicationFamily, declaredConnector, type OrgApplicationFamily } from "../../packages/plateforme/server/catalog/connector-source"
import type { AccountCredential } from "../../packages/plateforme/server/connectors/auth"
import { consentingIdentity } from "../../packages/plateforme/server/connectors/consent-identity"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { accessHostsIn, boundFor, boundState, secretHostsIn } from "../../packages/plateforme/server/connectors/org-application-binding"
import { authorizationAddress, exchangeCode, organizationHeaders, prepareUserConsent, type UserConsentAuth } from "../../packages/plateforme/server/connectors/oauth-user"
import { revokeAtProvider } from "../../packages/plateforme/server/connectors/revocation"
import { regionalConsentConnector, TEST_APPLICATION } from "../factories/described-connector"

const APPLICATION = { ...TEST_APPLICATION, address: "eu", organization: "900" }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const prepared = (view = regionalConsentConnector()) => prepareUserConsent(view, view.auth as never) as UserConsentAuth
const register = (...names: string[]) =>
  registerConnectors(names.map(regionalConsentConnector), { onOpening: names, orgApplications: Object.fromEntries(names.map((name) => [name, { label: "Tiers", connectors: [name] }])) })
const call = (fetcher: typeof fetch) => ({ definition: regionalConsentConnector(), auth: prepared(), application: APPLICATION, pacingKey: crypto.randomUUID(), fetcher })

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("declaring a provider by region", () => {
  type Urls = { setting: string; values: Record<string, string> }
  type Auth = Record<string, unknown> & { tokenUrls: Urls; authorizeUrls: Urls; identity: Record<string, unknown> & { urls: Urls; organization: Record<string, unknown> }; revoke: Record<string, unknown> & { urls: Urls } }
  type View = { baseUrls: Urls; baseUrl?: string; settings: Record<string, unknown>[]; auth: Auth }
  const AWAY = "https://login.crm-com.example.test/token"

  it.each<[string, RegExp, (view: View) => void]>([
    ["a default region", /takes no default/, (view) => (view.settings[0].default = "eu")],
    ["a second setting", /takes a single setting/, (view) => view.settings.push({ name: "other", label: "Other", type: "text", pattern: "^x$" })],
    ["a token address on another host", /tokenUrls of eu must be on the host of authorizeUrls/, (view) => (view.auth.tokenUrls.values.eu = AWAY)],
    ["a revocation on another host", /revoke urls of eu must be on the host/, (view) => (view.auth.revoke.urls.values.eu = AWAY)],
    ["a region without its address", /must give one address to each choice/, (view) => delete view.auth.identity.urls.values.eu],
    ["a region without its API", /must give one address to each choice/, (view) => delete view.baseUrls.values.eu],
    ["a fixed API", /a region needs baseUrls/, (view) => Object.assign(view, { baseUrls: undefined, baseUrl: "https://api.example.test" })],
    ["a fixed token address", /a region needs tokenUrls/, (view) => Object.assign(view.auth, { tokenUrls: undefined, tokenUrl: AWAY })],
    ["both token addresses", /a region needs tokenUrls/, (view) => (view.auth.tokenUrl = AWAY)],
    ["no revocation", /a region needs revoke urls/, (view) => delete (view.auth as Record<string, unknown>).revoke],
    ["an address of the token answer", /fromToken is not taken/, (view) => (view.auth.fromToken = ["api_domain"])],
    ["no organization", /identity needs subject and organization/, (view) => delete (view.auth.identity as Record<string, unknown>).organization],
    ["an organization without a path", /needs urls, one address by region, and path/, (view) => delete view.auth.identity.organization.path],
    ["an unknown key of the identity", /identity does not take params/, (view) => (view.auth.identity.params = { type: "me" })],
    ["a parameter of the identity that is not a text", /identity query takes constant texts/, (view) => (view.auth.identity.query = { page: 1 })],
    ["an unknown key of the organization", /does not take url/, (view) => (view.auth.identity.organization.url = AWAY)],
    ["another separator", /scopeSeparator must be a comma/, (view) => (view.auth.scopeSeparator = ";")],
    ["a scope that holds the separator", /which no scope holds/, (view) => (view.auth.scopes = ["a,b"])],
    ["the header of the token", /organizationHeader must be/, (view) => (view.auth.organizationHeader = "Authorization")],
  ])("should refuse %s", (_name, said, change) => {
    const view = structuredClone(regionalConsentConnector()) as unknown as View
    change(view)
    expect(prepareUserConsent(view as unknown as ConnectorView, view.auth as never)).toMatch(said)
  })

  it("should refuse a function or a connector that sets the organization header itself", () => {
    const view = { ...regionalConsentConnector(), headers: { ORGID: "1" } } as ConnectorView
    expect(() => registerConnectors([view], { onOpening: ["crm"], orgApplications: { crm: { label: "Tiers", connectors: ["crm"] } } })).toThrow(/would replace the organization header orgid/)
  })

  it("should bind each region to its own addresses, and be stale for another or an unknown one", () => {
    register("crm")
    const family = applicationFamily("crm") as OrgApplicationFamily
    const eu = boundFor(family, "eu") as string
    expect([secretHostsIn(eu), accessHostsIn(eu)]).toEqual([["login.crm-eu.example.test"], ["api.crm-eu.example.test"]])
    expect([boundState({ bound_to: eu, address: "eu" }, family), boundState({ bound_to: eu, address: "com" }, family)]).toEqual(["ready", "stale"])
    for (const address of [null, "in", "toString", "https://acme.my.salesforce.com", "https://login.crm-eu.example.test"]) expect(boundFor(family, address), String(address)).toBeNull()
  })

  it("should group a revocation by client and region, whatever the family", () => {
    register("crm", "desk")
    const [crm, desk] = ["crm", "desk"].map((name) => applicationFamily(name) as OrgApplicationFamily)
    expect(crm.revocationGroup("a", "eu")).toBe(desk.revocationGroup("a", "eu"))
    expect(new Set([crm.revocationGroup("a", "eu"), crm.revocationGroup("a", "com"), crm.revocationGroup("b", "eu")]).size).toBe(3)
  })
})

describe("the addresses of a region", () => {
  it("should ask for the consent and send the code to its login host only, the scopes joined by a comma", async () => {
    const url = new URL(authorizationAddress(prepared(), { clientId: "c", address: "eu", redirectUri: "https://app.example.test/back", state: "s", codeChallenge: "x" }))
    expect([url.origin, url.searchParams.get("scope"), url.searchParams.get("access_type")]).toEqual(["https://login.crm-eu.example.test", "contacts.read,me.read,orgs.read", "offline"])
    const sent: [string, string][] = []
    const tokens = await exchangeCode(call(async (to, init) => (sent.push([String(to), String(init?.body)]), json({ access_token: "a", refresh_token: "r", api_domain: "https://elsewhere.example.test", scope: "contacts.read,me.read orgs.read" }))), { code: "c-1", redirectUri: "https://app.example.test/back", verifier: "v" })
    expect(sent.map(([to]) => to)).toEqual(["https://login.crm-eu.example.test/token"])
    expect(sent[0][0]).not.toContain(APPLICATION.clientSecret)
    expect(tokens.scopes).toEqual(["contacts.read", "me.read", "orgs.read"])
  })

  it.each([[200], [400]])("should read the provider's own word for a refused code (status %i)", async (status) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await expect(exchangeCode(call(async () => json({ error: "invalid_code" }, status)), { code: "c", redirectUri: "https://a.example.test/b", verifier: "v" })).rejects.toThrow(/refused the authorization code/)
    await expect(exchangeCode(call(async () => json({ error: "invalid_client_secret" }, status)), { code: "c", redirectUri: "https://a.example.test/b", verifier: "v" })).rejects.toThrow(/refused its OAuth application|refused the OAuth application/)
  })

  it.each<[string, () => Response, boolean]>([
    ["an empty answer", () => new Response(null, { status: 200 }), true],
    ["a success", () => json({ status: "success" }), true],
    ["an error under 200", () => json({ error: "invalid_token" }), false],
    ["a refusal", () => json({}, 400), false],
  ])("should say a revocation done or not after %s, the token in the body", async (_name, answer, done) => {
    const sent: [string, string][] = []
    const { revoke } = prepared()
    if (!revoke) throw new Error("expected a revocation")
    const given = await revokeAtProvider({ definition: regionalConsentConnector(), revoke, application: APPLICATION, accountId: crypto.randomUUID() }, "rt-1", async (to, init) => (sent.push([String(to), String(init?.body)]), answer()))
    expect([given, sent[0]]).toEqual([done, ["https://login.crm-eu.example.test/revoke", "token=rt-1"]])
  })
})

describe("the organization of the provider", () => {
  const ME = { users: [{ id: 7, email: "lea@example.test" }] }
  const read = async (organizations: unknown, status = 200, view = regionalConsentConnector()) => {
    registerConnectors([view], { onOpening: ["crm"], orgApplications: { crm: { label: "Tiers", connectors: ["crm"] } } })
    const access = declaredConnector("crm")?.accesses[0]
    if (access?.auth.kind !== "user_consent" || !access.identity) throw new Error("expected a consent")
    const send = vi.fn<typeof fetch>(async (to) => (new URL(String(to)).pathname.endsWith("/me") ? json(ME) : json(organizations, status)))
    vi.stubGlobal("fetch", send)
    const tokens = { accessToken: "a-1", refreshToken: "r", expiresAt: null, scopes: null, idToken: null }
    const identity = await consentingIdentity({ definition: access.definition, auth: access.auth, application: { ...APPLICATION, organization: null }, identity: access.identity }, tokens, crypto.randomUUID())
    return { identity, sent: send.mock.calls.map(([to, init]) => [String(to), Object.fromEntries(new Headers(init?.headers))] as const) }
  }

  it("should read it at its own address with the same token, no organization header yet", async () => {
    const { identity, sent } = await read({ data: [{ id: 900 }], info: { more_records: false } })
    expect(identity).toEqual({ who: "lea@example.test", subject: "7", organizations: ["900"] })
    expect(sent.map(([to]) => to)).toEqual(["https://api.crm-eu.example.test/v1/me", "https://api.crm-eu.example.test/v1/organizations"])
    for (const [, headers] of sent) expect([headers.authorization, "orgid" in headers]).toEqual(["Crm-oauthtoken a-1", false])
  })

  it("should send the constant parameters of the identity to its address only", async () => {
    const view = regionalConsentConnector()
    const auth = view.auth as unknown as { identity: Record<string, unknown> }
    const asking = { ...view, auth: { ...auth, identity: { ...auth.identity, query: { type: "CurrentUser" } } } } as unknown as ConnectorView
    const { sent } = await read({ data: [{ id: 900 }] }, 200, asking)
    expect(sent.map(([to]) => to)).toEqual(["https://api.crm-eu.example.test/v1/me?type=CurrentUser", "https://api.crm-eu.example.test/v1/organizations"])
  })

  it.each<[string, unknown, string[]]>([
    ["several", { data: [{ id: "900" }, { id: 901 }] }, ["900", "901"]],
    ["the same twice", { data: [{ id: "900" }, { id: 900 }] }, ["900"]],
    ["none", { data: [] }, []],
    ["no list", {}, []],
    ["a page that follows", { data: [{ id: "900" }], info: { more_records: true } }, []],
    ["one that does not read", { data: [{ id: "900" }, { id: null }] }, []],
    ["a number JSON does not keep", { data: [{ id: 2 ** 53 }] }, []],
    ["a number that is not whole", { data: [{ id: 1.5 }] }, []],
  ])("should read %s", async (_name, answer, organizations) => expect((await read(answer)).identity.organizations).toEqual(organizations))

  it("should quote nothing of a refused reading", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await expect(read({ message: "secret-of-the-answer" }, 500)).rejects.toSatisfy((error: Error) => !error.message.includes("secret-of-the-answer"))
  })

  it("should put it on a call, and send nothing without it", () => {
    const given = (organization: string | null) => ({ consent: { application: { ...APPLICATION, organization } } }) as unknown as AccountCredential
    expect(organizationHeaders(prepared(), given("900"), regionalConsentConnector())).toEqual({ orgid: "900" })
    expect(() => organizationHeaders(prepared(), given(null), regionalConsentConnector())).toThrow(/nothing was sent/)
  })
})
