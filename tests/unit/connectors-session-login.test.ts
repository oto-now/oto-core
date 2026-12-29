// @vitest-environment node
// La connexion par session (`session_login`, `session-login.ts`, `session-transport.ts`), sans base ni réseau : les cas communs
// aux deux moteurs (`tests/cases/session-login.json`), la déclaration, puis l'appel par son chemin réel (`registerConnectors`)
// sur un `fetch` simulé. Mot de passe, identifiant et cookie tirés à l'exécution : aucun ne doit se lire dans une adresse, une
// erreur, un résultat ou un log. Le verrou, la marque et la saisie en base : `tests/integration/connexion-par-session.test.ts`.
import { randomBytes, randomUUID } from "crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FILE_TYPES, fileTypeOf } from "../../packages/plateforme/schemas"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { declared, registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { declarationProblem } from "../../packages/plateforme/server/connectors/declaration-check"
import type { ConnectorDefinition, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { isWholeText } from "../../packages/plateforme/server/connectors/error-table"
import { cookieMatcher, isClosedPage, SESSION_COOKIE_MAX, SESSION_LIFE_MAX_S, SESSION_LIFE_MIN_S, sessionLife, SIGN_IN_ANSWER_MAX_BYTES } from "../../packages/plateforme/server/connectors/session-login"
import { PAGE_HEAD_BYTES, saysClosedPage } from "../../packages/plateforme/server/connectors/session-transport"
import { isWholeTextAdmitted } from "../../packages/plateforme/server/connectors/signal-declaration"
import { countSignIn, SIGN_INS_PER_MINUTE } from "../../packages/plateforme/server/connectors/sign-in-pauses"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { PRIVATE_AUTH_KINDS } from "../../packages/plateforme/server/private-connectors/validation"
import cases from "../cases/session-login.json"
import { memoryMark } from "../factories/described-connector"
import { SESSION_BASE, SESSION_COOKIE, sessionConnector, sessionTokens } from "../factories/session-connector"
import { loggedText } from "../helpers/logs"

vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async () => undefined,
  storeTransitFile: async (_db: unknown, _identity: unknown, file: { name: string; bytes: Uint8Array }) => {
    const type = fileTypeOf(file.name)
    return { id: "6f0c2b9e-1d4a-4c3e-9b7f-2a8e5d1c0f34", name: file.name, mime: type ? FILE_TYPES[type] : "?", size: file.bytes.byteLength, expiresAt: "2026-10-22T09:12:34.567+00:00" }
  },
}))
vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => ({}),
}))

const LOGIN_URL = `${SESSION_BASE}/api/v4/login`
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const page = (status = 200) => new Response("<html><script>window.location='/login'</script></html>", { status, headers: { "content-type": "text/html; charset=UTF-8" } })
const sound = () => new Response(new Uint8Array(8).fill(7), { status: 200, headers: { "content-type": "audio/wav" } })
const opened = (cookie = SESSION_COOKIE, duration: unknown = "3600s") => json({ cookie, duration })
const old = (cookie = "SID=old", ageMs = 120_000) => ({ token: `${SESSION_BASE} ${cookie}`, expiresAt: new Date(Date.now() + 1_800_000), ageMs })

/** Un compte à session ouvert pour un appel, sa marque et son jeton en mémoire. */
function sessionAccount(initial: Parameters<typeof sessionTokens>[0] = null, version = 0) {
  const fields = { login: `u${randomBytes(6).toString("hex")}@example.test`, password: `p_${randomBytes(12).toString("hex")}` }
  const kept = sessionTokens(initial, version)
  const mark = memoryMark()
  return { id: `account-${randomUUID()}`, fields, mark, ...kept, credential: { fields, settings: {}, tokens: kept.tokens, mark } }
}

/** `fetch` simulé : les réponses de connexion et celles de l'API, chacune dans l'ordre. */
function service(logins: (() => Response | Promise<Response>)[], answers: (() => Response)[] = []) {
  const send = vi.fn<Fetch>(async (url) => {
    const next = (url === LOGIN_URL ? logins : answers).shift()
    if (!next) throw new Error("one request too many")
    return next()
  })
  vi.stubGlobal("fetch", send)
  const to = (login: boolean) => send.mock.calls.filter(([url]) => (url === LOGIN_URL) === login)
  return { send, logins: () => to(true), calls: () => to(false), cookies: () => to(false).map(([, init]) => new Headers(init.headers).get("cookie")) }
}

