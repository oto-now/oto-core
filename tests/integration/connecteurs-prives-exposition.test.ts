// @vitest-environment node
// Les connecteurs privés servis à leur organisation, sur une vraie base (`docs/conception/connecteurs-prives.md`
// § Exposition) : l'ERP fictif enregistré par l'équipe plateforme se trouve par `find`, se lit par `read` et s'appelle
// par `call` sous un compte ordinaire de l'organisation, avec sa clé d'API ; ses fonctions et ses formulaires restent
// invisibles d'une autre organisation, qui peut nommer le sien pareil ; toute requête part par le transport gardé, et
// une adresse qui résout interne à l'appel, publique à l'écriture, est refusée ; une origine changée refuse le compte
// jusqu'à une nouvelle saisie de sa clé. Le réseau est simulé (`private-connector-wire.ts`) ; `fetch` lève s'il est
// appelé. Organisations de référence jetables. Suite portable.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { orgAssistantFunctions, visibleOrgFunctions } from "../../packages/plateforme/server/catalog/org-catalog"
import { runCall, type CallInput } from "../../packages/plateforme/server/calls"
import { orgConnectorAccountForms, setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { createAccount } from "../../packages/plateforme/server/connectors/accounts"
import { listConnectorsForOrg, loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { find } from "../../packages/plateforme/server/find"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { readNode } from "../../packages/plateforme/server/nodes/read"
import { checkPrivateConnector, savePrivateConnector } from "../../packages/plateforme/server/private-connectors/service"
import { HOST, hostDocument, ISSUER } from "../helpers/host-api"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { newWire, type Wire } from "../helpers/private-connector-wire"
import { ERP, erpDefinition } from "../helpers/private-connectors"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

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

const VERSIONS = ["20261127170000", "20261129180000"]
const pending = (await pendingMigrations()).filter((version) => VERSIONS.includes(version))
const SUITE = "private connectors served to their organisation"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending.length > 0 ? `${SUITE} (${pendingReason(pending)})` : SUITE
const ORIGIN = "https://acme.test"
const PRODUCTS = [{ id: "pr_1", name: "Chaise" }]

type Session = { db: PlatformDb; identity: Identity }

/** Le refus d'une promesse, qui doit être un `PlatformError`. */
async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

/** Le tiers simulé : la liste des produits, ou la commande créée. */
function erpAnswers(wire: Wire): void {
  wire.answer = (request) => (request.method === "POST" ? { status: 201, body: { id: "co_1", client: "cl_1" } } : { status: 200, body: { data: PRODUCTS } })
}

describe.skipIf(!sqlConfigured || pending.length > 0)(suite, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let other: SqlReferenceOrg
  let staff: Session
  let staffOther: Session
  let ada: Session
  let outsider: Session
  let key: string
  let accountId: string
  const secret = `k_${randomBytes(12).toString("hex")}`
  const savedVaultKey = process.env.PLATFORM_VAULT_KEY
  const forbidden = vi.fn(() => {
    throw new Error("fetch must never carry a request of a private connector")
  })

  const call = (session: Session, input: CallInput) =>
    runCall({ db: session.db, identity: session.identity, ctxCode: null, origin: ORIGIN, activeConnectors: () => loadOpenConnectors(session.db, session.identity.org.id) }, input)
  const search = (session: Session) => call(session, { function: `${ERP}.search_produits`, arguments: { q: "chaise" } })

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    net.wire = newWire()
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg()
    const sam = await fx.createUser({ fullName: "Sam Staff" })
    await fx.makeStaff(sam.id)
    await fx.grantPlatformAccess(o.org.id, sam.id, null)
    await fx.grantPlatformAccess(other.org.id, sam.id, null)
    const session = async (person: { id: string; email: string }, org: SqlReferenceOrg): Promise<Session> => {
      const db = fx.as(person)
      return { db, identity: await resolveIdentity(db, org.host, { userId: person.id, email: person.email }) }
    }
    staff = await session(sam, o)
    staffOther = await session(sam, other)
    ada = await session(o.people.ada, o)
    outsider = await session(other.people.ada, other)
    const saved = await savePrivateConnector(staff.db, staff.identity, erpDefinition())
    if (saved.kind !== "saved") throw new Error(`the ERP was not saved (${saved.kind})`)
    key = saved.view.key
    const account = await createAccount(ada.db, ada.identity, { connector: key, owner_kind: "org", label: "ERP Acme", mode: "reel" })
    accountId = account.id
    await setAccountSecret(ada.db, ada.identity, { account_id: accountId, input: { secret: { token: secret } } })
  }, 180_000)

  beforeEach(() => {
    net.wire = newWire()
    erpAnswers(net.wire)
    vi.stubGlobal("fetch", forbidden)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  afterEach(() => {
    expect(forbidden).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    if (savedVaultKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedVaultKey
    if (o) await fx.admin`delete from platform.admin_journal where org_id in (${o.org.id}, ${other.org.id})`
    await fx?.cleanup()
  }, 180_000)

  it("should find, read and call the ERP under an account of the organisation with its API key", async () => {
    const viewer = { accessToken: undefined, origin: ORIGIN, ctx: null, host: null }
    const { instance } = await visibleOrgFunctions(ada.db, ada.identity, viewer)
    const found = await find(ada.db, ada.identity, { query: "produits du catalogue", type: "function" }, { functions: instance, activeConnectors: await loadOpenConnectors(ada.db, o.org.id) })
    expect(found.text).toContain(`${ERP}.search_produits`)
    const read = await readNode(ada.db, ada.identity, { path: `${ERP}_act.create_commande` })
    expect(read.text).toContain(`Function ${ERP}_act.create_commande (connector ${key}, origin connecteur, class sensitive: two-step confirmation)`)
    const listed = await search(ada)
    expect(listed.data).toMatchObject({ function: `${ERP}.search_produits`, account: { id: accountId, label: "ERP Acme" }, result: { items: PRODUCTS } })
    expect(net.wire.requests.map((request) => [request.method, request.url, request.headers["x-erp-key"]])).toEqual([["GET", "https://erp.exemple.test/api/produits?q=chaise", secret]])
  })

  it("should ask for confirmation before creating an order, then send it once confirmed", async () => {
    const input = { function: `${ERP}_act.create_commande`, arguments: { client: "cl_1", lignes: [{ produit: "pr_1", quantite: 2 }] } }
    const asked = await call(ada, input)
    expect([asked.data.status, asked.text.split("\n")[0], net.wire.requests.length]).toEqual(["needs_confirmation", "Create an order for cl_1.", 0])
    const done = await call(ada, { ...input, confirm: true })
    expect(done.data).toMatchObject({ result: { id: "co_1" } })
    expect(net.wire.requests.map((request) => [request.method, request.url, JSON.parse(request.body ?? "null")])).toEqual([
      ["POST", "https://erp.exemple.test/api/commandes", { client: "cl_1", lignes: [{ produit: "pr_1", quantite: 2 }] }],
    ])
  })

  it("should show the private connector and its account form to its organisation only, which keeps the key out of the shared list", async () => {
    const [mine, forms] = await Promise.all([listConnectorsForOrg(ada.db, ada.identity), orgConnectorAccountForms(ada.db, ada.identity)])
    expect(mine.find((connector) => connector.connector === key)).toMatchObject({ label: "ERP", state: "active" })
    expect(forms.find((form) => form.connector === key)?.fields).toEqual([{ name: "token", label: "API key", secret: true }])
    const [theirs, theirForms, theirFunctions] = await Promise.all([
      listConnectorsForOrg(outsider.db, outsider.identity),
      orgConnectorAccountForms(outsider.db, outsider.identity),
      orgAssistantFunctions(outsider.db, outsider.identity),
    ])
    expect([theirs.some((connector) => connector.connector === key), theirForms.some((form) => form.connector === key)]).toEqual([false, false])
    expect(theirFunctions.some((fn) => fn.name.startsWith(`${ERP}`))).toBe(false)
    expect((await refusal(search(outsider))).code).toBe("not_found")
    const [shared] = await fx.admin<{ label: string }[]>`select label from platform.connectors where name = ${key}`
    expect(shared.label).toBe(key)
  })

  it("should let another organisation serve the same namespace, each seeing its own", async () => {
    const theirs = await savePrivateConnector(staffOther.db, staffOther.identity, { ...erpDefinition(), connector: { ...erpDefinition().connector, label: "Their ERP" } })
    if (theirs.kind !== "saved") throw new Error("their ERP was not saved")
    expect(theirs.view.key).not.toBe(key)
    const [mine, them] = await Promise.all([orgAssistantFunctions(ada.db, ada.identity), orgAssistantFunctions(outsider.db, outsider.identity)])
    const searchOf = (functions: typeof mine) => functions.find((fn) => fn.name === `${ERP}.search_produits`)?.connector
    expect([searchOf(mine), searchOf(them)]).toEqual([key, theirs.view.key])
  })

  it("should refuse at the call an address that resolved public when written and resolves internal now, sending nothing", async () => {
    net.wire.addresses["erp.exemple.test"] = "127.0.0.1"
    const refused = await refusal(search(ada))
    expect([refused.code, refused.message]).toEqual([
      "not_enabled",
      "The address of this account resolves to a private or internal host (erp.exemple.test): refused. Ask whoever manages the account to fix its settings.",
    ])
    expect(net.wire.requests).toEqual([])
  })

  it("should refuse an account whose key was set for another address until the key is set again, and count it before the save", async () => {
    const moved = { ...erpDefinition(), connector: { ...erpDefinition().connector, base_url: "https://erp2.exemple.test/api" } }
    const checked = await checkPrivateConnector(staff.db, staff.identity, moved)
    expect(checked.origin).toEqual({ from: "https://erp.exemple.test", to: "https://erp2.exemple.test", accounts: 1 })
    expect((await savePrivateConnector(staff.db, staff.identity, moved)).kind).toBe("saved")
    const refused = await refusal(search(ada))
    expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", "reconnect"])
    expect(refused.message).toContain("The address of ERP changed since the key of account « ERP Acme » was set")
    expect(net.wire.requests).toEqual([])
    await setAccountSecret(ada.db, ada.identity, { account_id: accountId, input: { secret: { token: secret } } })
    await search(ada)
    expect(net.wire.requests.map((request) => request.url)).toEqual(["https://erp2.exemple.test/api/produits?q=chaise"])
  })

  it("should refuse a namespace that the API of the organisation's host serves", async () => {
    // L'API de l'hôte sert ses opérations sous `custom_crm` (le nom de l'espace vient de leur operationId).
    vi.stubEnv("PLATFORM_OIDC_ISSUER", ISSUER)
    vi.stubEnv("PLATFORM_OIDC_AUDIENCE", "https://oto.example.test/api/mcp")
    const document = JSON.parse(JSON.stringify(hostDocument()).replaceAll('"projet.', '"custom_crm.')) as Record<string, unknown>
    await fx.admin`
      insert into platform.host_apis (org_id, address, document, version, served_at, refreshed_at)
      values (${o.org.id}, ${HOST}, ${fx.admin.json(document as never)}, '1.0.0', now(), now())`
    try {
      const checked = await checkPrivateConnector(staff.db, staff.identity, erpDefinition("custom_crm"))
      expect(checked.problems).toEqual([
        { code: "private_connector_namespace_taken", path: "connector.name", message: "custom_crm is already served by the API of this organisation's host: choose another name" },
      ])
    } finally {
      await fx.admin`delete from platform.host_apis where org_id = ${o.org.id}`
    }
  })
})
