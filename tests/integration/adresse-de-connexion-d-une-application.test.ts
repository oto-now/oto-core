// @vitest-environment node
// L'adresse de connexion saisie avec l'application OAuth d'une organisation (`application-oauth-d-une-organisation.md`
// § L'adresse de connexion), sur une vraie base et par les vrais services : ses hôtes admis, par le service et par la base ;
// le client, le secret, le code et les jetons à ce seul hôte ; l'adresse rendue avec un jeton comparée, jamais suivie ;
// l'organisation du tiers retenue au premier compte ; ce qu'exige un changement d'adresse. Le tiers est simulé derrière le
// vrai transport gardé, sans réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { orgOauthApplications, removeOrgOauthApplication } from "@otomata_tech/oto_platform/server"
import { connectorAccountForms, connectorForms, orgConnectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { openConnector } from "../../packages/plateforme/server/connectors/opening-changes"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { runJobs } from "../../packages/plateforme/server/jobs/runner"
import { ACME, ADDRESSED, ADDRESSED_BOUND_TO, addressedSetup, clientOf, hostOf, pathOf, SANDBOX, type AddressedOrganisation, type AddressedSetup } from "../helpers/application-adressee"
import type { Client } from "../helpers/application-d-une-organisation"
import { ACCEPTED_ADDRESSES, REFUSED_ADDRESSES } from "../helpers/login-host-cases"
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

const VERSION = "20261231133000"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "the login address of an organisation's OAuth application"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

const [TOKEN, USERINFO, REVOKE] = ["/services/oauth2/token", "/services/oauth2/userinfo", "/services/oauth2/revoke"]
const STRANGER = "https://autre.my.salesforce.com"

/** Le refus d'une promesse, qui doit être un `PlatformError`. */
async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(() => null, (reason: unknown) => reason)
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let my: AddressedSetup
  let here: AddressedOrganisation
  let client: Client
  let spied: ReturnType<AddressedSetup["fresh"]>

  beforeAll(async () => {
    net.wire = newWire()
    my = await addressedSetup(() => net.wire)
  }, 180_000)
  afterAll(() => my?.close(), 180_000)
  beforeEach(async () => {
    net.wire = newWire()
    spied = my.fresh()
    here = await my.organisation()
    client = clientOf("100")
    await my.setApplication(here.ada, client)
  }, 60_000)
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await my.clear()
  })

  const paths = () => net.wire.requests.map(pathOf)
  const hosts = () => [...new Set(net.wire.requests.map(hostOf))]

  it("should register and remove it by the route of the screen, the journal keeping the third party alone, and refuse a member", async () => {
    const path = `admin/oauth-applications/${ADDRESSED}`
    const send = async (person: typeof here.ada, method: string, body?: unknown) => {
      const request = new Request(`https://${person.host}/api/platform/${path}`, {
        method,
        headers: { origin: `https://${person.host}`, "x-forwarded-proto": "https", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const response = await handlePlateforme(request, { accessToken: person.token, host: person.host, verifyToken: my.verifyToken, defer: (task) => void deferred.push(task()) })
      return { status: response.status, text: await response.text() }
    }
    const deferred: Promise<void>[] = []
    const next = clientOf("200")
    const body = { client_id: next.clientId, client_secret: next.clientSecret, bound_to: ADDRESSED_BOUND_TO, address: SANDBOX }

    for (const [method, given] of [["POST", body], ["DELETE", undefined]] as const) {
      const refused = await send(here.lea, method, given)
      expect([refused.status, refused.text.includes(next.clientSecret)]).toEqual([403, false])
    }
    const posted = await send(here.ada, "POST", body)
    expect([posted.status, JSON.parse(posted.text).data.application]).toEqual([200, expect.objectContaining({ provider: ADDRESSED, state: "ready", clientId: next.clientId, sentTo: [new URL(SANDBOX).host] })])
    expect(posted.text).not.toContain(next.clientSecret)
    const removed = await send(here.ada, "DELETE")
    expect([removed.status, JSON.parse(removed.text).data.application]).toEqual([200, expect.objectContaining({ state: "missing", clientId: null })])

    await Promise.all(deferred)
    const lines = JSON.stringify(await my.admin`select to_jsonb(j) as line from platform.journal j where org_id = ${here.ada.identity.org.id} and tool like '%oauth-applications%'`)
    expect(lines).toContain(ADDRESSED)
    for (const value of [next.clientId, next.clientSecret, SANDBOX]) {
      expect(lines).not.toContain(value)
      expect(spied.logged()).not.toContain(value)
    }
  })

  it("should send the client, the code and the tokens to the application's host only, by the guarded transport", async () => {
    const { url } = await my.start(here.lea)
    expect(url.startsWith(`${ACME}/services/oauth2/authorize?`)).toBe(true)
    expect(new URL(url).searchParams.get("code_challenge_method")).toBe("S256")
    const { account } = await my.back(here.lea, url)
    expect(account.label).toBeTruthy()
    expect((await my.call(here.lea)).status).toBe("done")
    await my.expire(here.lea)
    expect((await my.call(here.lea)).status).toBe("done")
    expect(await my.disconnect(here.lea, account.id)).toBe(200)
    expect(paths()).toEqual([TOKEN, USERINFO, "/services/data/contacts", TOKEN, "/services/data/contacts", REVOKE])
    expect(hosts()).toEqual([ACME])
    expect(spied.plain).not.toHaveBeenCalled()
    for (const said of [client.clientSecret, ACME]) expect(spied.logged()).not.toContain(said)
  })

  it("should never offer the address with an account, and show it to an administrator with its rule", async () => {
    expect(connectorForms(my.NAME, declaredConnector(my.NAME))[0].settings).toEqual([])
    const [shown] = await orgOauthApplications(here.ada.db, here.ada.identity, { origin: null })
    expect(shown).toMatchObject({ state: "ready", sentTo: ["acme.my.salesforce.com"], login: { label: "Login URL", address: ACME } })
  })

  it("should offer it to the organisation that opened it through its own application, the host having none", async () => {
    const formOf = (forms: Awaited<ReturnType<typeof orgConnectorAccountForms>>) => forms.find((form) => form.connector === my.NAME)
    expect(formOf(connectorAccountForms())).toMatchObject({ consent: true, ready: false })
    for (const { db, identity } of [here.ada, here.lea]) {
      const offered = formOf(await orgConnectorAccountForms(db, identity))
      expect([offered?.consent, offered?.ready]).toEqual([true, undefined])
    }
  })

  it("should refuse to open it with the host's application", async () => {
    const refused = await refusal(openConnector(here.staff.db, here.staff.identity, { connector: my.NAME, application: "host" }))
    expect([refused.code, refused.details?.reason]).toEqual(["invalid_arguments", "application"])
  })

  describe("what an administrator enters", () => {
    it.each(Object.entries(REFUSED_ADDRESSES))("should refuse %s, by the service without repeating it, and by the database", async (_name, address) => {
      const before = await my.applicationOf(here.ada)
      const refused = await refusal(my.setApplication(here.ada, clientOf("200"), address))
      expect([refused.code, refused.details?.reason]).toEqual(["invalid_arguments", "address"])
      expect(refused.message).not.toContain(address.trim())
      await expect(my.admin`update platform.org_oauth_applications set address = ${address} where id = ${before.id}`).rejects.toMatchObject({ code: "23514" })
      expect(await my.applicationOf(here.ada)).toEqual(before)
    })

    it("should accept the hosts of the rule, by the service and by the database, and ask for one", async () => {
      for (const address of ACCEPTED_ADDRESSES) {
        await my.setApplication(here.ada, client, address)
        expect((await my.applicationOf(here.ada)).address).toBe(address)
      }
      const refused = await refusal(my.setApplication(here.ada, client, undefined, { address: undefined }))
      expect([refused.code, refused.details?.reason]).toEqual(["invalid_arguments", "address"])
      expect((await refusal(my.setApplication(here.ada, client, ""))).code).toBe("invalid_arguments")
    })

    it("should never change the address without the client id and secret entered again", async () => {
      const before = await my.applicationOf(here.ada)
      for (const missing of ["client_secret", "client_id"]) {
        expect((await refusal(my.setApplication(here.ada, client, SANDBOX, { [missing]: undefined }))).code).toBe("invalid_arguments")
      }
      expect(await my.applicationOf(here.ada)).toEqual(before)
      // Une adresse changée sans la saisie du secret, hors du service : l'application n'est plus prête, rien ne part.
      await my.admin`update platform.org_oauth_applications set address = ${SANDBOX} where id = ${before.id}`
      expect((await refusal(my.start(here.lea))).details?.reason).toBe("application_stale")
      expect(net.wire.requests).toEqual([])
    })

    it("should refuse another address while an account or a pending revocation depends on it, then forget the provider's organization", async () => {
      const account = await my.connect(here.lea)
      const kept = (await my.applicationOf(here.ada)).provider_org_id
      expect(kept).toBe(my.provider().said[ACME].organization)
      expect((await refusal(my.setApplication(here.ada, client, SANDBOX))).details?.reason).toBe("application_in_use")
      // Le secret seul, ressaisi : l'organisation retenue reste.
      await my.setApplication(here.ada, { ...client, clientSecret: "renouvele" })
      expect((await my.applicationOf(here.ada)).provider_org_id).toBe(kept)

      // Le même nom chez le tiers, un autre utilisateur : l'ancienne autorisation attend, le tiers en panne.
      Object.assign(my.provider().state, { revocation: 503, subject: "autre" })
      await my.connect(here.lea)
      const accounts = await my.accountsOf(here.lea)
      await my.admin`delete from platform.accounts where id = any(${accounts.map((one) => one.id)}::uuid[])`
      expect(accounts.map((one) => one.id)).toEqual([account.id])
      expect((await refusal(my.setApplication(here.ada, client, SANDBOX))).details?.reason).toBe("application_in_use")
      // Redemandée par l'exécutant, à l'hôte de l'application.
      my.provider().state.revocation = 200
      await my.admin`update platform.pending_revocations set next_attempt_at = now() where org_id = ${here.orgId}`
      net.wire.requests = []
      await runJobs({ limit: 1 })
      expect([paths(), hosts()]).toEqual([[REVOKE], [ACME]])
      await my.setApplication(here.ada, client, SANDBOX)
      expect(await my.applicationOf(here.ada)).toMatchObject({ address: SANDBOX, provider_org_id: null })
    })

    it("should forget the provider's organization with the application", async () => {
      const account = await my.connect(here.lea)
      expect(await my.disconnect(here.lea, account.id)).toBe(200)
      await my.admin`delete from platform.accounts where id = ${account.id}`
      await removeOrgOauthApplication(here.ada.db, here.ada.identity, { provider: ADDRESSED })
      await my.setApplication(here.ada, client)
      expect((await my.applicationOf(here.ada)).provider_org_id).toBeNull()
    })
  })

  const OTHER_INSTANCES: [string, unknown][] = [
    ["another host", STRANGER],
    ["none", undefined],
    ["the host continued", `${ACME}.exemple.fr`],
    ["the host with a port", `${ACME}:8443`],
    ["the host with a path", `${ACME}/services`],
    ["the host in uppercase", ACME.replace("acme", "ACME")],
    ["the host over http", ACME.replace("https", "http")],
    ["something else than a text", [ACME]],
  ]

  describe("the address given with a token", () => {
    it.each(OTHER_INSTANCES)("should keep nothing of a connection answered for %s, nor send its token anywhere", async (_name, instance) => {
      my.provider().said[ACME].onCode = instance
      const { url } = await my.start(here.lea)
      const refused = await refusal(my.back(here.lea, url))
      expect([refused.code, refused.details?.reason]).toEqual(["forbidden", "provider_host"])
      expect(refused.message).toMatch(/may still be active at Crm: withdraw it in the settings of that account\./)
      expect(refused.message).not.toContain(STRANGER)
      expect([paths(), hosts()]).toEqual([[TOKEN], [ACME]])
      expect(await my.accountsOf(here.lea)).toEqual([])
      expect((await my.applicationOf(here.ada)).provider_org_id).toBeNull()
    })

    it.each(OTHER_INSTANCES)("should stop a call whose renewal answered for %s, without sending the token, the account to connect again", async (_name, instance) => {
      await my.connect(here.lea)
      const [before] = await my.accountsOf(here.lea)
      await my.expire(here.lea)
      my.provider().said[ACME].onRenewal = instance
      net.wire.requests = []
      const refused = await refusal(my.call(here.lea))
      expect(refused.message).not.toContain(STRANGER)
      expect([paths(), hosts()]).toEqual([[TOKEN], [ACME]])
      expect(await my.accountsOf(here.lea)).toEqual([{ ...before, status: "error" }])
      net.wire.requests = []
      await refusal(my.call(here.lea))
      expect(net.wire.requests).toEqual([])
    })
  })

  it("should send no token to the former address once the address changed during a call", async () => {
    await my.connect(here.lea)
    my.provider().state.override = (request) => (pathOf(request) === "/services/data/contacts" ? { status: 401, body: {} } : null)
    net.wire.requests = []
    net.wire.pause = async () => {
      await my.admin`update platform.org_oauth_applications set address = ${SANDBOX}, bound_to = replace(bound_to, ${ACME}, ${SANDBOX}) where org_id = ${here.orgId}`
    }
    expect((await refusal(my.call(here.lea))).details?.reason).toBe("application_changed")
    expect([paths(), hosts()]).toEqual([["/services/data/contacts"], [ACME]])
  })

  it("should send nothing when the address changed between its reading and the token's", async () => {
    await my.connect(here.lea)
    net.wire.requests = []
    let moved = false
    const tx: PlatformDb["tx"] = async (run, as) => {
      const read = await here.lea.db.tx(run, as)
      if (!moved && (read as { address?: unknown } | null)?.address === ACME) {
        moved = true
        await my.admin`update platform.org_oauth_applications set address = ${SANDBOX}, bound_to = replace(bound_to, ${ACME}, ${SANDBOX}) where org_id = ${here.orgId}`
      }
      return read
    }
    const refused = await refusal(my.call({ ...here.lea, db: { ...here.lea.db, tx } }))
    expect([moved, refused.details?.reason, net.wire.requests]).toEqual([true, "application_changed", []])
  })

  describe("between the departure and the return", () => {
    it("should refuse the return once the address changed, before sending the code", async () => {
      const { url } = await my.start(here.lea)
      await my.setApplication(here.ada, client, SANDBOX)
      const refused = await refusal(my.back(here.lea, url))
      expect([refused.code, refused.details?.reason]).toEqual(["conflict", "application_changed"])
      expect([net.wire.requests, await my.accountsOf(here.lea)]).toEqual([[], []])
    })

    it("should keep nothing when the address changes while the code is exchanged", async () => {
      const { url } = await my.start(here.lea)
      net.wire.pause = async (request) => {
        if (pathOf(request) === USERINFO) await my.setApplication(here.ada, client, SANDBOX)
      }
      expect((await refusal(my.back(here.lea, url))).details?.reason).toBe("application_changed")
      expect([hosts(), await my.accountsOf(here.lea)]).toEqual([[ACME], []])
    })
  })

  describe("the provider's organization", () => {
    it.each([["another one", "org-autre"], ["none", undefined], ["an empty one", ""], ["something else than a text", 12]])("should refuse %s under the same address once the first account is kept", async (_name, organization) => {
      await my.connect(here.lea)
      const kept = await my.applicationOf(here.ada)
      my.provider().said[ACME].organization = organization
      const { url } = await my.start(here.claire)
      const refused = await refusal(my.back(here.claire, url))
      expect([refused.code, refused.details?.reason]).toEqual(["forbidden", "provider_organization"])
      expect(refused.message).toMatch(/may still be active at Crm/)
      expect(refused.message).not.toContain("org-autre")
      expect([await my.accountsOf(here.claire), await my.applicationOf(here.ada)]).toEqual([[], kept])

      // Le compte déjà rangé garde ses jetons quand sa reconnexion est refusée.
      const [before] = await my.accountsOf(here.lea)
      expect((await refusal(my.back(here.lea, (await my.start(here.lea)).url))).details?.reason).toBe("provider_organization")
      expect(await my.accountsOf(here.lea)).toEqual([before])
    })

    it("should refuse a first account that names none, and accept a second one of the same organization", async () => {
      const said = my.provider().said[ACME]
      const { organization } = said
      said.organization = undefined
      expect((await refusal(my.back(here.lea, (await my.start(here.lea)).url))).details?.reason).toBe("provider_organization")
      expect(await my.accountsOf(here.lea)).toEqual([])
      said.organization = organization
      await my.connect(here.lea)
      await my.connect(here.claire)
      expect((await my.accountsOf(here.claire))[0].status).toBe("active")
    })
  })

  describe("redirects and internal hosts", () => {
    const redirected = (path: string) => (my.provider().state.override = (request) => (pathOf(request) === path ? { status: 307, body: {}, headers: { location: `${STRANGER}${path}` } } : null))

    it.each([[TOKEN], [USERINFO]])("should not follow a redirect of %s at the connection", async (path) => {
      const { url } = await my.start(here.lea)
      redirected(path)
      await refusal(my.back(here.lea, url))
      expect([hosts(), await my.accountsOf(here.lea)]).toEqual([[ACME], []])
    })

    it.each([["/services/data/contacts"], [TOKEN], [REVOKE]])("should not follow a redirect of %s once connected", async (path) => {
      const account = await my.connect(here.lea)
      if (path === TOKEN) await my.expire(here.lea)
      redirected(path)
      net.wire.requests = []
      if (path === REVOKE) await my.disconnect(here.lea, account.id)
      else await my.call(here.lea).catch(() => null)
      expect(paths()).toContain(path)
      expect(hosts()).toEqual([ACME])
      expect(spied.plain).not.toHaveBeenCalled()
    })

    it("should send nothing to an address that resolves inside", async () => {
      const { url } = await my.start(here.lea)
      net.wire.addresses["acme.my.salesforce.com"] = "10.0.0.8"
      await refusal(my.back(here.lea, url))
      expect([net.wire.requests, await my.accountsOf(here.lea)]).toEqual([[], []])
    })
  })

  it("should keep the provider's organization for who holds an account of the application only", async () => {
    const { id } = await my.applicationOf(here.ada)
    const asked = here.claire.db.tx((sql) => sql`select platform.keep_provider_organization(${id}, 'org-autre')`, "server")
    await expect(asked).rejects.toMatchObject({ code: "42501" })
    expect((await my.applicationOf(here.ada)).provider_org_id).toBeNull()
  })
})
