// @vitest-environment node
// Le prestataire montré avant d'ouvrir un connecteur payé par la clé de l'hôte (`connecteurs-et-comptes.md` § Prestataire
// montré à l'adoption), sur une vraie base et par la vraie porte : il ne s'ouvre que depuis une session web, par un
// administrateur de l'organisation, avec l'empreinte du texte en vigueur ; chaque ouverture garde sa trace, que rien ne
// réécrit, et aucun refus n'en laisse. Aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ConnectorProvider } from "../../packages/plateforme/schemas"
import { providerOf } from "../../packages/plateforme/server/catalog/connector-source"
import { activateConnector, activateConnectorGesture, deactivateConnector, listConnectorsForOrg } from "../../packages/plateforme/server/connectors/activations"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { inTransaction } from "../../packages/plateforme/server/errors"
import { hostedConnector, PROVIDER } from "../factories/described-connector"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type ConnectorDoor, type Person } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const CONNECTOR = `t${hex(4)}`
const WEB = { holder: "web" } as const
const PATH = `admin/connectors/${CONNECTOR}/activation`

describe.skipIf(!sqlConfigured)(sqlConfigured ? "the provider shown before a connector opens" : `the provider before a connector opens (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let label: string

  const register = (provider?: ConnectorProvider) => {
    const definition = hostedConnector(CONNECTOR)
    label = definition.label
    registerConnectors([definition], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) }, ...(provider ? { providers: { [CONNECTOR]: provider } } : {}) })
  }
  const shown = () => providerOf(CONNECTOR)!
  const ada = () => [door.people.ada.db, door.people.ada.identity] as const
  const open = (providerDigest?: string) => activateConnectorGesture(...ada(), { connector: CONNECTOR, providerDigest }, WEB)
  const states = async () => (await door.admin<{ state: string }[]>`select state from platform.connector_activations where org_id = ${door.o.org.id} and connector = ${CONNECTOR}`).map(({ state }) => state)
  /** Le geste, puis la trace seule : ce que la base juge sans le service. */
  const written = (person: Person) => person.db.tx(async (sql) => {
    const { org, user } = person.identity
    await sql`insert into platform.connector_activations (org_id, connector, state, activated_by) values (${org.id}, ${CONNECTOR}, 'active', ${user.id})`
    await sql`insert into platform.provider_authorizations (org_id, connector, gesture, digest, content)
              values (${org.id}, ${CONNECTOR}, 'adopted', ${shown().digest}, ${sql.json(PROVIDER)})`
  }, "server")
  const openAs = ({ db, identity }: Person) => activateConnectorGesture(db, identity, { connector: CONNECTOR, providerDigest: shown().digest }, WEB)
  /** Quelqu'un de l'équipe plateforme, entré dans l'organisation comme `enter` le pose. */
  const staffPerson = async (enter: (userId: string, email: string) => Promise<unknown>): Promise<Person> => {
    const user = await door.fx.createUser({ fullName: "Sol Équipe" })
    await enter(user.id, user.email)
    await door.fx.makeStaff(user.id)
    const db = door.fx.as(user)
    return { db, identity: await resolveIdentity(db, door.o.host, { userId: user.id, email: user.email }), accessToken: "" }
  }
  const asMember = (userId: string, email: string) => door.admin`insert into platform.members (org_id, user_id, email, role) values (${door.o.org.id}, ${userId}, ${email}, 'admin')`
  const asGrant = (userId: string) => door.admin`insert into platform.platform_grants (org_id, user_id, reason, expires_at) values (${door.o.org.id}, ${userId}, 'test', now() + interval '1 hour')`
  const trace = () => door.admin`
    select gesture, digest, content, authorized_at > now() - interval '5 minutes' as recent
      from platform.provider_authorizations where org_id = ${door.o.org.id} and connector = ${CONNECTOR} order by authorized_at`

  beforeAll(async () => {
    register(PROVIDER)
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    register(PROVIDER)
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.connector_activations where org_id = ${door.o.org.id} and connector = ${CONNECTOR}`
    await door.admin`delete from platform.provider_authorizations where org_id = ${door.o.org.id}`
  })
  afterEach(() => vi.restoreAllMocks())

  it("should open nothing without the digest of the text in force, whichever door asks, and keep no trace of it", async () => {
    const details = { reason: "provider_notice", provider: shown() }
    for (const digest of [undefined, "0".repeat(64)]) {
      const asked = await refusalOf(open(digest))
      expect([asked.code, asked.message, asked.details]).toEqual(["needs_confirmation", `${PROVIDER.title.en}: ${PROVIDER.description.en} ${PROVIDER.authorization.en}`, details])
    }
    for (const answer of [await door.gate("ada", PATH, {}), await door.gate("ada", PATH, { confirm: true })]) {
      expect([answer.status, answer.error?.code, answer.error?.details]).toEqual([409, "needs_confirmation", details])
    }
    expect([await states(), await trace()]).toEqual([[], []])
    expect((await door.gate("ada", PATH, { providerDigest: shown().digest })).status).toBe(200)
    expect([await states(), (await trace()).length]).toEqual([["active"], 1])
  })

  it("should keep one line per opening, with when and the text shown, never rewritten by the next", async () => {
    const { digest: before } = shown()
    await open(before)
    await deactivateConnector(...ada(), { connector: CONNECTOR })
    const changed = { ...PROVIDER, description: { fr: "Relais, Autriche.", en: "Relais, Austria." } }
    register(changed)
    // Le texte a changé depuis la page ouverte : l'ancienne empreinte n'ouvre plus.
    expect((await refusalOf(open(before))).details).toMatchObject({ reason: "provider_notice", provider: changed })
    expect(await states()).toEqual(["inactive"])
    expect((await open(shown().digest)).gesture).toBe("unblocked")
    const line = { recent: true }
    expect(await trace()).toEqual([
      { ...line, gesture: "adopted", digest: before, content: PROVIDER },
      { ...line, gesture: "unblocked", digest: shown().digest, content: changed },
    ])
  })

  it("should let the server role neither change nor remove a line, and show it to administrators only", async () => {
    await open(shown().digest)
    const { db } = door.people.ada
    await expect(inTransaction(db, "test", (sql) => sql`update platform.provider_authorizations set gesture = 'unblocked'`, "server")).rejects.toThrow()
    await expect(inTransaction(db, "test", (sql) => sql`delete from platform.provider_authorizations`, "server")).rejects.toThrow()
    const seen = (person: "ada" | "lea") => inTransaction(door.people[person].db, "test", (sql) => sql`select 1 from platform.provider_authorizations where org_id = ${door.o.org.id}`)
    expect([(await seen("ada")).length, (await seen("lea")).length]).toEqual([1, 0])
  })

  it("should refuse a token that is not the web session's, by the page to open, and leave nothing behind", async () => {
    const body = { providerDigest: shown().digest }
    for (const answer of [await door.asAssistant("ada", PATH, body), await door.asUnknown("ada", PATH, body), await door.asAssistant("ada", PATH, {})]) {
      const url = String(answer.error?.details?.url)
      expect([answer.status, answer.error?.code, answer.error?.details]).toEqual([403, "forbidden", { reason: "web_session_required", url }])
      expect(url.startsWith(`${door.origin}/connect/${CONNECTOR}?`) && url.includes("activate=1")).toBe(true)
      expect(answer.error?.message).toContain(url)
    }
    // Un appelant du service qui ne dit pas d'où vient le geste : refusé de même.
    expect((await refusalOf(activateConnector(...ada(), { connector: CONNECTOR, ...body }))).details).toEqual({ reason: "web_session_required" })
    expect([await states(), await trace()]).toEqual([[], []])
    // Déjà actif, rien n'est ouvert : l'assistant lit « inchangé ».
    await open(shown().digest)
    expect((await door.asAssistant("ada", PATH, {})).data).toMatchObject({ gesture: "unchanged" })
    expect((await trace()).length).toBe(1)
  })

  it("should let any token open a connector without a declared provider, as before", async () => {
    register()
    expect((await door.asAssistant("ada", PATH, {})).data).toMatchObject({ gesture: "adopted" })
    expect(await trace()).toEqual([])
  })

  it.each(["grant", "member"] as const)("should refuse the platform team entered by a %s, in the service and in the database alone, and still let it block", async (entry) => {
    const staff = await staffPerson(entry === "grant" ? asGrant : asMember)
    expect(staff.identity.viaGrant).toBe(entry === "grant")
    const refused = await refusalOf(openAs(staff))
    expect([refused.code, refused.details]).toEqual(["forbidden", { reason: "organisation_administrator_required" }])
    expect(refused.message).toContain("Ask one of them")
    await expect(written(staff)).rejects.toThrow(/row-level security policy for table "provider_authorizations"/)
    expect([await states(), await trace()]).toEqual([[], []])
    expect((await connectionStep(staff.db, staff.identity, { connector: CONNECTOR, activate: "1" }, { origin: door.origin })).kind).toBe("ask_admin")
    if (entry === "member") {
      // Partie de l'équipe, la même personne reste refusée.
      await door.admin`delete from platform.platform_staff where user_id = ${staff.identity.user.id}`
      expect((await refusalOf(openAs({ ...staff, identity: { ...staff.identity, isStaff: false } }))).details).toEqual({ reason: "organisation_administrator_required" })
      await expect(written(staff)).rejects.toThrow(/row-level security policy for table "provider_authorizations"/)
      expect([await states(), await trace()]).toEqual([[], []])
    }
    await deactivateConnector(staff.db, staff.identity, { connector: CONNECTOR })
    expect(await states()).toEqual(["inactive"])
  })

  it("should let a member administrator of the platform team open it in an organisation of the team, never by a grant", async () => {
    const [member, granted] = [await staffPerson(asMember), await staffPerson(asGrant)]
    await door.admin`insert into platform.platform_orgs (org_id) values (${door.o.org.id})`
    try {
      expect((await refusalOf(openAs(granted))).details).toEqual({ reason: "organisation_administrator_required" })
      await expect(written(granted)).rejects.toThrow(/row-level security policy for table "provider_authorizations"/)
      expect([await states(), await trace()]).toEqual([[], []])
      expect((await openAs(member)).gesture).toBe("adopted")
      expect([await states(), (await trace()).length]).toEqual([["active"], 1])
    } finally {
      await door.admin`delete from platform.platform_orgs where org_id = ${door.o.org.id}`
    }
  })

  it("should let the database alone accept the trace of an administrator of the organisation", async () => {
    await written(door.people.ada)
    expect([await states(), (await trace()).length]).toEqual([["active"], 1])
  })

  it("should write the author of an opening from the screen to the activity journal, and name them nowhere in the trace", async () => {
    const { identity } = door.people.ada
    await door.admin`delete from platform.journal where org_id = ${door.o.org.id}`
    expect((await door.gate("ada", PATH, { providerDigest: shown().digest })).status).toBe(200)
    // La ligne « commencé », puis celle de l'issue, qui dit le geste.
    const lines = await door.admin`select user_id, method, tool, is_error, args ->> 'gesture' as gesture from platform.journal where org_id = ${door.o.org.id} and target = ${CONNECTOR} order by id`
    const line = { user_id: identity.user.id, tool: "POST admin/connectors/activation", is_error: false }
    expect(lines).toEqual([{ ...line, method: "api:started", gesture: null }, { ...line, method: "api", gesture: "adopted" }])
    const [kept] = await door.admin`select to_jsonb(a)::text as line from platform.provider_authorizations a where org_id = ${door.o.org.id}`
    for (const personal of [identity.user.id, identity.user.email, identity.user.name]) expect(kept.line).not.toContain(personal)
  })

  it("should ask nothing of an organisation that adopted before the provider was declared, and show it the text", async () => {
    register()
    expect((await open()).gesture).toBe("adopted")
    register(PROVIDER)
    expect(await states()).toEqual(["active"])
    expect((await open()).gesture).toBe("unchanged")
    expect((await listConnectorsForOrg(...ada())).find(({ connector }) => connector === CONNECTOR)).toMatchObject({ state: "active", provider: shown() })
    expect(await trace()).toEqual([])
  })

  it("should refuse a member as before, whatever they send", async () => {
    expect((await refusalOf(activateConnector(door.people.lea.db, door.people.lea.identity, { connector: CONNECTOR, providerDigest: shown().digest }, WEB))).code).toBe("forbidden")
    expect([await states(), await trace()]).toEqual([[], []])
  })

  it("should show the text on the connection page, and nothing without a declaration", async () => {
    const step = () => connectionStep(...ada(), { connector: CONNECTOR, space: "me", activate: "1" }, { origin: door.origin })
    expect(await step()).toEqual({ kind: "activate", connector: CONNECTOR, label, space: "me", provider: shown() })
    register()
    expect(await step()).toEqual({ kind: "activate", connector: CONNECTOR, label, space: "me" })
  })
})
