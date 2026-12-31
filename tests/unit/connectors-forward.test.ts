// @vitest-environment node
// Le transfert d'un message en brouillon (`request.message.forward`, connecteurs et comptes, § Transférer un message), contre
// un faux service, sans base : ce qui est repris et dans quel ordre, ce qui ne l'est jamais, et chaque refus, sans qu'aucun
// brouillon soit écrit. Puis les deux lectures, sur le même compte et inscrites au grand livre, la déclaration, et le temps
// que prend un message hostile.
import { afterEach, describe, expect, it, vi } from "vitest"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { HtmlBudget } from "../../packages/plateforme/server/connectors/confirm-html-page"
import { htmlLines } from "../../packages/plateforme/server/connectors/confirm-html"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition, ConnectorForward, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import { forwardProblem } from "../../packages/plateforme/server/connectors/forward-declaration"
import { FORWARD_READS_MS } from "../../packages/plateforme/server/connectors/forward-read"
import { memoryTokens } from "../factories/described-connector"
import { file, forwardingConnector, HEADERS, mailService, MAX_BYTES, multipart, original, partsOf, text, type Part } from "../factories/forwarding"

const ledger = vi.hoisted(() => ({ calls: [] as { name: string; values: unknown[] }[] }))
vi.mock("../../packages/plateforme/server/sql", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/sql")>()),
  withRunnerSession: async (run: (sql: unknown) => Promise<unknown>) =>
    run(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      ledger.calls.push({ name: /platform\.(\w+)\(/.exec(strings.join("?"))?.[1] ?? "?", values })
      return [{ settled: 1 }]
    }),
}))
vi.mock("../../packages/plateforme/server/connectors/multipart", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/multipart")>()),
  callerTransitFiles: () => ({
    about: async () => ({ size: 5, mime: "text/plain" }),
    read: async (id: string) => ({ id, name: "mine.txt", mime: "text/plain", size: 5, bytes: new TextEncoder().encode("mine!"), attached: true }),
  }),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  registerConnectors([])
  ledger.calls.length = 0
})

const TO = { message_id: "m-1", to: ["jane@example.test"] }

async function forward(payload: unknown, files: Parameters<typeof mailService>[1] = {}, args: Record<string, unknown> = {}, definition: ConnectorDefinition = forwardingConnector()) {
  const service = mailService(payload, files)
  vi.stubGlobal("fetch", service.fetcher)
  const hosted = definition.credential?.some(({ holder }) => holder === "host")
  registerConnectors([definition], hosted ? { hostCredentials: { fw: () => ({ api_key: "k" }) } } : {})
  const context = { db: {}, identity: { org: { id: "o-1" }, user: { id: "u-1" } }, account: { id: "a-1" }, credential: { fields: { api_key: "k" }, settings: {}, tokens: memoryTokens() } } as unknown as FunctionContext
  const run = findFunction(catalogFunctions(), "fw.forward_draft")?.run(context, { ...TO, ...args } as never)
  const outcome = await Promise.resolve(run).then((output) => ({ output, error: null }), (error: unknown) => ({ output: undefined, error: error as { message: string; code: string; details?: Record<string, unknown> } }))
  return { ...service, ...outcome }
}

/** Le transfert est refusé, rien n'est écrit, et le refus ne cite rien de l'original. */
async function refused(payload: unknown, files: Parameters<typeof mailService>[1] = {}, args: Record<string, unknown> = {}) {
  const { error, sent, asked } = await forward(payload, files, args)
  expect(sent).toEqual([])
  expect(error?.message).toContain("Nothing was written")
  expect(error?.message).not.toMatch(/ada@|Quote|SECRET/)
  return { error, asked }
}

const plain = (value = "Hello"): Part => text("text/plain", value)

