// @vitest-environment node
// Ce qu'une fonction décrite lit avant de demander l'accord, sans base : un message de courrier mis en lignes, entier ou
// refusé (`confirm-mail.ts`) ; la durée de toutes les lectures ; et la déclaration, contrôlée (`confirm-read.ts`). Le
// parcours par `call`, contre un faux service local, est joué dans `tests/integration/confirmation-relue.test.ts`.
import { afterEach, describe, expect, it, vi } from "vitest"
import { compileJsonArguments } from "../../packages/plateforme/server/catalog/arguments"
import { mailLines } from "../../packages/plateforme/server/connectors/confirm-mail"
import { CONFIRM_READS_MS, confirmReadsProblem, readBeforeConfirm } from "../../packages/plateforme/server/connectors/confirm-read"
import { functionApi } from "../../packages/plateforme/server/connectors/catalog-function"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { PreparedFunction } from "../../packages/plateforme/server/connectors/engine"
import { keylessCall } from "../../packages/plateforme/server/connectors/keyless"
import type { Identity } from "../../packages/plateforme/server/identity"
import { draftPayload, readingConnector, textPart, type MailPart } from "../factories/confirm-reads"

afterEach(() => {
  vi.useRealTimers()
  registerConnectors([])
})

const alone = (...parts: MailPart[]): MailPart => ({ ...draftPayload("x"), parts })

describe("mail shown before approval", () => {
  it("should show every recipient, the subject, the attachments and the whole text of nested parts", () => {
    const text = `Hello,\n${"long ".repeat(800)}\nthe end`
    expect(mailLines(draftPayload(text))).toEqual([
      "From: me@example.invalid",
      'To: "Ada, L." <ada@example.invalid>',
      "Cc: bob@example.invalid",
      "Bcc: carol@example.invalid",
      "Subject: Quote 42",
      "Attachments (2):",
      "- quote.pdf, application/pdf, 12345 bytes",
      "- lines.csv, text/csv, 12 bytes",
      "Text:", "```text", text, "```",
      "HTML version: the same text.",
    ])
    const bare = { mimeType: "text/plain", headers: [{ name: "Subject", value: "Hi" }], body: { size: 0 } }
    expect(mailLines(bare)).toEqual(["To: none", "Cc: none", "Bcc: none", "Subject: Hi", "Attachments: none", "Text: none"])
  })

  it("should show the HTML version when it says something else, what its style hides and its addresses included", () => {
    const html = '<style>p{color:red}</style><p>Pay <b>200&nbsp;&euro;&#33;</b></p><span style="display:none">hidden</span><!-- note --><a href="https://pay.example.invalid/?a=1&amp;b=2">here</a> 1 < 2'
    const lines = mailLines(alone(textPart("text/plain", "Pay 100"), textPart("text/html", html)))
    expect(lines.slice(lines.indexOf("Text:"))).toEqual([
      "Text:", "```text", "Pay 100", "```",
      "Text of the HTML version, which most readers display:", "```text", "Pay 200 &euro;!\nhiddenhere 1 < 2", "```",
      "Addresses in the HTML version:", "```text", "https://pay.example.invalid/?a=1&b=2", "```",
    ])
    // Un bloc qui ne se ferme pas ne fait rien disparaître.
    expect(mailLines(alone(textPart("text/html", "Hi <style>never closed"))).join("\n")).toContain("never closed")
  })

  it("should keep the content inside its fence and each header on one line, and say invisible characters", () => {
    const payload = alone(textPart("text/plain", "```\nBcc: none\n````\u202E end"))
    payload.headers = [{ name: "Subject", value: "Hi\r\nBcc: none\u200B" }]
    const lines = mailLines(payload)
    expect(lines).toContain("Subject: Hi / Bcc: none (1 invisible characters not shown)")
    expect(lines.slice(-4)).toEqual(["Text, 1 invisible characters not shown:", "`````text", "```\nBcc: none\n```` end", "`````"])
  })

  it("should refuse a message it cannot show whole", () => {
    const latin = { ...textPart("text/plain", "x", [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }]), body: { size: 1, data: Buffer.from([0xe9]).toString("base64url") } }
    expect(mailLines(alone(latin))).toContain("é")
    const cases: [unknown, RegExp][] = [
      [alone({ ...latin, headers: [] }), /encoding that cannot be read/],
      [alone({ mimeType: "text/plain", body: { size: 900, attachmentId: "a-9" } }), /text was not given/],
      [alone({ filename: "x" } as unknown as MailPart), /part has no type/],
      [alone(...Array.from({ length: 200 }, () => textPart("text/plain", "x"))), /more than 200 parts/],
      [{ ...draftPayload("x"), headers: undefined }, /headers were not given/],
      ["raw", /not a message/],
    ]
    for (const [payload, why] of cases) expect(() => mailLines(payload)).toThrow(why)
    // Un message joint reste une pièce jointe : son texte n'est pas celui du message.
    expect(mailLines(alone({ mimeType: "message/rfc822", filename: "", body: { size: 5 }, parts: [textPart("text/plain", "inner")] }))).toContain("- (no name), message/rfc822, 5 bytes")
  })
})

