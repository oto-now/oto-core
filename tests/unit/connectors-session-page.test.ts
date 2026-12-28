// @vitest-environment node
// Le texte d'un document sous une connexion par session, quand le service l'annonce en `text/html` : la page d'une session
// fermée reconnue à son texte (`closedPage`, `session-transport.ts`), un `.txt` annoncé en HTML et gardé en `text/plain`
// (`file-output.ts`), et le mot qui tient lieu de document, refusé sans rien garder (`body: { text }`, `error-table.ts`). Par le
// chemin réel d'un appel, sur un `fetch` simulé, sans base. La connexion elle-même : `connectors-session-login.test.ts`.
import { randomUUID } from "crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FILE_TYPES, fileTypeOf } from "../../packages/plateforme/schemas"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { signalProblem } from "../../packages/plateforme/server/connectors/signal-declaration"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { memoryMark } from "../factories/described-connector"
import { SESSION_BASE, SESSION_COOKIE, sessionConnector, sessionTokens } from "../factories/session-connector"
import { loggedText } from "../helpers/logs"

type Kept = { name: string; bytes: Uint8Array }
const { kept } = vi.hoisted(() => ({ kept: [] as Kept[] }))
vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async () => undefined,
  storeTransitFile: async (_db: unknown, _identity: unknown, file: Kept) => {
    kept.push(file)
    const type = fileTypeOf(file.name)
    return { id: "6f0c2b9e-1d4a-4c3e-9b7f-2a8e5d1c0f34", name: file.name, mime: type ? FILE_TYPES[type] : "?", size: file.bytes.byteLength, expiresAt: "2026-10-22T09:12:34.567+00:00" }
  },
}))
vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => ({}),
}))

const HTML = "text/html; charset=UTF-8"
const MAX_BYTES = 1024
const MESSAGE = "This document does not exist, or this user cannot see it."
const REFUSAL = { code: "document_not_visible", when: 200, message: MESSAGE, body: { text: "ERROR" } }
const LOGIN_PAGE = "<html><script>window.location='/login'</script></html>"

type Change = { auth?: object; fn?: object; file?: object }
/** Un connecteur à session dont une fonction rend le texte d'un document, annoncé en `text/plain` ou en `text/html`. */
function textConnector({ auth = { closedPage: "window.location" }, fn = {}, file = {} }: Change = {}): ConnectorView {
  const base = sessionConnector("crm", auth)
  const recording = base.functions.find((one) => one.name === "crm.download_recording")
  if (!recording) throw new Error("the factory has no crm.download_recording")
  const text = {
    ...recording,
    refusals: [{ code: "document_not_visible", when: 302, message: MESSAGE }, REFUSAL],
    output: { file: { from: "body", types: { txt: ["text/plain", "text/html"] }, name: { template: "text-{recording_id}.txt" }, maxBytes: MAX_BYTES, ...file } },
    ...fn,
  } as ConnectorFunctionDefinition
  return { ...base, functions: [...base.functions.filter((one) => one !== recording), text] }
}

/** Une réponse en morceaux ; `cut` : la connexion se coupe après eux ; `pulled` compte les morceaux lus, `cancelled` dit l'abandon. */
function streamed(chunks: (string | Uint8Array)[], { type = HTML as string | null, cut = false, status = 200 } = {}) {
  const seen = { pulled: 0, cancelled: false }
  const body = new ReadableStream<Uint8Array>(
    {
      pull(stream) {
        const chunk = chunks[seen.pulled]
        if (chunk === undefined) return cut ? stream.error(new Error("aborted")) : stream.close()
        seen.pulled += 1
        stream.enqueue(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk)
      },
      cancel: () => void (seen.cancelled = true),
    },
    { highWaterMark: 0 },
  )
  return { seen, answer: () => new Response(body, { status, headers: type === null ? {} : { "content-type": type } }) }
}
const answers = (text: string, type: string | null = HTML) => streamed([text], { type }).answer

