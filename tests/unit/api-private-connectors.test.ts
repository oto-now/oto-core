// @vitest-environment node
// Les portes de l'écran « Connecteur personnalisé » (`connecteurs-prives.md` § Création à l'écran), sans base : la vraie
// porte HTTP et le vrai service de l'écran, sur un connecteur gardé en mémoire à la place des lectures et des écritures
// en base. Le droit et la même origine sur chaque route, la version de départ, le journal sans la définition. La même
// suite sur une vraie base : `tests/integration/connecteur-personnalise.test.ts`.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { PlatformError, type Identity } from "@otomata_tech/oto_platform/server"
import { RESOURCES } from "../../packages/plateforme/api/handler"
import type { VerifyToken } from "../../packages/plateforme/mcp/auth"
import { journalStaffWrite } from "../../packages/plateforme/server/admin/context"
import { readRemoteJson } from "../../packages/plateforme/server/connectors/remote-json"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { platformPrivateConnectors } from "../../packages/plateforme/server/private-connectors/screen"
import * as service from "../../packages/plateforme/server/private-connectors/service"
import { ordersDocument } from "../helpers/openapi-document"
import { ERP, erpConsentDefinition, erpDefinition } from "../helpers/private-connectors"
import { loggedText } from "../helpers/logs"

const base = vi.hoisted(() => ({ tx: vi.fn() }))
vi.mock("../../packages/plateforme/server/db", () => ({ createPlatformDb: vi.fn(() => ({ tx: base.tx })) }))
vi.mock("../../packages/plateforme/server/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/identity")>()),
  resolveIdentity: vi.fn(),
}))
vi.mock("../../packages/plateforme/server/admin/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/admin/context")>()),
  journalStaffWrite: vi.fn(async () => undefined),
}))
vi.mock("../../packages/plateforme/server/connectors/remote-json", () => ({ readRemoteJson: vi.fn() }))
// Les gardes du service restent les vraies (`requirePlatformTeam`, `requireBase`, `requireNotPurged`) : seules ses requêtes sont remplacées.
vi.mock("../../packages/plateforme/server/private-connectors/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/private-connectors/service")>()),
  listPrivateConnectors: vi.fn(),
  readPrivateConnector: vi.fn(),
  checkPrivateConnector: vi.fn(),
  savePrivateConnector: vi.fn(),
  restorePrivateConnector: vi.fn(),
}))

const HOST = "acme.test"
const ORIGIN = `https://${HOST}`
const KEY = "custom_0a1b2c3d"
const IDENTITY: Identity = {
  org: { id: "org-1", slug: "acme", name: "Acme", prefix: "acme", brand: {}, domains: null },
  user: { id: "user-1", email: "sam@oto.test", name: "Sam" },
  member: { role: "member", profile: {} },
  teams: [],
  isStaff: true,
  viaGrant: false,
  hasOpenGrant: false,
}
const ADMIN: Identity = { ...IDENTITY, member: { role: "admin", profile: {} }, isStaff: false }

const verifyToken: VerifyToken = async () => ({ token: "token", clientId: "", scopes: [], extra: { sub: "user-1", email: "sam@oto.test" } })

