// @vitest-environment node
// Le jeton de rafraîchissement que tient le compte (`oauth2_refresh_token`), le préfixe du jeton d'un mode OAuth
// (`prefix`) et l'en-tête du connecteur qui cite un réglage du compte (`headers`, `{nom}`), format de `connectors` du
// 2026-12-14. Les cas communs (`connectors/_cases/refresh_token.yaml`), lus de
// `@otomata_tech/connectors/refresh-token-cases` (dépendance de développement épinglée à un commit) : chaque cas joué par
// le chemin réel d'appel (`registerConnectors`, puis la fonction exécutée) sur un `fetch` simulé et une horloge posée :
// la requête de jeton exacte, puis les en-têtes de l'appel et l'échéance du jeton, ou le refus nommé. Puis ce que le
// paquet refuse à la déclaration plutôt que de l'ignorer, et le préfixe des autres modes OAuth. Un écart avec un cas est
// un désalignement à corriger du côté qui s'écarte du format, jamais un cas à retirer.
import { afterEach, describe, expect, it, vi } from "vitest"
import { credentialValue, jwtBearerCases } from "@otomata_tech/connectors/jwt-bearer-cases"
import { refreshTokenCases, type RefreshTokenCase } from "@otomata_tech/connectors/refresh-token-cases"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { prepareAuth, sign, type AccountCredential } from "../../packages/plateforme/server/connectors/auth"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorAuth, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { consentConnector, describedConnector, memoryConsent, memoryMark, memoryTokens } from "../factories/described-connector"

const ACCOUNT = "account-1"
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

