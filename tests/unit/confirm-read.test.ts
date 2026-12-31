// @vitest-environment node
// Ce qu'une fonction décrite lit avant de demander l'accord, sans base : un message de courrier mis en lignes, entier ou
// refusé (`confirm-mail.ts`) ; la durée de toutes les lectures ; et la déclaration, contrôlée (`confirm-read.ts`). Le
// parcours par `call`, contre un faux service local, est joué dans `tests/integration/confirmation-relue.test.ts`.
import { afterEach, describe, expect, it, vi } from "vitest"
import { compileJsonArguments } from "../../packages/plateforme/server/catalog/arguments"
import { HtmlBudget } from "../../packages/plateforme/server/connectors/confirm-html-page"
import { mailLines as linesOf } from "../../packages/plateforme/server/connectors/confirm-mail"
import { CONFIRM_READS_MS, confirmReadsProblem, readBeforeConfirm } from "../../packages/plateforme/server/connectors/confirm-read"
import { functionApi } from "../../packages/plateforme/server/connectors/catalog-function"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionCost, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { PreparedFunction } from "../../packages/plateforme/server/connectors/engine"
import { keylessCall } from "../../packages/plateforme/server/connectors/keyless"
import type { Identity } from "../../packages/plateforme/server/identity"
import { draftPayload, LISTED_SHOWS, readingConnector, textPart, type MailPart } from "../factories/confirm-reads"

afterEach(() => {
  vi.useRealTimers()
  registerConnectors([])
})

