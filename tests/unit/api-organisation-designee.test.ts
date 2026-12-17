// @vitest-environment node
// L'organisation que l'hôte désigne sur l'API (`servedOrg` et `links` de `handlePlateforme`, `org` et `links` de
// `createPlatformHandler`), sans base : l'identité lue par l'id, jamais par l'adresse ni par le slug ; le lien d'invitation et
// l'origine retenue d'un consentement tirés des liens que l'hôte donne, paramètres compris ; les options qui se
// contredisent refusées ; des liens mal formés, une panne. La bonne organisation servie et le refus d'un non-membre, sur
// une vraie base : `tests/integration/organisation-designee-par-l-hote.test.ts`.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "../../packages/plateforme/api/handler"
import { createPlatformHandler } from "../../packages/plateforme/api/platform-handler"
import type { VerifyToken } from "../../packages/plateforme/mcp/auth"
import { startConnectorConsent } from "../../packages/plateforme/server/connectors/consent"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { linkAddress, resolveIdentity, type Identity, type OrgLinks, type ServedOrg } from "../../packages/plateforme/server/identity"
import { inviteMember, listInvitations } from "../../packages/plateforme/server/invitations"
import { invitationMail } from "../../packages/plateforme/server/mail"

vi.mock("../../packages/plateforme/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/db")>()),
  createPlatformDb: vi.fn(() => ({ tx: vi.fn() })),
}))

vi.mock("../../packages/plateforme/server/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/identity")>()),
  resolveIdentity: vi.fn(),
}))

vi.mock("../../packages/plateforme/server/invitations", () => ({ inviteMember: vi.fn(), listInvitations: vi.fn(), revokeInvitation: vi.fn() }))

vi.mock("../../packages/plateforme/server/connectors/consent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/consent")>()),
  startConnectorConsent: vi.fn(),
}))

/** L'adresse commune de l'hôte : elle sert plusieurs organisations, aucune par `org_domains`. */
const SHARED = "desk.example.test"
/** L'id de l'organisation que l'hôte désigne (`orgs.id`). */
const ORG_ID = "0c9f6a3e-2b1d-4e8f-9a7c-5d3b1e2f4a60"
const IDENTITY: Identity = {
  org: { id: ORG_ID, slug: "acme", name: "Acme", prefix: "acme", brand: {}, domains: null },
  user: { id: "user-1", email: "admin@acme.test", name: "admin" },
  member: { role: "admin", profile: {} },
  teams: [],
  isStaff: false,
  viaGrant: false,
  hasOpenGrant: false,
}

const verifyToken = vi.fn<VerifyToken>()
const designate = vi.fn<ServedOrg>(() => ({ id: ORG_ID }))
const links = vi.fn<OrgLinks>(({ id }) => ({ origin: `https://${SHARED}`, params: { espace: id } }))

function request(method: string, path: string, body?: unknown): Request {
  return new Request(`https://${SHARED}/api/platform/${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "x-forwarded-proto": "https", "x-forwarded-host": SHARED, origin: `https://${SHARED}`, authorization: "Bearer token" },
  })
}

function call(req: Request, options: { servedOrg?: ServedOrg; links?: OrgLinks } = { servedOrg: designate, links }): Promise<Response> {
  return handlePlateforme(req, { accessToken: "token", host: req.headers.get("x-forwarded-host"), verifyToken, defer: () => {}, ...options })
}

const invitation = { id: "5b0d1c56-0f3a-4a57-9d8e-6f1f1b9e2c11", email: "a@x.test", role: "member" as const, teamId: null, teamIds: [], expiresAt: "2026-10-01T00:00:00Z" }

beforeEach(() => {
  vi.clearAllMocks()
  verifyToken.mockResolvedValue({ token: "token", clientId: "", scopes: [], extra: { sub: "user-1", email: "admin@acme.test" } })
  vi.mocked(resolveIdentity).mockResolvedValue(IDENTITY)
  vi.mocked(listInvitations).mockResolvedValue([])
  vi.mocked(inviteMember).mockResolvedValue({ invitation, emailed: true as const })
  vi.mocked(startConnectorConsent).mockResolvedValue({ url: "https://crm.example.test/authorize" })
})