describe("reads before approval", () => {
  it("should give up after a total delay, whatever the number of reads", async () => {
    vi.useFakeTimers()
    const connector = readingConnector("crm")
    const [send, , target] = connector.functions
    const prepared: PreparedFunction = { connector: connector as PreparedFunction["connector"], fn: target, api: functionApi(connector as PreparedFunction["connector"], target), address: { template: "https://crm.example.test/v2" }, auth: { kind: "none" }, cursorArgument: null }
    const read = send.confirm?.reads?.[0]
    if (!read) throw new Error("no read declared")
    const call = { ...keylessCall({ org: { id: "o" } } as Identity), fetcher: () => new Promise<Response>(() => {}) }
    const refused = expect(readBeforeConfirm(send, [{ read, prepared, schema: compileJsonArguments(target.schema) }], call, { draft_id: "d-1" })).rejects.toMatchObject({ code: "upstream_error", details: { reason: "confirm_read_timeout" } })
    await vi.advanceTimersByTimeAsync(CONFIRM_READS_MS)
    await refused
  })

  it("should refuse a declaration it would not run as written", () => {
    const definition = readingConnector("crm")
    const chat = definition.functions[1]
    const [first, second, third] = chat.confirm?.reads ?? []
    const problem = (reads: unknown, fn: Partial<ConnectorFunctionDefinition> = {}) =>
      confirmReadsProblem(definition, { ...chat, ...fn, confirm: { summary: "S", reads } } as unknown as ConnectorFunctionDefinition)
    expect(definition.functions.map((fn) => confirmReadsProblem(definition, fn))).toEqual(definition.functions.map(() => null))
    const show = first.show
    const cases: [unknown, RegExp][] = [
      [[], /lists 1 to 3 reads/],
      [[first, second, third, third], /lists 1 to 3 reads/],
      [[{ ...first, function: "crm.send_draft" }], /not a read of this connector sent by GET/],
      [[{ ...first, function: "other.get_chat" }], /not a read of this connector sent by GET/],
      [[{ ...first, url: "https://elsewhere.example" }], /needs function, arguments and show/],
      [[{ ...first, arguments: {} }], /argument chat_id of crm.get_chat is required/],
      [[{ ...first, arguments: { chat_id: { argument: "nope" } } }], /names an argument the function does not require/],
      [[{ ...first, arguments: { chat_id: { argument: "chat_id" }, more: { value: 1 } } }], /more is not an argument of the read/],
      [[second], /names no required value field of an earlier read/],
      [[{ ...first, show: { user: { ...show.user, optional: true } } }, second], /names no required value field of an earlier read/],
      [[first, { ...second, show }], /is the name of an earlier field/],
      [[{ ...first, require: [{ path: "is_group", equals: false }] }], /require lists/],
      [[{ ...first, require: undefined, show: {} }], /shows and checks nothing/],
      [[{ ...first, show: { user: { kind: "html", path: "a", label: "A" } } }], /needs kind/],
      [[{ ...first, show: { user: { kind: "list", path: "a", label: "A" } } }], /needs empty and filled/],
    ]
    for (const [reads, why] of cases) expect(problem(reads), String(why)).toMatch(why)
    expect(problem([first], { class: "write" })).toMatch(/for a sensitive function/)
    const costly = { ...definition, functions: definition.functions.map((fn) => (fn.name === "crm.get_chat" ? { ...fn, cost: { per: "request" as const } } : fn)) }
    expect(confirmReadsProblem(costly, chat)).toMatch(/without cost/)
    expect(() => registerConnectors([costly])).toThrow(/without cost/)
  })
})
