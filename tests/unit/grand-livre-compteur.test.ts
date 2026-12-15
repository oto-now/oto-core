// Ce que le grand livre de la clé de l'hôte règle d'un appel, selon ce que le tiers a servi (`connecteurs-et-comptes.md`
// § Grand livre de la clé de l'hôte ; `ledger.ts`, le compteur du moteur `RequestMeter`), sans base : les fonctions du
// grand livre sont remplacées par un relevé des appels. Rien de servi (refus local avant tout envoi, refus du tiers à
// la première requête) : libéré. Une réponse 2xx rejetée ensuite (contrôle, corps illisible ou trop gros, fichier absent
// ou trop gros) : pire cas (`worst_case`). Un envoi sans réponse (délai, coupure) : pire cas (`unknown_outcome`). Les
// pages lues avant une page en échec : réglées. Une réservation qui échoue refuse l'appel en `internal`, rien ne part ;
// un règlement arrivé après le balayage se dit au log. La durée d'une réservation couvre la plus longue requête.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { FILE_TYPES, fileTypeOf } from "../../packages/plateforme/schemas"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { settledQuantities } from "../../packages/plateforme/server/connectors/cost"
import { holdSeconds } from "../../packages/plateforme/server/connectors/ledger"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { fileConnector, memoryTokens } from "../factories/described-connector"

/** Les appels aux fonctions du grand livre : leur nom et leurs valeurs, dans l'ordre. */
const ledger = vi.hoisted(() => ({ calls: [] as { name: string; values: unknown[] }[], fail: null as null | { code: string }, settled: 1 }))

vi.mock("../../packages/plateforme/server/sql", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/sql")>()),
  withRunnerSession: async (run: (sql: unknown) => Promise<unknown>) => {
    const sql = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const name = /platform\.(\w+)\(/.exec(strings.join("?"))?.[1] ?? "?"
      if (name === "hold_usage" && ledger.fail) throw Object.assign(new Error("refused by the database"), ledger.fail)
      ledger.calls.push({ name, values })
      return name === "settle_usage" ? [{ settled: ledger.settled }] : [{}]
    }
    return run(sql)
  },
}))

vi.mock("../../packages/plateforme/server/files/caller-file", () => ({
  readCallerBytes: async () => {
    throw new PlatformError("not_found", "Unknown file.")
  },
}))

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

const NAME = "lg"
const ORG = "7c1e0d52-3f0a-4b8e-9a51-0e6f3b2d4c11"
const USER = "2b9f6e1a-8d4c-4e7f-a3b0-5c6d7e8f9a01"
const ACCOUNT = "a4d3c2b1-0e9f-4a8b-b7c6-d5e4f3a2b1c0"

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })

/** Le connecteur de test sur la clé de l'hôte : chaque fonction lue ici déclare un coût. */
function hostConnector(): ConnectorView {
  const base = fileConnector(NAME)
  const credits = { per: "request" as const, unit: "credits", settle: { path: "credits" } }
  const generate: ConnectorFunctionDefinition = {
    name: `${NAME}.generate`,
    connector: NAME,
    class: "read",
    act: false,
    description: "Generate a text from a prompt.",
    schema: { type: "object", additionalProperties: false, required: ["prompt"], properties: { prompt: { type: "string", minLength: 1 } } },
    examples: [{ title: "A short text", input: { prompt: "Hello" } }],
    refusals: [{ code: "text_missing", when: "text is empty in the response", message: "The answer has no text." }],
    expect: [{ kind: "non_empty", refusal: "text_missing", path: "text" }],
    request: { method: "POST", path: "/generate", pathParams: [], query: {}, body: { prompt: "prompt" }, headers: {} },
    cost: { per: "request", units: [{ unit: "input_tokens", worst: 1000, settle: { path: "usage.input_tokens" } }] },
  }
  const costs: Record<string, ConnectorFunctionDefinition["cost"]> = {
    [`${NAME}.list_contacts`]: { per: "page" },
    [`${NAME}.post_entry`]: { per: "request", unit: "credits" },
    [`${NAME}.get_export`]: credits,
    [`${NAME}.get_attachment`]: credits,
  }
  const functions = base.functions.map((fn) => (costs[fn.name] ? { ...fn, cost: costs[fn.name] } : fn))
  return { ...base, credential: [{ name: "api_key", label: "API key", secret: true, holder: "host" }], modes: ["platform"], functions: [...functions, generate] }
}

function context(): FunctionContext {
  const credential = { fields: { api_key: "hk_test" }, settings: {}, tokens: memoryTokens() }
  return { db: {}, identity: { org: { id: ORG }, user: { id: USER } }, credential, account: { id: ACCOUNT }, origin: "https://acme.example.test" } as unknown as FunctionContext
}

