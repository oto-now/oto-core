// @vitest-environment node
// La déclaration de l'ouverture par l'hôte (`application-oauth-d-une-organisation.md`) : un connecteur « sur ouverture »
// déclaré, une famille dont les connecteurs partagent leurs adresses, savent révoquer et calculent le même groupe que
// l'hôte ; et le domaine lu dans le jeton d'identité. Le fournisseur n'est jamais joint.
import { afterEach, describe, expect, it } from "vitest"
import { applicationFamily, declaredOpenings } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { requireExpectedDomain } from "../../packages/plateforme/server/connectors/identity-token"
import { isOnOpening } from "../../packages/plateforme/server/connectors/openings"
import type { OrgApplicationOption } from "../../packages/plateforme/server/connectors/opening-declaration"
import { consentConnector, describedConnector, REVOCABLE_APPLICATION, revocableConsentConnector } from "../factories/described-connector"

const family = (more: Partial<OrgApplicationOption> = {}): OrgApplicationOption => ({ label: "Tiers", connectors: ["crm", "agenda"], domainClaim: "hd", revocationGroup: () => "project-test", ...more })
const elsewhere = () => {
  const base = revocableConsentConnector("agenda")
  return { ...base, auth: { ...base.auth, tokenUrl: "https://login.other.example.test/token" } as typeof base.auth }
}

afterEach(() => registerConnectors([]))

describe("declaring what opens organisation by organisation", () => {
  const connectors = [revocableConsentConnector("crm"), revocableConsentConnector("agenda"), consentConnector("plain"), describedConnector("keyed")]
  const declare = (options: Parameters<typeof registerConnectors>[1], among = connectors) => () => registerConnectors(among, options)

  it("should declare nothing by default, and keep what the host names", () => {
    declare({})()
    expect([declaredOpenings().onOpening.size, declaredOpenings().families.size, isOnOpening("crm")]).toEqual([0, 0, false])
    declare({ onOpening: ["crm"], orgApplications: { tiers: family() }, oauthApplications: { crm: REVOCABLE_APPLICATION } })()
    expect([isOnOpening("crm"), isOnOpening("agenda"), applicationFamily("agenda")?.provider, applicationFamily("plain")]).toEqual([true, false, "tiers", null])
    expect(applicationFamily("crm")?.hostGroups).toEqual(new Set(["project-test"]))
  })

  it("should refuse at start-up what would only show once an authorization is lost, and keep the declaration in place", () => {
    declare({ onOpening: ["crm"] })()
    const refused: [RegExp, Parameters<typeof registerConnectors>[1], typeof connectors?][] = [
      [/nowhere is on opening/, { onOpening: ["nowhere"] }],
      [/no connector nowhere/, { orgApplications: { tiers: family({ connectors: ["nowhere"] }) } }],
      [/does not declare revoke/, { orgApplications: { tiers: family({ connectors: ["plain"] }) } }],
      [/exactly one oauth2_user access/, { orgApplications: { tiers: family({ connectors: ["keyed"] }) } }],
      [/do not share the same/, { orgApplications: { tiers: family() } }, [connectors[0], elsewhere()]],
      [/already named by a family/, { orgApplications: { tiers: family(), other: family() } }],
      [/revocationGroup does not give/, { oauthApplications: { crm: REVOCABLE_APPLICATION }, orgApplications: { tiers: family({ revocationGroup: () => "another" }) } }],
      [/revocationGroup does not give/, { oauthApplications: { crm: REVOCABLE_APPLICATION }, orgApplications: { tiers: family({ revocationGroup: () => null }) } }],
      [/lowercase ASCII/, { orgApplications: { "Le Tiers": family() } }],
      [/domainClaim/, { orgApplications: { tiers: family({ domainClaim: "" }) } }],
      [/label/, { orgApplications: { tiers: family({ label: " " }) } }],
    ]
    for (const [said, options, among] of refused) expect(declare(options, among)).toThrow(said)
    expect(isOnOpening("crm")).toBe(true)
  })
})

describe("the domain said by the identity token", () => {
  const token = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`
  const judged = (idToken: string | null, manageUrl: string | null = null) => () =>
    requireExpectedDomain(idToken, { claim: "hd", allowed: ["acme.test"], clientId: "client" }, { label: "Crm", manageUrl })

  it("should accept an expected domain, whatever its case, from a token issued to this client", () => {
    expect(judged(token({ aud: "client", hd: "acme.test" }))).not.toThrow()
    expect(judged(token({ aud: ["other", "client"], hd: "ACME.test" }))).not.toThrow()
  })

  it("should refuse an absent, foreign or unreadable one, without repeating it", () => {
    const refused = [null, "", "a.b", "h.%%%.s", token([]), token({ aud: "client" }), token({ aud: "client", hd: "" }), token({ aud: "client", hd: "sub.acme.test" }), token({ aud: "client", hd: ["acme.test"] }), token({ aud: "other", hd: "acme.test" }), token({ hd: "acme.test" }), `${token({ aud: "client", hd: "acme.test" })}.more`]
    for (const one of refused) expect(judged(one), String(one)).toThrow(/not in the domains expected/)
    expect(judged(token({ aud: "client", hd: "partner.test" }))).not.toThrow(/partner/)
  })

  it("should say that the authorization may still be active at the provider, and where to withdraw it", () => {
    const foreign = token({ aud: "client", hd: "partner.test" })
    expect(judged(foreign, "https://my.crm.example.test/apps")).toThrow(/may still be active at Crm: withdraw it at https:\/\/my\.crm\.example\.test\/apps\./)
    expect(judged(foreign)).toThrow(/withdraw it in the settings of that account\./)
  })
})