describe("a message forwarded in a draft", () => {
  it("should write the caller's text, then the headers, then the original, with its files and those of the caller", async () => {
    const { sent, output, asked } = await forward(original(multipart("mixed", plain("Original text"), file("a1", 3))), { a1: "PDF" }, { text: "See below", attachments: ["f-1"] })
    expect(asked).toEqual(["GET /messages/m-1", "GET /messages/m-1/attachments/a1", "POST /drafts"])
    const [body, pdf, mine] = partsOf(sent[0])
    expect(body.content).toBe("See below\n\n---------- Forwarded message ----------\nFrom: Ada <ada@example.test>\nDate: Mon, 28 Dec 2026 09:00:00 +0100\nSubject: Quote\nTo: me@example.test\nCc: bob@example.test\n\nOriginal text")
    expect(pdf).toEqual({ headers: expect.stringContaining('filename="a1.pdf"'), content: "PDF" })
    expect(mine.content).toBe("mine!")
    expect(output?.text).toContain("- Subject: Quote\nFiles in the draft: 2\n- a1.pdf, application/pdf, 3 bytes\n- mine.txt, text/plain, 5 bytes")
  })

  it("should take no recipient, thread nor reply address from the original, its hidden recipients nowhere", async () => {
    const { sent } = await forward(original(plain()))
    const top = sent[0].slice(0, sent[0].indexOf("\r\n\r\n"))
    expect(top).toContain("To: jane@example.test\r\nSubject: Fwd: Quote")
    expect(top).not.toMatch(/^(?:Cc|Bcc|In-Reply-To|References|Reply-To|From):/m)
    expect(sent[0] + partsOf(sent[0]).map(({ content }) => content).join()).not.toMatch(/hidden@|orig@|reply@/)
  })

  it("should keep the subject given, and not repeat a mark of forwarding", async () => {
    expect((await forward(original(plain()), {}, { subject: "Mine" })).sent[0]).toContain("Subject: Mine\r\n")
    expect((await forward(original(plain(), [{ name: "Subject", value: "TR : Quote" }]))).sent[0]).toContain("Subject: TR : Quote\r\n")
  })

  it("should write both versions, each with everything, when they say two things or when a part has one only", async () => {
    const both = original(multipart("mixed", multipart("alternative", plain("Pay 100"), text("text/html", "<p>Pay 200</p>")), plain("Footer <b>")))
    const [asText, asHtml] = partsOf((await forward(both, {}, { text: "Look" })).sent[0])
    expect(asText.content).toMatch(/Pay 100\nFooter <b>$/)
    expect(asText.content).not.toContain("Pay 200")
    const lines = htmlLines(asHtml.content, "HTML", new HtmlBudget()).join("\n")
    for (const said of ["Look", "From: Ada <ada@example.test>", "Pay 200", "Footer <b>"]) expect(lines).toContain(said)
    const [only] = partsOf((await forward(original(text("text/html", "<p>Only&nbsp;here</p>")))).sent[0])
    expect(only.content).toContain("Only here")
  })

  it("should not let an unclosed tag or comment of one side swallow the other", async () => {
    for (const open of ["<!-- open", "<title>open", "<textarea>", "<div style='display:none'><table><tr>"]) {
      const { sent } = await forward(original(text("text/html", `<p>Theirs</p>${open}`)), {}, { html: `<p>Mine</p>${open}` })
      const page = partsOf(sent[0])[1].content
      const lines = htmlLines(page, "HTML", new HtmlBudget()).join("\n")
      for (const said of ["Mine", "Forwarded message", "Subject: Quote", "Theirs"]) expect(lines, open).toContain(said)
      expect(lines.indexOf("Mine"), open).toBeLessThan(lines.indexOf("Forwarded message"))
    }
  })

  it("should keep the page of each side in its own block, whatever its styles say", async () => {
    const hiding = `<base href="https://x.example"><meta http-equiv="refresh" content="0"><link rel="stylesheet" href="https://x.example/a.css"><style>div{display:none}</style>
      <!--[if mso]><style>div{display:none}</style><![endif]--><svg><style>div{display:none}</style></svg><template><style>div{}</style></template>
      <p style="color:red;POSITION : fixed;top:0;margin-top:-900px;-webkit-transform:none">Theirs</p><b style="pos\\69tion:fixed">b</b><i style="/**/position:fixed">i</i>`
    for (const [theirs, mine] of [[hiding, "<p>Mine</p>"], ["<p>Theirs</p>", hiding.replace("Theirs", "Mine")]]) {
      const { sent, output } = await forward(original(text("text/html", theirs)), {}, { html: mine })
      const page = partsOf(sent[0])[1].content
      expect(page).not.toMatch(/<style|<link|<base|<meta|<!--|position\s*:\s*fixed|69tion|top:|margin|transform|display:none/i)
      expect(page).toContain("color:red")
      expect(page.match(/<div style="position:relative;overflow:hidden">/g)).toHaveLength(2)
      for (const said of ["Mine", "Subject: Quote", "Theirs"]) expect(page).toContain(said)
      expect(output?.text).toContain("the layout may differ")
    }
    const { output } = await forward(original(text("text/html", '<p style="color:red; ">Theirs</p><p style="">b</p>')))
    expect(output?.text).not.toContain("the layout may differ")
  })

  it("should cut a long sender or subject in its answer, not in the draft", async () => {
    const { sent, output } = await forward(original(plain(), [{ name: "From", value: "a".repeat(300_000) }]))
    expect(output?.text.length).toBeLessThan(1_000)
    expect(output?.text).toContain("cut here")
    expect(partsOf(sent[0])[0].content).toContain("a".repeat(300_000))
  })

  it("should keep an image where the HTML shows it, and make a file of any other text", async () => {
    const image = file("i1", 3, { mimeType: "image/png", filename: "logo.png", headers: [{ name: "Content-ID", value: "<logo@x>" }] })
    const invite: Part = { ...text("text/calendar", "BEGIN:VCALENDAR", [{ name: "Content-Type", value: 'text/calendar; charset="utf-8"; method=REQUEST' }]) }
    const { sent } = await forward(original(multipart("mixed", multipart("related", text("text/html", '<img src="cid:logo@x">'), image), invite)), { i1: "PNG" })
    expect(sent[0]).toMatch(/multipart\/mixed[^]*multipart\/alternative[^]*multipart\/related[^]*Content-Disposition: inline; filename="logo.png"\r\nContent-ID: <logo@x>/)
    expect(partsOf(sent[0]).at(-1)).toEqual({ headers: expect.stringMatching(/^Content-Type: text\/calendar; charset=utf-8\r\nContent-Disposition: attachment; filename="attachment-2"/), content: "BEGIN:VCALENDAR" })
  })

  it("should write nothing of the original in a header but in a strict form", async () => {
    const hostile = file("a1", 1, { mimeType: "application/pdf\r\nX-One: 1", filename: "a\r\nX-Two: 2\u202Efdp.exe" })
    const { sent, error } = await forward(original(multipart("mixed", plain(), hostile), [{ name: "Subject", value: "Hi\r\nBcc: x@example.test\u2028\u0000" }]), { a1: "x" })
    expect(error).toBeNull()
    expect(sent[0]).not.toMatch(/^(?:X-One|X-Two|Bcc):/m)
    expect(sent[0]).toContain("Content-Type: application/octet-stream\r\n")
    expect(sent[0]).not.toMatch(/\u202E|%E2%80%AE/)
    for (const id of ["<a>\r\nX: 1", "a b", ""]) await refused(original(multipart("mixed", plain(), file("a1", 1, { headers: [{ name: "Content-ID", value: id }] }))), { a1: "x" })
    const twin = (name: string) => file(name, 1, { headers: [{ name: "Content-ID", value: "<same>" }] })
    await refused(original(multipart("mixed", twin("a1"), twin("a2"))), { a1: "x", a2: "y" })
  })

  it("should say that a signature is no longer valid", async () => {
    const { output } = await forward(original(multipart("signed", plain(), file("s1", 1, { mimeType: "application/pkcs7-signature", filename: "smime.p7s" }))), { s1: "x" })
    expect(output?.text).toContain("signature is not valid once forwarded")
  })
})