async function call(short: string, args: Record<string, unknown>): Promise<unknown> {
  const fn = findFunction(catalogFunctions(), `${NAME}.${short}`) ?? findFunction(catalogFunctions(), `${NAME}_act.${short}`)
  if (!fn) throw new Error(`${short} is not declared`)
  const checked = checkArguments(fn.schema, args)
  if (!checked.success) throw new Error("invalid test arguments")
  return fn.run(context(), checked.data as never)
}

/** Le code du refus de l'appel, ou `ok`. */
const outcome = (work: Promise<unknown>) =>
  work.then(
    () => "ok",
    (error: unknown) => (error instanceof PlatformError ? error.code : "error"),
  )

/** L'API simulée : ses réponses dans l'ordre (une erreur : l'envoi lève). */
function api(...answers: (Response | Error)[]) {
  const send = vi.fn(async () => {
    const next = answers.shift() ?? json({})
    if (next instanceof Error) throw next
    return next
  })
  vi.stubGlobal("fetch", send)
  return send
}

/** Ce que le grand livre a reçu : la réservation, puis le règlement (unités, quantités, origines) ou la libération. */
function settlement(): { held: boolean; released: boolean; settled: { unit: string; quantity: number; from: string }[] | null } {
  const held = ledger.calls.some((one) => one.name === "hold_usage")
  const released = ledger.calls.some((one) => one.name === "release_usage")
  const settle = ledger.calls.find((one) => one.name === "settle_usage")
  if (!settle) return { held, released, settled: null }
  const [, units, values, from] = settle.values as [string, string[], number[], string[]]
  return { held, released, settled: units.map((unit, at) => ({ unit, quantity: values[at], from: from[at] })) }
}