describe("handlePlateforme with the organisation the host designates (servedOrg, links)", () => {
  it("should read the identity by the id the host designates, the host receiving the called address and the request", async () => {
    const req = request("GET", "invitations")
    expect((await call(req)).status).toBe(200)
    expect(designate).toHaveBeenCalledWith({ host: SHARED, request: req })
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), { id: ORG_ID }, { email: "admin@acme.test" })
  })

  it("should send the invitation link from the origin the host gives, with its parameters", async () => {
    const response = await call(request("POST", "invitations", { email: "a@x.test" }))
    expect(response.status).toBe(201)
    expect(links).toHaveBeenCalledWith({ id: ORG_ID })
    expect(vi.mocked(inviteMember).mock.calls[0][3]).toEqual({
      redirectTo: `https://${SHARED}/auth/confirm?next=%2F&espace=${ORG_ID}`,
      linkParams: { espace: ORG_ID },
    })
  })

  it("should retain the origin the host gives for a connector consent", async () => {
    expect((await call(request("POST", "connector-consent", { connector: "crm" }))).status).toBe(200)
    expect(vi.mocked(startConnectorConsent).mock.calls[0][3]).toEqual({ origin: `https://${SHARED}`, linkOrigin: `https://${SHARED}` })
  })

  it("should answer unknown_org when the host designates no organisation, without reading links", async () => {
    vi.mocked(resolveIdentity).mockRejectedValue(new PlatformError("unknown_org", "No organisation is served at this address."))
    const response = await call(request("GET", "invitations"), { servedOrg: () => null, links })
    expect(response.status).toBe(404)
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), null, expect.anything())
    expect(links).not.toHaveBeenCalled()
  })

  it("should answer 500 on links that are not an origin, or on an organisation the host gives no links for, and log it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    for (const given of [() => ({ origin: `https://${SHARED}/path` }), () => ({ origin: `http://${SHARED}` }), () => null]) {
      const response = await call(request("GET", "invitations"), { servedOrg: designate, links: given })
      expect(response.status).toBe(500)
      expect((await response.json()).error.code).toBe("internal")
    }
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it("should answer 500 on a designation without an id, a slug included: no other key is read (logged)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    for (const given of [() => ({ slug: "acme" }), () => ({ id: "" })]) {
      const response = await call(request("GET", "invitations"), { servedOrg: given as unknown as ServedOrg, links })
      expect(response.status).toBe(500)
    }
    expect(resolveIdentity).not.toHaveBeenCalled()
    log.mockRestore()
  })

  it("should refuse an organisation designated without links, or together with a served address (500, logged)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const alone = await call(request("GET", "invitations"), { servedOrg: designate })
    expect(alone.status).toBe(500)
    const both = await handlePlateforme(request("GET", "invitations"), { accessToken: "token", host: SHARED, servedOrg: designate, servedHost: () => SHARED, links, verifyToken })
    expect(both.status).toBe(500)
    expect(resolveIdentity).not.toHaveBeenCalled()
    log.mockRestore()
  })

  it("should keep the address and its link without the options, nothing added", async () => {
    const host = "acme.example.test"
    const req = new Request(`https://${host}/api/platform/invitations`, {
      method: "POST",
      body: JSON.stringify({ email: "a@x.test" }),
      headers: { "x-forwarded-host": host, "x-forwarded-proto": "https", origin: `https://${host}`, authorization: "Bearer token" },
    })
    expect((await call(req, {})).status).toBe(201)
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), host, expect.anything())
    expect(vi.mocked(inviteMember).mock.calls[0][3]).toEqual({ redirectTo: `https://${host}/auth/confirm?next=/` })
  })
})

describe("createPlatformHandler: the org and links options", () => {
  it("should serve /api/platform/* for the organisation the host designates", async () => {
    const handler = createPlatformHandler({ verifyToken, org: designate, links })
    expect((await handler(request("GET", "invitations"))).status).toBe(200)
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), { id: ORG_ID }, expect.anything())
  })

  it("should throw at creation on an organisation without links, or with a served address", () => {
    expect(() => createPlatformHandler({ verifyToken, org: designate })).toThrow("needs the origin of its links")
    expect(() => createPlatformHandler({ verifyToken, org: designate, links, host: () => SHARED })).toThrow("not both")
  })
})

describe("links of an organisation", () => {
  it("should write a link as before without parameters, and add the host's parameters otherwise", () => {
    expect(linkAddress({ origin: "https://acme.example.test" }, "/auth/confirm?next=/")).toBe("https://acme.example.test/auth/confirm?next=/")
    expect(linkAddress({ origin: `https://${SHARED}`, params: { espace: "acme" } }, "/")).toBe(`https://${SHARED}/?espace=acme`)
  })

  it("should carry the host's parameters into the invitation email link of an OIDC host", () => {
    const mail = invitationMail({ to: "a@x.test", brand: { displayName: "Acme", logoUrl: null }, inviterName: null, origin: `https://${SHARED}`, params: { espace: "acme" } })
    expect(mail.text).toContain(`https://${SHARED}/login?login_hint=a%40x.test&first_screen=register&espace=acme`)
  })
})