describe("a message that cannot be forwarded whole", () => {
  const SECRET = plain("SECRET")
  const cases: [string, Part, Record<string, string | number>][] = [
    ["a file refused by the service", multipart("mixed", SECRET, file("a1", 3), file("a2", 3)), { a1: "PDF", a2: 404 }],
    ["a file of another size", multipart("mixed", SECRET, file("a1", 3)), { a1: "PD" }],
    ["a file without its size", multipart("mixed", SECRET, file("a1", 3, { body: { attachmentId: "a1" } })), { a1: "PDF" }],
    ["a size that is not an integer", multipart("mixed", SECRET, file("a1", 3, { body: { attachmentId: "a1", size: "3" } })), { a1: "PDF" }],
    ["a file without bytes nor id", multipart("mixed", SECRET, file("a1", 3, { body: { size: 3 } })), {}],
    ["bytes with a stray character", multipart("mixed", SECRET, file("a1", 3, { body: { size: 3, data: "UE!RG" } })), {}],
    ["a text given apart", text("text/plain", ""), {}],
    ["a message attached", multipart("mixed", SECRET, { mimeType: "message/rfc822", filename: "SECRET.eml", headers: [], body: { size: 0 }, parts: [plain()] }), {}],
    ["a delivery notice", multipart("report", SECRET, { mimeType: "message/delivery-status", filename: "", headers: [], body: { size: 0 } }), {}],
    ["an encrypted message", multipart("encrypted", SECRET), {}],
    ["an encrypted file", { ...file("a1", 3), mimeType: "application/pkcs7-mime" }, { a1: "PDF" }],
    ["frames", text("text/html", "<frameset><frame src=x></frameset>"), {}],
    ["a style never closed", text("text/html", "<p>a</p><style>p{} SECRET"), {}],
    ["a block nothing closes", text("text/html", "<plaintext>SECRET"), {}],
    ["too many files", multipart("mixed", ...Array.from({ length: 21 }, (_, index) => file(`a${index}`, 0))), {}],
    ["too many parts", multipart("mixed", ...Array.from({ length: 300 }, () => plain("x"))), {}],
  ]
  it.each(cases)("should refuse %s, with no draft written", async (what, payload, files) => {
    const part = what === "a text given apart" ? { ...payload, body: { size: 9, attachmentId: "t1" } } : payload
    await refused(original(part), files)
  })

  it("should count every text and file under one bound, before reading any file", async () => {
    const { error, asked } = await refused(original(multipart("mixed", plain(), file("a1", MAX_BYTES - 20))))
    expect(error).toMatchObject({ code: "too_large", details: { refusal: "forward_too_large" } })
    expect(asked).toEqual(["GET /messages/m-1"])
    expect((await refused(original(plain("é".repeat(MAX_BYTES / 2))))).error?.code).toBe("too_large")
  })

  it("should refuse an answer without parts or headers, and an address that names two people before any read", async () => {
    await refused(undefined)
    await refused(plain())
    const { asked, sent, error } = await forward(original(plain()), {}, { to: ["a@example.test, b@example.test"] })
    expect([asked, sent, error?.details?.refusal]).toEqual([[], [], "message_address"])
  })

  it("should stop at the deadline of its reads", async () => {
    vi.useFakeTimers()
    const service = mailService({})
    registerConnectors([forwardingConnector()])
    vi.stubGlobal("fetch", () => new Promise(() => undefined))
    const context = { db: {}, identity: { org: { id: "o-1" }, user: { id: "u-1" } }, account: { id: "a-1" }, credential: { fields: { api_key: "k" }, settings: {} } } as unknown as FunctionContext
    const run = expect(findFunction(catalogFunctions(), "fw.forward_draft")?.run(context, TO as never)).rejects.toMatchObject({ code: "upstream_error" })
    await vi.advanceTimersByTimeAsync(FORWARD_READS_MS + 1)
    await run
    expect(service.sent).toEqual([])
  })
})

