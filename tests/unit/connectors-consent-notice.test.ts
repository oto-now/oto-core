// @vitest-environment node
// Ce que la personne lit avant son consentement (`consentNotices`, `connecteurs-et-comptes.md` § Avant le départ), sans
// base : contrôlé à la déclaration, tout ou rien, puis servi au formulaire de l'accès à consentement, à lui seul.
import { afterEach, describe, expect, it } from "vitest"
import type { ConsentNotice } from "../../packages/plateforme/schemas"
import { connectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { describedConnector, keyOrSignInConnector, TEST_APPLICATION } from "../factories/described-connector"

const NOTICE: ConsentNotice = { reads: "Vos contacts.", changes: null, purpose: "Répondre à vos demandes.", recipients: "Votre assistant.", privacyUrl: "https://acme.example.test/privacy" }
const register = (notice: unknown, name = "crm") =>
  registerConnectors([keyOrSignInConnector(), describedConnector("other")], { oauthApplications: { crm: TEST_APPLICATION }, consentNotices: { [name]: notice as ConsentNotice } })

describe("what a person reads before their consent", () => {
  afterEach(() => registerConnectors([]))

  it("should serve the host's text on the form of the consent, never on that of a key, and nothing without it", () => {
    register(NOTICE)
    expect(connectorAccountForms().map((form) => [form.connector, form.consent, form.consentNotice])).toEqual(expect.arrayContaining([["crm", true, NOTICE], ["crm", false, undefined], ["other", false, undefined]]))
    registerConnectors([keyOrSignInConnector()], { oauthApplications: { crm: TEST_APPLICATION } })
    expect(connectorAccountForms().some((form) => "consentNotice" in form)).toBe(false)
  })

  it("should refuse an incomplete or malformed text, and one for a connector without a consent, before anything is declared", () => {
    const cases: [unknown, RegExp, string?][] = [
      [{ ...NOTICE, reads: " " }, /needs reads/],
      [{ ...NOTICE, recipients: undefined }, /needs recipients/],
      [{ ...NOTICE, purpose: "x".repeat(501) }, /needs purpose/],
      [{ ...NOTICE, changes: undefined }, /needs changes/],
      [{ ...NOTICE, changes: "" }, /needs changes/],
      [{ ...NOTICE, privacyUrl: "http://acme.example.test/privacy" }, /needs privacyUrl/],
      [{ ...NOTICE, privacyUrl: "javascript:alert(1)" }, /needs privacyUrl/],
      [{ ...NOTICE, privacyUrl: "/privacy" }, /needs privacyUrl/],
      [{ ...NOTICE, note: "x" }, /unknown key note/],
      ["text", /must be an object/],
      [NOTICE, /no connector of this name with an oauth2_user access/, "other"],
      [NOTICE, /no connector of this name with an oauth2_user access/, "absent"],
    ]
    for (const [notice, message, name] of cases) expect(() => register(notice, name), message.source).toThrow(message)
    expect(connectorAccountForms()).toEqual([])
  })
})