describe("the ledger of the host's key: what the third party served, page by page", () => {
  beforeAll(() => {
    registerConnectors([hostConnector()], { hostCredentials: { [NAME]: () => ({ api_key: "hk_test" }) } })
  })

  beforeEach(() => {
    ledger.calls = []
    ledger.fail = null
    ledger.settled = 1
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should settle a call served by the third party at what its answer reads", async () => {
    api(json({ text: "Bonjour", usage: { input_tokens: 120 } }))
    expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("ok")
    expect(settlement()).toEqual({ held: true, released: false, settled: [{ unit: "input_tokens", quantity: 120, from: "response" }] })
  })

  it("should release a call refused locally before anything was sent", async () => {
    const send = api()
    expect(await outcome(call("post_entry", { label: "Fees", lines: [{ debit: "15.00" }, { credit: "14" }] }))).toBe("invalid_arguments")
    expect(send).not.toHaveBeenCalled()
    expect(settlement()).toEqual({ held: true, released: true, settled: null })
  })

  it("should release a call the guarded transport refused before any connection", async () => {
    api(new PlatformError("not_enabled", "The address of this account must use https: refused."))
    expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("not_enabled")
    expect(settlement()).toEqual({ held: true, released: true, settled: null })
  })

  it("should release a call the third party refused at its first request, 4xx or 5xx", async () => {
    for (const [status, code] of [[400, "invalid_arguments"], [503, "upstream_error"]] as const) {
      ledger.calls = []
      api(json({ error: "no" }, status))
      expect(await outcome(call("generate", { prompt: "Hello" }))).toBe(code)
      expect(settlement()).toEqual({ held: true, released: true, settled: null })
    }
  })

  it("should settle at its worst case, unknown_outcome, a request sent without an answer: a timeout or a cut connection", async () => {
    for (const failure of [timeout(), new TypeError("fetch failed")]) {
      ledger.calls = []
      api(failure)
      expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("upstream_error")
      expect(settlement()).toEqual({ held: true, released: false, settled: [{ unit: "input_tokens", quantity: 1000, from: "unknown_outcome" }] })
    }
  })

  it("should settle at its worst case a 2xx answer that a response check refuses", async () => {
    api(json({ usage: { input_tokens: 120 } }))
    expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("not_found")
    expect(settlement()).toEqual({ held: true, released: false, settled: [{ unit: "input_tokens", quantity: 1000, from: "worst_case" }] })
  })

  it("should settle at its worst case a 2xx answer that is not JSON", async () => {
    api(new Response("<html>busy</html>", { status: 200, headers: { "content-type": "text/html" } }))
    expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("upstream_error")
    expect(settlement().settled).toEqual([{ unit: "input_tokens", quantity: 1000, from: "worst_case" }])
  })

  it("should settle at its worst case a 2xx answer over 4 MB", async () => {
    api(new Response(`{"text":"${"x".repeat(4 * 1024 * 1024)}"}`, { status: 200, headers: { "content-type": "application/json" } }))
    expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("upstream_error")
    expect(settlement().settled).toEqual([{ unit: "input_tokens", quantity: 1000, from: "worst_case" }])
  })

  it("should settle at its worst case a 2xx answer without the file it should carry", async () => {
    api(json({ export: { filename: "export.csv" }, credits: 2 }))
    expect(await outcome(call("get_export", { export_id: 7 }))).toBe("not_found")
    expect(settlement().settled).toEqual([{ unit: "credits", quantity: 1, from: "worst_case" }])
  })

  it("should settle at its worst case a 2xx answer whose file is too large", async () => {
    api(json({ data: Buffer.from(new Uint8Array(200)).toString("base64url"), credits: 2 }))
    expect(await outcome(call("get_attachment", { attachment_id: 7 }))).toBe("too_large")
    expect(settlement().settled).toEqual([{ unit: "credits", quantity: 1, from: "worst_case" }])
  })

  it("should settle the pages read before a page that fails, and that page by the same rules", async () => {
    const page = (next: string) => json({ items: [{ id: next }], next_cursor: next, has_more: true })
    // La troisième page refusée par le tiers : les deux premières se règlent, elle non.
    api(page("c2"), page("c3"), json({ error: "busy" }, 503))
    expect(await outcome(call("list_contacts", { all_pages: true }))).toBe("upstream_error")
    expect(settlement()).toEqual({ held: true, released: false, settled: [{ unit: "pages", quantity: 2, from: "requests" }] })
    // Sans réponse à la troisième : elle compte, au pire cas.
    ledger.calls = []
    api(page("c2"), page("c3"), new TypeError("fetch failed"))
    expect(await outcome(call("list_contacts", { all_pages: true }))).toBe("upstream_error")
    expect(settlement().settled).toEqual([{ unit: "pages", quantity: 3, from: "unknown_outcome" }])
  })

  it("should refuse the call as internal, and send nothing, when the hold fails, whatever the database said", async () => {
    for (const code of ["42501", "22023", "23505", "08006"]) {
      ledger.fail = { code }
      const send = api(json({ text: "Bonjour" }))
      expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("internal")
      expect(send).not.toHaveBeenCalled()
    }
  })

  it("should say in the log a settlement that came after the sweep, and still answer", async () => {
    ledger.settled = 0
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
    api(json({ text: "Bonjour", usage: { input_tokens: 120 } }))
    expect(await outcome(call("generate", { prompt: "Hello" }))).toBe("ok")
    expect(error.mock.calls.map((line) => String(line[0]))).toContain(`[platform] ledger: ${NAME}.generate settled after its hold expired: the sweep settled it at its worst case`)
  })

  it("should settle as unreadable, at its worst case, a value that is not a finite number once read or scaled", () => {
    const generate = hostConnector().functions.find((one) => one.name === `${NAME}.generate`)
    if (!generate) throw new Error("generate is not declared")
    const fn: ConnectorFunctionDefinition = { ...generate, cost: { per: "request", units: [{ unit: "input_tokens", worst: 1000, settle: { path: "usage.input_tokens", scale: 1_000_000 } }] } }
    const unreadable = [{ quantity: 1000, unit: "input_tokens", from: "unreadable", exceeded: false }]
    // Finie, mais au-delà des nombres une fois multipliée par `scale` ; puis un nombre JSON que `JSON.parse` lit `Infinity`.
    expect(settledQuantities(fn, { prompt: "Hello" }, [{ usage: { input_tokens: 1e305 } }])).toEqual(unreadable)
    expect(settledQuantities(fn, { prompt: "Hello" }, [JSON.parse('{"usage":{"input_tokens":1e400}}')])).toEqual(unreadable)
  })

  it("should hold a call as long as its longest request: four sends, two waits, two token exchanges and a download per page, capped at seven days", () => {
    const fn = hostConnector().functions.find((one) => one.name === `${NAME}.list_contacts`)
    if (!fn?.pagination) throw new Error("list_contacts is not declared with its pagination")
    const view = { ...hostConnector(), timeoutMs: 5_000 }
    // Par page : 4 × 30 s + 2 × 10 s ; 2 × (4 × 5 s + 2 × 10 s) ; 30 s. Trois pages, plus cinq minutes.
    expect(holdSeconds({ fn, view, timeoutMs: 30_000 }, { all_pages: true })).toBe(3 * (140 + 80 + 30) + 300)
    expect(holdSeconds({ fn, view: { ...view, rateLimit: { requests: 1, intervalMs: 1_000 } }, timeoutMs: 30_000 }, {})).toBe(140 + 80 + 30 + 4 + 300)
    expect(holdSeconds({ fn: { ...fn, pagination: { ...fn.pagination, maxPages: 10_000 } }, view, timeoutMs: 300_000 }, { all_pages: true, max_pages: 10_000 })).toBe(7 * 24 * 3600)
  })
})