it("should count both reads like direct calls, on the account of the call", async () => {
  const base = forwardingConnector()
  const hosted = {
    ...base, modes: ["platform"], credential: (base.credential ?? []).map((field) => ({ ...field, holder: "host" })),
    functions: base.functions.map((fn) => (fn.class === "read" ? { ...fn, cost: { per: "request" as const } } : fn)),
  } as ConnectorDefinition
  const { error } = await forward(original(multipart("mixed", plain(), file("a1", 3), file("a2", 3))), { a1: "PDF", a2: 404 }, {}, hosted)
  expect(error?.details?.reason).toBe("forward_read_failed")
  const held = ledger.calls.filter(({ name }) => name === "hold_usage").map(({ values }) => [values[3], values[5]])
  expect(held).toEqual([["a-1", "fw.get_message"], ["a-1", "fw.get_attachment"], ["a-1", "fw.get_attachment"]])
  expect(ledger.calls.filter(({ name }) => name !== "hold_usage").map(({ name }) => name)).toEqual(["settle_usage", "settle_usage", "release_usage"])
})

describe("the declaration of a forward", () => {
  const [getMessage, getAttachment, draft] = forwardingConnector().functions
  const good = draft.request.message?.forward as ConnectorForward
  const withForward = (forwarded: unknown, given: Partial<ConnectorFunctionDefinition> = {}, message: Record<string, unknown> = {}) =>
    ({ ...draft, ...given, request: { ...draft.request, message: { ...draft.request.message, ...message, forward: forwarded } } }) as ConnectorFunctionDefinition
  const problem = (fn: ConnectorFunctionDefinition, shared = true, reads = [getMessage, getAttachment]) => forwardProblem({ functions: [...reads, fn] }, fn, shared)

  it("should accept the one of the factory, for a connector of the catalogue only", () => {
    expect(problem(draft)).toBeNull()
    expect(problem(draft, false)).toContain("message_forward_private")
  })

  it("should refuse a function that sends, a recipient left out, a reply, and a read that is not one", () => {
    const message = (change: Partial<ConnectorForward["message"]>) => withForward({ ...good, message: { ...good.message, ...change } })
    const files = (change: Partial<ConnectorForward["files"]>) => withForward({ ...good, files: { ...good.files, ...change } })
    const refusals: [string, ConnectorFunctionDefinition][] = [
      ["message_forward_sends", withForward(good, { class: "sensitive" })],
      ["message_forward_sends", withForward(good, { act: true })],
      ["message_forward_sends", withForward(good, { sends: true })],
      ["message_forward_to", withForward(good, { schema: { ...draft.schema, required: ["message_id"] } })],
      ["message_forward_reply", withForward(good, {}, { inReplyTo: "subject" })],
      ["message_max_bytes", withForward(good, {}, { maxBytes: undefined })],
      ["message_forward_files", files({ max: 21 })],
      ["message_forward_read", message({ function: "other.get_message" })],
      ["message_forward_read", message({ function: "fw.forward_draft" })],
      ["message_forward_read", files({ function: "fw.get_message" })],
      ["message_forward_argument", message({ arguments: {} })],
      ["message_forward_argument", message({ arguments: { message_id: { part: "partId" } } })],
      ["message_forward_argument", message({ arguments: { message_id: { argument: "text" } } })],
      ["message and files", withForward({ message: good.message })],
      ["dotted path", message({ mail: "" })],
    ]
    for (const [code, fn] of refusals) expect(problem(fn), code).toContain(code)
  })
})

