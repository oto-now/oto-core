// @vitest-environment node
// L'adresse de connexion d'un consentement (`application-oauth-d-une-organisation.md` § L'adresse de connexion), sans base ni
// réseau : l'hôte admis d'un réglage `url`, l'adresse d'un jeton comparée à celle de l'application, ce que la déclaration
// refuse, et la liaison gardée d'une application, jugée en un seul endroit.
import { afterEach, describe, expect, it } from "vitest"
import { applicationFamily, type OrgApplicationFamily } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { boundFor, boundState, secretHostsIn } from "../../packages/plateforme/server/connectors/org-application-binding"
import { prepareUserConsent } from "../../packages/plateforme/server/connectors/oauth-user"
import { hostPatternProblem, sameHost, settingHostProblem } from "../../packages/plateforme/server/connectors/setting-host"
import { settingValueProblem } from "../../packages/plateforme/server/connectors/settings"
import { addressedConsentConnector, LOGIN_HOST, REVOCABLE_APPLICATION, revocableConsentConnector } from "../factories/described-connector"
import { ACCEPTED_ADDRESSES, REFUSED_ADDRESSES } from "../helpers/login-host-cases"

const ACME = "https://acme.my.salesforce.com"

afterEach(() => registerConnectors([]))

describe("the host a url setting admits", () => {
  it.each(ACCEPTED_ADDRESSES)("should admit %s", (address) => expect(settingHostProblem(LOGIN_HOST, address)).toBeNull())
  it.each(Object.entries(REFUSED_ADDRESSES))("should refuse %s, naming the rule and never the value", (_name, address) => {
    const said = settingHostProblem(LOGIN_HOST, address)
    expect(said).toMatch(/^must /)
    expect(said).not.toContain(address.trim())
  })

  it("should match the whole host, whatever the pattern alternates", () => {
    expect(settingHostProblem("^a\\.example\\.com|b\\.example\\.com$", "https://a.example.com.example.net")).not.toBeNull()
    expect(settingHostProblem("^a\\.example\\.com|b\\.example\\.com$", "https://b.example.com")).toBeNull()
  })

  it("should refuse a pattern that is not anchored or not valid, and leave a url setting without host as it was", () => {
    expect([hostPatternProblem("example\\.com"), hostPatternProblem("^($"), hostPatternProblem(LOGIN_HOST)].map((said) => said === null)).toEqual([false, false, true])
    expect(settingValueProblem({ name: "site", label: "Site", type: "url" }, "https://Any.example.com/path")).toBeNull()
  })

  it("should compare the address given with a token as a whole, one trailing slash aside", () => {
    expect([sameHost(ACME, ACME), sameHost(ACME, `${ACME}/`)]).toEqual([true, true])
    for (const given of [undefined, null, "", `${ACME}//`, `${ACME}.example.com`, `${ACME}:443`, `${ACME}/a`, "https://acme2.my.salesforce.com", ACME.toUpperCase(), [ACME]]) expect(sameHost(ACME, given), String(given)).toBe(false)
  })
})