/** Un appel d'une fonction (`call` : celle du texte), sur une session de deux minutes et les réponses données, dans l'ordre. */
const call = (...given: (() => Response)[]) => callOf("crm.download_recording", { recording_id: 7 }, ...given)
async function callOf(name: string, args: Record<string, unknown>, ...given: (() => Response)[]) {
  const session = sessionTokens({ token: `${SESSION_BASE} SID=old`, expiresAt: new Date(Date.now() + 1_800_000), ageMs: 120_000 })
  const sent = { logins: 0, calls: 0 }
  const fetcher: Fetch = async (url) => {
    if (url === `${SESSION_BASE}/api/v4/login`) {
      sent.logins += 1
      return new Response(JSON.stringify({ cookie: SESSION_COOKIE }), { status: 200, headers: { "content-type": "application/json" } })
    }
    const next = given[sent.calls++]
    if (!next) throw new Error("one request too many")
    return next()
  }
  vi.stubGlobal("fetch", fetcher)
  const fn = findFunction(catalogFunctions(), name)
  const checked = fn && checkArguments(fn.schema, args)
  if (!fn || !checked?.success) throw new Error("the function is not declared as expected")
  const mark = memoryMark()
  const credential = { fields: { login: "ada", password: "p" }, settings: {}, tokens: session.tokens, mark }
  // Le contexte d'un appel, réduit à ce que lit une fonction décrite.
  const context = { db: {}, identity: {}, credential, account: { id: `account-${randomUUID()}` }, origin: "https://acme.example.test" } as unknown as FunctionContext
  const outcome: unknown = await Promise.resolve(fn.run(context, checked.data as never)).catch((error: unknown) => error)
  const refused = outcome instanceof PlatformError ? outcome : null
  if (outcome instanceof Error && !refused) throw outcome
  return { sent, refused, file: (outcome as { data?: { file?: Record<string, unknown> } }).data?.file, marks: [session.state.rejects, mark.sets.length] }
}

