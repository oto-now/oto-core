// Le prestataire d'un connecteur payé par la clé de l'hôte (`registerConnectors`, `providers`) : ce que la déclaration
// admet et refuse, et l'empreinte de ses textes.
import { afterEach, describe, expect, it } from "vitest"
import type { ConnectorProvider } from "../../packages/plateforme/schemas"
import { providerOf } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { describedConnector, hostedConnector, PROVIDER } from "../factories/described-connector"

const declare = (providers: Record<string, unknown>) => registerConnectors([describedConnector("crm"), hostedConnector("reseau")], { providers: providers as Record<string, ConnectorProvider> })
const digestOf = (provider: ConnectorProvider) => {
  declare({ reseau: provider })
  return providerOf("reseau")?.digest
}
afterEach(() => registerConnectors([]))

describe("registerConnectors, providers", () => {
  it("should keep the provider of a connector on the host's key, and none for the others", () => {
    declare({ reseau: PROVIDER })
    expect([providerOf("reseau"), providerOf("crm"), providerOf("absent")]).toEqual([{ ...PROVIDER, digest: expect.stringMatching(/^[0-9a-f]{64}$/) }, null, null])
  })

  it("should give another digest to any other word, in either language, and the same one to the same words in another order", () => {
    const { title, description, authorization } = PROVIDER
    const digest = digestOf(PROVIDER)
    expect(digestOf({ authorization, description, title: { en: title.en, fr: title.fr } })).toBe(digest)
    for (const changed of [{ title: { ...title, fr: "Autre" } }, { description: { ...description, en: "Other" } }, { authorization: { ...authorization, en: "Other" } }]) expect(digestOf({ ...PROVIDER, ...changed })).not.toBe(digest)
  })

  it.each([
    ["an unknown connector", { absent: PROVIDER }, "Provider for absent: no connector of this name with a host field is declared."],
    ["a connector the client pays with its own key", { crm: PROVIDER }, "Provider for crm: no connector of this name with a host field is declared."],
    ["a provider that is not an object", { reseau: "Relais" }, "must be an object"],
    ["an unknown key", { reseau: { ...PROVIDER, url: "https://relais.example.test" } }, "unknown key url"],
    ["an empty title", { reseau: { ...PROVIDER, title: { fr: " ", en: "Title" } } }, "needs title in fr and en"],
    ["a missing language", { reseau: { ...PROVIDER, description: { fr: "Relais" } } }, "needs description in fr and en"],
    ["a missing authorization", { reseau: { title: PROVIDER.title, description: PROVIDER.description } }, "needs authorization in fr and en"],
  ])("should refuse %s, and declare nothing", (_, providers, message) => {
    expect(() => declare(providers)).toThrow(message)
    expect(providerOf("reseau")).toBeNull()
  })
})