describe("declaring a login address that comes from the application", () => {
  type Auth = Record<string, unknown> & { identity: Record<string, unknown>; revoke: Record<string, unknown> }
  const changed = (change: (view: { baseUrl: string; settings: unknown[]; auth: Auth }) => void): ConnectorView => {
    const view = structuredClone(addressedConsentConnector("crm")) as unknown as { baseUrl: string; settings: unknown[]; auth: Auth }
    change(view)
    return view as unknown as ConnectorView
  }

  it.each<[string, RegExp, Parameters<typeof changed>[0]]>([
    ["no host on the setting", /with the host it admits/, (view) => (view.settings = [{ name: "login_url", label: "Login URL", type: "url" }])],
    ["a second setting", /takes a single setting/, (view) => view.settings.push({ name: "region", label: "Region", type: "text" })],
    ["a setting that is not a url", /takes a single setting/, (view) => (view.settings = [{ name: "login_url", label: "Login", type: "text" }])],
    ["a pattern that is not anchored", /anchored/, (view) => (view.settings = [{ name: "login_url", label: "Login URL", type: "url", host: "salesforce" }])],
    ["a token address elsewhere", /tokenUrl must start with \{login_url\}/, (view) => (view.auth.tokenUrl = "https://login.crm.example.test/token")],
    ["an authorize address elsewhere", /authorizeUrl must start with/, (view) => (view.auth.authorizeUrl = "https://login.crm.example.test/authorize")],
    ["an identity elsewhere", /identity url must start with/, (view) => (view.auth.identity.url = "https://id.crm.example.test/userinfo")],
    ["a token address on the address of the token", /tokenUrl must start with/, (view) => (view.auth.tokenUrl = "{instance_url}/token")],
    ["a revocation elsewhere", /revoke url must start with/, (view) => (view.auth.revoke.url = "https://login.crm.example.test/revoke")],
    ["no revocation", /revoke url must start with/, (view) => delete (view.auth as Record<string, unknown>).revoke],
    ["an API elsewhere", /baseUrl must start with/, (view) => (view.baseUrl = "https://api.crm.example.test")],
    ["no organization in the identity", /identity needs subject and organization/, (view) => delete view.auth.identity.organization],
    ["no subject in the identity", /identity needs subject and organization/, (view) => delete view.auth.identity.subject],
    ["two fields of the token", /fromToken takes one field/, (view) => (view.auth.fromToken = ["instance_url", "other_url"])],
  ])("should refuse %s", (_name, said, change) => {
    const view = changed(change)
    expect(prepareUserConsent(view, view.auth as never)).toMatch(said)
  })

  const options = (more: object = {}, family: object = {}): Parameters<typeof registerConnectors>[1] => ({ onOpening: ["crm"], orgApplications: { tiers: { label: "Tiers", connectors: ["crm"], ...family } }, ...more })
  const declare = (given: Parameters<typeof registerConnectors>[1], among = [addressedConsentConnector("crm")]) => () => registerConnectors(among, given)

  it("should refuse at start-up what is not on opening, in a family, by the organisation's application only", () => {
    const refused: [RegExp, () => void][] = [
      [/declare it in onOpening and in a family/, declare({})],
      [/declare it in onOpening and in a family/, declare(options({ onOpening: [] }))],
      [/declare it in onOpening and in a family/, declare({ onOpening: ["crm"] })],
      [/no OAuth application of its own/, declare(options({ oauthApplications: { crm: REVOCABLE_APPLICATION } }))],
      [/are not taken/, declare(options({}, { domainClaim: "hd" }))],
      [/are not taken/, declare(options({}, { revocationGroup: () => "g" }))],
      [/do not share the same/, declare(options({}, { connectors: ["crm", "agenda"] }), [addressedConsentConnector("crm"), revocableConsentConnector("agenda")])],
    ]
    for (const [said, run] of refused) expect(run).toThrow(said)
    expect(declare(options())).not.toThrow()
  })

  it("should group what a revocation takes along by client and address, and never with another address", () => {
    declare(options())()
    const { revocationGroup } = applicationFamily("crm") as OrgApplicationFamily
    const groups = [revocationGroup("a", ACME), revocationGroup("b", ACME), revocationGroup("a", "https://autre.my.salesforce.com")]
    expect(new Set(groups).size).toBe(3)
    expect([revocationGroup("a", ACME) === groups[0], revocationGroup("a", null)]).toEqual([true, null])
  })
})

describe("what an application was entered for", () => {
  const familyFor = (connector: ConnectorView, family: object) => {
    registerConnectors([connector], { onOpening: ["crm"], orgApplications: { tiers: { label: "Tiers", connectors: ["crm"], ...family } } })
    return applicationFamily("crm") as OrgApplicationFamily
  }

  it("should bind to the address entered, and be stale for any other", () => {
    const family = familyFor(addressedConsentConnector("crm"), {})
    const bound = boundFor(family, ACME) as string
    expect(secretHostsIn(bound)).toEqual(["acme.my.salesforce.com"])
    expect(bound).not.toContain("{")
    expect(boundState({ bound_to: bound, address: ACME }, family)).toBe("ready")
    for (const address of ["https://autre.my.salesforce.com", null, "https://login.salesforce.com"]) expect(boundState({ bound_to: bound, address }, family), String(address)).toBe("stale")
    expect([boundFor(family, null), boundFor(family, "https://login.salesforce.com"), boundState(undefined, family)]).toEqual([null, null, "missing"])
  })

  it("should keep the fixed addresses of another provider as they were, and take no address there", () => {
    const family = familyFor(revocableConsentConnector("crm"), { domainClaim: "hd", revocationGroup: () => "g" })
    expect([family.login, boundFor(family, null), boundFor(family, ACME)]).toEqual([null, family.boundTo, null])
    expect(boundState({ bound_to: family.boundTo, address: null }, family)).toBe("ready")
    expect(family.boundTo).toBe("token=https://login.crm.example.test/token authorize=https://login.crm.example.test/authorize revoke=https://login.crm.example.test/revoke")
  })
})
