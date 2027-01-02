// @vitest-environment node
// Où part la clé d'un compte (`key-destination.ts`) : la même origine garde la clé, une autre la redemande ; et, pour
// chaque connecteur partagé, chaque réglage rangé à la main selon qu'il choisit l'hôte ou non.
import { connectors } from "@otomata_tech/connectors"
import { describe, expect, it } from "vitest"
import type { DeclaredAccess } from "../../packages/plateforme/server/catalog/connector-source"
import { hostSettings, keptElsewhere, keyGoesElsewhere } from "../../packages/plateforme/server/connectors/key-destination"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { describedConnector } from "../factories/described-connector"

type Addressed = Pick<DeclaredAccess, "definition" | "auth">

const CREDENTIAL = [
  { name: "client_id", label: "Client ID", secret: false },
  { name: "client_secret", label: "Client secret", secret: true },
]

const access = (given: Partial<ConnectorView>, auth: Addressed["auth"] = { kind: "none" }): Addressed => ({
  definition: { ...describedConnector("maison"), credential: CREDENTIAL, ...given },
  auth,
})

const ADDRESS = { name: "server", label: "Address", type: "url" } as const
const own = access({ baseUrl: "{server}/api", settings: [ADDRESS] })
const tenant = access({ baseUrl: "https://{tenant}.exemple.test/{space}", settings: [{ name: "tenant", label: "Tenant", type: "text", pattern: "^.+$" }, { name: "space", label: "Space", type: "text", pattern: "^.+$" }] })
const regions = access({
  baseUrl: undefined,
  baseUrls: { setting: "region", values: { us: "https://api.exemple.test", eu: "https://eu.exemple.test" } },
  settings: [{ name: "region", label: "Region", type: "choice", choices: ["us", "eu"], default: "us" }],
})
const exchange = access(
  { baseUrl: "https://api.exemple.test", settings: [ADDRESS] },
  { kind: "client_credentials", scope: null, token: { template: "{server}/token" }, tokenRequest: "form", clientAuth: "body", clientId: "client_id", clientSecret: "client_secret", expiresInDefault: null, prefix: "Bearer " },
)

describe("where the key of an account goes", () => {
  it.each([
    ["another path", own, { server: "https://a.exemple.test/un" }, { server: "https://a.exemple.test/deux" }, false],
    ["the default port, spelled out", own, { server: "https://a.exemple.test" }, { server: "https://a.exemple.test:443" }, false],
    ["what follows the host", tenant, { tenant: "un", space: "a" }, { tenant: "un", space: "b" }, false],
    ["what follows the host, set for the first time", tenant, { tenant: "un" }, { tenant: "un", space: "b" }, false],
    ["the default region, spelled out", regions, {}, { region: "us" }, false],
    ["no address, before nor after", own, {}, {}, false],
    ["another host", own, { server: "https://a.exemple.test" }, { server: "https://b.exemple.test" }, true],
    ["another port", own, { server: "https://a.exemple.test" }, { server: "https://a.exemple.test:8443" }, true],
    ["a part of the host", tenant, { tenant: "un", space: "a" }, { tenant: "deux", space: "a" }, true],
    ["another region", regions, {}, { region: "eu" }, true],
    ["a first address", own, {}, { server: "https://a.exemple.test" }, true],
    ["an address removed", own, { server: "https://a.exemple.test" }, {}, true],
    ["the token endpoint alone", exchange, { server: "https://a.exemple.test" }, { server: "https://b.exemple.test" }, true],
  ])("should compare origins: %s", (...[, given, before, after, elsewhere]) => {
    expect(keyGoesElsewhere(given, before, after)).toBe(elsewhere)
  })

  it("should keep the fields that are not secret, and ask for each secret one", () => {
    const previous = { client_id: "id", client_secret: "old" }
    expect(keptElsewhere(own, previous, { client_secret: "new" })).toEqual({ client_id: "id" })
    expect(keptElsewhere(own, previous, { client_secret: null })).toEqual({ client_id: "id" })
    expect(keptElsewhere(own, { client_id: "id" }, {})).toEqual({ client_id: "id" })
    expect(() => keptElsewhere(own, previous, { client_id: "other" })).toThrow(
      expect.objectContaining({ code: "invalid_arguments", details: { reason: "key_for_new_address", fields: ["client_secret"] } }),
    )
  })
})

/** Les réglages des connecteurs partagés qui choisissent l'hôte où part la clé, puis tous les autres. */
const HOST = [
  "amplitude.region",
  "emailbison.instance_url",
  "fillout.region",
  "gocardless.environment",
  "salesforce.login_url",
  "threecx.base_url",
  "typeform.region",
  "yousign.environment",
  "zohoanalytics.data_center",
  "zohocrm.data_center",
  "zohodesk.data_center",
]
const NOT_HOST = [
  "crisp.website_id",
  "malibou.organization_id",
  "metricool.user_id",
  "microsoft_app.mailbox",
  "microsoft_app.tenant",
  "payfit.company_id",
  "zeendoc.url_client",
  "zohoanalytics.org_id",
  "zohodesk.org_id",
]

describe("the settings of the shared connectors", () => {
  type Shared = { name: string; auth: { tokenUrl?: string; tokenUrls?: unknown }; settings?: readonly { name: string }[] }
  const accesses = connectors.flatMap((connector): Shared[] => {
    const own = connector as unknown as Shared & { accesses?: readonly Shared[] }
    return own.accesses?.map((one) => ({ ...own, ...one, name: own.name })) ?? [own]
  })
  const token = (auth: Shared["auth"]) => (auth.tokenUrls ? { bySetting: auth.tokenUrls } : { template: auth.tokenUrl ?? "" })
  const chosen = accesses.flatMap((definition) => hostSettings({ definition, auth: { token: token(definition.auth) } } as unknown as Addressed).map((name) => `${definition.name}.${name}`))
  const all = accesses.flatMap((definition) => (definition.settings ?? []).map(({ name }) => `${definition.name}.${name}`))

  it("should each be sorted by hand: a new one says whether it chooses the host", () => {
    expect([...new Set(all)].sort()).toEqual([...HOST, ...NOT_HOST].sort())
  })

  it("should choose the host only where the list says so", () => {
    expect([...new Set(chosen)].sort()).toEqual([...HOST].sort())
  })
})
