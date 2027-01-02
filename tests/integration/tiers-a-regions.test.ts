// @vitest-environment node
// Un tiers à régions (`application-oauth-d-une-organisation.md` § Un tiers à régions), sur une vraie base et par les vrais services :
// la région saisie avec l'application, chaque échange à l'hôte de cette région ; l'organisation du tiers retenue au premier compte,
// exigée des suivants, portée par chaque appel, et oubliée par un administrateur. Le tiers est simulé derrière le
// transport gardé, que prend la connexion, et à la place de `fetch`, que prennent les appels.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { disableAccount, enableAccount, orgOauthApplications } from "@otomata_tech/oto_platform/server"
import { applicationFamily } from "../../packages/plateforme/server/catalog/connector-source"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { regionalConsentConnector } from "../factories/described-connector"
import { ADDRESSED, addressedSetup, clientOf, type AddressedOrganisation, type AddressedSetup } from "../helpers/application-adressee"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { newWire, type Wire } from "../helpers/private-connector-wire"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const net = vi.hoisted(() => ({ wire: null as unknown as Wire }))
vi.mock("node:dns", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:dns")>()
  const { fakeLookup } = await import("../helpers/private-connector-wire")
  const lookup = (...args: Parameters<ReturnType<typeof fakeLookup>>) => fakeLookup(net.wire)(...args)
  return { ...original, lookup, default: { ...original, lookup } }
})
vi.mock("node:https", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:https")>()
  const { fakeRequest } = await import("../helpers/private-connector-wire")
  const request = (...args: Parameters<ReturnType<typeof fakeRequest>>) => fakeRequest(net.wire)(...args)
  return { ...original, request, default: { ...original, request } }
})

const VERSION = "20270102083000"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "a provider by region"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
const [LOGIN, API] = ["https://login.crm-eu.example.test", "https://api.crm-eu.example.test"]
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })

/** Le refus d'une promesse, qui doit être un `PlatformError`. */
async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(() => null, (reason: unknown) => reason)
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

/** Le tiers sans en-tête d'organisation : rien dans un appel ne dit laquelle. */
function unnamedConnector(name: string): ConnectorView {
  const view = regionalConsentConnector(name)
  return { ...view, auth: { ...view.auth, organizationHeader: undefined } } as ConnectorView
}

