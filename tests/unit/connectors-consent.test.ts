// @vitest-environment node
// Le consentement d'une personne (`oauth2_user`) dans le moteur, sur un `fetch` simulé, sans réseau ni base : la
// déclaration de la forme que rend la fabrique et ses refus nommés ; l'application OAuth fournie par l'hôte ;
// l'adresse d'autorisation ; à l'appel, le jeton d'accès gardé, renouvelé à l'échéance et une fois après un 401 (le
// jeton de rafraîchissement rendu remplace l'ancien), un renouvellement refusé qui passe le compte à reconnecter, une
// application refusée qui ne change rien au compte. Les niveaux d'accès déclarés, acceptés sans être appliqués : le
// consentement demande les droits de `full` ; l'identité lue à une adresse complète, en `GET` avec le jeton. Jetons
// tirés à l'exécution, jamais dans un log ni une erreur.
import { randomBytes } from "crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { declaredConnector, hostPrivateApplication } from "../../packages/plateforme/server/catalog/connector-source"
import type { AccountCredential } from "../../packages/plateforme/server/connectors/auth"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { executeDescribed } from "../../packages/plateforme/server/connectors/engine"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { authorizationAddress, exchangeCode, GRANTED_SCOPES_MAX } from "../../packages/plateforme/server/connectors/oauth-user"
import { providerGrant } from "../../packages/plateforme/server/connectors/provider-grant"
import { connectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { revokeAtProvider } from "../../packages/plateforme/server/connectors/revocation"
import { ACCESS_TOKEN_MAX } from "../../packages/plateforme/server/connectors/token-endpoint"
import { connectorConsentRedirectUri } from "../../packages/plateforme/server/connectors/consent-return"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { SECRET_FIELD_MAX } from "../../packages/plateforme/schemas/connectors"
import { consentConnector, leveledConsentConnector, memoryConsent, memoryTokens, REVOCABLE_APPLICATION, REVOKE_URL, revocableConsentConnector, TEST_APPLICATION } from "../factories/described-connector"
import { loggedText } from "../helpers/logs"

const token = () => `t_${randomBytes(12).toString("hex")}`
/** L'indicateur de ressource du connecteur de test qui en déclare un. */
const RESOURCE = "https://api.crm.example.test/v2"
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

function stub(...answers: Response[]) {
  const send = vi.fn<Fetch>(async () => answers.shift() ?? json({}))
  vi.stubGlobal("fetch", send)
  const sent = () =>
    send.mock.calls.map(([url, init]) => ({ url, method: init.method, redirect: init.redirect, headers: Object.fromEntries(new Headers(init.headers)), body: init.body === undefined ? undefined : String(init.body) }))
  return { send, sent }
}

/** L'adresse d'autorisation du connecteur déclaré `crm`, et ses paramètres. */
function authorizationOf(): { address: string; query: Record<string, string> } {
  const declared = declaredConnector("crm")?.accesses[0]
  if (declared?.auth.kind !== "user_consent") throw new Error("not a consent")
  const url = new URL(authorizationAddress(declared.auth, { clientId: "client-test", redirectUri: "https://acme.test/api/platform/connector-consent/callback", state: "s", codeChallenge: "c" }))
  return { address: url.origin + url.pathname, query: Object.fromEntries(url.searchParams) }
}

/** Le connecteur de test à niveaux d'accès sous une autre authentification, ou une fonction changée. */
function leveledVariant(auth: Record<string, unknown> = {}, change: (fn: ConnectorView["functions"][number]) => ConnectorView["functions"][number] = (fn) => fn): ConnectorView {
  const base = leveledConsentConnector()
  return { ...base, auth: { ...base.auth, ...auth } as ConnectorView["auth"], functions: base.functions.map(change) }
}

/** Le connecteur à consentement de test sous une autre authentification ou d'autres champs. */
function consentVariant(auth: Record<string, unknown> = {}, change: Partial<ConnectorView> = {}): ConnectorView {
  const base = consentConnector()
  return { ...base, ...change, auth: { ...base.auth, ...auth } as ConnectorView["auth"] }
}

const register = (definition: ConnectorView = consentConnector()) => registerConnectors([definition], { oauthApplications: { [definition.name]: TEST_APPLICATION } })

function registrationProblem(definition: ConnectorView, applications?: Record<string, { clientId: string; clientSecret: string }>): string {
  try {
    registerConnectors([definition], { oauthApplications: applications })
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "accepted"
}

function getCompany(credential: AccountCredential) {
  const prepared = declaredConnector("crm")?.functions.find((fn) => fn.name === "crm.get_company")
  if (!prepared) throw new Error("crm.get_company is not declared")
  return prepared.run({ credential, account: { id: "account-1" } } as never, {} as never)
}

async function refusal(work: Promise<unknown>): Promise<PlatformError> {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** La liaison d'un consentement, telle que `private-connectors/binding.ts` l'écrit. */
const BOUND = "oauth2_user token=https://auth.example.com authorize=https://auth.example.com api=https://api.example.com"

describe("oauth2_user declaration", () => {
  it("should accept the form the factory renders, with the host's OAuth application, and keep the identity function", () => {
    register()
    const declared = declaredConnector("crm")?.accesses[0]
    expect([declared?.auth.kind, declared?.identity?.fn.name, declared?.application]).toEqual(["user_consent", "crm.get_company", TEST_APPLICATION])
  })

  it("should accept the connector without an OAuth application, which the consent and the call then refuse", () => {
    registerConnectors([consentConnector()])
    expect(declaredConnector("crm")?.accesses[0]?.application).toBeNull()
  })

  it.each([
    ["credential fields", consentVariant({}, { credential: [{ name: "api_key", label: "API key", secret: true }] }), "crm: credential must be empty with oauth2_user: the tokens of a consent are not fields, and the OAuth application is never a field of an account."],
    ["settings", consentVariant({}, { settings: [{ name: "region", label: "Region", type: "choice", choices: ["us", "eu"] }] }), "crm: auth oauth2_user takes a single setting, the url its login address comes from, with the host it admits."],
    ["fromToken", consentVariant({ fromToken: ["instance_url"] }), "crm: auth oauth2_user: fromToken needs a url setting that the login address comes from."],
    ["a parameter the package sets", consentVariant({ authorizeParams: { redirect_uri: "https://evil.test" } }), "crm: auth oauth2_user: authorizeParams must not set redirect_uri, which the package sets itself."],
    ["a scope with a space", consentVariant({ scopes: ["a b"] }), "crm: auth oauth2_user: scopes must list texts without spaces."],
    ["rotates missing", consentVariant({ rotates: undefined }), "crm: auth oauth2_user: refresh refresh_token needs rotates true or false."],
    ["an identity that is not a read", consentVariant({ identity: { function: "crm.update_contact", path: "email" } }), "crm: identity must name a read function of the connector without required arguments."],
    ["an identity without path", consentVariant({ identity: { function: "crm.get_company" } }), "crm: auth oauth2_user needs identity {function, path} or {url, path, scopes}: what names who consented."],
    ["a plain http address", consentVariant({ authorizeUrl: "http://login.crm.example.test/authorize" }), "crm: authorizeUrl must start with https:// or with a url setting."],
    [
      "resource among the constants",
      consentVariant({ authorizeParams: { resource: RESOURCE } }),
      "crm: auth oauth2_user: authorizeParams must not set resource: declare it as resource, which the package sets at the authorization, the code exchange and each renewal.",
    ],
    ["a resource in http", consentVariant({ resource: "http://api.crm.example.test" }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with a fragment", consentVariant({ resource: `${RESOURCE}#v2` }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource as a template", consentVariant({ resource: "https://{tenant}.crm.example.test" }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with userinfo", consentVariant({ resource: "https://user@api.crm.example.test" }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with a user and password", consentVariant({ resource: ["https://user", "pass@api.crm.example.test/v2"].join(":") }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with a query", consentVariant({ resource: `${RESOURCE}?tenant=acme` }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with an empty query", consentVariant({ resource: `${RESOURCE}?` }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with a query and no path", consentVariant({ resource: "https://api.crm.example.test?x=1" }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with a space", consentVariant({ resource: `${RESOURCE}/a b` }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource with a backslash", consentVariant({ resource: "https://api.crm.example.test\\@evil.example.test" }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource as a path template", consentVariant({ resource: `${RESOURCE}/{tenant}` }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource without host", consentVariant({ resource: "https:///v2" }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
    ["a resource that is not a text", consentVariant({ resource: 42 as unknown as string }), "crm: auth oauth2_user: resource must be a fixed https:// address, a host and a path only: no userinfo, query, fragment, template, space or backslash."],
  ])("should refuse %s by name", (_case, definition, message) => {
    expect(registrationProblem(definition, { crm: TEST_APPLICATION })).toBe(message)
  })

  const IDENTITY = { url: "https://id.crm.example.test/v1/userinfo", path: "email", scopes: ["email"], subject: "sub" }
  it("should say on its form that a consent can be withdrawn from here, only when the description declares it", () => {
    const said = (definition: ConnectorView) => {
      registerConnectors([definition], { oauthApplications: { [definition.name]: REVOCABLE_APPLICATION } })
      return connectorAccountForms().map((form) => form.revocable)
    }
    expect([said(revocableConsentConnector()), said(consentConnector())]).toEqual([[true], [undefined]])
  })

  const REVOKE = { url: REVOKE_URL, token: "refresh_token", clientAuth: "none" }
  it.each([
    ["without the stable identifier", { ...IDENTITY, subject: undefined }, REVOKE, "crm: auth oauth2_user: revoke needs identity subject, the stable identifier of the account at the provider."],
    ["with an empty identifier path", { ...IDENTITY, subject: "" }, REVOKE, "crm: auth oauth2_user: identity subject must be the path of a stable identifier."],
    ["without an address", IDENTITY, { ...REVOKE, url: undefined }, "crm: auth oauth2_user: revoke needs a url."],
    ["at a plain http address", IDENTITY, { ...REVOKE, url: "http://login.crm.example.test/revoke" }, "crm: revoke url must start with https:// or with a url setting."],
    ["with a plain http page", IDENTITY, { ...REVOKE, manageUrl: "http://my.crm.example.test" }, "crm: revoke manageUrl must start with https:// or with a url setting."],
    ["of an unknown token", IDENTITY, { ...REVOKE, token: "id_token" }, "crm: auth oauth2_user: revoke needs token refresh_token or access_token."],
    ["with an unknown client placement", IDENTITY, { ...REVOKE, clientAuth: "query" }, "crm: auth oauth2_user: revoke needs clientAuth body, basic or none."],
    ["with an unknown key", IDENTITY, { ...REVOKE, method: "GET" }, "crm: auth oauth2_user: revoke does not take method."],
  ])("should refuse a revocation %s", (_case, identity, revoke, message) => {
    const definition = consentVariant({ identity, revoke } as unknown as Parameters<typeof consentVariant>[0])
    expect(registrationProblem(definition, { crm: REVOCABLE_APPLICATION })).toBe(message)
  })

  it.each([["absent", {}], ["empty", { revocationGroup: "" }]])("should refuse the application of a revocation whose group is %s", (_case, group) => {
    expect(registrationProblem(revocableConsentConnector(), { crm: { ...TEST_APPLICATION, ...group } })).toBe(
      "OAuth application for crm needs a non-empty revocationGroup: what the provider revokes in one go (for Google, the Cloud project), the same for every application of that group.",
    )
  })

  it("should call an unexpected failure unconfirmed, its name alone in the log", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {})
    const revoke = { address: { template: REVOKE_URL }, token: "refresh_token", clientAuth: "basic", manageUrl: null } as const
    const application = { ...TEST_APPLICATION, get clientSecret(): string { throw new RangeError("t-1") } }
    expect(await revokeAtProvider({ definition: revocableConsentConnector(), revoke, application, accountId: "a" }, "t-1", async () => new Response("{}"))).toBe(false)
    expect(said.mock.calls).toEqual([["[platform] revocation: unexpected failure", "RangeError"]])
    said.mockRestore()
  })

  it("should take a revocation with its identifier, and place the client where it says", async () => {
    expect(() => registerConnectors([revocableConsentConnector()], { oauthApplications: { crm: { ...REVOCABLE_APPLICATION, name: "Acme" } } })).not.toThrow()
    const { clientId, clientSecret } = TEST_APPLICATION
    const basic = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`
    const cases = [
      ["none", "token=t-1", null],
      ["body", `token=t-1&client_id=${clientId}&client_secret=${clientSecret}`, null],
      ["basic", "token=t-1", basic],
    ] as const
    for (const [clientAuth, body, authorization] of cases) {
      const sent: RequestInit[] = []
      const send: Fetch = async (_address, init) => {
        sent.push(init)
        return new Response("{}", { status: 200 })
      }
      const revoke = { address: { template: REVOKE_URL }, token: "refresh_token", clientAuth, manageUrl: null } as const
      expect(await revokeAtProvider({ definition: revocableConsentConnector(), revoke, application: TEST_APPLICATION, accountId: "a" }, "t-1", send)).toBe(true)
      expect([sent[0].body, new Headers(sent[0].headers).get("authorization")]).toEqual([body, authorization])
    }
  })

  it("should give one fingerprint per address, group and identifier, whatever the client, and none without a declared revocation", () => {
    const revoke = { address: { template: REVOKE_URL }, token: "refresh_token", clientAuth: "none", manageUrl: null } as const
    const one = providerGrant(revoke, REVOCABLE_APPLICATION, "42")
    expect(providerGrant({ ...revoke, manageUrl: "https://my.crm.example.test" }, { ...REVOCABLE_APPLICATION, clientId: "other", clientSecret: "next" }, "42")).toBe(one)
    const others = [providerGrant(revoke, REVOCABLE_APPLICATION, "43"), providerGrant(revoke, { ...REVOCABLE_APPLICATION, revocationGroup: "other" }, "42"), providerGrant({ ...revoke, address: { template: "https://x.test/revoke" } }, REVOCABLE_APPLICATION, "42")]
    expect(new Set([one, ...others]).size).toBe(4)
    expect(providerGrant(null, REVOCABLE_APPLICATION, "42")).toBeNull()
  })

  it("should refuse an OAuth application for an unknown connector, or an empty one", () => {
    expect(registrationProblem(consentConnector(), { other: TEST_APPLICATION })).toBe("OAuth application for other: no oauth2_user connector of this name is declared.")
    expect(registrationProblem(consentConnector(), { crm: { clientId: "id", clientSecret: "" } })).toBe("OAuth application for crm needs a non-empty clientId and clientSecret.")
  })

  it.each([
    ["a name that is not an internal key", { crm: { ...TEST_APPLICATION, boundTo: BOUND } }, /custom_ and 8 hexadecimal/],
    ["an empty secret", { custom_0a1b2c3d: { clientId: "id", clientSecret: " ", boundTo: BOUND } }, /non-empty clientId and clientSecret/],
    ["the addresses of a key", { custom_0a1b2c3d: { ...TEST_APPLICATION, boundTo: "https://api.example.com" } }, /needs boundTo/],
  ])("should refuse a private OAuth application with %s", (_case, given, message) => {
    expect(() => registerConnectors([], { privateOauthApplications: given })).toThrow(message)
  })

  it("should give the host's application to its private connector under its own addresses only, until the next declaration", () => {
    const key = "custom_0a1b2c3d"
    registerConnectors([], { privateOauthApplications: { [key]: { ...TEST_APPLICATION, boundTo: BOUND } } })
    expect(hostPrivateApplication({ key, origin: BOUND })).toEqual(TEST_APPLICATION)
    expect(hostPrivateApplication({ key, origin: BOUND.replace("https://auth", "https://other") })).toBeNull()
    expect(hostPrivateApplication({ key: "custom_ffffffff", origin: BOUND })).toBeNull()
    registerConnectors([])
    expect(hostPrivateApplication({ key, origin: BOUND })).toBeNull()
  })

  it("should keep the return address of each organisation without a common return origin, and give every organisation the common one with it", () => {
    register()
    // À un seul argument, comme un hôte l'appelle pour un connecteur de l'instance.
    expect(connectorConsentRedirectUri("https://a.example.com")).toBe("https://a.example.com/api/platform/connector-consent/callback")
    registerConnectors([consentConnector()], { oauthApplications: { crm: TEST_APPLICATION }, consentReturnOrigin: "https://app.example.com" })
    expect(["https://a.example.com", "https://b.example.com"].map((origin) => connectorConsentRedirectUri(origin, null))).toEqual([
      "https://app.example.com/api/platform/connector-consent/return",
      "https://app.example.com/api/platform/connector-consent/return",
    ])
    // Une nouvelle déclaration sans elle revient au retour de chaque organisation.
    register()
    expect(connectorConsentRedirectUri("https://b.example.com", null)).toBe("https://b.example.com/api/platform/connector-consent/callback")
  })

  it("should give each private connector a return address of its own, never the one of the connectors of the instance", () => {
    register()
    const [first, second] = ["custom_0a1b2c3d", "custom_4e5f6a7b"]
    expect(connectorConsentRedirectUri("https://a.example.com", first)).toBe(`https://a.example.com/api/platform/connector-consent/private-callback/${first}`)
    // Un tiers qui admet tout sous-chemin d'une adresse déclarée n'admet pas celle d'un privé pour l'application de l'instance.
    const apart = () => expect(connectorConsentRedirectUri("https://a.example.com", first).startsWith(connectorConsentRedirectUri("https://a.example.com"))).toBe(false)
    apart()
    registerConnectors([consentConnector()], { oauthApplications: { crm: TEST_APPLICATION }, consentReturnOrigin: "https://app.example.com" })
    expect([first, second].map((key) => connectorConsentRedirectUri("https://a.example.com", key))).toEqual([
      `https://app.example.com/api/platform/connector-consent/private-return/${first}`,
      `https://app.example.com/api/platform/connector-consent/private-return/${second}`,
    ])
    apart()
    register()
  })

  it("should accept an https origin, and http on the local machine only, as a common return origin, refusing anything else and keeping the previous declaration", () => {
    const refused = "consentReturnOrigin must be an origin, such as https://app.example.com: a scheme https (http on the local machine only), a host, an optional port, nothing else."
    // `42` : une valeur d'un autre type, qu'un hôte en JavaScript ou une configuration lue passerait ; le paramètre est
    // typé `string`, la déclaration la refuse quand même.
    const origins: unknown[] = [
      "https://app.example.com",
      "https://app.example.com:8443",
      "http://localhost:3000",
      "http://app.localhost:3000",
      "http://127.0.0.1:3000",
      "http://app.example.com",
      "https://app.example.com/",
      "https://app.example.com/api",
      "https://app.example.com?x=1",
      "https://user@app.example.com",
      "ftp://app.example.com",
      "app.example.com",
      "",
      42,
    ]
    const verdicts = origins.map((origin) => {
      register()
      try {
        registerConnectors([consentConnector()], { oauthApplications: { crm: TEST_APPLICATION }, consentReturnOrigin: origin as string })
      } catch (error) {
        if (!(error instanceof CatalogRegistrationError)) throw error
        // Refusée : la déclaration précédente, sans origine commune, reste en place.
        return [origin, error.message === refused ? "refused" : error.message, connectorConsentRedirectUri("https://a.example.com", null)]
      }
      return [origin, "accepted", connectorConsentRedirectUri("https://a.example.com", null)]
    })
    const own = "https://a.example.com/api/platform/connector-consent/callback"
    expect(verdicts).toEqual([
      ["https://app.example.com", "accepted", "https://app.example.com/api/platform/connector-consent/return"],
      ["https://app.example.com:8443", "accepted", "https://app.example.com:8443/api/platform/connector-consent/return"],
      ["http://localhost:3000", "accepted", "http://localhost:3000/api/platform/connector-consent/return"],
      ["http://app.localhost:3000", "accepted", "http://app.localhost:3000/api/platform/connector-consent/return"],
      ["http://127.0.0.1:3000", "accepted", "http://127.0.0.1:3000/api/platform/connector-consent/return"],
      ["http://app.example.com", "refused", own],
      ["https://app.example.com/", "refused", own],
      ["https://app.example.com/api", "refused", own],
      ["https://app.example.com?x=1", "refused", own],
      ["https://user@app.example.com", "refused", own],
      ["ftp://app.example.com", "refused", own],
      ["app.example.com", "refused", own],
      ["", "refused", own],
      [42, "refused", own],
    ])
  })

  it("should build the authorization address: code, client, return address, scopes joined by spaces, state, PKCE, constants", () => {
    register()
    const { address, query } = authorizationOf()
    expect([address, query]).toEqual([
      "https://login.crm.example.test/authorize",
      {
        response_type: "code",
        client_id: "client-test",
        redirect_uri: "https://acme.test/api/platform/connector-consent/callback",
        scope: "offline_access contacts.read",
        state: "s",
        code_challenge: "c",
        code_challenge_method: "S256",
        prompt: "select_account",
      },
    ])
  })
})

describe("oauth2_user with a resource indicator (RFC 8707)", () => {
  /** Échange un code pour le connecteur déclaré `crm` ; rend le corps envoyé au point de jeton. */
  async function exchangedBody(): Promise<string | undefined> {
    const declared = declaredConnector("crm")?.accesses[0]
    if (declared?.auth.kind !== "user_consent") throw new Error("not a consent")
    const { send, sent } = stub(json({ access_token: token(), refresh_token: token(), expires_in: 3600 }))
    await exchangeCode({ definition: declared.definition, auth: declared.auth, application: TEST_APPLICATION, pacingKey: "token:test", fetcher: send }, { code: "code-1", redirectUri: "https://acme.test/cb", verifier: "v" })
    return sent()[0].body
  }

  /** Renouvelle à l'échéance le jeton d'un compte du connecteur déclaré ; rend le corps envoyé au point de jeton. */
  async function renewalBody(refresh: string): Promise<string | undefined> {
    const { sent } = stub(json({ access_token: "a1", refresh_token: refresh, expires_in: 3600 }), json({ scopes: ["a"] }))
    await getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "expiring", expiresAt: new Date(Date.now() + 30_000) }), consent: memoryConsent(refresh) })
    return sent()[0].body
  }

  it("should set resource in the authorization address, the code exchange and each renewal", async () => {
    register(consentVariant({ resource: RESOURCE }))
    expect(authorizationOf().query.resource).toBe(RESOURCE)
    expect(await exchangedBody()).toBe(`grant_type=authorization_code&code=code-1&redirect_uri=${encodeURIComponent("https://acme.test/cb")}&code_verifier=v&resource=${encodeURIComponent(RESOURCE)}&client_id=client-test&client_secret=secret-test`)
    const refresh = token()
    expect(await renewalBody(refresh)).toBe(`grant_type=refresh_token&refresh_token=${refresh}&resource=${encodeURIComponent(RESOURCE)}&client_id=client-test&client_secret=secret-test`)
  })

  it("should set resource in the exchange of the current token too", async () => {
    register(consentVariant({ resource: RESOURCE, refresh: "exchange", rotates: undefined, exchange: { grantType: "fb_exchange_token", tokenParam: "fb_exchange_token" } }))
    const { sent } = stub(json({ access_token: "a1", expires_in: 3600 }), json({ scopes: ["a"] }))
    await getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "current", expiresAt: new Date(Date.now() + 10_000) }), consent: memoryConsent(null) })
    expect(sent()[0].body).toBe(`grant_type=fb_exchange_token&fb_exchange_token=current&resource=${encodeURIComponent(RESOURCE)}&client_id=client-test&client_secret=secret-test`)
  })

  it("should send no resource anywhere for a connector that declares none", async () => {
    register()
    expect(authorizationOf().query).not.toHaveProperty("resource")
    expect(new URLSearchParams(await exchangedBody()).has("resource")).toBe(false)
    expect(new URLSearchParams(await renewalBody(token())).has("resource")).toBe(false)
  })
})