afterEach(() => {
  registerConnectors([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Le connecteur de test sous l'authentification, le credential, les réglages et les en-têtes du cas. */
function connectorOf(c: RefreshTokenCase): ConnectorView {
  return { ...describedConnector(), auth: c.auth, credential: c.credential, settings: c.settings, headers: c.headers }
}

/** `crm.get_company` (sans argument) exécutée sur le compte. */
function getCompany(credential: AccountCredential) {
  const prepared = declaredConnector("crm")?.functions.find((fn) => fn.name === "crm.get_company")
  if (!prepared) throw new Error("crm.get_company is not declared")
  return prepared.run({ credential, account: { id: ACCOUNT } } as never, {} as never)
}

const answerOf = (c: RefreshTokenCase) =>
  c.tokenAnswer.body === null
    ? new Response(null, { status: c.tokenAnswer.status, headers: c.tokenAnswer.headers })
    : new Response(JSON.stringify(c.tokenAnswer.body), { status: c.tokenAnswer.status, headers: { "content-type": "application/json", ...c.tokenAnswer.headers } })

/** `fetch` simulé : la réponse du cas au point de jeton, puis une réponse de l'API ; chaque requête gardée. */
function stub(c: RefreshTokenCase) {
  const send = vi.fn<Fetch>(async (url) => (url === c.tokenRequest.url ? answerOf(c) : json({ scopes: ["a"] })))
  vi.stubGlobal("fetch", send)
  return send
}

/** Ce que rend un appel ou son refus : `PlatformError` attendu, toute autre erreur relevée telle quelle. */
async function settled<T>(work: Promise<T>): Promise<{ value: T } | { error: PlatformError }> {
  try {
    return { value: await work }
  } catch (error) {
    if (!(error instanceof PlatformError)) throw error
    return { error }
  }
}

describe("common cases of a refresh token held by the account", () => {
  it.each(refreshTokenCases.map((c) => [c.name, c] as const))("%s: the exact token request, then the headers of the call or the named refusal", async (_name, c) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(c.now * 1000)
    vi.spyOn(console, "error").mockImplementation(() => {})
    registerConnectors([connectorOf(c)])
    const send = stub(c)
    const tokens = memoryTokens()
    const result = await settled(getCompany({ fields: c.values, settings: c.settingValues, tokens }))
    const [token, ...calls] = send.mock.calls
    const headers = new Headers(token[1].headers)
    const body = c.tokenRequest.contentType === "application/json" ? JSON.parse(String(token[1].body)) : token[1].body
    expect({ url: token[0], method: token[1].method, redirect: token[1].redirect, type: headers.get("content-type"), authorization: headers.get("authorization") ?? undefined, body }).toEqual({
      url: c.tokenRequest.url,
      method: "POST",
      redirect: "error",
      type: c.tokenRequest.contentType,
      authorization: c.tokenRequest.authorization,
      body: c.tokenRequest.body,
    })
    if (c.outcome.refusal !== undefined) {
      expect(["error" in result ? result.error.code : "served", calls.length, tokens.written.length]).toEqual([c.outcome.refusal, 0, 0])
      return
    }
    expect(calls).toHaveLength(1)
    const sent = new Headers(calls[0][1].headers)
    const outcome = { headers: Object.fromEntries(Object.keys(c.outcome.headers).map((name) => [name, sent.get(name)])), expiresAt: (tokens.written[0]?.expiresAt?.getTime() ?? Number.NaN) / 1000 }
    expect(outcome).toEqual(c.outcome)
  })

  it("should mark the account when the refresh token is refused (invalid_grant), never otherwise", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const [rejected, other] = ["refused_invalid_grant", "refused_other_error"].map((name) => refreshTokenCases.find((c) => c.name === name))
    if (!rejected || !other) throw new Error("missing case")
    const marks = []
    for (const c of [rejected, other]) {
      registerConnectors([connectorOf(c)])
      stub(c)
      const mark = memoryMark()
      await settled(getCompany({ fields: c.values, settings: c.settingValues, tokens: memoryTokens(), mark }))
      marks.push(mark.sets)
    }
    expect(marks).toEqual([["credential_rejected"], []])
  })

  it("should keep the token of the account, then exchange again a minute before it expires", async () => {
    const c = refreshTokenCases[0]
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(c.now * 1000)
    registerConnectors([connectorOf(c)])
    const send = stub(c)
    const credential = { fields: c.values, settings: c.settingValues, tokens: memoryTokens() }
    await getCompany(credential)
    await getCompany(credential)
    vi.setSystemTime((c.now + 3600 - 30) * 1000)
    await getCompany(credential)
    expect(send.mock.calls.map(([url]) => url === c.tokenRequest.url)).toEqual([true, false, false, true, false])
  })

  it("should refuse a call whose cited setting has no value, sending nothing", async () => {
    const c = refreshTokenCases[0]
    registerConnectors([connectorOf(c)])
    const send = stub(c)
    const result = await settled(getCompany({ fields: c.values, settings: { data_center: "eu" }, tokens: memoryTokens() }))
    expect(["error" in result ? [result.error.code, result.error.message] : "served", send.mock.calls.length]).toEqual([
      ["not_enabled", "The Organization ID setting of this account is not set: a Crm header cites it. Ask whoever manages the account to set it."],
      0,
    ])
  })
})

describe("what the package refuses at the declaration rather than ignore", () => {
  const base = refreshTokenCases[0]
  const refused = (change: Partial<ConnectorView>) => () => registerConnectors([{ ...connectorOf(base), ...change }])
  const auth = (change: Record<string, unknown>) => ({ ...base.auth, ...change }) as ConnectorAuth

  it.each([
    ["a refresh token field that is not secret", { credential: base.credential.map((field) => (field.name === "refresh_token" ? { ...field, secret: false } : field)) }, "crm: auth oauth2_refresh_token: refreshToken must name a secret credential field."],
    ["a refresh token that names no field", { auth: auth({ refreshToken: "token" }) }, "crm: auth oauth2_refresh_token must name three credential fields (clientId, clientSecret, refreshToken)."],
    ["a scope, which a refresh does not send", { auth: auth({ scope: "read" }) }, "crm: auth oauth2_refresh_token does not take scope; the package would ignore it."],
    ["a prefix without its final space", { auth: auth({ prefix: "Vendor-oauthtoken" }) }, "crm: auth oauth2_refresh_token: prefix must be a scheme name followed by one space (Bearer )."],
    ["a header that cites an undeclared setting", { headers: { "X-Org-Id": "{org}" } }, "crm: header X-Org-Id cites {org}, which is not a setting."],
    ["a header with a brace outside a citation", { headers: { "X-Org-Id": "{org_id}}" } }, "crm: header X-Org-Id has a brace outside a {setting} citation."],
    ["a header that cites a url setting", { settings: [...base.settings, { name: "server", label: "Server", type: "url" }], headers: { "X-Server": "{server}" } }, "crm: header X-Server cites {server}, a url setting: a header cites a choice or text setting only."],
  ])("should refuse %s", (_what, change, message) => {
    expect(refused(change as Partial<ConnectorView>)).toThrow(message)
  })

  it("should refuse an unknown key of any kind of authentication", () => {
    expect(() => registerConnectors([{ ...describedConnector(), auth: { kind: "bearer", token: "api_key", prefix: "Token " } as ConnectorAuth }])).toThrow(
      "crm: auth bearer does not take prefix; the package would ignore it.",
    )
  })
})

describe("the prefix of the token of the other OAuth kinds", () => {
  it("should send the token of a client credentials exchange behind its prefix", async () => {
    registerConnectors([
      {
        ...describedConnector(),
        credential: [
          { name: "client_id", label: "Client ID", secret: false },
          { name: "client_secret", label: "Client secret", secret: true },
        ],
        auth: { kind: "oauth2_client_credentials", tokenUrl: "https://crm.example.test/oauth/token", tokenRequest: "form", clientAuth: "body", clientId: "client_id", clientSecret: "client_secret", prefix: "Vendor-oauthtoken " } as ConnectorAuth,
      },
    ])
    const send = vi.fn<Fetch>(async (url) => (url.endsWith("/oauth/token") ? json({ access_token: "exchanged", expires_in: 3600 }) : json({ scopes: ["a"] })))
    vi.stubGlobal("fetch", send)
    await getCompany({ fields: { client_id: "id", client_secret: "secret" }, settings: {}, tokens: memoryTokens() })
    expect(new Headers(send.mock.calls[1][1].headers).get("authorization")).toBe("Vendor-oauthtoken exchanged")
  })

  it("should send the token of a consent and of a service account behind their prefix, Bearer by default", async () => {
    const kept = () => memoryTokens({ token: "kept", expiresAt: null })
    const consent = consentConnector()
    const service = jwtBearerCases.find((c) => !("accessLevels" in c.auth) && c.accessLevel === undefined)
    if (!service) throw new Error("no service account case without access levels")
    const signed = async (definition: ConnectorView, credential: AccountCredential) => {
      const auth = prepareAuth(definition)
      if (typeof auth === "string") throw new Error(auth)
      return (await sign({ auth, definition, credential, accountId: ACCOUNT, fetcherFor: () => vi.fn<Fetch>() })).headers.authorization
    }
    const consentCredential = { fields: {}, settings: {}, tokens: kept(), consent: memoryConsent("refresh") }
    const serviceView = (prefix?: string): ConnectorView => ({ ...describedConnector(), auth: { ...service.auth, ...(prefix ? { prefix } : {}) } as ConnectorAuth, credential: service.credential })
    const serviceCredential = { fields: { [service.credential[0].name]: credentialValue(service) }, settings: {}, tokens: kept() }
    expect([
      await signed({ ...consent, auth: { ...consent.auth, prefix: "Vendor-oauthtoken " } as ConnectorAuth }, consentCredential),
      await signed(consent, { ...consentCredential, tokens: kept() }),
      await signed(serviceView("Vendor-oauthtoken "), serviceCredential),
      await signed(serviceView(), { ...serviceCredential, tokens: kept() }),
    ]).toEqual(["Vendor-oauthtoken kept", "Bearer kept", "Vendor-oauthtoken kept", "Bearer kept"])
  })
})
