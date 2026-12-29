// @vitest-environment node
// L'accord au texte de l'hôte pour un compte déjà branché (`connecteurs-et-comptes.md` § Texte à accepter), sur une vraie
// base et par la vraie porte : le compte sert avant comme après, sa personne seule accepte, sans rien demander au tiers,
// par la même écriture que les autres accords ; une seule ligne par version ; le nombre restant, pour l'équipe plateforme
// seule. Port faux, aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { agreementsCountCommand, countAgreements } from "../../packages/plateforme/cli/agreements-count.mjs"
import { disableAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { listOrgAccounts, listOwnAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { acceptAgreement } from "../../packages/plateforme/server/connectors/agreement-acceptance"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { AGREEMENT, fakeHostedLinks, hostedConnector, versionFor } from "../factories/described-connector"
import { forgetAgreements } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Answer, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229170900"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const HOST_V1 = AGREEMENT.version
/** La version composée de `hostVersion`, telle que l'écran la montre. */
const composed = (hostVersion: string) => versionFor({ ...AGREEMENT, version: hostVersion }, hostedConnector(CONNECTOR))
const [V1, V2] = [composed(HOST_V1), composed("test-2")]
const ACCEPTED = { version: V1, locale: "fr" as const, checks: ["read"] }
const accepting = (terms: unknown = ACCEPTED) => ({ connector: CONNECTOR, terms })
const suite = !sqlConfigured ? `agreement for a connected account (${SQL_SKIP_REASON})` : pending ? `agreement for a connected account (${pendingReason([VERSION])})` : "the agreement of the person whose account is already connected"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let fake: ReturnType<typeof fakeHostedLinks>
  let staff: { id: string; email: string }

  const register = (version = HOST_V1) =>
    registerConnectors([hostedConnector(CONNECTOR)], {
      hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) },
      hostedLinks: { [CONNECTOR]: fake.port },
      agreement: { ...AGREEMENT, version },
    })
  /** Un compte branché avant qu'un texte existe : relié, sans aucun accord. */
  const connected = async (caller: Caller, linkedId = `acc-${caller}`) =>
    (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${door.o.people[caller].id}, ${`Compte ${linkedId}`}, 'reel', ${linkedId}, now()) returning id`)[0].id
  const accept = (caller: Caller, body: unknown = accepting()) => door.gate(caller, "hosted-link/terms", body)
  const lines = () =>
    door.admin<{ id: string; user_id: string; user_email: string; org_id: string; version: string; checks: string[]; locale: string; accepted_at: Date; disconnected_at: Date | null }[]>`
      select id, user_id, user_email, org_id, version, checks, locale, accepted_at, disconnected_at from platform.terms_agreements where connector = ${CONNECTOR} order by accepted_at, id`
  const account = async (id: string) => (await door.admin`select status, linked_id, terms_version, terms_accepted_at, terms_agreements from platform.accounts where id = ${id}`)[0]
  const serves = async (caller: Caller) => (await callFunction(door.people[caller].db, door.people[caller].identity, { function: `${CONNECTOR}.list_contacts` }, { origin: door.origin })).status
  const reminded = async (caller: Caller, list = listOwnAccounts) => (await list(door.people[caller].db, door.people[caller].identity)).filter((view) => view.connector === CONNECTOR && view.termsPending).map((view) => view.id)
  const page = async (caller: Caller) => {
    const step = await connectionStep(door.people[caller].db, door.people[caller].identity, { connector: CONNECTOR, space: "me" }, { origin: door.origin })
    return step.kind === "authorize" ? { version: step.terms?.version ?? null, connected: step.connected ?? false } : step.kind
  }
  const count = async (version = HOST_V1) => {
    const { connected: all, without_agreement: left, version_known: known } = await countAgreements(door.admin, { by: staff.email, connector: CONNECTOR, version })
    return [all, left, known]
  }

  beforeAll(async () => {
    fake = fakeHostedLinks()
    register()
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
    staff = await door.fx.createUser({ fullName: "Sol Équipe" })
    await door.fx.makeStaff(staff.id)
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    fake = fakeHostedLinks()
    register()
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ items: [], has_more: false }), { headers: { "content-type": "application/json" } }))
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await door.admin`delete from platform.hosted_link_requests where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should keep the account serving before the agreement, remind its person alone, and record the agreement without asking the third party anything", async () => {
    const id = await connected("lea")
    expect([await serves("lea"), await reminded("lea"), await page("lea")]).toEqual(["done", [id], { version: V1, connected: true }])
    // Le rappel est pour sa personne : l'administrateur qui voit la liste ne le lit pas.
    expect(await reminded("ada", listOrgAccounts)).toEqual([])
    fake.calls.length = 0
    expect(await accept("lea")).toMatchObject({ status: 200, data: { version: V1 } })
    expect(fake.calls).toEqual([])
    expect(await door.admin`select 1 from platform.hosted_link_requests where connector = ${CONNECTOR}`).toHaveLength(0)
    const { lea } = door.o.people
    const [line, ...others] = await lines()
    expect([line, others]).toEqual([
      { id: expect.any(String), user_id: lea.id, user_email: lea.email, org_id: door.o.org.id, version: V1, checks: ACCEPTED.checks, locale: "fr", accepted_at: expect.any(Date), disconnected_at: null },
      [],
    ])
    expect(await account(id)).toEqual({ status: "active", linked_id: "acc-lea", terms_version: V1, terms_accepted_at: line.accepted_at, terms_agreements: [line.id] })
    expect(await door.admin`select 1 from platform.terms_texts where connector = ${CONNECTOR} and version = ${V1}`).toHaveLength(1)
    expect([await serves("lea"), await reminded("lea"), await page("lea")]).toEqual(["done", [], { version: null, connected: false }])
  })

  it("should let no one accept for the account of another: member, administrator, platform team", async () => {
    const id = await connected("lea")
    // L'équipe plateforme, admise dans l'organisation par un accès accordé.
    await door.fx.grantPlatformAccess(door.o.org.id, staff.id, staff.id)
    const db = door.fx.as(staff as never)
    const identity = await resolveIdentity(db, door.o.host, { userId: staff.id, email: staff.email })
    expect((await refusalOf(acceptAgreement(db, identity, accepting(), { origin: door.origin }))).details?.reason).toBe("no_connected_account")
    for (const caller of ["claire", "ada", "paul"] as const) {
      const refused = await accept(caller)
      expect([refused.status, refused.error?.code, refused.error?.details?.reason]).toEqual([403, "forbidden", "no_connected_account"])
      // Le compte d'un autre ne se nomme pas.
      expect((await accept(caller, { ...accepting(), account_id: id })).status).toBeGreaterThanOrEqual(400)
    }
    expect([await lines(), (await account(id)).terms_version, await reminded("lea")]).toEqual([[], null, [id]])
  })

  it("should refuse a missing box or another version, with the address of the page, and write nothing", async () => {
    const id = await connected("lea")
    for (const terms of [{ version: V1, locale: "fr", checks: [] }, { version: "test-0", locale: "fr", checks: ACCEPTED.checks }]) {
      const refused = await accept("lea", accepting(terms))
      expect([refused.status, refused.error?.details]).toEqual([403, { reason: "terms_required", refusal: "terms_required", version: V1, url: `${door.origin}/connect/${CONNECTOR}?space=me` }])
    }
    for (const terms of [undefined, { version: V1, checks: ACCEPTED.checks }, { ...ACCEPTED, locale: "de" }]) expect((await accept("lea", accepting(terms ?? null))).error?.code).toBe("invalid_arguments")
    expect([await lines(), (await account(id)).terms_version, await serves("lea")]).toEqual([[], null, "done"])
  })

  it("should write one line for one version, sent twice, at once or for two accounts of the person, and a new line for a new version", async () => {
    const id = await connected("lea")
    // Le compte tenu par une autre transaction : les deux envois l'attendent, puis passent l'un après l'autre.
    let sent: Promise<Answer[]> = Promise.resolve([])
    await door.admin.begin(async (tx) => {
      await tx`select 1 from platform.accounts where id = ${id} for update`
      sent = Promise.all([accept("lea"), accept("lea")])
      await new Promise((resolve) => setTimeout(resolve, 500))
    })
    expect((await sent).map((answer) => answer.status)).toEqual([200, 200])
    expect((await accept("lea")).status).toBe(200)
    const [first] = await lines()
    expect(await lines()).toHaveLength(1)
    // La même version dans l'autre langue : la première ligne reste telle quelle.
    expect((await accept("lea", accepting({ ...ACCEPTED, locale: "en" }))).status).toBe(200)
    expect([await lines(), first.locale]).toEqual([[first], "fr"])
    const second = await connected("lea", "acc-second")
    expect(await reminded("lea")).toEqual([second])
    expect((await accept("lea")).status).toBe(200)
    expect([await lines(), (await account(second)).terms_agreements]).toEqual([[first], [first.id]])

    register("test-2")
    expect([await serves("lea").catch(() => "ambiguous"), (await reminded("lea")).sort(), await page("lea")]).toEqual([expect.any(String), [id, second].sort(), { version: V2, connected: true }])
    expect((await accept("lea", accepting({ ...ACCEPTED, version: V2 }))).status).toBe(200)
    const [kept, renewed] = await lines()
    expect([kept, renewed.version, (await account(id)).terms_agreements, await reminded("lea")]).toEqual([first, V2, [first.id, renewed.id], []])
  })

  it("should date the line at the disconnection, and ask the text again of an account out of service by the usual way", async () => {
    const id = await connected("lea")
    await accept("lea")
    await disableAccount(door.people.lea.db, door.people.lea.identity, { account_id: id })
    expect((await lines()).map((line) => line.disconnected_at)).toEqual([expect.any(Date)])
    // Un compte désactivé n'est pas en service : aucun rappel ; sa réactivation exige l'accord, qui s'enregistre sans le brancher.
    register("test-2")
    expect([await reminded("lea"), await page("lea")]).toEqual([[], { version: V2, connected: false }])
    const enable = () => door.gate("lea", `admin/accounts/${id}/enable`, {})
    expect((await enable()).error?.details?.reason).toBe("terms_required")
    expect((await accept("lea", accepting({ ...ACCEPTED, version: V2 }))).status).toBe(200)
    expect(await account(id)).toMatchObject({ status: "disabled", terms_version: V1 })
    expect((await enable()).status).toBe(200)
    expect(await account(id)).toMatchObject({ status: "active", terms_version: V2 })
    expect((await lines()).map((line) => line.disconnected_at)).toEqual([null, null])
  })

  it("should send an account to reconnect through the usual departure, its text asked there", async () => {
    const id = await connected("lea")
    await door.admin`update platform.accounts set status = 'error' where id = ${id}`
    expect([await reminded("lea"), await page("lea")]).toEqual([[id], { version: V1, connected: false }])
  })

  it("should count the connected accounts without the agreement for the platform team alone, naming no one, and trace it", async () => {
    await connected("lea")
    const claire = await connected("claire")
    await connected("paul")
    await door.admin`update platform.accounts set status = 'disabled' where connector = ${CONNECTOR} and linked_id = 'acc-paul'`
    expect(await count()).toEqual([2, 2, false])
    await accept("lea")
    expect(await count()).toEqual([2, 1, true])
    expect(await count("test-2")).toEqual([2, 2, false])
    await disableAccount(door.people.claire.db, door.people.claire.identity, { account_id: claire })
    expect(await count()).toEqual([1, 0, true])

    const said: string[] = []
    const run = (by: string) => agreementsCountCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", by, connector: CONNECTOR, version: HOST_V1, print: (text) => said.push(text), printError: (text) => said.push(text) })
    expect(await run(staff.email)).toBe(0)
    expect(JSON.parse(said[0])).toEqual({ connector: CONNECTOR, version: HOST_V1, connected: 1, without_agreement: 0, version_known: true })
    const traces = () => door.admin`select op, args from platform.admin_journal where tool = 'agreements' and user_id = ${staff.id} order by id desc`
    const before = await traces()
    expect(before[0]).toEqual({ op: "count", args: { connector: CONNECTOR, version: HOST_V1 } })
    expect(await run(door.o.people.ada.email)).toBe(1)
    expect(said[1]).toMatch(/n'est pas un membre de l'équipe plateforme/)
    expect(await traces()).toEqual(before)
  })
})