async function run(account: ReturnType<typeof sessionAccount>, name = "crm.get_company", args: Record<string, unknown> = {}) {
  const fn = findFunction(catalogFunctions(), name)
  if (!fn) throw new Error(`${name} is not declared`)
  const checked = checkArguments(fn.schema, args)
  if (!checked.success) throw new Error("invalid test arguments")
  // Le contexte d'un appel, réduit à ce que lit une fonction décrite.
  return fn.run({ db: {}, identity: {}, credential: account.credential, account: { id: account.id }, origin: "https://acme.example.test" } as unknown as FunctionContext, checked.data as never)
}
const document = (account: ReturnType<typeof sessionAccount>) => run(account, "crm.download_recording", { recording_id: 7 })

async function refusal(work: Promise<unknown>): Promise<PlatformError> {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

function declaration(definition: ConnectorDefinition): string {
  try {
    registerConnectors([definition])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

let logs: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  logs = vi.spyOn(console, "error").mockImplementation(() => {})
  registerConnectors([sessionConnector()])
})
afterEach(() => {
  registerConnectors([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the cases shared by the two engines", () => {
  it("should hold the bounds of the cases", () => {
    expect([SESSION_COOKIE_MAX, SESSION_LIFE_MIN_S, SESSION_LIFE_MAX_S, PAGE_HEAD_BYTES]).toEqual([cases.cookieMax, cases.lifeMin, cases.lifeMax, cases.pageHead])
  })
  it.each(cases.patterns)("pattern: $name", ({ pattern, admitted }) => {
    expect(cookieMatcher(pattern) !== null).toBe(admitted)
  })
  it.each(cases.cookies)("cookie: $name", ({ value, repeat, accepted }) => {
    const given = repeat ? repeat.prefix + repeat.char.repeat(repeat.times) : String(value)
    expect(cookieMatcher(cases.pattern)?.(given)).toBe(accepted)
  })
  it.each(cases.lives)("life: $name", ({ given, default: fallback, kept }) => {
    expect(sessionLife(given, fallback)).toBe(kept)
  })
  it.each(cases.closedPages)("closed page text: $name", ({ text, admitted }) => {
    expect(isClosedPage(text)).toBe(admitted)
  })
  it.each(cases.pages)("page: $name", ({ text, pad, body, closed }) => {
    expect(saysClosedPage(text, new TextEncoder().encode("x".repeat(pad) + body))).toBe(closed)
  })
  it.each(cases.wholeTexts)("whole body text: $name", ({ text, admitted }) => {
    expect(isWholeTextAdmitted(text)).toBe(admitted)
  })
  it.each(cases.bodies)("body: $name", ({ text, body, refused }) => {
    expect(isWholeText(text, new TextEncoder().encode(body))).toBe(refused)
  })
})

describe("a declared session_login", () => {
  const field = (change: object) => ({ ...sessionConnector(), credential: sessionConnector().credential.map((one) => (one.name === "password" ? { ...one, ...change } : one)) }) as ConnectorView
  const withFunction = (change: (fn: ConnectorView["functions"][number]) => object) => ({ ...sessionConnector(), functions: sessionConnector().functions.map((fn) => ({ ...fn, ...change(fn) })) }) as ConnectorView

  it.each<[string, () => ConnectorDefinition, string]>([
    ["a login path that climbs", () => sessionConnector("crm", { loginPath: "/api/../login" }), "needs loginPath"],
    ["a login address elsewhere", () => sessionConnector("crm", { loginPath: "https://other.test/login" }), "needs loginPath"],
    ["a login address without scheme", () => sessionConnector("crm", { loginPath: "//other.test/login" }), "needs loginPath"],
    ["the same field twice", () => sessionConnector("crm", { login: "password" }), "must name two credential fields"],
    ["a password that is not secret", () => field({ secret: false }), "must name a secret credential field"],
    ["a password held by the host", () => field({ holder: "host" }), "must name two credential fields"],
    ["a loose cookie pattern", () => sessionConnector("crm", { session: { path: "cookie", pattern: "^SID=.*$" } }), "needs session {path, pattern}"],
    ["a default life too short", () => sessionConnector("crm", { expiresIn: { default: 5 } }), "default from 300 to 3600"],
    ["another place than the cookie", () => sessionConnector("crm", { in: "header" }), "needs in: cookie"],
    ["an unknown key", () => ({ ...sessionConnector(), auth: { ...sessionConnector().auth, keepAlive: true } }) as unknown as ConnectorView, "does not take keepAlive"],
    ["an error that marks the account", () => ({ ...sessionConnector(), errors: [{ status: 401, code: "expired", message: "x", marksAccount: "credential_rejected" }] }), "only a refused sign-in marks the account"],
    ["a refusal that marks the account", () => withFunction(() => ({ refusals: [{ code: "x", when: 401, message: "x", marksAccount: "credential_rejected" }] })), "only a refused sign-in marks the account"],
    ["a file downloaded under the account", () => withFunction((fn) => (fn.output?.file?.from === "url" ? { output: { file: { ...fn.output.file, auth: "account" } } } : {})), "to an address read in an answer"],
    ["a file downloaded under the account, from a declared origin", () => withFunction((fn) => (fn.output?.file?.from === "url" ? { output: { file: { ...fn.output.file, auth: "account", origin: "https://files.example.test" } } } : {})), "to an address read in an answer"],
    ["a cookie header of its own", () => ({ ...sessionConnector(), headers: { Cookie: "a=b" } }), "would replace the authentication header cookie"],
  ])("should refuse %s", (_name, definition, said) => {
    expect(declaration(definition())).toContain(said)
  })

  it("should be refused when a setting chooses the host, and admitted when it only follows it", () => {
    const text = { name: "cabinet", label: "Cabinet", type: "text", pattern: "^[a-z]{1,9}$" } as const
    const choice = { name: "region", label: "Region", type: "choice", choices: ["eu", "us"] } as const
    const base = sessionConnector()
    expect(declaration({ ...base, baseUrl: "{server}", settings: [{ name: "server", label: "Server", type: "url" }] })).toMatch(/fixed host/)
    expect(declaration({ ...base, baseUrl: "https://{cabinet}.example.test/api", settings: [text] })).toMatch(/fixed host/)
    expect(declaration({ ...base, baseUrl: undefined, baseUrls: { setting: "region", values: { eu: "https://eu.example.test", us: "https://us.example.test" } }, settings: [choice] } as ConnectorDefinition)).toMatch(/fixed host/)
    expect(declaration({ ...base, baseUrl: "https://crm.example.test/{cabinet}", settings: [text] })).toBe("declared")
  })

  it("should be refused to a connector of an organisation, when it is saved and when its version is loaded, and admitted for a shared one", () => {
    const given = { application: null, hostCredentials: null, hostedLinks: null, hostedTerms: null, consentNotice: null }
    const said = "crm: auth session_login is only for shared connectors, never for a connector of an organisation."
    expect(declarationProblem(sessionConnector(), new Set())).toBe(said)
    expect(() => declared(sessionConnector(), new Set(), new Set(), { ...given, guarded: true })).toThrow(said)
    expect(PRIVATE_AUTH_KINDS).not.toContain("session_login")
    expect(declaration(sessionConnector())).toBe("declared")
  })
})

describe("a sign-in", () => {
  it("should send the two fields once in a JSON body, follow no redirect, then sign the calls with the cookie alone, kept with the address that gave it", async () => {
    const account = sessionAccount()
    const { logins, calls, cookies } = service([() => opened()], [() => json({ scopes: ["a"] }), () => json({ scopes: ["a"] })])
    await run(account)
    await run(account)
    expect(logins().map(([, init]) => [init.method, JSON.parse(String(init.body)), init.redirect, new Headers(init.headers).get("cookie")])).toEqual([["POST", account.fields, "error", null]])
    expect([cookies(), calls().map(([, init]) => init.redirect)]).toEqual([[SESSION_COOKIE, SESSION_COOKIE], ["error", "error"]])
    expect(account.state.token?.token).toBe(`${SESSION_BASE} ${SESSION_COOKIE}`)
  })

  it("should mark the account on a 401, inside the lock, and send nothing more", async () => {
    const account = sessionAccount()
    const { send } = service([() => json({ message: "Authentication failed.", cookie: SESSION_COOKIE }, 401)])
    const first = await refusal(run(account))
    const second = await refusal(run(account))
    expect([first.code, second.code, second.message.includes("nothing was sent"), send.mock.calls.length, account.state.rejects]).toEqual(["credential_rejected", "credential_rejected", true, 1, 1])
    // La marque est écrite par le verrou seul : le moteur ne la repose pas de son côté.
    expect([account.mark.current, account.mark.effect]).toEqual([account.state.mark, "marked"])
  })

  it.each<[string, () => Response | Promise<Response>, string]>([
    ["a 400", () => json({}, 400), "upstream_error"],
    ["a 403", () => json({ message: "forbidden" }, 403), "upstream_error"],
    ["a 429", () => json({}, 429), "rate_limited"],
    ["a 500", () => json({}, 500), "upstream_error"],
    ["a 503", () => page(503), "upstream_error"],
    ["an unexpected page", () => page(), "upstream_error"],
    ["an answer without a cookie", () => json({ ok: true }), "upstream_error"],
    ["a cookie out of its pattern", () => opened("SID=abc\n"), "upstream_error"],
    ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://other.test/" } }), "upstream_error"],
    ["a refused redirect of the transport", () => Promise.reject(new TypeError("fetch failed: redirect")), "upstream_error"],
    ["an answer too large", () => opened("SID=abc", "x".repeat(SIGN_IN_ANSWER_MAX_BYTES)), "upstream_error"],
  ])("should not blame the password on %s: one request, no mark, nothing kept", async (_name, answer, code) => {
    const account = sessionAccount()
    const { send } = service([answer])
    const refused = await refusal(run(account))
    expect([refused.code, send.mock.calls.length, account.state.rejects, account.mark.sets, account.state.token]).toEqual([code, 1, 0, [], null])
  })

  it("should not sign in at every call when the service gives a short or false life", async () => {
    for (const life of [1, "0s", "soon", -1]) {
      const account = sessionAccount()
      const { logins } = service([() => opened(SESSION_COOKIE, life)], Array.from({ length: 5 }, () => () => json({ scopes: ["a"] })))
      for (let call = 0; call < 5; call++) await run(account)
      expect(logins()).toHaveLength(1)
    }
  })

  it("should bound the sign-ins of an account in a minute, without holding another account", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const subject = { accountId: randomUUID(), version: "1" }
    for (let call = 0; call < SIGN_INS_PER_MINUTE; call++) countSignIn(subject, "Crm")
    expect(() => countSignIn(subject, "Crm")).toThrow(/nothing was sent/)
    expect(() => countSignIn({ ...subject, accountId: randomUUID() }, "Crm")).not.toThrow()
    vi.setSystemTime(Date.now() + 61_000)
    expect(() => countSignIn(subject, "Crm")).not.toThrow()
  })

  it.each<[string, () => Response | Promise<Response>]>([
    ["a 403", () => json({}, 403)],
    ["a 423", () => json({}, 423)],
    ["an answer without a cookie", () => json({ message: "no" })],
    ["a lost answer", () => Promise.reject(new TypeError("fetch failed"))],
  ])("should wait twice longer after each failure in a row on %s, an hour at most, without a mark", async (_name, answer) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const account = sessionAccount()
    const { logins } = service(Array.from({ length: 40 }, () => answer))
    const start = Date.now()
    const sentAt: number[] = []
    for (let minute = 0; minute < 260; minute++) {
      vi.setSystemTime(start + minute * 60_000)
      const before = logins().length
      const refused = [await refusal(run(account)), await refusal(run(account))]
      if (logins().length > before) sentAt.push(minute)
      expect([refused[1].code, refused[1].message.includes("nothing was sent"), logins().length - before <= 1]).toEqual(["rate_limited", true, true])
    }
    expect(sentAt).toEqual([0, 1, 3, 7, 15, 31, 63, 123, 183, 243])
    expect([account.state.rejects, account.mark.sets]).toEqual([0, []])
  })

  it("should stop waiting once a sign-in succeeds, and once the password is entered again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const account = sessionAccount()
    const { logins } = service([() => json({}, 503), () => json({}, 503), () => opened(), () => json({}, 503), () => json({}, 503), () => opened()], Array.from({ length: 3 }, () => () => json({ scopes: ["a"] })))
    await refusal(run(account))
    vi.setSystemTime(Date.now() + 60_000)
    await refusal(run(account))
    vi.setSystemTime(Date.now() + 120_000)
    await run(account)
    account.state.token = null
    // Après une réussite, l'attente repart d'une minute.
    await refusal(run(account))
    vi.setSystemTime(Date.now() + 60_000)
    await refusal(run(account))
    expect((await refusal(run(account))).code).toBe("rate_limited")
    await run({ ...sessionAccount(null, 1), id: account.id })
    expect(logins()).toHaveLength(6)
  })

  it("should mark the account on a 401 whose body is cut", async () => {
    const account = sessionAccount()
    const cut = () => new Response(new ReadableStream({ start: (body) => body.error(new Error("aborted")) }), { status: 401 })
    const { send } = service([cut])
    expect([(await refusal(run(account))).code, (await refusal(run(account))).code, send.mock.calls.length, account.state.mark?.reason]).toEqual(["credential_rejected", "credential_rejected", 1, "credential_rejected"])
  })

  it("should not send a refused password again when its mark could not be written, then write the mark, and send the next password", async () => {
    const account = sessionAccount()
    const { logins } = service([() => json({}, 401), () => opened()], [() => json({ scopes: ["a"] })])
    const { exclusive } = account.tokens
    let down = true
    account.tokens.exclusive = (boundMs, work) =>
      exclusive(boundMs, (locked) => work({ ...locked, reject: () => (down ? Promise.reject(new PlatformError("internal", "Internal error.")) : locked.reject()) }))
    expect([(await refusal(run(account))).code, (await refusal(run(account))).code, account.state.mark, logins().length]).toEqual(["internal", "internal", null, 1])
    down = false
    const refused = await refusal(run(account))
    expect([refused.code, refused.message.includes("nothing was sent"), account.state.mark?.reason, logins().length]).toEqual(["credential_rejected", true, "credential_rejected", 1])
    await run({ ...sessionAccount(null, 1), id: account.id })
    expect(logins()).toHaveLength(2)
  })

  it("should send a password entered after a refusal whose mark was never written", async () => {
    const account = sessionAccount()
    const { logins } = service([() => json({}, 401), () => opened()], [() => json({ scopes: ["a"] })])
    const { exclusive } = account.tokens
    account.tokens.exclusive = (boundMs, work) => exclusive(boundMs, (locked) => work({ ...locked, reject: () => Promise.reject(new PlatformError("internal", "Internal error.")) }))
    await refusal(run(account))
    await run({ ...sessionAccount(null, 1), id: account.id })
    expect(logins()).toHaveLength(2)
  })

  it("should send neither the password nor a cookie when the account was entered again after it was opened", async () => {
    const account = sessionAccount()
    const { send } = service([])
    account.entered()
    expect([(await refusal(run(account))).code, send.mock.calls.length]).toEqual(["conflict", 0])
  })

  it("should neither mark the account nor use a session when it was entered again during the sign-in", async () => {
    for (const answer of [() => json({}, 401), () => opened()]) {
      const account = sessionAccount()
      const { calls } = service([
        () => {
          account.entered()
          return answer()
        },
      ])
      const refused = await refusal(run(account))
      expect([refused.code, account.state.mark, account.mark.current, account.state.token, calls().length]).toEqual(["conflict", null, null, null, 0])
    }
  })
})

