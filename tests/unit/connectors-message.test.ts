// @vitest-environment node
// Le message construit (`request.message`, connecteurs et comptes, § Message construit) : sur un `fetch` simulé, sans
// base ni bucket, les fichiers de l'appelant simulés. Les cas communs avec la lib (`@otomata_tech/connectors/message-cases`,
// dépendance de développement épinglée à un commit), leurs frontières injectées : le message exact, la requête envoyée
// (chemin, query, en-têtes posés par les arguments, corps où le message est posé en base64url), les fichiers consommés ;
// les quatre refus d'un appel, rien d'envoyé ni de consommé ; les entrées que le schéma refuse ; les six fonctions que la
// règle 31 refuse, avec leur code. Puis ce que les cas ne disent pas : une clé de requête inconnue refuse la fonction,
// aucun connecteur de la bibliothèque épinglée n'est refusé, une frontière qui paraît dans le contenu se tire de
// nouveau, le contenu ne part jamais au log.
import {
  connector,
  messageCallRefusals,
  messageCases,
  messageRefusals,
  messageRefusedFunctions,
  messageRejectedInputs,
  messageStore,
} from "@otomata_tech/connectors/message-cases"
import * as connectorsLibrary from "@otomata_tech/connectors"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { composeMessage, splitAddress } from "../../packages/plateforme/server/connectors/message-compose"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { isJsonObject } from "../../packages/plateforme/server/json"
import { memoryTokens } from "../factories/described-connector"
import { readingRatio } from "../helpers/temps-lineaire"

const state = vi.hoisted(() => ({
  boundaries: [] as string[],
  drawn: 0,
  consumed: [] as string[],
  reads: [] as unknown[],
  sizes: [] as unknown[],
  announced: {} as Record<string, number>,
}))

vi.mock("../../packages/plateforme/server/connectors/boundary", () => ({
  drawBoundary: () => {
    state.drawn += 1
    const next = state.boundaries.shift()
    if (next === undefined) throw new Error("no boundary left to draw")
    return next
  },
}))

vi.mock("../../packages/plateforme/server/files/caller-file", () => ({
  callerFile: async (_db: unknown, _identity: unknown, id: unknown) => {
    state.sizes.push(id)
    const known = typeof id === "string" ? id : undefined
    const stored = known !== undefined && Object.hasOwn(messageStore, known) ? messageStore[known] : undefined
    if (known === undefined || !stored) throw new PlatformError("not_found", "Unknown file.")
    const size = new TextEncoder().encode(stored.text).length
    return {
      id: known,
      name: stored.name,
      size: state.announced[known] ?? size,
      mime: stored.type,
      node_id: stored.page === true ? "page" : null,
      expires_at: null,
      transit_object: stored.page !== true,
    }
  },
  readCallerBytes: async (_db: unknown, _identity: unknown, id: unknown) => {
    state.reads.push(id)
    const stored = typeof id === "string" && Object.hasOwn(messageStore, id) ? messageStore[id] : undefined
    if (!stored) throw new PlatformError("not_found", "Unknown file.")
    const bytes = new TextEncoder().encode(stored.text)
    return { id, name: stored.name, mime: stored.type, size: bytes.length, bytes, attached: stored.page === true }
  },
}))

vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async (_db: unknown, _identity: unknown, id: string) => {
    state.consumed.push(id)
  },
}))

const BASE = "https://api.example.test/v1"
const REPORT_SIZE = new TextEncoder().encode(messageStore["t-report"].text).length

type Sent = { url: URL; method: string | undefined; headers: Record<string, string>; body: unknown }