async function call(method: "GET" | "POST", path: string, body?: unknown, origin = ORIGIN) {
  const request = new Request(`${ORIGIN}/api/platform/admin/private-connectors/${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "x-forwarded-proto": "https", origin, "content-type": "application/json" },
  })
  const response = await handlePlateforme(request, { accessToken: "token", host: HOST, defer: () => undefined, verifyToken })
  return { status: response.status, body: await response.json() }
}

const viewOf = (document: Record<string, unknown>, version = 3): service.PrivateConnectorDetail => ({
  key: KEY,
  namespace: ERP,
  label: "ERP",
  version,
  savedAt: "2026-12-30T10:00:00Z",
  removedAt: null,
  functions: 2,
  document,
  versions: [
    { version: 3, savedAt: "2026-12-30T10:00:00Z", restoredFrom: null, purgedAt: null },
    { version: 2, savedAt: "2026-12-20T10:00:00Z", restoredFrom: null, purgedAt: "2026-12-21T10:00:00Z" },
    { version: 1, savedAt: "2026-12-10T10:00:00Z", restoredFrom: null, purgedAt: null },
  ],
})

const { connector: ERP_CONNECTOR, functions: ERP_FUNCTIONS } = erpDefinition()
const DRAFT = { namespace: ERP, label: "ERP", base_url: ERP_CONNECTOR.base_url, api_version: "v1", auth: ERP_CONNECTOR.auth, functions: ERP_FUNCTIONS }

/** Chaque porte de l'écran, avec un corps qu'elle admettrait. */
const DOORS: ["GET" | "POST", string, unknown?][] = [
  ["GET", ERP],
  ["POST", "proposal", { text: JSON.stringify(ordersDocument()) }],
  ["POST", "check", { draft: DRAFT, base: 3 }],
  ["POST", "save", { draft: DRAFT, base: 3 }],
  ["POST", `${ERP}/restore-check`, { version: 1, base: 3 }],
  ["POST", `${ERP}/restore`, { version: 1, base: 3 }],
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  vi.mocked(resolveIdentity).mockResolvedValue(IDENTITY)
  vi.mocked(service.readPrivateConnector).mockResolvedValue(viewOf(erpDefinition()))
  vi.mocked(service.checkPrivateConnector).mockImplementation(async () => ({ namespace: ERP, problems: [], current: viewOf(erpDefinition()), origin: null, application: null, tokenAddress: null }))
  vi.mocked(service.savePrivateConnector).mockImplementation(async (_db, _identity, document) => ({ kind: "saved", view: viewOf(document as Record<string, unknown>, 4) }))
  vi.mocked(service.restorePrivateConnector).mockImplementation(async () => ({ kind: "saved", view: viewOf(erpDefinition(), 4) }))
})

const touched = () => [service.listPrivateConnectors, service.readPrivateConnector, service.checkPrivateConnector, service.savePrivateConnector, service.restorePrivateConnector, readRemoteJson].filter((fn) => vi.mocked(fn).mock.calls.length > 0)

describe("the doors of the screen that creates a private connector", () => {
  it("should be exactly the ones this suite walks through", () => {
    const served = Object.entries(RESOURCES.admin).flatMap(([method, routes]) => [routes].flat().filter((route) => route.fixed?.[0] === "private-connectors").map((route) => `${method} ${Object.values(route.fixed ?? {}).join("/")}`))
    expect(served.sort()).toEqual(["GET private-connectors", "POST private-connectors/check", "POST private-connectors/proposal", "POST private-connectors/restore", "POST private-connectors/restore-check", "POST private-connectors/save"])
    expect(DOORS).toHaveLength(served.length)
  })

  it.each(DOORS)("should refuse %s %s to an administrator of the organisation, before reading anything", async (method, path, body) => {
    vi.mocked(resolveIdentity).mockResolvedValue(ADMIN)
    expect(await call(method, path, body)).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } })
    expect(touched()).toEqual([])
    // Une entrée sans forme n'en dit pas plus : le droit se juge d'abord.
    if (method === "POST") expect(await call(method, path, { unknown: 1 })).toMatchObject({ status: 403 })
    expect(touched()).toEqual([])
  })

  it.each(DOORS.filter(([method]) => method === "POST"))("should refuse %s %s from another origin", async (method, path, body) => {
    expect(await call(method, path, body, "https://ailleurs.test")).toMatchObject({ status: 403, body: { error: { message: "Cross-origin request refused." } } })
    expect(touched()).toEqual([])
  })

  it("should list the private connectors for the platform team only, and nothing about them otherwise", async () => {
    const db = { tx: base.tx }
    vi.mocked(service.listPrivateConnectors).mockResolvedValue([viewOf(erpDefinition())])
    expect(await platformPrivateConnectors(db, ADMIN)).toBeNull()
    expect(touched()).toEqual([])
    const listed = await platformPrivateConnectors(db, IDENTITY)
    expect(listed).toEqual([{ key: KEY, namespace: ERP, label: "ERP", version: 3, savedAt: "2026-12-30T10:00:00Z", removedAt: null, functions: 2 }])
  })

  it("should show the functions and versions of a connector", async () => {
    const { body } = await call("GET", ERP)
    expect(body.data.connector).toMatchObject({ namespace: ERP, baseUrl: ERP_CONNECTOR.base_url, version: 3 })
    expect(body.data.connector.servedFunctions).toMatchObject([{ name: "search_produits", class: "read", method: "GET", path: "/produits" }, { name: "create_commande", class: "sensitive" }])
    expect(body.data.connector.versions).toHaveLength(3)
    expect(body.data.connector).not.toHaveProperty("document")
  })

  it("should propose from a text or an address, and answer an unreadable address without its cause", async () => {
    const pasted = await call("POST", "proposal", { text: JSON.stringify(ordersDocument()) })
    expect(pasted.body.data.proposal).toMatchObject({ base: null, draft: { namespace: "custom_orders" } })
    vi.mocked(readRemoteJson).mockResolvedValueOnce({ kind: "address_refused", message: "10.0.0.7 is internal" })
    const refused = await call("POST", "proposal", { url: "https://interne.exemple.test/openapi.json" })
    expect(refused.body.error).toMatchObject({ code: "invalid_arguments", details: { reason: "document_unreachable" } })
    expect(JSON.stringify(refused.body)).not.toMatch(/10\.0\.0\.7|internal/)
    vi.mocked(readRemoteJson).mockResolvedValueOnce({ kind: "document", document: ordersDocument(), headers: new Headers() })
    expect((await call("POST", "proposal", { url: "https://orders.exemple.test/openapi.json", namespace: ERP })).body.data.proposal).toMatchObject({ base: 3, draft: { namespace: ERP } })
  })

  it("should say what a draft changes: its functions, where the key goes, the accounts of a change of address", async () => {
    const functions = [{ ...ERP_FUNCTIONS[0], description: "Changed." }]
    vi.mocked(service.checkPrivateConnector).mockResolvedValueOnce({
      namespace: ERP,
      problems: [],
      current: viewOf(erpDefinition()),
      origin: { from: "https://erp.exemple.test", to: "https://neuf.exemple.test", accounts: 2, mode: null },
      application: null,
      tokenAddress: null,
    })
    const { body } = await call("POST", "check", { draft: { ...DRAFT, base_url: "https://neuf.exemple.test/api", functions }, base: 3 })
    expect(body.data.verdict).toEqual({
      problems: [],
      changes: {
        added: [],
        removed: ["create_commande"],
        changed: ["search_produits"],
        connector: ["base_url"],
        functions: 1,
        reads: 1,
        writes: [],
        mode: "key",
        hosts: [{ role: null, host: "neuf.exemple.test" }],
        origin: { from: [{ role: null, host: "erp.exemple.test" }], to: [{ role: null, host: "neuf.exemple.test" }], accounts: 2, modeChanged: false },
        tokenAddress: null,
        application: null,
      },
    })
    expect(service.savePrivateConnector).not.toHaveBeenCalled()
  })

  it("should give back every problem, and save nothing nor write the staff journal on a refusal", async () => {
    const problems = [{ code: "custom_api_example_missing", path: "functions.0.examples", message: "m" }]
    vi.mocked(service.checkPrivateConnector).mockResolvedValueOnce({ namespace: ERP, problems, current: null, origin: null, application: null, tokenAddress: null })
    expect((await call("POST", "check", { draft: DRAFT, base: null })).body.data.verdict).toEqual({ problems, changes: null })
    vi.mocked(service.savePrivateConnector).mockResolvedValueOnce({ kind: "refused", problems, current: null })
    expect((await call("POST", "save", { draft: DRAFT, base: 3 })).body.data.written).toEqual({ kind: "refused", problems })
    expect(journalStaffWrite).not.toHaveBeenCalled()
  })

  it("should refuse a draft or a restoration that starts from another version than the last", async () => {
    for (const [path, body] of [["check", { draft: DRAFT, base: 2 }], ["check", { draft: DRAFT, base: null }], ["save", { draft: DRAFT, base: 2 }], [`${ERP}/restore-check`, { version: 1, base: 2 }]] as const) {
      expect(await call("POST", path, body), path).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })
    }
    expect(service.savePrivateConnector).not.toHaveBeenCalled()
    // L'enregistrement et le retour passent la version de départ au service, qui la relit sous le verrou de l'écriture.
    vi.mocked(service.savePrivateConnector).mockRejectedValueOnce(new PlatformError("conflict", "changed"))
    expect(await call("POST", "save", { draft: DRAFT, base: null })).toMatchObject({ status: 409 })
    expect(vi.mocked(service.savePrivateConnector).mock.lastCall?.[3]).toBeNull()
    await call("POST", `${ERP}/restore`, { version: 1, base: 2 })
    expect(vi.mocked(service.restorePrivateConnector).mock.lastCall?.[3]).toEqual({ version: 1, base: 2 })
  })

  it("should send the whole definition to the service, whatever a check said, and say how to connect", async () => {
    const { body } = await call("POST", "save", { draft: DRAFT, base: 3 })
    // L'accord demandé avant une écriture sensible nomme toujours la méthode et le chemin.
    const whole = erpDefinition()
    Object.assign(whole.functions[1], { confirm: { summary: "POST /commandes: Create an order for {client}." } })
    expect(vi.mocked(service.savePrivateConnector).mock.lastCall?.[2]).toEqual(whole)
    expect(service.checkPrivateConnector).not.toHaveBeenCalled()
    expect(body.data.written).toEqual({
      kind: "saved",
      connector: { key: KEY, namespace: ERP, label: "ERP", version: 4, savedAt: "2026-12-30T10:00:00Z", removedAt: null, functions: 2 },
      mode: "key",
      hosts: [{ role: null, host: "erp.exemple.test" }],
      redirectUri: null,
    })
    vi.mocked(service.savePrivateConnector).mockResolvedValueOnce({ kind: "saved", view: viewOf(erpConsentDefinition(), 5) })
    const consent = await call("POST", "save", { draft: DRAFT, base: 3 })
    expect(consent.body.data.written).toMatchObject({
      mode: "consent",
      hosts: [{ role: "token", host: "auth.exemple.test" }, { role: "authorize", host: "login.exemple.test" }, { role: "api", host: "erp.exemple.test" }, { role: "identity", host: "id.exemple.test" }],
      redirectUri: `${ORIGIN}/api/platform/connector-consent/private-callback/${KEY}`,
    })
  })

  it("should journal a new version by its fingerprint, never its definition, and nothing for an unchanged one", async () => {
    await call("POST", "save", { draft: DRAFT, base: 3 })
    await call("POST", `${ERP}/restore`, { version: 1, base: 3 })
    const lines = vi.mocked(journalStaffWrite).mock.calls.map(([, , line]) => line)
    expect(lines).toEqual([
      { tool: "private_connector_screen", op: "save", target: `private_connector:${ERP} v4`, args: { definition: { sha256: expect.stringMatching(/^[0-9a-f]{64}$/), bytes: expect.any(Number) } }, ctx: null, host: HOST },
      expect.objectContaining({ op: "restore" }),
    ])
    vi.mocked(service.savePrivateConnector).mockResolvedValueOnce({ kind: "unchanged", view: viewOf(erpDefinition()) })
    expect((await call("POST", "save", { draft: DRAFT, base: 3 })).body.data.written.kind).toBe("unchanged")
    expect(journalStaffWrite).toHaveBeenCalledTimes(2)
  })

  it("should keep the address, the text and the definition out of the journal of the door and of the server log", async () => {
    const routes = [RESOURCES.admin.POST ?? []].flat().filter((route) => route.fixed?.[0] === "private-connectors")
    const bodies = [{ url: "https://orders.exemple.test/secret-path" }, { text: "secret-path" }, { draft: { ...DRAFT, label: "secret-path" }, base: 3 }, { version: 1, base: 3 }, { version: "secret-path", base: "secret-path" }]
    for (const route of routes) for (const body of bodies) expect(JSON.stringify(route.journalArgs?.({ params: ["private-connectors", "secret-path"], body }))).not.toContain("secret-path")
    vi.mocked(readRemoteJson).mockResolvedValueOnce({ kind: "status", status: 500 })
    await call("POST", "proposal", { url: "https://orders.exemple.test/secret-path" })
    expect(loggedText(vi.mocked(console.error))).not.toContain("secret-path")
  })
})