describe("a closed session", () => {
  it.each<[string, () => Response, (account: ReturnType<typeof sessionAccount>) => Promise<unknown>, () => Response]>([
    ["a 401", () => json({}, 401), (account) => run(account), () => json({ scopes: ["a"] })],
    ["an HTML page instead of the document", () => page(), document, sound],
    ["the declared sign", () => json({ error: "session_closed" }), (account) => run(account), () => json({ scopes: ["a"] })],
  ])("should sign in once and send the read once more after %s", async (_name, closed, call, good) => {
    const account = sessionAccount(old())
    const { logins, cookies } = service([() => opened()], [closed, good])
    await call(account)
    expect([logins().length, cookies()]).toEqual([1, ["SID=old", SESSION_COOKIE]])
  })

  it.each<[string, () => Response, (account: ReturnType<typeof sessionAccount>) => Promise<unknown>]>([
    ["HTML", () => page(), document],
    ["the declared sign", () => json({ error: "session_closed" }), (account) => run(account)],
  ])("should say the document unreadable when %s comes back on a new session: no mark, no third attempt", async (_name, closed, call) => {
    const account = sessionAccount(old())
    const { logins, calls } = service([() => opened()], [closed, closed])
    const refused = await refusal(call(account))
    expect([refused.code, refused.details?.reason, logins().length, calls().length, account.state.rejects, account.mark.sets]).toEqual(["upstream_error", "document_unreadable", 1, 2, 0, []])
  })

  it("should not sign in again for a session opened less than a minute ago", async () => {
    const account = sessionAccount(old("SID=young", 5_000))
    const { logins, calls } = service([], [() => page(), () => json({}, 401)])
    const unreadable = await refusal(document(account))
    const refused = await refusal(run(account))
    expect([unreadable.details?.reason, refused.code, logins().length, calls().length, account.state.rejects]).toEqual(["document_unreadable", "upstream_error", 0, 2, 0])
  })

  it("should say the document unreadable when the page comes after a 429, without a third attempt", async () => {
    const account = sessionAccount(old())
    const { logins } = service([], [() => new Response(null, { status: 429, headers: { "retry-after": "0" } }), () => page()])
    expect([(await refusal(document(account))).details?.reason, logins().length]).toEqual(["document_unreadable", 0])
  })

  it("should keep an HTML page under an error status as that error", async () => {
    const account = sessionAccount(old())
    const { logins, calls } = service([], [() => page(500)])
    expect([(await refusal(document(account))).code, logins().length, calls().length]).toEqual(["upstream_error", 0, 1])
  })

  it("should never send a write again: the session opens for the next call, and the refusal says what may be done", async () => {
    const rename = (account: ReturnType<typeof sessionAccount>) => run(account, "crm.rename_contact", { contact_id: "c-1", name: "Ada" })
    for (const [closed, doubt] of [
      [() => json({}, 401), undefined],
      [() => json({ error: "session_closed" }), true],
    ] as const) {
      const account = sessionAccount(old())
      const { logins, calls } = service([() => opened()], [closed])
      const refused = await refusal(rename(account))
      expect([refused.code, refused.details?.may_be_done, logins().length, calls().length, account.state.token?.token]).toEqual(["upstream_error", doubt, 1, 1, `${SESSION_BASE} ${SESSION_COOKIE}`])
    }
  })
})

