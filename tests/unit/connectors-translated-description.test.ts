// @vitest-environment node
// La description d'un connecteur traduite par l'hôte (`translatedDescriptions`, `connecteurs-et-comptes.md` § Avant de saisir
// une clé), sans base : contrôlée à la déclaration, puis servie aux seuls formulaires où une clé se saisit.
import { afterEach, describe, expect, it } from "vitest"
import { connectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { TranslatedDescription } from "../../packages/plateforme/server/connectors/translated-description"
import { consentConnector, describedConnector, keyOrSignInConnector, TEST_APPLICATION } from "../factories/described-connector"

const SOURCE = "Images, with your own key. The images you choose are sent to the provider."
const TEXT = "Des images, avec votre clé. Les images que vous choisissez partent chez le fournisseur."
const register = (translation: unknown, name = "crm") =>
  registerConnectors([{ ...keyOrSignInConnector(), description: SOURCE }, describedConnector("other"), { ...consentConnector("agenda"), description: SOURCE }], {
    oauthApplications: { crm: TEST_APPLICATION, agenda: TEST_APPLICATION },
    translatedDescriptions: { [name]: translation as TranslatedDescription },
  })

describe("the description of a connector, translated for the person who enters its key", () => {
  afterEach(() => registerConnectors([]))

  it("should be on the form that takes a key, never on that of a consent, and nowhere without a translation", () => {
    register({ source: SOURCE, text: TEXT })
    expect(connectorAccountForms().map((form) => [form.connector, form.fields.length > 0, form.description])).toEqual(
      expect.arrayContaining([["crm", true, TEXT], ["crm", false, undefined], ["other", true, undefined], ["agenda", false, undefined]]),
    )
  })

  it("should refuse a translation of another text, a malformed one, and one for a connector without a key, before anything is declared", () => {
    const cases: [unknown, RegExp, string?][] = [
      [{ source: `${SOURCE} More.`, text: TEXT }, /translate it again/],
      [{ source: undefined, text: TEXT }, /translate it again/],
      [{ source: SOURCE, text: " " }, /needs text/],
      [{ source: SOURCE, text: "x".repeat(2001) }, /needs text/],
      [{ source: SOURCE, text: TEXT, note: "x" }, /source and text only/],
      [TEXT, /source and text only/],
      [{ source: SOURCE, text: TEXT }, /no connector of this name with a key/, "agenda"],
      [{ source: SOURCE, text: TEXT }, /no connector of this name with a key/, "absent"],
    ]
    for (const [translation, message, name] of cases) expect(() => register(translation, name), message.source).toThrow(message)
    expect(connectorAccountForms()).toEqual([])
  })
})