/** Le `fetch` simulé : chaque requête gardée, une réponse `{ id: "d-1" }`. */
function recorder(): { sent: Sent[]; fetcher: ReturnType<typeof vi.fn<Fetch>> } {
  const sent: Sent[] = []
  const fetcher = vi.fn<Fetch>(async (input, init) => {
    const body = init?.body
    sent.push({ url: new URL(String(input)), method: init?.method, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: typeof body === "string" ? JSON.parse(body) : body })
    return new Response(JSON.stringify({ id: "d-1" }), { status: 200, headers: { "content-type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetcher)
  return { sent, fetcher }
}

/** Le nom sous lequel `call` sert une fonction qui engage. */
const served = (fn: ConnectorFunctionDefinition): string => (fn.act ? fn.name.replace(/^message_cases\./, "message_cases_act.") : fn.name)

/** Appelle une fonction déclarée comme `call` : arguments contrôlés, puis `run` ; sinon le refus du contrôle. */
async function call(fn: ConnectorFunctionDefinition, input: Record<string, unknown>): Promise<{ refused: unknown }> {
  const declared = findFunction(catalogFunctions(), served(fn))
  if (!declared) throw new Error(`${fn.name} is not declared`)
  const checked = checkArguments(declared.schema, structuredClone(input))
  if (!checked.success) return { refused: checked.issues }
  const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens() }
  // Le moteur ne lit du contexte que le compte, son secret et les fichiers de l'appelant (simulés) : le reste ne sert pas.
  const context = { db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext
  // `run` prend les arguments que le contrôle a rendus, typés par le schéma déclaré, que ce fichier ne connaît pas.
  await declared.run(context, checked.data as never)
  return { refused: null }
}

async function refusal(work: Promise<unknown>): Promise<PlatformError> {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

/** Le message du refus de `registerConnectors`, ou `"declared"`. */
function refusedWith(definition: ConnectorDefinition): string {
  try {
    registerConnectors([definition])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

/** Le code et le refus nommé qu'un refus d'appel des cas rend. */
const CALL_REFUSALS = {
  message_header_control: { code: "invalid_arguments", refusal: "message_header_control" },
  message_address: { code: "invalid_arguments", refusal: "message_address" },
  not_found: { code: "not_found", refusal: undefined },
  file_too_large: { code: "too_large", refusal: "file_too_large" },
} as const

function registerMessageWithBound(bound: number): ConnectorFunctionDefinition {
  const [createDraft, ...rest] = connector.functions
  const changed: ConnectorFunctionDefinition = {
    ...createDraft,
    request: { ...createDraft.request, message: { ...createDraft.request.message, maxBytes: bound } },
  }
  registerConnectors([{ ...connector, functions: [changed, ...rest] }])
  return changed
}

const attachmentInput = (attachments: string[]) => ({ to: ["someone@example.test"], subject: "Report", attachments })

beforeEach(() => {
  state.boundaries = []
  state.drawn = 0
  state.consumed = []
  state.reads = []
  state.sizes = []
  state.announced = {}
})

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the shared built-message cases", () => {
  beforeEach(() => {
    registerConnectors([connector])
  })

  it("should declare the connector of the shared cases", () => {
    expect(messageCases.length).toBeGreaterThanOrEqual(12)
    expect(connector.functions.every((fn) => findFunction(catalogFunctions(), served(fn)) !== undefined)).toBe(true)
  })

  it.each(messageCases.filter((one) => one.refusal === undefined).map((one) => [one.name, one] as const))("%s", async (_name, one) => {
    const { sent } = recorder()
    state.boundaries = [...(one.boundaries ?? [])]
    const messages = vi.spyOn(console, "error")
    expect(await call(one.function, one.input)).toEqual({ refused: null })
    expect(state.boundaries).toEqual([])
    expect(sent).toHaveLength(1)
    const [request] = sent
    expect(request.method).toBe(one.function.request.method)
    expect(`${request.url.origin}${request.url.pathname}`).toBe(`${BASE}${one.request?.path}`)
    expect([...request.url.searchParams]).toEqual(one.request?.query)
    expect(request.headers).toMatchObject(one.request?.headers ?? {})
    expect(request.body).toEqual(one.request?.body)
    const at = one.function.request.message?.at.split(".") ?? []
    const raw = at.reduce<unknown>((node, key) => (isJsonObject(node) ? node[key] : undefined), request.body)
    expect(Buffer.from(String(raw), "base64url").toString("utf8")).toBe((one.message ?? []).map((line) => `${line}\r\n`).join(""))
    expect(state.consumed).toEqual(one.consumed)
    expect(messages).not.toHaveBeenCalled()
  })

  it.each(messageCases.filter((one) => one.refusal !== undefined).map((one) => [one.name, one] as const))("%s: refused before anything is sent", async (_name, one) => {
    const { fetcher } = recorder()
    const error = await refusal(call(one.function, one.input))
    const expected = one.refusal ? CALL_REFUSALS[one.refusal] : null
    expect({ code: error.code, refusal: error.details?.refusal }).toEqual(expected)
    expect(error.message.startsWith(`${one.function.name}: `)).toBe(true)
    expect(error.message.endsWith("Nothing was sent.")).toBe(true)
    expect(fetcher).not.toHaveBeenCalled()
    expect(state.consumed).toEqual([])
  })

  it("should name the four call refusals of the lib, each with a case", () => {
    expect(new Set(messageCases.flatMap((one) => (one.refusal ? [one.refusal] : [])))).toEqual(new Set(messageCallRefusals))
    expect(Object.keys(CALL_REFUSALS)).toEqual([...messageCallRefusals])
  })

  it.each(messageRejectedInputs.map((one) => [one.name, one] as const))("%s: refused by the schema, nothing sent", async (_name, one) => {
    const { fetcher } = recorder()
    expect((await call(one.function, one.input)).refused).not.toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("should never write the content of a message nor of a file to the log", async () => {
    const { fetcher } = recorder()
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: "bad" }), { status: 400, headers: { "content-type": "application/json" } }))
    const logged = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")]
    for (const spy of logged) spy.mockImplementation(() => undefined)
    state.boundaries = ["b-mixed"]
    const [createDraft] = connector.functions
    await refusal(call(createDraft, { to: ["someone@example.test"], subject: "Secret subject", text: "Secret text", attachments: ["t-report"] }))
    const text = logged.flatMap((spy) => spy.mock.calls.map((one) => one.map(String).join(" "))).join("\n")
    expect(text).not.toMatch(/Secret|report|PDF/)
    expect(state.consumed).toEqual([])
  })
})

describe("the size of built-message attachments", () => {
  it("should refuse an announced total beyond the bound without reading any bytes", async () => {
    const fn = registerMessageWithBound(REPORT_SIZE - 1)
    const { fetcher } = recorder()
    const error = await refusal(call(fn, attachmentInput(["t-report"])))
    expect({ code: error.code, refusal: error.details?.refusal }).toEqual({ code: "too_large", refusal: "file_too_large" })
    expect(error.message).toBe(`${fn.name}: the attachments are over ${REPORT_SIZE - 1} bytes in all. Nothing was sent.`)
    expect(state.sizes).toEqual(["t-report"])
    expect(state.reads).toEqual([])
    expect(fetcher).not.toHaveBeenCalled()
    expect(state.consumed).toEqual([])
  })

  it("should refuse bytes read beyond the bound when the announced total is just below it", async () => {
    const fn = registerMessageWithBound(REPORT_SIZE - 1)
    state.announced["t-report"] = REPORT_SIZE - 2
    const { fetcher } = recorder()
    const error = await refusal(call(fn, attachmentInput(["t-report"])))
    expect({ code: error.code, refusal: error.details?.refusal }).toEqual({ code: "too_large", refusal: "file_too_large" })
    expect(error.message).toBe(`${fn.name}: the attachments are over ${REPORT_SIZE - 1} bytes in all. Nothing was sent.`)
    expect(state.sizes).toEqual(["t-report"])
    expect(state.reads).toEqual(["t-report"])
    expect(fetcher).not.toHaveBeenCalled()
    expect(state.consumed).toEqual([])
  })

  it("should accept a total equal to the bound", async () => {
    const fn = registerMessageWithBound(REPORT_SIZE)
    state.boundaries = ["b-size"]
    const { fetcher } = recorder()
    expect(await call(fn, attachmentInput(["t-report"]))).toEqual({ refused: null })
    expect(state.sizes).toEqual(["t-report"])
    expect(state.reads).toEqual(["t-report"])
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(state.consumed).toEqual(["t-report"])
  })

  it("should prefer an unknown attachment after an announced total beyond the bound", async () => {
    const fn = registerMessageWithBound(1)
    const { fetcher } = recorder()
    const error = await refusal(call(fn, attachmentInput(["t-report", "t-gone"])))
    expect({ code: error.code, refusal: error.details?.refusal }).toEqual({ code: "not_found", refusal: undefined })
    expect(error.message).toBe(`${fn.name}: attachments names no file you can send: neither a transit file of yours (unknown, expired or already sent) nor a file on a page you read. Nothing was sent.`)
    expect(state.sizes).toEqual(["t-report", "t-gone"])
    expect(state.reads).toEqual([])
    expect(fetcher).not.toHaveBeenCalled()
    expect(state.consumed).toEqual([])
  })
})

describe("the shared refused built messages (registerConnectors)", () => {
  it("should name the six refusals of rule 31, each with a refused function", () => {
    expect(messageRefusals).toHaveLength(6)
    expect(new Set(messageRefusedFunctions.map((one) => one.refusal))).toEqual(new Set(messageRefusals))
  })

  it.each(messageRefusedFunctions.map((one) => [one.name, one] as const))("%s", (_name, one) => {
    const message = refusedWith({ ...connector, functions: [one.function] })
    expect(message.startsWith(`${one.function.name}: request.message`)).toBe(true)
    expect(message.endsWith(`(${one.refusal}).`)).toBe(true)
  })

  it("should refuse a request key the package does not execute, rather than send the request without it", () => {
    const [createDraft] = connector.functions
    const extra = { bodyText: {} }
    const unknown: ConnectorFunctionDefinition = { ...createDraft, request: { ...createDraft.request, ...extra } }
    expect(refusedWith({ ...connector, functions: [unknown] })).toBe(
      "message_cases.create_draft: unknown request key bodyText: this package does not execute it, so the function is refused, not sent without it.",
    )
  })

  it("should declare every connector of the pinned library but the one frozen here, and none for a request key", () => {
    // Chaque module généré exporte son connecteur sous `connector`, au format de `ConnectorDefinition` (« Structural
    // data only ») : le paquet le valide à la déclaration. La liste des refusés est figée : une clé de `request` que la
    // bibliothèque écrit et que le paquet n'exécute pas (`multipart` avant le corps `multipart/related`) refuserait toute
    // la déclaration d'un hôte. Seul refusé : salesforce, qui ne se déclare que sur ouverture, avec l'application OAuth de
    // chaque organisation ; déclaré ainsi, il passe.
    const library = Object.values(connectorsLibrary).flatMap((module: unknown) =>
      typeof module === "object" && module !== null && "connector" in module ? [module.connector as ConnectorDefinition] : [],
    )
    expect(library.length).toBeGreaterThan(1)
    const refused = library.map((definition) => [definition.name, refusedWith(definition)]).filter(([, verdict]) => verdict !== "declared")
    expect(refused).toEqual([["salesforce", "Connector salesforce takes its login address from the organisation's own OAuth application: declare it in onOpening and in a family of orgApplications."]])
    const salesforce = library.filter(({ name }) => name === "salesforce")
    const byOrganisation = { onOpening: ["salesforce"], orgApplications: { salesforce: { label: "Salesforce", connectors: ["salesforce"] } } }
    expect(() => registerConnectors(salesforce, byOrganisation)).not.toThrow()
  })

  it("should refuse a message field the package does not compose, a message argument placed elsewhere and a message without a field", () => {
    const [createDraft] = connector.functions
    const field = { replyTo: "to" }
    const replyTo: ConnectorFunctionDefinition = { ...createDraft, request: { ...createDraft.request, message: { at: "message.raw", to: "to", ...field } } }
    const twice: ConnectorFunctionDefinition = { ...createDraft, request: { ...createDraft.request, query: { subject: "subject" }, message: { at: "message.raw", subject: "subject" } } }
    const bare: ConnectorFunctionDefinition = { ...createDraft, request: { ...createDraft.request, message: { at: "message.raw" } } }
    expect([replyTo, twice, bare].map((fn) => refusedWith({ ...connector, functions: [fn] }))).toEqual([
      "message_cases.create_draft: request.message: unknown field replyTo: this package does not compose it, so the function is refused.",
      "message_cases.create_draft: message argument subject is placed elsewhere or encoded: its place is the message.",
      "message_cases.create_draft: request.message names no field: give at least one argument of the message.",
    ])
  })
})

describe("the boundaries of a built message", () => {
  it("should draw a boundary again when it occurs in the content, the outermost first", () => {
    const draws = ["SGVsbG8", "outer-1", "inner-1"]
    const message = composeMessage({ text: "Hello", html: "<p>Hi</p>" }, [{ name: "a.txt", mime: "text/plain", bytes: new TextEncoder().encode("x") }], () => draws.shift() ?? "")
    expect(message).toContain('Content-Type: multipart/mixed; boundary="outer-1"')
    expect(message).toContain('Content-Type: multipart/alternative; boundary="inner-1"')
    expect(message).not.toContain('boundary="SGVsbG8"')
    expect(draws).toEqual([])
  })

  it("should draw a boundary again when one holds the other", () => {
    const draws = ["outer-1", "outer-1-x", "inner-2"]
    const message = composeMessage({ text: "a", html: "b" }, [{ name: "a.txt", mime: "text/plain", bytes: new TextEncoder().encode("x") }], () => draws.shift() ?? "")
    expect(message).toContain('boundary="inner-2"')
    expect(draws).toEqual([])
  })
})

describe("the reading of an address the agent gives", () => {
  // Une suite d'espaces qui ne finit pas l'adresse : ` +$` sous `g` y reprenait sa recherche à chaque espace.
  const hostile = (chars: number) => `a${" ".repeat(Math.max(chars - 2, 0))}b`
  const whole = 200_000

  it("should split an address in linear time, whatever its blanks", () => {
    expect(readingRatio(splitAddress, hostile(whole / 4), hostile(whole)).linear).toBe(true)
    expect(splitAddress("  Ada Lovelace   <ada@example.test>  ")).toEqual({ name: "Ada Lovelace", mailbox: "ada@example.test" })
  })

  it("should compose a message in linear time, whatever the blanks of an address", () => {
    const compose = (text: string) => composeMessage({ to: [`${text} <someone@example.test>`], text: "Hello" }, [], () => "b-1")
    expect(readingRatio(compose, hostile(whole / 4), hostile(whole)).linear).toBe(true)
  })
})
