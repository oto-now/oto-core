// @vitest-environment node
// Le texte de l'hôte avant un consentement (`connecteurs-et-comptes.md` § Texte à accepter), sur une vraie base et par la vraie
// porte : le départ l'exige et part avec lui ; un retour sans accord gardé se refuse avant l'échange du code ; un jeton
// renouvelé laisse l'accord en place, sans même le verrouiller ; désactiver le compte le date. Fournisseur simulé, aucun réseau.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { accepted, AGREEMENT, agreementOf, consentConnector, TERMS, TEST_APPLICATION } from "../factories/described-connector"
import { forgetAgreements } from "../helpers/accords"
import { oauthProvider } from "../helpers/oauth-provider"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql } from "../helpers/sql"

const VERSION = "20261230200500"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the text of the host before a consent"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let provider: ReturnType<typeof oauthProvider>
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const register = (version: string | null = AGREEMENT.version) =>
    registerConnectors([{ ...consentConnector(CONNECTOR), terms: TERMS }], { oauthApplications: { [CONNECTOR]: TEST_APPLICATION }, ...(version ? { agreement: { ...AGREEMENT, version } } : {}) })
  const start = (caller: Caller, terms?: object) => door.gate(caller, "connector-consent", { connector: CONNECTOR, ...(terms ? { terms } : {}) })
  /** Le retour du tiers après un consentement : l'issue et sa raison. */
  async function back(caller: Caller, url: unknown, as = `${caller}@contoso.test`) {
    const { location } = await door.gate(caller, `connector-consent/callback?${new URLSearchParams(provider.authorize(String(url), as)).toString()}`)
    return [location?.searchParams.get("consent"), location?.searchParams.get("reason") ?? null]
  }
  const lines = () => door.admin<{ id: string; user_id: string; disconnected_at: Date | null }[]>`select id, user_id, disconnected_at from platform.terms_agreements where connector = ${CONNECTOR} order by accepted_at, id`
  const requests = () => door.admin<{ terms_agreement_id: string | null }[]>`select terms_agreement_id from platform.connector_consents where connector = ${CONNECTOR}`
  const accounts = () => door.admin<{ id: string; status: string; terms_agreements: string[]; terms_version: string | null }[]>`select id, status, terms_agreements, terms_version from platform.accounts where connector = ${CONNECTOR} order by created_at`
  const run = async (caller: Caller) => (await callFunction(door.people[caller].db, door.people[caller].identity, { function: `${CONNECTOR}.list_contacts` }, { origin: door.origin })).status

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    register()
    door = await connectorDoor(CONNECTOR, "Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    register()
    provider = oauthProvider({
      application: TEST_APPLICATION,
      tokenUrl: "https://login.crm.example.test/token",
      scope: "offline_access contacts.read",
      resources: (url, who) => (url.endsWith("/me") ? { email: who, scopes: ["contacts.read"] } : { items: [], has_more: false }),
    })
    vi.stubGlobal("fetch", provider.fetcher)
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await door.admin`delete from platform.connector_consents where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should not leave without the agreement, then leave with it and hold it on the account at the return", async () => {
    const refused = await start("lea")
    expect(refused.error).toMatchObject({ code: "forbidden", details: { reason: "terms_required", version: agreementOf(CONNECTOR).version, url: `${door.origin}/connect/${CONNECTOR}?space=me` } })
    expect([await requests(), await lines()]).toEqual([[], []])
    const { data } = await start("lea", accepted(CONNECTOR))
    const [line] = await lines()
    expect(await requests()).toEqual([{ terms_agreement_id: line.id }])
    expect(await back("lea", data?.url)).toEqual(["connected", null])
    expect(await accounts()).toMatchObject([{ status: "active", terms_agreements: [line.id], terms_version: agreementOf(CONNECTOR).version }])
    // Reconnecter ne redemande rien, et n'ajoute aucune ligne.
    expect(await back("lea", (await start("lea")).data?.url)).toEqual(["connected", null])
    expect([await lines(), (await accounts())[0].terms_agreements]).toEqual([[line], [line.id]])
  })

  it("should refuse the return of a request without an agreement before the code is exchanged, and connect nothing", async () => {
    // Partie sous une déclaration sans texte, comme sous un paquet d'avant.
    register(null)
    const { data } = await start("lea")
    register()
    expect(await requests()).toEqual([{ terms_agreement_id: null }])
    expect(await back("lea", data?.url)).toEqual(["failed", "terms_required"])
    expect([provider.sent, provider.issued(), await accounts(), await lines()]).toEqual([[], [], [], []])
  })

  it("should keep an account connected before the text serving through the renewal of its token, and ask only at the next connection", async () => {
    register(null)
    await back("lea", (await start("lea")).data?.url)
    register()
    await door.admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where connector = ${CONNECTOR}`
    expect(await run("lea")).toBe("done")
    expect([provider.sent.some((request) => request.body.includes("grant_type=refresh_token")), await lines()]).toEqual([true, []])
    expect((await start("lea")).error?.details?.reason).toBe("terms_required")
  })

  it("should leave the agreement alone, not even locked, when a token is renewed, and date it when the account stops", async () => {
    await back("lea", (await start("lea", accepted(CONNECTOR))).data?.url)
    const [{ id: account }] = await accounts()
    const [line] = await lines()
    await door.admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where id = ${account}`
    const second = testAdminSql()
    try {
      // Une autre transaction tient la ligne de l'accord : le renouvellement n'a pas à l'attendre.
      await second.begin(async (tx) => {
        await tx`select 1 from platform.terms_agreements where id = ${line.id} for update`
        const renewed = await Promise.race([run("lea"), new Promise((resolve) => setTimeout(() => resolve("locked"), 5_000))])
        expect(renewed).toBe("done")
      })
    } finally {
      await second.end({ timeout: 5 })
    }
    expect(provider.sent.some((request) => request.body.includes("grant_type=refresh_token"))).toBe(true)
    expect(await lines()).toEqual([line])
    expect((await door.gate("lea", `admin/accounts/${account}/disable`, {})).status).toBe(200)
    expect((await lines())[0].disconnected_at).toEqual(expect.any(Date))
  })

  it("should delete an account connected without the agreement as before", async () => {
    register(null)
    await back("lea", (await start("lea")).data?.url)
    register()
    const [{ id }] = await accounts()
    expect((await door.gate("lea", `admin/accounts/${id}/disconnection`, undefined, "DELETE")).status).toBe(200)
    expect([await accounts(), await lines()]).toEqual([[], []])
  })
})
