// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { PLATFORM_API_PREFIX } from "@otomata_tech/oto_platform/schemas"
import { PlatformError, type Identity } from "@otomata_tech/oto_platform/server"
import { JSON_BODY_BYTES_MAX } from "../../packages/plateforme/api/json-body"
import type { VerifyToken } from "../../packages/plateforme/mcp/auth"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { inviteMember, listInvitations, revokeInvitation } from "../../packages/plateforme/server/invitations"
import { JSON_ARRAY_MAX, JSON_DEPTH_MAX, JSON_VALUES_MAX } from "../../packages/plateforme/server/json"
import { changeInvitationTeams } from "../../packages/plateforme/server/pending-members"

// La porte seule, sans base : identité et services simulés, un client dont aucune face n'est lue. La
// ligne de journal d'une mutation (AC21) s'écrit sur une vraie base, dans une suite portable :
// `tests/integration/api-handler.test.ts` (E01-S10, partie e1a) ; `api-invitations.test.ts` la relit
// sur le vrai projet.

const db = vi.hoisted(() => ({
  tx: vi.fn(),
}))

vi.mock("../../packages/plateforme/server/db", () => ({
  createPlatformDb: vi.fn(() => ({ tx: db.tx })),
}))

// Le vérificateur injecté (M10) : il accepte le jeton de user-1, sauf quand un test le fait refuser.
const verifyToken = vi.fn<VerifyToken>()

vi.mock("../../packages/plateforme/server/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/identity")>()),
  resolveIdentity: vi.fn(),
}))

vi.mock("../../packages/plateforme/server/invitations", () => ({
  inviteMember: vi.fn(),
  listInvitations: vi.fn(),
  revokeInvitation: vi.fn(),
}))

vi.mock("../../packages/plateforme/server/pending-members", () => ({ changeInvitationTeams: vi.fn() }))

const HOST = "acme.test"
const ORIGIN = `https://${HOST}`
const IDENTITY: Identity = {
  org: { id: "org-1", slug: "acme", name: "Acme", prefix: "acme", brand: {}, domains: null },
  user: { id: "user-1", email: "admin@acme.test", name: "admin" },
  member: { role: "admin", profile: {} },
  teams: [],
  isStaff: false,
  viaGrant: false,
  hasOpenGrant: false,
}
const INVITATION_ID = "5b0d1c56-0f3a-4a57-9d8e-6f1f1b9e2c11"
const TEAM_ID = "0e8e5a3c-7f10-4a5b-8d3b-2b1c4d5e6f70"

type Task = () => Promise<void>

function request(method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}) {
  return new Request(`https://${HOST}/api/platform/${path}`, {
    method,
    body: init.body,
    headers: { "x-forwarded-proto": "https", origin: ORIGIN, "user-agent": "api-test", ...init.headers },
  })
}

async function call(req: Request, accessToken: string | null = "token") {
  const tasks: Task[] = []
  const response = await handlePlateforme(req, { accessToken, host: HOST, defer: (task) => tasks.push(task), verifyToken })
  return { response, body: await response.json(), tasks }
}

beforeEach(() => {
  vi.clearAllMocks()
  verifyToken.mockResolvedValue({ token: "token", clientId: "", scopes: [], extra: { sub: "user-1", email: "admin@acme.test" } })
  vi.mocked(resolveIdentity).mockResolvedValue(IDENTITY)
})

