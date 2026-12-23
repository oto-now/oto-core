// @vitest-environment node
// Les connecteurs privés servis à leur organisation, sur une vraie base (`docs/conception/connecteurs-prives.md`
// § Exposition) : l'ERP fictif enregistré par l'équipe plateforme se trouve par `find`, se lit par `read` et s'appelle
// par `call` sous un compte ordinaire de l'organisation, avec sa clé d'API ; ses fonctions et ses formulaires restent
// invisibles d'une autre organisation, qui nomme le sien pareil, sous une session ordinaire comme sous celle du
// personnel de la plateforme, qui voit les deux organisations, et sa clé interne, nommée d'une autre organisation, n'y
// ouvre ni compte, ni sonde, ni connexion ; son espace déclaré se nomme comme sa clé (`connector.connect`, section
// `functions`, opérations sur les comptes), dans l'organisation de la session seule, un connecteur de l'instance du même
// nom gardant le sien, et les refus nomment la clé comme le lien ; toute requête part par le transport gardé, et une
// adresse qui résout interne à l'appel, publique à l'écriture, est refusée ; une origine changée refuse le compte jusqu'à
// une nouvelle saisie de sa clé ; une version qui ne se déclare plus est écartée ; l'export d'organisation n'emporte ni
// compte ni activation d'un connecteur privé. Le réseau est simulé (`private-connector-wire.ts`) ; `fetch` lève s'il est
// appelé. Organisations de référence jetables. Suite portable.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { orgRowsSql, TABLES } from "../../scripts/lib/org-transfer.mjs"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { CONNECTOR_OPS } from "../../packages/plateforme/mcp/admin/tools/connector"
import type { CatalogFunction } from "../../packages/plateforme/server/catalog/define"
import { orgAssistantFunctions, visibleOrgFunctions } from "../../packages/plateforme/server/catalog/org-catalog"
import { runCall, type CallInput } from "../../packages/plateforme/server/calls"
import { orgConnectorAccountForms, setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { createAccount } from "../../packages/plateforme/server/connectors/accounts"
import { listConnectorsForOrg, loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { probeConnector } from "../../packages/plateforme/server/connectors/probe"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { find } from "../../packages/plateforme/server/find"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { readNode } from "../../packages/plateforme/server/nodes/read"
import { checkPrivateConnector, removePrivateConnector, savePrivateConnector } from "../../packages/plateforme/server/private-connectors/service"
import { describedConnector } from "../factories/described-connector"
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

/** Les connecteurs des fonctions servies sous l'espace de l'ERP fictif (`custom_erp.…`, `custom_erp_act.…`), sans doublon. */
function erpConnectors(functions: readonly CatalogFunction[]): string[] {
  return [...new Set(functions.filter((fn) => fn.name.startsWith(`${ERP}.`) || fn.name.startsWith(`${ERP}_act.`)).map((fn) => fn.connector))]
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
  let lone: Session
  let key: string
  let theirKey: string
  let accountId: string
  const secret = `k_${randomBytes(12).toString("hex")}`
  const savedVaultKey = process.env.PLATFORM_VAULT_KEY
  const forbidden = vi.fn(() => {
    throw new Error("fetch must never carry a request of a private connector")
  })

  const call = (session: Session, input: CallInput) =>
    runCall({ db: session.db, identity: session.identity, ctxCode: null, origin: ORIGIN, activeConnectors: () => loadOpenConnectors(session.db, session.identity.org.id) }, input)
  const search = (session: Session) => call(session, { function: `${ERP}.search_produits`, arguments: { q: "chaise" } })
  // Le résultat d'un appel est `unknown` pour le type : `connector.connect` y rend le connecteur de son plan.
  const connected = async (session: Session, connector: string) =>
    ((await call(session, { function: "connector.connect", arguments: { connector } })).data.result as { connector: string }).connector
  // Une opération d'`admin_connector` ne lit de ses dépendances que la base : le reste d'`AdminDeps` ne la concerne pas.
  const op = (session: Session, name: keyof typeof CONNECTOR_OPS, input: Record<string, unknown>) =>
    CONNECTOR_OPS[name].run({ deps: { db: session.db } as AdminDeps, identity: session.identity, input: { org: session.identity.org.slug, ...input }, ctx: "" })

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
    // Une troisième organisation, sans connecteur privé.
    const third = await fx.buildReferenceOrg()
    lone = await session(third.people.ada, third)
    const saved = await savePrivateConnector(staff.db, staff.identity, erpDefinition())
    if (saved.kind !== "saved") throw new Error(`the ERP was not saved (${saved.kind})`)
    key = saved.view.key
    const theirs = await savePrivateConnector(staffOther.db, staffOther.identity, { ...erpDefinition(), connector: { ...erpDefinition().connector, label: "Their ERP" } })
    if (theirs.kind !== "saved") throw new Error(`their ERP was not saved (${theirs.kind})`)
    theirKey = theirs.view.key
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
    const [mine, forms, functions] = await Promise.all([listConnectorsForOrg(ada.db, ada.identity), orgConnectorAccountForms(ada.db, ada.identity), orgAssistantFunctions(ada.db, ada.identity)])
    expect(mine.find((connector) => connector.connector === key)).toMatchObject({ label: "ERP", state: "active" })
    expect(forms.find((form) => form.connector === key)?.fields).toEqual([{ name: "token", label: "API key", secret: true }])
    expect(erpConnectors(functions)).toEqual([key])
    const [theirs, theirForms, theirFunctions] = await Promise.all([
      listConnectorsForOrg(outsider.db, outsider.identity),
      orgConnectorAccountForms(outsider.db, outsider.identity),
      orgAssistantFunctions(outsider.db, outsider.identity),
    ])
    expect([theirs.some((connector) => connector.connector === key), theirForms.some((form) => form.connector === key)]).toEqual([false, false])
    expect(erpConnectors(theirFunctions)).toEqual([theirKey])
    // Le même nom appelé de l'autre organisation est son ERP à elle, sans compte : jamais celui d'Acme ni son compte.
    const refused = await refusal(search(outsider))
    expect([refused.message.includes("ERP Acme"), net.wire.requests]).toEqual([false, []])
    const [shared] = await fx.admin<{ label: string }[]>`select label from platform.connectors where name = ${key}`
    expect(shared.label).toBe(key)
  })

  it("should refuse the internal key of another organisation's private connector: no account, no dry-run probe, no connection", async () => {
    // La clé interne d'Autre (`custom_<8 hex>`), nommée telle quelle sous une session d'Acme : sa vue n'a que ses connecteurs.
    const [account, probe, connect] = await Promise.all([
      refusal(createAccount(ada.db, ada.identity, { connector: theirKey, owner_kind: "org", label: "Leur ERP", mode: "reel" })),
      refusal(probeConnector(ada.db, ada.identity, { connector: theirKey, input: { fields: { token: secret } } })),
      refusal(call(ada, { function: "connector.connect", arguments: { connector: theirKey } })),
    ])
    expect([account, probe, connect].map((refused) => [refused.code, refused.message.startsWith(`Unknown connector ${theirKey}.`)])).toEqual([
      ["not_found", true],
      ["not_found", true],
      ["not_found", true],
    ])
    expect(net.wire.requests).toEqual([])
    const [{ count }] = await fx.admin<{ count: number }[]>`select count(*)::int as count from platform.accounts where connector = ${theirKey} and org_id = ${o.org.id}`
    expect(count).toBe(0)
  })

  it("should let each organisation serve the same namespace and see its own only, under the platform staff who sees both too", async () => {
    // Le personnel de la plateforme lit les deux organisations par `member_orgs()` : la RLS ne sépare plus, seul le filtre
    // du service (`org_id` de l'organisation de la session) le fait.
    const views: [Session, string, string][] = [
      [ada, key, theirKey],
      [outsider, theirKey, key],
      [staff, key, theirKey],
      [staffOther, theirKey, key],
    ]
    for (const [session, own, foreign] of views) {
      const [functions, connectors, forms, open] = await Promise.all([
        orgAssistantFunctions(session.db, session.identity),
        listConnectorsForOrg(session.db, session.identity),
        orgConnectorAccountForms(session.db, session.identity),
        loadOpenConnectors(session.db, session.identity.org.id),
      ])
      const named = (names: readonly string[]) => [names.includes(own), names.includes(foreign)]
      expect(erpConnectors(functions)).toEqual([own])
      expect(named(connectors.map((connector) => connector.connector))).toEqual([true, false])
      expect(named(forms.map((form) => form.connector))).toEqual([true, false])
      expect(named([...open])).toEqual([true, false])
    }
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
    // Un connecteur et un compte à ce test : la base_url déplacée ne touche pas l'ERP des autres.
    const moving = "custom_erp_moving"
    const saved = await savePrivateConnector(staff.db, staff.identity, erpDefinition(moving))
    if (saved.kind !== "saved") throw new Error(`the moving ERP was not saved (${saved.kind})`)
    const account = await createAccount(ada.db, ada.identity, { connector: saved.view.key, owner_kind: "org", label: "ERP mobile", mode: "reel" })
    await setAccountSecret(ada.db, ada.identity, { account_id: account.id, input: { secret: { token: secret } } })
    const searchMoving = () => call(ada, { function: `${moving}.search_produits`, arguments: { q: "chaise" } })
    const moved = { ...erpDefinition(moving), connector: { ...erpDefinition(moving).connector, base_url: "https://erp2.exemple.test/api" } }
    const checked = await checkPrivateConnector(staff.db, staff.identity, moved)
    expect(checked.origin).toEqual({ from: "https://erp.exemple.test", to: "https://erp2.exemple.test", accounts: 1, mode: null })
    expect((await savePrivateConnector(staff.db, staff.identity, moved)).kind).toBe("saved")
    const refused = await refusal(searchMoving())
    expect([refused.code, refused.details?.reason]).toEqual(["not_enabled", "reconnect"])
    expect(refused.message).toContain("The address of ERP changed since the key of account « ERP mobile » was set")
    expect(net.wire.requests).toEqual([])
    await setAccountSecret(ada.db, ada.identity, { account_id: account.id, input: { secret: { token: secret } } })
    await searchMoving()
    expect(net.wire.requests.map((request) => request.url)).toEqual(["https://erp2.exemple.test/api/produits?q=chaise"])
  })

  it("should set aside a served version that no longer declares, saying it once at the log, and keep serving the others", async () => {
    const broken = "custom_erp_broken"
    const saved = await savePrivateConnector(staff.db, staff.identity, erpDefinition(broken))
    if (saved.kind !== "saved") throw new Error(`the broken ERP was not saved (${saved.kind})`)
    try {
      // Ce qu'un paquet monté depuis l'enregistrement refuserait : un document que la lib ne projette plus.
      await fx.admin`update platform.private_connector_versions set document = '{}'::jsonb, purged_at = now()
                      where org_id = ${o.org.id} and version = ${saved.view.version}
                        and private_connector_id = (select id from platform.private_connectors where name = ${saved.view.key})`
      const first = await orgAssistantFunctions(ada.db, ada.identity)
      const again = await orgAssistantFunctions(ada.db, ada.identity)
      expect([first.some((fn) => fn.connector === saved.view.key), erpConnectors(first), erpConnectors(again)]).toEqual([false, [key], [key]])
      const said = vi.mocked(console.error).mock.calls.filter(([line]) => String(line).includes(saved.view.key))
      expect(said.map(([line]) => String(line).split(" (")[0])).toEqual([`[platform] private connector ${saved.view.key} v1 no longer declares, not served`])
    } finally {
      await removePrivateConnector(staff.db, staff.identity, broken)
    }
  })

  it("should leave the accounts and activations of a private connector, and what names its accounts, out of the export of the organisation", async () => {
    // Une ligne du journal qui nomme le compte de l'ERP, et une autre sans compte, qui reste exportée.
    await fx.admin`insert into platform.journal (org_id, user_id, method, tool, account_id) values
      (${o.org.id}, ${o.people.ada.id}, 'tools/call', 'call', ${accountId}), (${o.org.id}, ${o.people.ada.id}, 'tools/call', 'call', null)`
    const journal = TABLES.find((spec) => spec.name === "journal")
    if (!journal) throw new Error("no journal in the map")
    const [{ kept }] = await fx.admin<{ kept: number }[]>`select count(*)::int as kept from platform.journal where ${orgRowsSql(fx.admin, journal, o.org.id)} and account_id is null`
    expect(kept).toBeGreaterThan(0)
    const privateAccounts = await fx.admin<{ id: string }[]>`select id from platform.accounts where org_id = ${o.org.id} and connector ~ '^custom_[0-9a-f]{8}$'`
    expect(privateAccounts.map((row) => row.id)).toContain(accountId)
    const [{ activations }] = await fx.admin<{ activations: number }[]>`select count(*)::int as activations from platform.connector_activations where org_id = ${o.org.id} and connector = ${key}`
    expect(activations).toBe(1)
    const leaks: string[] = []
    for (const spec of TABLES) {
      const columns = ["connector", "account_id", "id"].filter((column) => spec.columns.includes(column))
      if (!columns.includes("connector") && !columns.includes("account_id")) continue
      const rows = await fx.admin<Record<string, unknown>[]>`select ${fx.admin(columns)} from ${fx.admin(`platform.${spec.name}`)} where ${orgRowsSql(fx.admin, spec, o.org.id)}`
      const privateIds = new Set(privateAccounts.map((row) => row.id))
      for (const row of rows) {
        const named = (typeof row.connector === "string" && /^custom_[0-9a-f]{8}$/.test(row.connector)) || privateIds.has(String(row.account_id)) || (spec.name === "accounts" && privateIds.has(String(row.id)))
        if (named) leaks.push(spec.name)
      }
    }
    expect(leaks).toEqual([])
  })

  it("should take the declared namespace wherever a session names the connector, resolved in its own organisation only", async () => {
    // `connector.connect`, la section `functions` de `read`, et les opérations sur les comptes d'`admin_connector`.
    const section = async (session: Session, name: string) => (await readNode(session.db, session.identity, { path: "functions", section: name })).text.split("\n")[0]
    // Chacune son ERP sous le même espace, le personnel de la plateforme, qui voit les deux organisations, compris.
    for (const [session, own] of [[ada, key], [outsider, theirKey], [staff, key], [staffOther, theirKey]] as const) {
      expect([await connected(session, ERP), await connected(session, own)]).toEqual([own, own])
      expect(await section(session, ERP)).toBe(`2 functions of ${own} you can run:`)
    }
    const listed = await op(staff, "accounts", { connector: ERP })
    expect([listed.target, listed.data]).toEqual([key, { accounts: [expect.objectContaining({ id: accountId, connector: key })] }])
    expect((await op(ada, "activate", { connector: ERP })).target).toBe(key)
    expect((await op(ada, "deactivate", { connector: ERP })).text).toMatch(new RegExp(`^About to deactivate ${key} in `))
    const created = await op(ada, "create_account", { connector: ERP, account: "ERP par espace", owner: "org", mode: "reel" })
    try {
      expect(created.data).toEqual({ accounts: [expect.objectContaining({ label: "ERP par espace", connector: key })] })
    } finally {
      await fx.admin`delete from platform.accounts where org_id = ${o.org.id} and label = 'ERP par espace'`
    }
    // Une organisation sans connecteur privé sous cet espace : le nom reste inconnu, sans rien dire des deux autres.
    const refused = [await refusal(connected(lone, ERP)), await refusal(section(lone, ERP)), await refusal(op(lone, "activate", { connector: ERP }))]
    expect(refused.map((one) => [one.code, one.message.includes(key) || one.message.includes(theirKey)])).toEqual([
      ["not_found", false],
      ["invalid_arguments", false],
      ["not_found", false],
    ])
    expect(refused[0].message.startsWith(`Unknown connector ${ERP}.`)).toBe(true)
  })

  it("should keep a name that a connector of the instance serves to that connector, the private one still reached by its key", async () => {
    // L'enregistrement refuse un espace que l'instance sert ; un paquet monté ensuite peut en déclarer un du même nom.
    registerConnectors([describedConnector(ERP)])
    try {
      expect([await connected(ada, ERP), await connected(ada, key)]).toEqual([ERP, key])
      const read = await readNode(ada.db, ada.identity, { path: "functions", section: ERP })
      expect(read.text).toContain(`- ${ERP}.get_company (read)`)
      expect(read.text).not.toContain(`${ERP}.search_produits`)
    } finally {
      registerConnectors([])
    }
  })

  it("should name the key in the account refusal of a contract, as the refusal of a call and the connection link do", async () => {
    const read = await readNode(outsider.db, outsider.identity, { path: `${ERP}.search_produits` })
    expect(read.text).toContain(`No ${theirKey} account you can use`)
    expect(read.text).not.toContain(`No ${ERP} account`)
    const refused = await refusal(search(outsider))
    expect(refused.message).toContain(`No ${theirKey} account is connected for you`)
    expect(refused.message).toContain(`/connect/${theirKey}?`)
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
