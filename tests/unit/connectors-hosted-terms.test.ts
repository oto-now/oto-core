import { afterEach, describe, expect, it } from "vitest"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { termsContent, type HostedTerms } from "../../packages/plateforme/server/connectors/hosted-terms-declaration"
import { describedConnector, fakeHostedLinks, hostedConnector } from "../factories/described-connector"

// Le texte à accepter avant un branchement hébergé, à la déclaration : complet dans les deux langues, ou refusé en
// nommant le connecteur ; rien n'est alors déclaré.

const CHECK = { id: "read", label: { fr: "J'ai lu", en: "I have read" } }
const TERMS: HostedTerms = { version: "2026-12", text: { fr: "Texte", en: "Text" }, checks: [CHECK] }
const declare = (hostedTerms: Record<string, unknown>) =>
  registerConnectors([hostedConnector("reseau"), describedConnector("crm")], { hostedTerms: hostedTerms as Record<string, HostedTerms> })

afterEach(() => registerConnectors([]))

describe("registerConnectors, hostedTerms", () => {
  it("should keep the text of a connector whose accounts connect at the third party, and none for the others", () => {
    declare({ reseau: TERMS })
    expect([declaredConnector("reseau")?.accesses[0].hostedTerms, declaredConnector("crm")?.accesses[0].hostedTerms]).toEqual([TERMS, null])
  })

  it.each([
    ["an unknown connector", { ailleurs: TERMS }, "Hosted terms for ailleurs: no connector of this name with an accountIdentity is declared."],
    ["a connector with keys", { crm: TERMS }, "Hosted terms for crm: no connector of this name with an accountIdentity is declared."],
    ["no version", { reseau: { ...TERMS, version: "" } }, "Hosted terms for reseau need a version of 1 to 40 letters, digits, dots, _ or -."],
    ["a text in one language", { reseau: { ...TERMS, text: { fr: "Texte" } } }, "Hosted terms for reseau need a text in fr and en, 1 to 20000 characters each."],
    ["no box", { reseau: { ...TERMS, checks: [] } }, "Hosted terms for reseau need 1 to 10 checks."],
    ["a title in one language", { reseau: { ...TERMS, title: { fr: "Titre" } } }, "Hosted terms for reseau have a title: it needs fr and en, 1 to 200 characters each."],
    ["an empty button", { reseau: { ...TERMS, button: { fr: "", en: "" } } }, "Hosted terms for reseau have a button: it needs fr and en, 1 to 60 characters each."],
    ["a box twice", { reseau: { ...TERMS, checks: [CHECK, CHECK] } }, "Hosted terms for reseau need checks with distinct ids in lowercase ASCII letters, digits and _."],
    ["a box without its English", { reseau: { ...TERMS, checks: [{ id: "read", label: { fr: "J'ai lu", en: " " } }] } }, "Hosted terms for reseau need for each check a label in fr and en, 1 to 500 characters each."],
    ["a kept function the connector does not have", { reseau: { ...TERMS, sharesKeep: ["post_entry", "gone"] } }, "Hosted terms for reseau have sharesKeep: gone is no sensitive function of this connector (post_entry)."],
    ["a kept function that is not sensitive", { reseau: { ...TERMS, sharesKeep: ["rename_contact"] } }, "sharesKeep: rename_contact is no sensitive function"],
    ["a kept function that is no list", { reseau: { ...TERMS, sharesKeep: "post_entry" } }, "sharesKeep: it needs a list of function names."],
  ])("should refuse %s, and declare nothing", (_, hostedTerms, message) => {
    expect(() => declare(hostedTerms)).toThrow(message)
    expect(declaredConnector("reseau")).toBeNull()
  })

  it("should keep the functions a share in place keeps, none included, out of the archived text", () => {
    for (const sharesKeep of [["post_entry"], []]) {
      declare({ reseau: { ...TERMS, sharesKeep } })
      expect(declaredConnector("reseau")?.accesses[0].hostedTerms?.sharesKeep).toEqual(sharesKeep)
    }
    expect(termsContent({ ...TERMS, sharesKeep: ["post_entry"] })).toEqual(termsContent(TERMS))
  })

  it("should refuse a connector with a hosted link and no text, and declare nothing; without a hosted link, ask for none", () => {
    expect(() => registerConnectors([hostedConnector("reseau"), describedConnector("crm")], { hostedLinks: { reseau: fakeHostedLinks().port } })).toThrow(
      "Hosted links for reseau need hosted terms: give registerConnectors a hostedTerms.reseau, the text each person accepts before connecting their account.",
    )
    expect(declaredConnector("crm")).toBeNull()
    registerConnectors([hostedConnector("reseau")], { hostedLinks: { reseau: fakeHostedLinks().port }, hostedTerms: { reseau: TERMS } })
    expect(declaredConnector("reseau")).not.toBeNull()
    expect(() => registerConnectors([hostedConnector("reseau")])).not.toThrow()
  })
})