describe("handlePlateforme gate", () => {
  it("should answer 401 forbidden without a token", async () => {
    const { response, body } = await call(request("GET", "invitations"), null)
    expect(response.status).toBe(401)
    expect(body).toEqual({ error: { code: "forbidden", message: "Authentication required." } })
  })

  it("should answer 401 when the token does not verify", async () => {
    verifyToken.mockResolvedValue(undefined)
    const { response, body } = await call(request("GET", "invitations"))
    expect(response.status).toBe(401)
    expect(body.error.code).toBe("forbidden")
  })

  it("should refuse a mutation from another origin with 403", async () => {
    const { response, body } = await call(request("POST", "invitations", { body: "{}", headers: { origin: "https://evil.test" } }))
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: { code: "forbidden", message: "Cross-origin request refused." } })
    expect(inviteMember).not.toHaveBeenCalled()
  })

  it("should refuse a mutation without an Origin header", async () => {
    const req = new Request(`https://${HOST}/api/platform/invitations/${INVITATION_ID}`, { method: "DELETE" })
    const { response } = await call(req)
    expect(response.status).toBe(403)
  })

  it("should answer 404 not_found for an unknown route", async () => {
    const unknown = await call(request("GET", "nowhere"))
    expect(unknown.response.status).toBe(404)
    expect(unknown.body.error.code).toBe("not_found")
    const tooDeep = await call(request("GET", "invitations/a/b"))
    expect(tooDeep.response.status).toBe(404)
  })

  it("should answer 404 not_found under the former French prefix, reading nothing (E11-S07, AC-a3)", async () => {
    const ancien = PLATFORM_API_PREFIX.replace("platform", "plateforme")
    const { response, body } = await call(new Request(`https://${HOST}${ancien}invitations`, { headers: { origin: ORIGIN } }))
    expect(response.status).toBe(404)
    expect(body.error.code).toBe("not_found")
    expect(listInvitations).not.toHaveBeenCalled()
  })

  it("should answer 400 invalid_arguments for a body that is not JSON", async () => {
    const { response, body } = await call(request("POST", "invitations", { body: "email=a@x.test" }))
    expect(response.status).toBe(400)
    expect(body.error.code).toBe("invalid_arguments")
  })

  it("should refuse a body over 10 MB with 413 too_large, announced without reading it, streamed stopped at the bound, and read one at the bound", async () => {
    vi.mocked(inviteMember).mockRejectedValue(new PlatformError("conflict", "Read by the route."))
    // Un flux lu à la demande (`highWaterMark: 0`), sans `Content-Length` : le compte dit ce que la porte a tiré.
    const counted = (size: number) => {
      let sent = 0
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (sent >= size) return controller.close()
            const length = Math.min(262_144, size - sent)
            sent += length
            controller.enqueue(new Uint8Array(length).fill(0x20))
          },
        },
        { highWaterMark: 0 },
      )
      return { stream, read: () => sent }
    }
    // `duplex` n'est pas encore dans le type `RequestInit` de TypeScript, et Node l'exige pour un corps en flux.
    const post = (body: ReadableStream<Uint8Array> | string, headers: Record<string, string> = {}) =>
      new Request(`https://${HOST}/api/platform/invitations`, { method: "POST", body, duplex: "half", headers: { "x-forwarded-proto": "https", origin: ORIGIN, ...headers } } as RequestInit)
    const announced = counted(10)
    const streamed = counted(4 * JSON_BODY_BYTES_MAX)
    const prefix = '{"email":"a@x.test","pad":"'
    const atBound = `${prefix}${"x".repeat(JSON_BODY_BYTES_MAX - prefix.length - 2)}"}`
    const answers = [
      await call(post(announced.stream, { "content-length": String(JSON_BODY_BYTES_MAX + 1) })),
      await call(post(streamed.stream)),
      await call(post(atBound)),
    ]
    expect(answers.map(({ response, body }) => [response.status, body.error.code])).toEqual([
      [413, "too_large"],
      [413, "too_large"],
      [409, "conflict"],
    ])
    expect(answers[0].body.error.message).toBe("Request body is over 10 MB.")
    expect({ announced: announced.read(), calls: vi.mocked(inviteMember).mock.calls.length }).toEqual({ announced: 0, calls: 1 })
    // La lecture s'arrête au premier morceau qui passe la borne : jamais les 40 Mo.
    expect(streamed.read()).toBeLessThanOrEqual(JSON_BODY_BYTES_MAX + 262_144)
  })

  it("should refuse a body nested too deep, with too long an array or too many values with 413 too_large before the route reads it, each bound admitted", async () => {
    vi.mocked(inviteMember).mockRejectedValue(new PlatformError("conflict", "Read by the route."))
    const nested = (depth: number) => {
      let value: unknown = {}
      for (let level = 1; level < depth; level += 1) value = { a: value }
      return value
    }
    // 1 + 123 × (1 + 812) = 100 000 valeurs : la racine, 123 tableaux et leurs éléments, aucun tableau au-delà de sa borne.
    const values = (extra: number) => [...Array.from({ length: 123 }, () => Array<number>(812).fill(0)), ...Array<number>(extra).fill(0)]
    expect(1 + 123 * (1 + 812)).toBe(JSON_VALUES_MAX)
    const cases = {
      depthAtBound: nested(JSON_DEPTH_MAX),
      depthOver: nested(JSON_DEPTH_MAX + 1),
      arrayAtBound: Array<number>(JSON_ARRAY_MAX).fill(0),
      arrayOver: Array<number>(JSON_ARRAY_MAX + 1).fill(0),
      valuesAtBound: values(0),
      valuesOver: values(1),
    }
    const verdicts: Record<string, [number, string]> = {}
    for (const [name, body] of Object.entries(cases)) {
      const answer = await call(request("POST", "invitations", { body: JSON.stringify(body) }))
      verdicts[name] = [answer.response.status, answer.body.error.message]
    }
    expect(verdicts).toEqual({
      depthAtBound: [409, "Read by the route."],
      depthOver: [413, "Request body: more than 32 levels of nested objects or arrays."],
      arrayAtBound: [409, "Read by the route."],
      arrayOver: [413, "Request body: an array of more than 10,000 items."],
      valuesAtBound: [409, "Read by the route."],
      valuesOver: [413, "Request body: more than 100,000 values."],
    })
    expect(inviteMember).toHaveBeenCalledTimes(3)
  })

  it("should answer 404 for unknown_org and 403 for not_member", async () => {
    vi.mocked(resolveIdentity).mockRejectedValueOnce(new PlatformError("unknown_org", "No organisation is served at acme.test."))
    expect((await call(request("GET", "invitations"))).response.status).toBe(404)
    vi.mocked(resolveIdentity).mockRejectedValueOnce(new PlatformError("not_member", "Not a member."))
    const notMember = await call(request("GET", "invitations"))
    expect(notMember.response.status).toBe(403)
    expect(notMember.body.error.code).toBe("not_member")
  })

  it("should render a service refusal with its status and details", async () => {
    vi.mocked(inviteMember).mockRejectedValue(
      new PlatformError("forbidden", "Only an administrator can invite an administrator.", { reason: "admin_role_reserved" }),
    )
    const { response, body } = await call(request("POST", "invitations", { body: JSON.stringify({ email: "a@x.test", role: "admin" }) }))
    expect(response.status).toBe(403)
    expect(body).toEqual({
      error: {
        code: "forbidden",
        message: "Only an administrator can invite an administrator.",
        details: { reason: "admin_role_reserved" },
      },
    })
  })

  it("should hide an unexpected failure behind a generic 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(listInvitations).mockRejectedValue(new Error("relation platform.secret_table does not exist"))
    const { response, body } = await call(request("GET", "invitations"))
    expect(response.status).toBe(500)
    expect(body).toEqual({ error: { code: "internal", message: "Internal error." } })
  })
})