const mailLines = (message: unknown) => linesOf(message, new HtmlBudget())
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
      "Text of the HTML version, which most readers display:", "```text", "Pay 200 €!\nhiddenhere 1 < 2", "```",
      "Addresses in the HTML version:", "```text", "https://pay.example.invalid/?a=1&b=2", "```",
      "Comments in the HTML version, sent but never displayed: 1",
    ])
    // Un bloc qui ne se ferme pas ne fait rien disparaître.
    expect(mailLines(alone(textPart("text/html", "Hi <style>never closed"))).join("\n")).toContain("never closed")
  })

  it("should show every address of the HTML version, whatever the text displays", () => {
    const addresses = (html: string) => {
      const lines = mailLines(alone(textPart("text/html", html)))
      const at = lines.indexOf("Addresses in the HTML version:")
      return at < 0 ? [] : lines[at + 2].split("\n")
    }
    const cases: [string, string, string[]][] = [
      ["a link whose text is an address", '<a href="https://b.example/x">https://b.example/x and https://a.example</a>', ["https://b.example/x"]],
      ["href, unquoted, in capitals, over two lines", "<A\nHREF=https://a.example/?a=1&amp;b=2>x</A>", ["https://a.example/?a=1&b=2"]],
      ["href, > in an earlier attribute", '<a title="1 > 0" href="https://a.example">x</a>', ["https://a.example"]],
      ["href, broken by white space", '<a href=" https://a.exa\n\tmple ">x</a>', ["https://a.example"]],
      ["src", '<img src="https://a.example/i.png">', ["https://a.example/i.png"]],
      ["action and formaction", '<form action="https://a.example"><button formaction="https://b.example">x</button></form>', ["https://a.example", "https://b.example"]],
      ["background", '<table background="https://a.example"><td background="https://b.example">x</table>', ["https://a.example", "https://b.example"]],
      ["srcset", '<img srcset="https://a.example/1,2.png 1x, https://b.example/i.png 2x,https://c.example">', ["https://a.example/1,2.png", "https://b.example/i.png", "https://c.example"]],
      ["url() in an attribute", `<p style="background:url( 'https://a.example/(1)' ), URL(https://b.example)">x</p>`, ["https://a.example/(1)", "https://b.example"]],
      ["url() in a style, comments apart", '<style>/* url(https://no.example) */ p{background:u\\72l("https://a.example/\\69")} @import "https://b.example";</style>', ["https://a.example/i", "https://b.example"]],
      ["a vector image", '<svg><a xlink:href="https://a.example"><rect fill="url(https://b.example)"/></a></svg>', ["https://a.example", "https://b.example"]],
      ["a refresh and a template", '<meta http-equiv="Refresh" content="0;url=https://a.example"><template><a href="https://b.example">x</a></template>', ["0;url=https://a.example", "https://b.example"]],
      ["the same address twice", '<a href="https://a.example">x</a><a href="https://a.example">y</a>', ["https://a.example"]],
      ["no address", "<p>https://a.example</p>", []],
    ]
    for (const [name, html, expected] of cases) expect(addresses(html), name).toEqual(expected)
  })

  it("should show the texts of images and fields, and end a comment where a browser ends it", () => {
    const shown = (html: string) => mailLines(alone(textPart("text/html", html))).slice(6).join("\n")
    expect(shown('<img alt="Sale &amp; more"><input value="Pay now"><button value="1">Go</button>')).toBe(
      ["Text of the HTML version, which most readers display:", "```text", "Go", "```", "Texts of images, links and fields in the HTML version:", "```text", "Sale & more\nPay now\n1", "```"].join("\n"),
    )
    for (const end of ["-->", "--!>"]) expect(shown(`a<!-- note ${end}<b>b</b>`), end).toContain("\nab\n")
    expect(shown("a<!-->b")).toContain("\nab\n")
    // Une page sans texte le dit, quoi que dise l'autre version.
    expect(mailLines(alone(textPart("text/plain", "Hello"), textPart("text/html", '<img src="cid:1">')))).toContain("Text of the HTML version, which most readers display: none")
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

  it("should take a declared 404 for an empty list, and stop on any other failure", async () => {
    const connector = readingConnector("crm")
    const [, send] = connector.functions
    const target = connector.functions[5]
    const read = send.confirm?.reads?.[2]
    if (!read) throw new Error("no read declared")
    const view = connector as PreparedFunction["connector"]
    const api = functionApi(view, target)
    const history = async (status: number, body: unknown, errors: PreparedFunction["api"]["errors"] = api.errors, declared = true) => {
      const prepared: PreparedFunction = { connector: view, fn: target, api: { ...api, errors }, address: { template: "https://crm.example.test/v2" }, auth: { kind: "none" }, cursorArgument: null }
      const call = { ...keylessCall({ org: { id: "o" } } as Identity), fetcher: async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }) }
      const one = { read: { ...read, arguments: { user_id: { value: "u-1" } }, notFound: declared ? ("empty" as const) : undefined }, prepared, schema: compileJsonArguments(target.schema) }
      return (await readBeforeConfirm(send, [one], call, {})).text
    }
    const none = "Earlier conversation: none, this is the first message to this contact"
    expect(await history(404, {})).toContain(none)
    expect(await history(404, {}, [{ status: 404, code: "not_found", message: "No such chat." }])).toContain(none)
    expect(await history(200, { data: [] })).toContain(none)
    const failed = { details: { reason: "confirm_read_failed" } }
    await expect(history(404, {}, api.errors, false)).rejects.toMatchObject(failed)
    for (const status of [400, 401, 403, 410, 500, 503]) await expect(history(status, {}), String(status)).rejects.toMatchObject(failed)
    // Un 404 que son corps nomme, ou qui marque le compte, garde son sens.
    const named = { status: 404, code: "not_found" as const, message: "Unknown workspace.", refusal: "unknown_workspace", body: (answer: unknown) => (answer as { error?: string }).error === "workspace" }
    await expect(history(404, { error: "workspace" }, [named])).rejects.toThrow("Unknown workspace.")
    expect(await history(404, { error: "chat" }, [named])).toContain(none)
    await expect(history(404, {}, [{ status: 404, code: "credential_rejected", message: "Key refused." }])).rejects.toThrow("Key refused.")
  })

  it("should show a list of objects line by line, and a text whole", async () => {
    const connector = readingConnector("crm")
    const view = connector as PreparedFunction["connector"]
    const [send, , target] = connector.functions
    const prepared: PreparedFunction = { connector: view, fn: target, api: functionApi(view, target), address: { template: "https://crm.example.test/v2" }, auth: { kind: "none" }, cursorArgument: null }
    const shown = async (what: keyof typeof LISTED_SHOWS, body: unknown) => {
      const call = { ...keylessCall({ org: { id: "o" } } as Identity), fetcher: async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }) }
      const read = { function: target.name, arguments: { draft_id: { argument: "draft_id" }, format: { value: "full" } }, show: LISTED_SHOWS[what] }
      return (await readBeforeConfirm(send, [{ read, prepared, schema: compileJsonArguments(target.schema) }], call, { draft_id: "d-1" })).text.split("\n").slice(3)
    }
    // Les exemples de la documentation publique de Microsoft Graph.
    const megan = { emailAddress: { name: "Megan Bowen", address: "MeganB@contoso.com" } }
    const message = { toRecipients: [megan], ccRecipients: [], bccRecipients: [], body: { contentType: "html", content: '<p>Hello</p><a href="https://a.example">https://a.example</a>' } }
    expect(await shown("message", message)).toEqual([
      "To (1):", "- Megan Bowen, MeganB@contoso.com", "Cc: none", "Bcc: none",
      "Text:", "```text", "Hello", "https://a.example", "```", "Addresses in the HTML version:", "```text", "https://a.example", "```",
    ])
    const guest = { type: "required", emailAddress: { name: "Irvin Sayers", address: "IrvinS@contoso.com" } }
    expect(await shown("event", { attendees: [guest], note: "a <b>\nb" })).toEqual(["Guests (1):", "- Irvin Sayers, IrvinS@contoso.com, required", "Note:", "```text", "a <b>", "b", "```"])
    const file = { name: "quote.pdf", contentType: "application/pdf", size: 99, isInline: false }
    expect(await shown("attachments", { value: [file, { name: "note" }] })).toEqual(["Attachments (2):", "- quote.pdf, application/pdf, 99, false", "- note, (contentType not given), (size not given), (isInline not given)"])
    // Une valeur tient sur sa ligne et dans son champ ; un texte vide se dit, un champ facultatif absent aussi.
    const twisted = { emailAddress: { name: "Ada, boss@contoso.com\n- x", address: "ada@contoso.com" } }
    expect(await shown("message", { toRecipients: [twisted], ccRecipients: [], body: { content: "" } })).toEqual(["To (1):", '- "Ada, boss@contoso.com / - x", ada@contoso.com', "Cc: none", "Bcc: not given by the service", "Text: none"])
    expect(await shown("event", { attendees: [], note: " " })).toEqual(["Guests: none", "Note: none"])
    const cases: [keyof typeof LISTED_SHOWS, unknown, RegExp][] = [
      ["attachments", { value: [file], "@odata.nextLink": "https://next.example" }, /Attachments could not be shown whole: the service gave only a part of the list/],
      ["attachments", { value: [], "@odata.nextLink": "https://next.example" }, /only a part of the list/],
      ["attachments", { value: [file, { id: "a-2" }] }, /has none of the fields to show/],
      ["attachments", { value: ["quote.pdf"] }, /a line of the list is not an object/],
      ["attachments", { value: [{ ...file, name: { first: "x" } }] }, /not a simple value/],
      ["attachments", { value: { 0: file } }, /it is not a list/],
      ["attachments", {}, /the service did not give Attachments/],
      ["message", { ...message, body: { content: { x: 1 } } }, /Text could not be shown whole: it is not a text/],
      ["message", { ...message, body: {} }, /the service did not give Text/],
    ]
    for (const [what, body, why] of cases) await expect(shown(what, body), String(why)).rejects.toThrow(why)
  })

  it("should refuse a declaration it would not run as written", () => {
    const definition = readingConnector("crm")
    const chat = definition.functions[1]
    const [first, second, third] = chat.confirm?.reads ?? []
    const problem = (reads: unknown, fn: Partial<ConnectorFunctionDefinition> = {}) =>
      confirmReadsProblem(definition, { ...chat, ...fn, confirm: { summary: "S", reads } } as unknown as ConnectorFunctionDefinition)
    expect(definition.functions.map((fn) => confirmReadsProblem(definition, fn))).toEqual(definition.functions.map(() => null))
    expect(problem([first, second, { ...third, notFound: "empty" }])).toBeNull()
    for (const listed of Object.values(LISTED_SHOWS)) expect(problem([{ ...first, show: listed }])).toBeNull()
    const byArgument = { ...third, arguments: { user_id: { argument: "chat_id" } }, notFound: "empty" }
    expect(problem([first, byArgument])).toBeNull()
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
      [[{ ...first, require: null }], /require lists/],
      [[{ ...first, require: undefined, show: {} }], /shows and checks nothing/],
      [[{ ...first, require: [{ path: "phone", equals: "1", sameNumberAs: "chat_id", message: "No." }] }], /never both/],
      [[{ ...first, require: [{ path: "phone", message: "No." }] }], /require lists/],
      [[{ ...first, require: [{ path: "phone", sameNumberAs: "chat_id" }] }], /require lists/],
      [[{ ...first, require: [{ path: "phone", sameNumberAs: "nope", message: "No." }] }], /sameNumberAs "nope" must be a required text argument/],
      [[{ ...first, require: [{ path: "phone", sameNumberAs: 3, message: "No." }] }], /sameNumberAs 3 must be a required text argument/],
      [[{ ...first, show: { user: { kind: "html", path: "a", label: "A" } } }], /needs kind/],
      [[{ ...first, show: { user: { kind: "list", path: "a", label: "A" } } }], /needs empty and filled/],
      [[{ ...first, show: { user: { kind: "rows", path: "a", label: "A" } } }], /needs fields, 1 to 10 different paths/],
      [[{ ...first, show: { user: { kind: "rows", path: "a", label: "A", fields: ["b", "b"] } } }], /needs fields, 1 to 10 different paths/],
      [[{ ...first, show: { user: { kind: "rows", path: "a", label: "A", fields: ["b"], more: true } } }], /more is the key/],
      [[{ ...first, show: { user: { kind: "value", path: "a", label: "A", html: true } } }], /no key of another kind/],
      [[{ ...first, show: { user: { kind: "text", path: "a", label: "A", html: false } } }], /html is true or absent/],
      [[{ ...first, show: { user: { kind: "text", path: "a", label: "A" } } }, second], /names no required value field/],
      [[{ ...first, notFound: "empty" }], /notFound is "empty", for a read that shows lists only/],
      [[byArgument], /notFound follows a read that found the same object/],
      [[first, second, { ...third, notFound: true }], /notFound is "empty"/],
      [[first, second, { ...third, notFound: "empty", require: first.require }], /shows lists only and checks nothing/],
    ]
    for (const [reads, why] of cases) expect(problem(reads), String(why)).toMatch(why)
    expect(problem([first], { class: "write" })).toMatch(/for a sensitive function/)
    const costing = (cost: ConnectorFunctionCost) => ({ ...definition, functions: definition.functions.map((fn) => (fn.name === "crm.get_chat" ? { ...fn, cost } : fn)) })
    // Un coût qui ne fait que compter l'appel est admis ; tout ce qui se facture ne l'est pas.
    expect(confirmReadsProblem(costing({ per: "request" }), chat)).toBeNull()
    expect(() => registerConnectors([costing({ per: "request" })])).not.toThrow()
    const billed: ConnectorFunctionCost[] = [
      { per: "request", unit: "credits" },
      { per: "request", unit: "credits", quantity: 2 },
      { per: "request", units: [{ unit: "input_tokens", worst: 10 }] },
      { per: "page" },
      { per: "page", unit: "credits" },
      { per: "item", items: "ids", unit: "credits" },
    ]
    for (const cost of billed) expect(confirmReadsProblem(costing(cost), chat), JSON.stringify(cost)).toMatch(/without billed cost/)
    expect(() => registerConnectors([costing({ per: "request", unit: "credits" })])).toThrow(/without billed cost/)
  })
})