describe.skipIf(!sqlConfigured || pending).each([
  ["the organization named on each call", regionalConsentConnector, true],
  ["the organization named nowhere", unnamedConnector, false],
] as const)(`${suite}, %s`, { timeout: 120_000 }, (_case, connector, named) => {
  let my: AddressedSetup
  let here: AddressedOrganisation
  let sent: { url: string; headers: Record<string, string> }[]
  let says: { organizations: unknown[]; scope: string | undefined }

  beforeAll(async () => {
    net.wire = newWire()
    my = await addressedSetup(() => net.wire, { connector, boundTo: (name) => applicationFamily(name)?.boundTo ?? "", address: "eu" })
  }, 180_000)
  afterAll(() => my?.close(), 180_000)
  beforeEach(async () => {
    net.wire = newWire()
    my.fresh()
    sent = []
    says = { organizations: [{ id: 900 }], scope: undefined }
    const answer = (url: string, headers: Record<string, string>): { status: number; body: unknown } => {
      sent.push({ url, headers })
      const body = () => {
        if (url.endsWith("/token")) return { access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_in: 3600, api_domain: "https://elsewhere.example.test", ...(says.scope === undefined ? {} : { scope: says.scope }) }
        if (url.endsWith("/me")) return { users: [{ id: 7, email: "qui@example.test" }] }
        if (url.endsWith("/organizations")) return { data: says.organizations }
        return url.endsWith("/revoke") ? {} : { items: [], has_more: false }
      }
      return { status: 200, body: body() }
    }
    net.wire.answer = ({ url, headers }) => answer(url, headers)
    vi.stubGlobal("fetch", async (to: unknown, init?: RequestInit) => json(answer(String(to), Object.fromEntries(new Headers(init?.headers))).body))
    here = await my.organisation()
    await my.setApplication(here.ada, clientOf("100"))
  }, 60_000)
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await my.clear()
  })

  const connect = (person: typeof here.ada) => my.connect(person, "qui@example.test")
  const shown = async () => (await orgOauthApplications(here.ada.db, here.ada.identity, { origin: `https://${here.ada.host}` })).find(({ provider }) => provider === ADDRESSED)
  const forget = async (person: typeof here.ada) =>
    (await handlePlateforme(
      new Request(`https://${person.host}/api/platform/admin/oauth-applications/${ADDRESSED}/organization`, { method: "DELETE", headers: { origin: `https://${person.host}`, "x-forwarded-proto": "https" } }),
      { accessToken: person.token, host: person.host, verifyToken: my.verifyToken, defer: () => {} },
    )).status

  it("should keep every exchange at the hosts of the region, and name the organization on each call", async () => {
    const account = await connect(here.lea)
    expect((await my.call(here.lea)).status).toBe("done")
    await my.expire(here.lea)
    expect((await my.call(here.lea)).status).toBe("done")
    expect(await my.disconnect(here.lea, account.id)).toBe(200)
    expect(sent.map(({ url }) => url.split("?")[0])).toEqual([`${LOGIN}/token`, `${API}/v1/me`, `${API}/v1/organizations`, `${API}/v1/contacts`, `${LOGIN}/token`, `${API}/v1/contacts`, `${LOGIN}/revoke`])
    expect(sent.filter(({ headers }) => headers.orgid === "900").map(({ url }) => url.split("?")[0])).toEqual(named ? [`${API}/v1/contacts`, `${API}/v1/contacts`] : [])
    expect(await shown()).toMatchObject({ state: "ready", sentTo: ["login.crm-eu.example.test"], accessTo: ["api.crm-eu.example.test"], login: { host: null, choices: ["com", "eu"], address: "eu", organization: "900" } })
  })

  it("should refuse a region outside the list, by the service and by the base", async () => {
    for (const address of ["in", "EU", "https://acme.my.salesforce.com", `${LOGIN}`, ""]) expect((await refusal(my.setApplication(here.ada, clientOf("200"), address))).code, address).toBe("invalid_arguments")
    for (const address of ["in", "eu ", "https://login.crm-eu.example.test"]) {
      await expect(my.admin`update platform.org_oauth_applications set address = ${address} where org_id = ${here.orgId}`, address).rejects.toThrow(/address_check/)
    }
  })

  it("should refuse a first account of several organizations, then accept it once one is kept if each call names it", async () => {
    says.organizations = [{ id: 900 }, { id: 901 }]
    expect((await refusal(connect(here.lea))).details?.reason).toBe("provider_organizations")
    expect(await my.accountsOf(here.lea)).toEqual([])
    says.organizations = [{ id: 900 }]
    await connect(here.lea)
    says.organizations = [{ id: "901" }, { id: "900" }]
    if (!named) return expect((await refusal(connect(here.claire))).details?.reason).toBe("provider_organizations")
    await connect(here.claire)
    expect((await my.accountsOf(here.claire))[0].status).toBe("active")
  })

  it.each([["another one", [{ id: 901 }]], ["others", [{ id: 901 }, { id: 902 }]], ["none", []]])("should refuse %s once one is kept", async (_name, organizations) => {
    await connect(here.lea)
    says.organizations = organizations
    expect((await refusal(connect(here.claire))).details?.reason).toBe(!named && organizations.length > 1 ? "provider_organizations" : "provider_organization")
    expect([await my.accountsOf(here.claire), (await my.applicationOf(here.ada)).provider_org_id]).toEqual([[], "900"])
  })

  it("should keep nothing when the provider grants fewer rights than asked", async () => {
    says.scope = "contacts.read,me.read"
    expect((await refusal(connect(here.lea))).details?.reason).toBe("granted_scopes")
    expect([await my.accountsOf(here.lea), (await my.applicationOf(here.ada)).provider_org_id]).toEqual([[], null])
    says.scope = "contacts.read,me.read,orgs.read"
    await connect(here.lea)
  })

  it("should let an administrator forget the organization, the accounts then to connect again", async () => {
    await connect(here.lea)
    const before = await my.applicationOf(here.ada)
    expect(await forget(here.claire)).toBe(403)
    expect(await my.applicationOf(here.ada)).toEqual(before)
    expect(await forget(here.ada)).toBe(200)
    expect(await my.applicationOf(here.ada)).toEqual({ ...before, provider_org_id: null })
    expect((await my.accountsOf(here.lea))[0].status).toBe("error")
    expect(await forget(here.ada)).toBe(404)
    sent = []
    await refusal(my.call(here.lea))
    expect(sent).toEqual([])
    says.organizations = [{ id: 901 }]
    await connect(here.lea)
    expect([(await my.accountsOf(here.lea))[0].status, (await my.applicationOf(here.ada)).provider_org_id]).toEqual(["active", "901"])
  })

  describe("an account kept under another organization", () => {
    const disable = (id: string) => disableAccount(here.lea.db, here.lea.identity, { account_id: id })
    const enable = (id: string) => enableAccount(here.lea.db, here.lea.identity, { account_id: id })
    /** Une autre organisation se retient par le compte d'une autre personne. */
    const another = async () => {
      says.organizations = [{ id: 901 }]
      await connect(here.claire)
    }
    const refused = async () => {
      sent = []
      await refusal(my.call(here.lea))
      await my.expire(here.lea)
      await refusal(my.call(here.lea))
      expect(sent).toEqual([])
    }

    it("should serve nothing once enabled again, disabled before the organization was forgotten", async () => {
      const { id } = await connect(here.lea)
      await disable(id)
      expect(await forget(here.ada)).toBe(200)
      await enable(id)
      await refused()
      await another()
      await refused()
      says.organizations = [{ id: 901 }]
      await connect(here.lea)
      expect((await my.call(here.lea)).status).toBe("done")
    })

    it("should serve nothing once disabled then enabled again after the organization was forgotten", async () => {
      const { id } = await connect(here.lea)
      expect(await forget(here.ada)).toBe(200)
      await another()
      await disable(id)
      await enable(id)
      expect((await my.accountsOf(here.lea))[0].status).toBe("active")
      await refused()
    })
  })
})