describe("handlePlateforme routes", () => {
  it("should list invitations with 200 and pass the state", async () => {
    vi.mocked(listInvitations).mockResolvedValue([])
    const { response, body } = await call(request("GET", "invitations?state=all"))
    expect(response.status).toBe(200)
    expect(body).toEqual({ data: { invitations: [] } })
    expect(listInvitations).toHaveBeenCalledWith(expect.anything(), IDENTITY, { state: "all" })
  })

  it("should invite with 201 and a return link to the calling address", async () => {
    const created = {
      invitation: { id: INVITATION_ID, email: "a@x.test", role: "member" as const, teamId: TEAM_ID, teamIds: [TEAM_ID], expiresAt: "2026-10-01T00:00:00Z" },
      emailed: true as const,
    }
    vi.mocked(inviteMember).mockResolvedValue(created)
    const { response, body } = await call(request("POST", "invitations", { body: JSON.stringify({ email: "a@x.test" }) }))
    expect(response.status).toBe(201)
    expect(body).toEqual({ data: created })
    expect(inviteMember).toHaveBeenCalledWith(expect.anything(), IDENTITY, { email: "a@x.test" }, {
      redirectTo: `${ORIGIN}/auth/confirm?next=/`,
    })
  })

  // Le lien de l'email part de l'hôte qui a résolu l'identité, en https hors du poste local : un `x-forwarded-proto`
  // transmis du client ne l'abaisse pas ; le contrôle d'`Origin`, lui, compare toujours l'origine appelée.
  it("should keep the invitation link in https when the proxy forwards http", async () => {
    vi.mocked(inviteMember).mockResolvedValue({
      invitation: { id: INVITATION_ID, email: "a@x.test", role: "member" as const, teamId: null, teamIds: [], expiresAt: "2026-10-01T00:00:00Z" },
      emailed: true as const,
    })
    const req = request("POST", "invitations", { body: JSON.stringify({ email: "a@x.test" }), headers: { "x-forwarded-proto": "http", origin: `http://${HOST}` } })

    const { response } = await call(req)

    expect(response.status).toBe(201)
    expect(vi.mocked(inviteMember).mock.calls[0][3]).toEqual({ redirectTo: `${ORIGIN}/auth/confirm?next=/` })
  })

  it("should revoke with 200", async () => {
    vi.mocked(revokeInvitation).mockResolvedValue({ id: INVITATION_ID, state: "revoked", teamId: null })
    const { response, body } = await call(request("DELETE", `invitations/${INVITATION_ID}`))
    expect(response.status).toBe(200)
    expect(body).toEqual({ data: { invitation: { id: INVITATION_ID, state: "revoked", teamId: null } } })
  })

  it("should add a team to a pending person by POST and remove it by DELETE, and answer 400 when the service refuses an invitation id that is not one", async () => {
    vi.mocked(changeInvitationTeams).mockResolvedValue(undefined)
    const added = await call(request("POST", `invitations/${INVITATION_ID}/teams/${TEAM_ID}`, { body: "{}" }))
    const removed = await call(request("DELETE", `invitations/${INVITATION_ID}/teams/${TEAM_ID}`))
    // Le service décide le refus (`changeInvitationTeams`, `invitations.test.ts`) ; la route ne fait que le traduire.
    vi.mocked(changeInvitationTeams).mockRejectedValueOnce(new PlatformError("invalid_arguments", "The invitation id must be a UUID."))
    const refused = await call(request("DELETE", `invitations/pas-un-id/teams/${TEAM_ID}`))

    expect([added.response.status, removed.response.status, refused.response.status]).toEqual([200, 200, 400])
    expect(added.body).toEqual({ data: { invitation: { id: INVITATION_ID, teamId: TEAM_ID } } })
    expect(vi.mocked(changeInvitationTeams).mock.calls.map((args) => args.slice(1))).toEqual([
      [IDENTITY, INVITATION_ID, { add: [TEAM_ID], remove: [] }],
      [IDENTITY, INVITATION_ID, { add: [], remove: [TEAM_ID] }],
      [IDENTITY, "pas-un-id", { add: [], remove: [TEAM_ID] }],
    ])
  })
})

describe("handlePlateforme journal (AC21)", () => {
  it("should write no line for a GET", async () => {
    vi.mocked(listInvitations).mockResolvedValue([])
    const { tasks } = await call(request("GET", "invitations"))
    expect(tasks).toHaveLength(0)
    expect(db.tx).not.toHaveBeenCalled()
  })
})

describe("handlePlateforme brand (E09-S01, AC7, AC9, AC11)", () => {
  it("should know no other method on brand", async () => {
    expect((await call(request("GET", "brand"))).response.status).toBe(404)
    expect((await call(request("POST", "brand", { body: "{}" }))).response.status).toBe(404)
  })
})