describe("oauth2_user with access levels and an identity address", () => {
  it("should accept the levels the factory renders, keep them unapplied, and ask the scopes of full plus those of the identity address", () => {
    register(leveledConsentConnector())
    const declared = declaredConnector("crm")?.accesses[0]
    if (declared?.auth.kind !== "user_consent") throw new Error("not a consent")
    expect([declared.auth.accessLevels, declared.auth.scopeImplies]).toEqual([
      { read: ["offline_access", "contacts.read"], full: ["offline_access", "contacts.write", "entries.write"] },
      { "contacts.write": ["contacts.read"] },
    ])
    // Aucun filtrage : toutes les fonctions sont servies, comme au niveau `full`.
    expect(declaredConnector("crm")?.functions.map((fn) => fn.name)).toEqual(["crm.get_company", "crm.list_contacts", "crm.get_contact", "crm.rename_contact", "crm.untag_contact", "crm_act.post_entry"])
    expect(authorizationOf().query.scope).toBe("offline_access contacts.write entries.write openid email")
  })

  it("should keep a connector without levels as it was: its scopes, its identity function", () => {
    register()
    const declared = declaredConnector("crm")?.accesses[0]
    if (declared?.auth.kind !== "user_consent") throw new Error("not a consent")
    expect([declared.auth.scopes, declared.auth.accessLevels, declared.auth.scopeImplies, declared.auth.identity, declared.identity?.fn.name]).toEqual([
      ["offline_access", "contacts.read"],
      null,
      {},
      { function: "crm.get_company", path: "email", subject: null },
      "crm.get_company",
    ])
  })

  it("should not ask twice a scope of the identity address that full already asks", () => {
    register(leveledVariant({ identity: { url: "https://id.crm.example.test/v1/userinfo", path: "email", scopes: ["offline_access", "email"] } }))
    expect(authorizationOf().query.scope).toBe("offline_access contacts.write entries.write email")
  })

  it.each([
    ["scopes with accessLevels", leveledVariant({ scopes: ["contacts.read"] }), "crm: auth oauth2_user: scopes and accessLevels exclude each other; a connector with access levels asks the scopes of a level."],
    ["accessLevels without full", leveledVariant({ accessLevels: { read: { scopes: ["contacts.read"] } } }), "crm: auth oauth2_user: accessLevels needs the level full."],
    [
      "a level without scopes",
      leveledVariant({ accessLevels: { read: { scopes: [] }, full: { scopes: ["contacts.write"] } } }),
      'crm: auth oauth2_user: access level "read" needs a name in lowercase ASCII letters, digits and _, and a non-empty list of scopes without spaces.',
    ],
    ["scopeImplies without levels", consentVariant({ scopeImplies: { "contacts.write": ["contacts.read"] } }), "crm: auth oauth2_user: scopeImplies needs accessLevels."],
    ["scopeImplies to an empty list", leveledVariant({ scopeImplies: { "contacts.write": [] } }), "crm: auth oauth2_user: scopeImplies must map a scope to the non-empty list of scopes it covers."],
    [
      "a function without its scopes",
      leveledVariant({}, (fn) => (fn.name === "crm.rename_contact" ? { ...fn, scopes: undefined } : fn)),
      "crm.rename_contact: scopes must list the scopes the function needs, in a connector with access levels.",
    ],
    ["a function's scopes without levels", consentVariant({}, { functions: consentConnector().functions.map((fn) => ({ ...fn, scopes: ["contacts.read"] })) }), "crm.get_company: scopes need the connector's accessLevels."],
    ["an identity address in http", leveledVariant({ identity: { url: "http://id.crm.example.test/v1/userinfo", path: "email", scopes: ["openid"] } }), "crm: identity url must start with https:// or with a url setting."],
    [
      "an identity address with a query",
      leveledVariant({ identity: { url: "https://id.crm.example.test/v1/userinfo?alt=json", path: "email", scopes: ["openid"] } }),
      "crm: identity url must be an https:// address without a trailing slash.",
    ],
    ["an identity address as a template", leveledVariant({ identity: { url: "https://{tenant}.crm.example.test/me", path: "email", scopes: ["openid"] } }), "crm: identity url cites {tenant}, which is not a setting."],
    ["an identity address without scopes", leveledVariant({ identity: { url: "https://id.crm.example.test/v1/userinfo", path: "email", scopes: [] } }), "crm: auth oauth2_user: identity url needs the scopes it requires, a non-empty list without spaces."],
    [
      "an identity with a function and an address",
      leveledVariant({ identity: { function: "crm.get_company", url: "https://id.crm.example.test/v1/userinfo", path: "email", scopes: ["openid"] } }),
      "crm: auth oauth2_user: identity takes a function or a url, not both.",
    ],
  ])("should refuse %s by name", (_case, definition, message) => {
    expect(registrationProblem(definition, { crm: TEST_APPLICATION })).toBe(message)
  })

  it("should read the identity address with a GET, the access token as a bearer, no redirect followed, outside the catalog", async () => {
    register(leveledConsentConnector())
    const declared = declaredConnector("crm")?.accesses[0]
    if (!declared?.identity) throw new Error("no identity")
    const access = token()
    const { sent } = stub(json({ email: "ada@contoso.test", sub: "1" }))
    const credential = { fields: {}, settings: {}, tokens: memoryTokens({ token: access, expiresAt: new Date(Date.now() + 600_000) }), consent: memoryConsent(token()) }
    const { answers } = await executeDescribed(declared.identity, { credential, accountId: "consent-1" }, {})
    expect([answers, sent().map((request) => [request.method, request.url, request.redirect, request.headers.authorization])]).toEqual([
      [{ email: "ada@contoso.test", sub: "1" }],
      [["GET", "https://id.crm.example.test/v1/userinfo", "error", `Bearer ${access}`]],
    ])
    expect(declaredConnector("crm")?.functions.map((fn) => fn.name)).not.toContain(declared.identity.fn.name)
  })
})