describe("the place of the cookie and of the password", () => {
  it("should not send a cookie given by another address, and sign in under the one of the call", async () => {
    const account = sessionAccount({ ...old("SID=elsewhere"), token: "https://crm.example.test/cabinet-8 SID=elsewhere" })
    const { cookies } = service([() => opened()], [() => json({ scopes: ["a"] })])
    await run(account)
    expect(cookies()).toEqual([SESSION_COOKIE])
  })

  it.each(["/../cabinet-8/me", "/%2e%2e/cabinet-8/me", "/a/../../me"])("should send nothing to %s, out of the path that gave the cookie", async (path) => {
    const base = sessionConnector()
    registerConnectors([{ ...base, functions: base.functions.map((fn) => (fn.name === "crm.get_company" ? { ...fn, request: { ...fn.request, path } } : fn)) }])
    const { calls } = service([], [() => json({})])
    expect([(await refusal(run(sessionAccount(old())))).message.includes("nothing was sent"), calls().length]).toEqual([true, 0])
  })

  it("should put neither the login, the password, the cookie nor the answer of the sign-in in an address, an error, a result or a log", async () => {
    const mark = randomBytes(8).toString("hex")
    const cookie = `SID=${mark}`
    const echo = (account: ReturnType<typeof sessionAccount>, status: number) => () => json({ cookie: `${cookie} ${account.fields.password}`, message: `${account.fields.login} ${mark}` }, status)
    const said: string[] = []
    const seen: string[] = []
    const note = (value: unknown) => said.push(value instanceof Error ? `${value.message} ${String(value.stack)} ${JSON.stringify(value)} ${String(value.cause)}` : JSON.stringify(value))
    const scenarios: ((account: ReturnType<typeof sessionAccount>) => [Parameters<typeof service>[0], Parameters<typeof service>[1]])[] = [
      (account) => [[echo(account, 401)], []],
      (account) => [[echo(account, 403)], []],
      (account) => [[echo(account, 500)], []],
      (account) => [[echo(account, 200)], []],
      (account) => [[() => Promise.reject(new TypeError(`fetch failed ${account.fields.login} ${account.fields.password}`))], []],
      () => [[() => opened(cookie)], [() => json({ scopes: ["a"] })]],
      () => [[() => opened(cookie)], [() => json({}, 500)]],
      () => [[() => opened(cookie)], [() => json({ error: "session_closed" })]],
    ]
    for (const scenario of scenarios) {
      const account = sessionAccount()
      const { send } = service(...scenario(account))
      await run(account).then(note, note)
      await run(account).then(note, note)
      seen.push(...send.mock.calls.map(([url]) => url))
      const everything = [...said, ...seen, loggedText(logs as never)].join("\n")
      for (const secret of [account.fields.login, account.fields.password, mark]) expect(everything).not.toContain(secret)
    }
    expect(said).toHaveLength(scenarios.length * 2)
  })
})