function declaration(definition: ConnectorView): string {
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
  kept.length = 0
  logs = vi.spyOn(console, "error").mockImplementation(() => {})
  registerConnectors([textConnector()])
})
afterEach(() => {
  registerConnectors([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("a page of a closed session, told by its text", () => {
  it("should sign in once and send the read once more on the sign-in page, then keep the text", async () => {
    const login = streamed([LOGIN_PAGE])
    const { sent, file } = await call(login.answer, answers("Invoice 12"))
    expect([sent, file?.size, kept.map(({ bytes }) => new TextDecoder().decode(bytes))]).toEqual([{ logins: 1, calls: 2 }, 10, ["Invoice 12"]])
  })

  it("should keep a true text announced as HTML byte for byte, whatever its chunks, without a sign-in", async () => {
    const siege = Uint8Array.from([0x53, 0x69, 0xe8, 0x67, 0x65])
    for (const chunks of [["Invoice"], ["I", "", "n".repeat(298), "voi", "ce ".repeat(100)], ["x".repeat(300), "y"], ["x".repeat(MAX_BYTES)], [siege]]) {
      kept.length = 0
      const { sent, refused } = await call(streamed(chunks).answer)
      const whole = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk as string)))
      expect([refused, sent, Buffer.from(kept[0].bytes).equals(whole)]).toEqual([null, { logins: 0, calls: 1 }, true])
    }
  })

  it("should keep a text that names the word after its first 300 bytes", async () => {
    const { sent, file } = await call(answers(`${"x".repeat(300)} window.location`))
    expect([sent, file?.size]).toEqual([{ logins: 0, calls: 1 }, 316])
  })

  it("should sign in once, then say the document unreadable, for a text that names the word in its first 300 bytes", async () => {
    const text = answers("How to set window.location in a page")
    const { sent, refused, marks } = await call(text, answers("How to set window.location in a page"))
    expect([sent, refused?.code, refused?.details?.reason, marks, kept]).toEqual([{ logins: 1, calls: 2 }, "upstream_error", "document_unreadable", [0, 0], []])
  })

  it("should read no more than the head before it judges, and stop at the size limit", async () => {
    const login = streamed([LOGIN_PAGE.padEnd(300, " "), "never", "read"])
    await call(login.answer, answers("Invoice"))
    expect(login.seen).toEqual({ pulled: 1, cancelled: true })
    const large = streamed(Array.from({ length: 50 }, () => "x".repeat(100)))
    const { refused } = await call(large.answer)
    expect([refused?.details?.refusal, large.seen]).toEqual(["file_too_large", { pulled: 11, cancelled: true }])
  })

  it.each<[string, string[]]>([
    ["before the 300 bytes", ["Invoice"]],
    ["after them", ["x".repeat(400), "y"]],
    ["at once", []],
  ])("should keep the error of a body cut %s, without a sign-in", async (_name, chunks) => {
    const cut = await call(streamed(chunks, { cut: true }).answer)
    registerConnectors([textConnector()])
    // Le même corps coupé, annoncé en texte : la tête n'est pas regardée.
    const plain = await call(streamed(chunks, { cut: true, type: "text/plain" }).answer)
    expect([cut.refused?.code, cut.refused?.message, cut.sent, kept]).toEqual([plain.refused?.code, plain.refused?.message, { logins: 0, calls: 1 }, []])
    expect(cut.refused?.message).toContain("could not be reached")
  })

  it("should say a body cut by the time limit as the time limit, whatever error the transport raises", async () => {
    registerConnectors([textConnector({ fn: { timeoutMs: 1000 } })])
    const late = new ReadableStream<Uint8Array>({ start: (body) => void setTimeout(() => body.error(new Error("aborted")), 1100) })
    const { sent, refused } = await call(() => new Response(late, { status: 200, headers: { "content-type": HTML } }))
    expect([sent, refused?.details?.reason, refused?.message]).toEqual([{ logins: 0, calls: 1 }, "timeout", expect.stringContaining("within 1 s")])
  })

  it("should leave an HTML answer to a function that returns no document to its ordinary reading", async () => {
    const { sent, refused } = await callOf("crm.get_company", {}, answers(LOGIN_PAGE))
    expect([sent, refused?.code, refused?.details?.reason]).toEqual([{ logins: 0, calls: 1 }, "upstream_error", undefined])
  })

  it("should keep every HTML page a closed session without closedPage", async () => {
    registerConnectors([textConnector({ auth: {}, file: { types: { txt: ["text/plain"] } } })])
    const { sent, refused } = await call(answers("Invoice 12"), answers("Invoice 12"))
    expect([sent, refused?.details?.reason]).toEqual([{ logins: 1, calls: 2 }, "document_unreadable"])
  })

  it("should refuse an HTML page that is not the sign-in page by its type, where the document is not a text", async () => {
    registerConnectors([textConnector({ file: { types: { pdf: ["application/pdf"] }, name: { template: "{recording_id}.pdf" } } })])
    const { sent, refused } = await call(answers("<html>Maintenance</html>"))
    expect([sent, refused?.details?.refusal, kept]).toEqual([{ logins: 0, calls: 1 }, "file_type_refused", []])
  })
})

describe("a text announced as HTML", () => {
  it("should be kept as a .txt in text/plain, the announced type going nowhere", async () => {
    const { file } = await call(answers("<b>bold</b><script>alert(1)</script>"))
    expect([file?.name, file?.mime]).toEqual(["text-7.txt", "text/plain"])
    // Ce qui part au rangement : un nom et des octets ; `files/transit.ts` tire le type de l'extension du nom.
    expect([Object.keys(kept[0]).sort(), kept[0].name, FILE_TYPES.txt]).toEqual([["bytes", "name", "origin"], "text-7.txt", "text/plain"])
  })

  it.each<[string, Change]>([
    ["first", { file: { types: { txt: ["text/html", "text/plain"] } } }],
    ["for another extension", { file: { types: { csv: ["text/csv", "text/html"] }, name: { template: "{recording_id}.csv" } } }],
    ["without closedPage", { auth: {} }],
    ["as the text of a JSON answer", { file: { from: "text" }, fn: { refusals: [] } }],
  ])("should refuse the declaration of text/html %s", (_name, change) => {
    const connector = textConnector(change)
    const fn = connector.functions.find((one) => one.name === "crm.download_recording")
    const file = { ...fn?.output?.file, ...change.file }
    const declaredFn = { ...fn, refusals: [], output: { file } } as ConnectorFunctionDefinition
    expect(declaration({ ...connector, functions: [declaredFn] })).toMatch(/text\/html is rendered|must first name|file_text_types/)
  })
})

describe("a word instead of the document", () => {
  it.each<[string, string, string | null]>([
    ["text/html", "ERROR", HTML],
    ["text/plain", "ERROR", "text/plain"],
    ["no type", "ERROR", null],
    ["edge blanks", " \r\nERROR\n", HTML],
  ])("should be the named refusal, nothing kept, with %s", async (_name, text, type) => {
    const { sent, refused, marks } = await call(answers(text, type))
    expect([refused?.message, refused?.details?.refusal, sent, marks, kept]).toEqual([`${MESSAGE} (document_not_visible)`, "document_not_visible", { logins: 0, calls: 1 }, [0, 0], []])
    expect(loggedText(logs)).toContain("refused by its body")
    expect(loggedText(logs)).not.toContain("ERROR")
  })

  it.each(["ERROR 12: no document", "The word ERROR", "error"])("should keep the text %s", async (text) => {
    const { refused, file } = await call(answers(text))
    expect([refused, file?.size]).toEqual([null, text.length])
  })

  it("should keep the refusal of an empty text", async () => {
    const { refused } = await call(answers(""))
    expect([refused?.details?.refusal, kept]).toEqual(["file_missing", []])
  })

  it("should not be judged under another 2xx status than its own", async () => {
    const { refused, file } = await call(streamed(["ERROR"], { status: 203 }).answer)
    expect([refused, file?.size]).toEqual([null, 5])
  })

  const refusing = (change: object) => textConnector({ fn: { refusals: [{ ...REFUSAL, ...change }] } })
  it.each<[string, () => ConnectorView, string]>([
    ["a text too long", () => refusing({ body: { text: "x".repeat(65) } }), "1 to 64 ASCII characters"],
    ["another key beside it", () => refusing({ body: { text: "ERROR", path: "a" } }), "alone in body"],
    ["a status that is not a success", () => refusing({ when: 404 }), "needs a 2xx status"],
    ["a condition in words", () => refusing({ when: "the text is ERROR" }), "needs an HTTP status"],
    ["the JSON answer of a function", () => ({ ...textConnector(), functions: textConnector().functions.map((fn) => (fn.name === "crm.get_company" ? { ...fn, refusals: [REFUSAL] } : fn)) }) as ConnectorView, "whose output.file is the body"],
    ["the errors of the connector", () => ({ ...textConnector(), errors: [{ status: 200, code: "x", message: "x", retryable: false, body: { text: "ERROR" } }] }) as unknown as ConnectorView, "whose output.file is the body"],
    ["the closed sign of a session", () => textConnector({ auth: { closedPage: "window.location", closed: { text: "ERROR" } } }), "closed: body must be"],
  ])("should be refused in the declaration for %s", (_name, connector, said) => {
    expect(declaration(connector())).toContain(said)
  })

  it("should mark no account, in the declaration of any connector", () => {
    expect(signalProblem([REFUSAL], "a refusal", true)).toBeNull()
    expect(signalProblem([{ ...REFUSAL, marksAccount: "quota_exhausted" }], "a refusal", true)).toContain("marks no account")
  })

  it.each(["ab", "Sign in", "x".repeat(81), 12, null])("should refuse closedPage %s", (closedPage) => {
    expect(declaration(textConnector({ auth: { closedPage } }))).toContain("closedPage is a fixed text")
  })
})
