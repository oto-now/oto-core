// @vitest-environment node
// Un connecteur couru par le code de l'hôte (`host_session`, `host-runner.ts`), sans base ni réseau, par son chemin réel
// (`registerConnectors`, puis le catalogue) : la déclaration, la session ouverte une fois et gardée, le mot de passe refusé qui ne
// repart plus, la session fermée rejouée une fois, le délai tenu sans l'aide de l'hôte. Mot de passe et session tirés à
// l'exécution : aucun ne doit se lire dans une erreur, un résultat ou un log.
import { randomBytes, randomUUID } from "crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors, type ConnectorOptions } from "../../packages/plateforme/server/connectors/declaration"
import { declarationProblem } from "../../packages/plateforme/server/connectors/declaration-check"
import type { ConnectorDefinition, ConnectorFunctionDefinition, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { HOST_SESSION_MAX, type ConnectorRunner } from "../../packages/plateforme/server/connectors/host-runner"
import { TOKEN_EXCHANGE_TIMEOUT_MS } from "../../packages/plateforme/server/connectors/token-endpoint"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { memoryMark } from "../factories/described-connector"
import { sessionTokens } from "../factories/session-connector"
import { loggedText } from "../helpers/logs"

const BASE = "https://pro.diary.example.test"
const NO_REQUEST: ConnectorFunctionDefinition["request"] = { method: "GET", path: "/", pathParams: [], query: {}, body: {}, headers: {} }

const visit: ConnectorFunctionDefinition = {
  name: "diary.get_visit",
  connector: "diary",
  class: "read",
  act: false,
  description: "Reads one visit.",
  schema: { type: "object", additionalProperties: false, required: ["visit_id"], properties: { visit_id: { type: "string", description: "The visit." } } },
  examples: [{ title: "One visit", input: { visit_id: "v1" } }],
  refusals: [{ code: "unknown_visit", when: "the visit is empty", message: "No visit has this id." }],
  request: NO_REQUEST,
  expect: [{ kind: "non_empty", path: "visit", refusal: "unknown_visit" }],
}

const diary = (over: Partial<Record<keyof ConnectorView, unknown>> = {}, fn: Partial<ConnectorFunctionDefinition> = {}): ConnectorDefinition =>
  ({
    name: "diary",
    label: "Diary",
    baseUrl: BASE,
    credential: [
      { name: "email", label: "Email", secret: false },
      { name: "password", label: "Password", secret: true },
    ],
    auth: { kind: "host_session", login: "email", password: "password" },
    modes: ["byo_user"],
    timeoutMs: 5_000,
    errors: [],
    functions: [{ ...visit, ...fn }],
    ...over,
  }) as ConnectorDefinition

const secret = () => randomBytes(12).toString("hex")

/** Le code d'un hôte simulé : ses connexions et ses lectures, chacune dans l'ordre. */
function host(signIns: Awaited<ReturnType<ConnectorRunner["signIn"]>>[], answers: (Awaited<ReturnType<ConnectorRunner["run"]>> | Error)[] = []) {
  const signIn = vi.fn<ConnectorRunner["signIn"]>(async () => {
    const next = signIns.shift()
    if (!next) throw new Error("one sign-in too many")
    return next
  })
  const run = vi.fn<ConnectorRunner["run"]>(async () => {
    const next = answers.shift()
    if (!next) throw new Error("one read too many")
    if (next instanceof Error) throw next
    return next
  })
  return { signIn, run }
}

function account(initial: Parameters<typeof sessionTokens>[0] = null) {
  const fields = { email: `u${secret()}@example.test`, password: `p_${secret()}` }
  const kept = sessionTokens(initial)
  const mark = memoryMark()
  return { id: `account-${randomUUID()}`, fields, mark, ...kept, credential: { fields, settings: {}, tokens: kept.tokens, mark } }
}

async function call(who: ReturnType<typeof account>, args: Record<string, unknown> = { visit_id: "v1" }) {
  const fn = findFunction(catalogFunctions(), "diary.get_visit")
  if (!fn) throw new Error("diary.get_visit is not declared")
  const checked = checkArguments(fn.schema, args)
  if (!checked.success) throw new Error("invalid test arguments")
  // Le contexte d'un appel, réduit à ce que lit une fonction décrite.
  return fn.run({ db: {}, identity: {}, credential: who.credential, account: { id: who.id }, origin: "https://acme.example.test" } as unknown as FunctionContext, checked.data as never)
}

async function refusal(work: Promise<unknown>): Promise<PlatformError> {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

function declaration(definition: ConnectorDefinition, options: ConnectorOptions): string {
  try {
    registerConnectors([definition], options)
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

let logs: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  logs = vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("the package sent a request"))))
})
afterEach(() => {
  registerConnectors([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the declaration", () => {
  const runners = { diary: host([]) }

  it("should need the code of the host, and only for a connector that asks for it", () => {
    expect(declaration(diary(), { runners })).toBe("declared")
    expect(declaration(diary(), {})).toContain("needs the code of the host")
    expect(declaration(diary({ auth: { kind: "basic", username: "email", password: "password" } }), { runners })).toContain("no host_session connector")
    expect(declaration(diary(), { runners: { diary: { signIn: runners.diary.signIn } as unknown as ConnectorRunner } })).toContain("needs signIn and run")
  })

  it("should refuse what the code of the host would not receive", () => {
    expect(declaration(diary({ auth: { kind: "host_session", login: "email", password: "email" } }), { runners })).toContain("two credential fields")
    expect(declaration(diary({ auth: { kind: "host_session", login: "password", password: "email" } }), { runners })).toContain("secret credential field")
    expect(declaration(diary({ rateLimit: { requests: 1, intervalMs: 1_000 } }), { runners })).toContain("takes no rateLimit")
    expect(declaration(diary({}, { request: { ...NO_REQUEST, query: { id: "visit_id" } } }), { runners })).toContain("place nothing")
    expect(declaration(diary({}, { class: "write", act: true }), { runners })).toContain("only reads")
  })

  it("should never serve a connector of an organisation", () => {
    expect(declarationProblem(diary(), new Set())).toContain("host_session")
  })
})

describe("a call", () => {
  it("should give a sign-in the time of an exchange, not the longer one of the reads", async () => {
    vi.useFakeTimers()
    let stopped: AbortSignal | null = null
    const signIn: ConnectorRunner["signIn"] = ({ signal }) => {
      stopped = signal
      return new Promise(() => {})
    }
    registerConnectors([diary({ timeoutMs: 60_000 })], { runners: { diary: { ...host([]), signIn } } })
    const refused = refusal(call(account()))
    await vi.advanceTimersByTimeAsync(TOKEN_EXCHANGE_TIMEOUT_MS + 1)
    await expect(refused).resolves.toMatchObject({ code: "upstream_error" })
    expect(stopped).toMatchObject({ aborted: true })
  })

  it("should sign in once, keep the session and send no request of the package", async () => {
    const session = secret()
    const runner = host([{ session, expiresIn: 3_000 }], [{ answer: { visit: { id: "v1" } } }, { answer: { visit: { id: "v2" } } }])
    registerConnectors([diary()], { runners: { diary: runner } })
    const who = account()

    await expect(call(who)).resolves.toMatchObject({ data: { visit: { id: "v1" } } })
    await call(who, { visit_id: "v2" })

    expect(runner.signIn).toHaveBeenCalledTimes(1)
    expect(runner.signIn.mock.calls[0][0].fields).toEqual(who.fields)
    expect(runner.run.mock.calls.map(([given]) => [given.function, given.args, given.session])).toEqual([
      ["diary.get_visit", { visit_id: "v1" }, session],
      ["diary.get_visit", { visit_id: "v2" }, session],
    ])
    expect(fetch).not.toHaveBeenCalled()
  })

  it("should mark the account on a refused password, and never try it again", async () => {
    const runner = host(["refused"])
    registerConnectors([diary()], { runners: { diary: runner } })
    const who = account()

    expect((await refusal(call(who))).code).toBe("credential_rejected")
    expect((await refusal(call(who))).code).toBe("credential_rejected")

    expect(runner.signIn).toHaveBeenCalledTimes(1)
    expect(runner.run).not.toHaveBeenCalled()
    expect(who.state.mark?.reason).toBe("credential_rejected")
  })

  it("should open a fresh session once when the service closed the kept one", async () => {
    const old = { token: `${BASE} old`, expiresAt: new Date(Date.now() + 1_800_000), ageMs: 120_000 }
    const runner = host([{ session: "fresh", expiresIn: 3_000 }], ["session_closed", { answer: { visit: { id: "v1" } } }])
    registerConnectors([diary()], { runners: { diary: runner } })

    await call(account(old))

    expect(runner.run.mock.calls.map(([given]) => given.session)).toEqual(["old", "fresh"])
  })

  it("should stop after a second closed session, without marking the account", async () => {
    const runner = host([{ session: "fresh", expiresIn: 3_000 }], ["session_closed"])
    registerConnectors([diary()], { runners: { diary: runner } })
    const who = account()

    expect((await refusal(call(who))).code).toBe("upstream_error")
    expect(runner.signIn).toHaveBeenCalledTimes(1)
    expect(who.state.mark).toBeNull()
  })

  it("should hold the delay of the function when the host ignores the signal", async () => {
    vi.useFakeTimers()
    const runner = host([{ session: "s", expiresIn: 3_000 }])
    runner.run.mockImplementation(() => new Promise(() => {}))
    registerConnectors([diary()], { runners: { diary: runner } })

    const refused = refusal(call(account()))
    await vi.advanceTimersByTimeAsync(5_001)

    expect(await refused).toMatchObject({ code: "upstream_error", details: { reason: "timeout" } })
    expect(runner.run.mock.calls[0][0].signal.aborted).toBe(true)
  })

  it("should give the named refusal of an empty answer, and of the host", async () => {
    const runner = host([{ session: "s", expiresIn: 3_000 }], [{ answer: {} }, new PlatformError("invalid_arguments", "This day does not exist.")])
    registerConnectors([diary()], { runners: { diary: runner } })
    const who = account()

    expect(await refusal(call(who))).toMatchObject({ code: "not_found", details: { refusal: "unknown_visit" } })
    expect((await refusal(call(who))).message).toBe("This day does not exist.")
  })

  it("should refuse a session it could not keep", async () => {
    for (const session of ["", "two words", "x".repeat(HOST_SESSION_MAX + 1)]) {
      registerConnectors([diary()], { runners: { diary: host([{ session, expiresIn: 3_000 }]) } })
      expect((await refusal(call(account()))).code).toBe("upstream_error")
    }
  })

  it("should never quote an error of the host, which may carry the password", async () => {
    const who = account()
    const broken = host([])
    broken.signIn.mockImplementation(async ({ fields }) => Promise.reject(new Error(`bad ${fields.email} ${fields.password}`)))
    registerConnectors([diary()], { runners: { diary: broken } })
    const atSignIn = await refusal(call(who))

    const session = secret()
    const second = account()
    const runner = host([{ session, expiresIn: 3_000 }], [new Error(`closed ${session}`), new PlatformError("credential_rejected", `refused ${session}`)])
    registerConnectors([diary()], { runners: { diary: runner } })
    const atRead = [await refusal(call(second)), await refusal(call(second))]

    const said = [atSignIn, ...atRead].map((error) => `${error.code} ${error.message} ${JSON.stringify(error.details)}`).join("\n") + loggedText(logs)
    for (const value of [...Object.values(who.fields), ...Object.values(second.fields), session]) expect(said).not.toContain(value)
    expect(atRead.map((error) => error.code)).toEqual(["upstream_error", "upstream_error"])
    expect(second.state.mark).toBeNull()
  })
})
