// @vitest-environment node
// L'adresse servie sur l'API (`servedHost` de `handlePlateforme`, option `host` de `createPlatformHandler`), sans base :
// l'identité lue à l'adresse que choisit l'hôte, le contrôle d'`Origin` d'une mutation sur l'adresse appelée, le lien
// d'invitation sur l'adresse servie, et rien de changé sans l'option. L'organisation servie et le refus d'une adresse
// sans organisation, sur une vraie base : `tests/integration/portes-http-hors-next.test.ts`.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "../../packages/plateforme/api/handler"
import { createPlatformHandler } from "../../packages/plateforme/api/platform-handler"
import type { VerifyToken } from "../../packages/plateforme/mcp/auth"
import { resolveIdentity, type Identity, type ServedHost } from "../../packages/plateforme/server/identity"
import { inviteMember, listInvitations } from "../../packages/plateforme/server/invitations"

vi.mock("../../packages/plateforme/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/db")>()),
  createPlatformDb: vi.fn(() => ({ tx: vi.fn() })),
}))

vi.mock("../../packages/plateforme/server/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/identity")>()),
  resolveIdentity: vi.fn(),
}))

vi.mock("../../packages/plateforme/server/invitations", () => ({ inviteMember: vi.fn(), listInvitations: vi.fn(), revokeInvitation: vi.fn() }))

// L'adresse déclarée de l'organisation, et une autre adresse de la même organisation, que l'hôte seul connaît.
const CANONICAL = "acme.test"
const PORTAL = "portal.acme-clinic.test"
const IDENTITY: Identity = {
  org: { id: "org-1", slug: "acme", name: "Acme", prefix: "acme", brand: {}, domains: null },
  user: { id: "user-1", email: "admin@acme.test", name: "admin" },
  member: { role: "admin", profile: {} },
  teams: [],
  isStaff: false,
  viaGrant: false,
  hasOpenGrant: false,
}

const verifyToken = vi.fn<VerifyToken>()
const toCanonical = vi.fn<ServedHost>(({ host }) => (host === PORTAL ? CANONICAL : null))

function request(method: string, path: string, init: { body?: string; origin?: string; host?: string } = {}): Request {
  const host = init.host ?? PORTAL
  return new Request(`https://${host}/api/platform/${path}`, {
    method,
    body: init.body,
    headers: { "x-forwarded-proto": "https", "x-forwarded-host": host, origin: init.origin ?? `https://${host}`, authorization: "Bearer token" },
  })
}

/** `null` : sans l'option, comme un hôte qui ne la passe pas. */
function call(req: Request, servedHost: ServedHost | null = toCanonical): Promise<Response> {
  return handlePlateforme(req, { accessToken: "token", host: req.headers.get("x-forwarded-host"), servedHost: servedHost ?? undefined, verifyToken, defer: () => {} })
}

const invitation = { id: "5b0d1c56-0f3a-4a57-9d8e-6f1f1b9e2c11", email: "a@x.test", role: "member" as const, teamId: null, teamIds: [], expiresAt: "2026-10-01T00:00:00Z" }

beforeEach(() => {
  vi.clearAllMocks()
  verifyToken.mockResolvedValue({ token: "token", clientId: "", scopes: [], extra: { sub: "user-1", email: "admin@acme.test" } })
  vi.mocked(resolveIdentity).mockResolvedValue(IDENTITY)
  vi.mocked(listInvitations).mockResolvedValue([])
  vi.mocked(inviteMember).mockResolvedValue({ invitation, emailed: true as const })
})

describe("handlePlateforme with the address the host chooses (servedHost)", () => {
  it("should read the identity at the served address, the host receiving the called address normalized and the request", async () => {
    const req = request("GET", "invitations")
    const response = await call(req)
    expect(response.status).toBe(200)
    expect(toCanonical).toHaveBeenCalledWith({ host: PORTAL, request: req })
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), CANONICAL, { email: "admin@acme.test" })
  })

  it("should pass no address when the host chooses none, and never ask it before the token", async () => {
    await call(request("GET", "invitations", { host: "elsewhere.test" }))
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), null, expect.anything())
    vi.clearAllMocks()
    verifyToken.mockResolvedValue(undefined)
    expect((await call(request("GET", "invitations"))).status).toBe(401)
    expect(toCanonical).not.toHaveBeenCalled()
  })

  it("should accept a mutation whose Origin is the called address, and send the invitation link from the served address", async () => {
    const response = await call(request("POST", "invitations", { body: JSON.stringify({ email: "a@x.test" }) }))
    expect(response.status).toBe(201)
    expect(vi.mocked(inviteMember).mock.calls[0][3]).toEqual({ redirectTo: `https://${CANONICAL}/auth/confirm?next=/` })
  })

  it("should refuse a mutation whose Origin is another address, the served one included", async () => {
    for (const origin of [`https://${CANONICAL}`, "https://evil.test"]) {
      const response = await call(request("POST", "invitations", { body: JSON.stringify({ email: "a@x.test" }), origin }))
      expect(response.status, origin).toBe(403)
      expect((await response.json()).error.message, origin).toBe("Cross-origin request refused.")
    }
    expect(inviteMember).not.toHaveBeenCalled()
  })

  it("should keep the raw called address everywhere without the option, port included", async () => {
    const local = "acme.localhost:3000"
    const req = new Request(`http://${local}/api/platform/invitations`, {
      method: "POST",
      body: JSON.stringify({ email: "a@x.test" }),
      headers: { "x-forwarded-host": local, origin: `http://${local}`, authorization: "Bearer token" },
    })
    expect((await call(req, null)).status).toBe(201)
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), local, expect.anything())
    expect(vi.mocked(inviteMember).mock.calls[0][3]).toEqual({ redirectTo: `http://${local}/auth/confirm?next=/` })
    expect(toCanonical).not.toHaveBeenCalled()
  })
})

describe("createPlatformHandler: the host option on the API", () => {
  it("should serve /api/platform/* at the address the host chooses, like the MCP", async () => {
    const handler = createPlatformHandler({ verifyToken, host: toCanonical })
    const response = await handler(request("GET", "invitations"))
    expect(response.status).toBe(200)
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), CANONICAL, expect.anything())
  })
})
