// @vitest-environment node
// Le prestataire montré avant d'ouvrir un connecteur payé par la clé de l'hôte (`connecteurs-et-comptes.md` § Prestataire
// montré à l'adoption), sur une vraie base et par la vraie porte : ni le service, ni l'API, par une session ou le jeton d'un
// assistant, n'ouvre sans l'empreinte du texte en vigueur ; chaque ouverture garde sa trace, que rien ne réécrit. Aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ConnectorProvider } from "../../packages/plateforme/schemas"
import { providerOf } from "../../packages/plateforme/server/catalog/connector-source"
import { activateConnector, activateConnectorGesture, deactivateConnector, listConnectorsForOrg } from "../../packages/plateforme/server/connectors/activations"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { inTransaction } from "../../packages/plateforme/server/errors"
import { hostedConnector, PROVIDER } from "../factories/described-connector"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const CONNECTOR = `t${hex(4)}`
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
  const open = (providerDigest?: string) => activateConnectorGesture(...ada(), { connector: CONNECTOR, providerDigest })
  const states = async () => (await door.admin<{ state: string }[]>`select state from platform.connector_activations where org_id = ${door.o.org.id} and connector = ${CONNECTOR}`).map(({ state }) => state)
  const trace = () => door.admin`
    select user_id, user_email, gesture, digest, content, authorized_at > now() - interval '5 minutes' as recent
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
    for (const answer of [await door.gate("ada", PATH, {}), await door.asAssistant("ada", PATH, {}), await door.gate("ada", PATH, { confirm: true })]) {
      expect([answer.status, answer.error?.code, answer.error?.details]).toEqual([409, "needs_confirmation", details])
    }
    expect([await states(), await trace()]).toEqual([[], []])
    expect((await door.gate("ada", PATH, { providerDigest: shown().digest })).status).toBe(200)
    expect([await states(), (await trace()).length]).toEqual([["active"], 1])
  })

  it("should keep one line per opening, with who, when and the text shown, never rewritten by the next", async () => {
    const { user } = door.people.ada.identity
    const { digest: before } = shown()
    await open(before)
    await deactivateConnector(...ada(), { connector: CONNECTOR })
    const changed = { ...PROVIDER, description: { fr: "Relais, Autriche.", en: "Relais, Austria." } }
    register(changed)
    // Le texte a changé depuis la page ouverte : l'ancienne empreinte n'ouvre plus.
    expect((await refusalOf(open(before))).details).toMatchObject({ reason: "provider_notice", provider: changed })
    expect(await states()).toEqual(["inactive"])
    expect((await open(shown().digest)).gesture).toBe("unblocked")
    const line = { user_id: user.id, user_email: user.email, recent: true }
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
    expect((await refusalOf(activateConnector(door.people.lea.db, door.people.lea.identity, { connector: CONNECTOR, providerDigest: shown().digest }))).code).toBe("forbidden")
    expect([await states(), await trace()]).toEqual([[], []])
  })

  it("should show the text on the connection page, and nothing without a declaration", async () => {
    const step = () => connectionStep(...ada(), { connector: CONNECTOR, space: "me", activate: "1" }, { origin: door.origin })
    expect(await step()).toEqual({ kind: "activate", connector: CONNECTOR, label, space: "me", provider: shown() })
    register()
    expect(await step()).toEqual({ kind: "activate", connector: CONNECTOR, label, space: "me" })
  })
})