describe("oauth2_user at the call", () => {
  it("should send the kept access token as a bearer while it is not about to expire", async () => {
    register()
    const access = token()
    const consent = memoryConsent(token())
    const { sent } = stub(json({ scopes: ["a"] }))
    await getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: access, expiresAt: new Date(Date.now() + 600_000) }), consent })
    expect(sent().map((request) => [request.url, request.headers.authorization])).toEqual([["https://crm.example.test/v2/me", `Bearer ${access}`]])
    expect(consent.renewals).toEqual([])
  })

  it("should renew at expiry with the refresh token and the host's application, keep the rotated refresh token, and once more after a 401", async () => {
    register()
    const [old, rotated, again] = [token(), token(), token()]
    const consent = memoryConsent(old)
    const { sent } = stub(
      json({ access_token: "a1", refresh_token: rotated, expires_in: 3600, scope: "contacts.read" }),
      json({}, 401),
      json({ access_token: "a2", refresh_token: again }),
      json({ scopes: ["a"] }),
    )
    await getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "expiring", expiresAt: new Date(Date.now() + 30_000) }), consent })
    const [renewal, first, second, retried] = sent()
    expect([renewal.url, renewal.headers["content-type"], renewal.body]).toEqual([
      "https://login.crm.example.test/token",
      "application/x-www-form-urlencoded",
      `grant_type=refresh_token&refresh_token=${old}&client_id=client-test&client_secret=secret-test`,
    ])
    expect([first.headers.authorization, second.body, retried.headers.authorization]).toEqual([
      "Bearer a1",
      `grant_type=refresh_token&refresh_token=${rotated}&client_id=client-test&client_secret=secret-test`,
      "Bearer a2",
    ])
    expect(consent.renewals).toEqual([
      { token: "a1", rotated, scopes: ["contacts.read"] },
      { token: "a2", rotated: again, scopes: null },
    ])
  })

  it("should sign again after a 401 with a newer access token stored meanwhile, without renewing", async () => {
    register()
    const consent = memoryConsent(token())
    const tokens = memoryTokens({ token: "a1", expiresAt: new Date(Date.now() + 600_000) })
    const send = vi.fn<Fetch>(async (_url, init) => {
      if (new Headers(init.headers).get("authorization") !== "Bearer a1") return json({ scopes: ["a"] })
      // Un autre appel range un jeton neuf pendant que celui-ci se fait refuser le sien.
      await tokens.write({ token: "a2", expiresAt: new Date(Date.now() + 600_000) })
      return json({}, 401)
    })
    vi.stubGlobal("fetch", send)
    await getCompany({ fields: {}, settings: {}, tokens, consent })
    expect([send.mock.calls.map(([, init]) => new Headers(init.headers).get("authorization")), consent.renewals]).toEqual([["Bearer a1", "Bearer a2"], []])
  })

  it("should refuse a refresh token longer than an entered field, keeping nothing", async () => {
    register()
    const consent = memoryConsent(token())
    stub(json({ access_token: "a1", refresh_token: "r".repeat(SECRET_FIELD_MAX + 1), expires_in: 3600 }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const error = await refusal(getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "old", expiresAt: new Date(Date.now() - 1000) }), consent }))
    expect([error.code, error.message, consent.renewals]).toEqual(["upstream_error", "Crm sent an unreadable token answer. Retry later.", []])
  })

  it("should refuse an access token longer than its bound, keeping nothing", async () => {
    register()
    const consent = memoryConsent(token())
    stub(json({ access_token: "a".repeat(ACCESS_TOKEN_MAX + 1), refresh_token: token(), expires_in: 3600 }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const error = await refusal(getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "old", expiresAt: new Date(Date.now() - 1000) }), consent }))
    expect([error.code, error.message, consent.renewals]).toEqual(["upstream_error", "Crm sent an unreadable token answer. Retry later.", []])
  })

  it.each([
    ["too long", "s".repeat(GRANTED_SCOPES_MAX + 1)],
    ["with a control character", "contacts.read\u0000"],
  ])("should keep the tokens given with scopes %s, the scopes left out", async (_name, scope) => {
    register()
    const [old, rotated] = [token(), token()]
    const consent = memoryConsent(old)
    stub(json({ access_token: "a1", refresh_token: rotated, expires_in: 3600, scope }), json({ scopes: ["a"] }))
    const said = vi.spyOn(console, "error").mockImplementation(() => {})
    await getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "old", expiresAt: new Date(Date.now() - 1000) }), consent })
    expect(consent.renewals).toEqual([{ token: "a1", rotated, scopes: null }])
    expect(said.mock.calls.flat().join(" ")).toContain("unreadable scopes, left out")
  })

  it("should mark the account to connect again when the third party refuses the refresh token, never masking it", async () => {
    register()
    const refresh = token()
    const consent = memoryConsent(refresh)
    stub(json({ error: "invalid_grant", error_description: `bad ${refresh}` }, 400))
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const error = await refusal(getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "old", expiresAt: new Date(Date.now() - 1000) }), consent }))
    expect([error.code, error.message, consent.revocations]).toEqual(["not_enabled", "to connect again: Crm no longer accepts its authorization (expired or revoked)", ["Crm no longer accepts its authorization (expired or revoked)"]])
    expect(loggedText(errors).includes(refresh)).toBe(false)
  })

  it("should say that the OAuth application was refused, without changing the account", async () => {
    register()
    const consent = memoryConsent(token())
    stub(json({ error: "invalid_client" }, 401))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const error = await refusal(getCompany({ fields: {}, settings: {}, tokens: memoryTokens(), consent }))
    expect([error.code, error.message, consent.revocations]).toEqual([
      "upstream_error",
      "Crm refused the OAuth application of this application: ask whoever runs this application to check its client id and secret.",
      [],
    ])
  })

  it("should read a refusal sent with status 200 and no access token (Slack's ok false) as a refusal, never as a retry", async () => {
    register()
    vi.spyOn(console, "error").mockImplementation(() => {})
    const expired = { fields: {}, settings: {}, tokens: memoryTokens({ token: "old", expiresAt: new Date(Date.now() - 1000) }) }
    const revoked = memoryConsent(token())
    stub(json({ ok: false, error: "invalid_refresh_token" }))
    const grant = await refusal(getCompany({ ...expired, consent: revoked }))
    expect([grant.code, revoked.revocations]).toEqual(["not_enabled", ["Crm no longer accepts its authorization (expired or revoked)"]])
    const kept = memoryConsent(token())
    stub(json({ ok: false, error: "bad_client_secret" }))
    const client = await refusal(getCompany({ ...expired, consent: kept }))
    expect([client.code, client.message, kept.revocations]).toEqual([
      "upstream_error",
      "Crm refused the OAuth application of this application: ask whoever runs this application to check its client id and secret.",
      [],
    ])
    stub(json({ ok: false, error: "pkce_not_allowed" }))
    const other = await refusal(getCompany({ ...expired, consent: memoryConsent(token()) }))
    expect([other.code, other.message]).toEqual(["upstream_error", "Crm refused the token request (other error)."])
  })

  it.each(["internal_error", "service_unavailable", "request_timeout"])(
    "should keep a passing failure sent with status 200 (%s) as a retry, the account kept",
    async (code) => {
      register()
      vi.spyOn(console, "error").mockImplementation(() => {})
      const kept = memoryConsent(token())
      stub(json({ ok: false, error: code }))
      const error = await refusal(getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "old", expiresAt: new Date(Date.now() - 1000) }), consent: kept }))
      expect([error.code, error.message, kept.revocations]).toEqual(["upstream_error", "Crm refused the token request (status 200, other error). Retry later.", []])
    },
  )

  it("should refuse an authorization code that the third party refuses with status 200 (invalid_code), asking to connect again", async () => {
    register()
    vi.spyOn(console, "error").mockImplementation(() => {})
    const declared = declaredConnector("crm")?.accesses[0]
    if (declared?.auth.kind !== "user_consent") throw new Error("not a consent")
    const { send } = stub(json({ ok: false, error: "invalid_code" }))
    const error = await refusal(
      exchangeCode(
        { definition: declared.definition, auth: declared.auth, application: TEST_APPLICATION, pacingKey: "token:test", fetcher: send },
        { code: "code-1", redirectUri: "https://acme.test/cb", verifier: "v" },
      ),
    )
    expect([error.code, error.message]).toEqual(["invalid_arguments", "Crm refused the authorization code (expired or already used). Connect the account again."])
  })

  it("should ask to connect again an expired token that does not renew (refresh none), sending nothing", async () => {
    register(consentVariant({ refresh: "none", rotates: undefined }))
    const consent = memoryConsent(null)
    const { send } = stub()
    const error = await refusal(getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "old", expiresAt: new Date(Date.now() - 1000) }), consent }))
    expect([error.code, consent.revocations, send.mock.calls.length]).toEqual(["not_enabled", ["its Crm authorization expired"], 0])
  })

  it("should exchange the current access token when the description says so", async () => {
    register(consentVariant({ refresh: "exchange", rotates: undefined, exchange: { grantType: "fb_exchange_token", tokenParam: "fb_exchange_token" } }))
    const consent = memoryConsent(null)
    const { sent } = stub(json({ access_token: "a1", expires_in: 5_000_000 }), json({ scopes: ["a"] }))
    await getCompany({ fields: {}, settings: {}, tokens: memoryTokens({ token: "current", expiresAt: new Date(Date.now() + 10_000) }), consent })
    expect([sent()[0].body, sent()[1].headers.authorization]).toEqual(["grant_type=fb_exchange_token&fb_exchange_token=current&client_id=client-test&client_secret=secret-test", "Bearer a1"])
  })
})