describe("a hostile message", () => {
  const cases: [string, () => Part][] = [
    ["blanks after url(", () => original(text("text/html", `<p style="background:url(${" ".repeat(400_000)}x">a</p><style>a{b:url(${" ".repeat(200_000)}`))],
    ["a header of 400 KB", () => original(plain(), [...HEADERS, { name: "X-Long", value: " \t".repeat(200_000) }, { name: "To", value: `${"<".repeat(200_000)}${" ".repeat(200_000)}x` }])],
    ["a content type of 400 KB", () => original({ ...plain(), headers: [{ name: "Content-Type", value: `text/plain${"; charset ".repeat(40_000)}` }] })],
    ["a style of 700 KB", () => original(text("text/html", `<p style="${"margin:-".repeat(40_000)}${";".repeat(300_000)}">a</p>`))],
    ["comments never closed", () => original(text("text/html", "<!--".repeat(150_000)))],
    ["conditions one in another", () => original(text("text/html", "<!--[if mso]>".repeat(50_000)))],
    ["tags never closed", () => original(text("text/html", "<b><i>".repeat(100_000)))],
    ["a name of 400 KB", () => original(multipart("mixed", plain(), file("a1", 1, { filename: " \u202E".repeat(200_000) })))],
  ]
  it.each(cases)("should be read or refused in a bounded time: %s", async (_what, payload) => {
    const start = process.cpuUsage()
    const { sent, error } = await forward(payload(), { a1: "x" })
    const { user, system } = process.cpuUsage(start)
    expect(sent.length).toBe(error ? 0 : 1)
    expect((user + system) / 1000).toBeLessThan(5_000)
  }, 60_000)
})
