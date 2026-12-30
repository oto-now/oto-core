// @vitest-environment node
// À qui un jeton a été émis (`tokenHolder`), et les routes réservées à la session web de la personne (`requireWebSession`,
// `connecteurs-et-comptes.md` § Texte à accepter) : chez Supabase Auth, chez un émetteur OIDC dont l'audience est l'adresse
// du MCP, et quand nul ne le dit. Émetteurs en mémoire, aucun réseau.
import { createLocalJWKSet } from "jose"
import { afterEach, describe, expect, it, vi } from "vitest"
import { makeVerifyToken, tokenHolder } from "../../packages/plateforme/mcp/auth"
import type { TokenHolder } from "../../packages/plateforme/server/web-session"
import { requireWebSession } from "../../packages/plateforme/api/session"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { AGREEMENT, describedConnector, TERMS } from "../factories/described-connector"
import { testIssuer } from "../helpers/oidc-issuer"

const REQUEST = new Request("https://acme.example.test/api/platform/admin/accounts", { method: "POST" })
const AUDIENCE = "https://acme.example.test/api/mcp"
const refused = (holder: TokenHolder) => {
  try {
    requireWebSession(holder)
    return null
  } catch (error) {
    return (error as { details?: { reason?: string } }).details?.reason
  }
}

afterEach(() => {
  registerConnectors([])
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the holder of a token", () => {
  it("should tell the token of an assistant from the web session's at Supabase Auth, by the client it names", async () => {
    const issuer = await testIssuer()
    const verify = makeVerifyToken({ jwks: createLocalJWKSet(issuer.jwks), issuer: issuer.issuer })
    const holder = async (claims: object) => tokenHolder((await verify(REQUEST, await issuer.sign({ sub: "u-1", ...claims })))!)
    expect([await holder({}), await holder({ client_id: "assistant" })]).toEqual(["web", "assistant"])
  })

  it("should tell them apart at an OIDC issuer by the web client the host names, the audience being the same", async () => {
    const issuer = await testIssuer()
    vi.stubGlobal("fetch", issuer.fetch)
    vi.stubEnv("PLATFORM_OIDC_ISSUER", issuer.issuer)
    vi.stubEnv("PLATFORM_OIDC_AUDIENCE", AUDIENCE)
    vi.stubEnv("PLATFORM_OIDC_CLIENT_ID", "web")
    const holder = async (claims: object) => tokenHolder((await makeVerifyToken()(REQUEST, await issuer.sign({ sub: "u-1", ...claims }, { audience: AUDIENCE })))!)
    expect([await holder({ client_id: "web" }), await holder({ azp: "web" }), await holder({ client_id: "assistant" }), await holder({ client_id: "assistant", azp: "web" }), await holder({})]).toEqual(["web", "web", "assistant", "assistant", "unknown"])
    vi.stubEnv("PLATFORM_OIDC_CLIENT_ID", "")
    expect(await holder({ client_id: "web" })).toBe("unknown")
  })

  it("should not guess for a verifier of the host that names no issuer", () => {
    expect(tokenHolder({ clientId: "", extra: { sub: "u-1" } })).toBe("unknown")
  })
})

describe("the routes kept for the web session", () => {
  it("should always refuse an assistant, and an unknown holder as soon as a text is declared, saying what the host sets", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {})
    registerConnectors([{ ...describedConnector(), terms: TERMS }])
    expect([refused("web"), refused("assistant"), refused("unknown")]).toEqual([null, "web_session_required", null])
    registerConnectors([{ ...describedConnector(), terms: TERMS }], { agreement: AGREEMENT })
    expect([refused("web"), refused("assistant"), refused("unknown")]).toEqual([null, "web_session_required", "web_session_required"])
    expect(said.mock.calls.flat().join()).toContain("PLATFORM_OIDC_CLIENT_ID")
  })
})
