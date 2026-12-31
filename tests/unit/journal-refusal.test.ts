// @vitest-environment node
// La ligne d'un appel refusé avant que son entrée soit admise (`journal-refusal.ts`), sans base : à la porte des
// assistants par le vrai SDK, un outil après l'autre ; au contrôle d'une fonction, comme pour le serveur de l'hôte. Un
// faux texte, posé à chaque place où un appel mal formé peut le mettre, se cherche dans toute la ligne écrite.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { gmail, googleCalendar, googleDrive, googleSheets } from "@otomata_tech/connectors"
import type { McpDeps } from "../../packages/plateforme/mcp/server"
import { catalogFunctions } from "../../packages/plateforme/server/catalog/registry"
import { runCall, type CallTrace } from "../../packages/plateforme/server/calls"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import type { Identity } from "../../packages/plateforme/server/identity"
import { failedEntry, openedEntry } from "../../packages/plateforme/server/journal"
import { pagesTouched, writesInPage } from "../../packages/plateforme/server/journal-access"
import { hidesContent } from "../../packages/plateforme/server/journal-rows"
import { isOldRefusal, keepsRefusedContent, refusalOf } from "../../packages/plateforme/server/journal-refusal"
import { connectDeps } from "../helpers/mcp"

vi.mock("../../packages/plateforme/server/ctx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/ctx")>()),
  requireCtx: vi.fn(async (_db: unknown, _identity: unknown, code: unknown) => {
    const { PlatformError } = await import("../../packages/plateforme/server/errors")
    if (code !== "AAAA-BBBB") throw new PlatformError("ctx_missing", "Missing or unknown ctx.")
    return { code: "AAAA-BBBB", host: null }
  }),
}))
vi.mock("../../packages/plateforme/server/pseudonym/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/pseudonym/service")>()),
  pseudonymizationFor: vi.fn(async () => ({ gate: null, entry: async () => null })),
}))
vi.mock("../../packages/plateforme/server/private-connectors/served", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/private-connectors/served")>()),
  servedPrivateConnectors: vi.fn(async () => []),
}))

const ORG = { id: "org-1", slug: "acme", name: "Acme", prefix: "acme", brand: {}, domains: "sales" }
const IDENTITY: Identity = {
  org: ORG,
  user: { id: "user-1", email: "claire@example.test", name: "Claire Morel" },
  member: { role: "member", profile: {} },
  teams: [],
  isStaff: false,
  viaGrant: false,
  hasOpenGrant: false,
}
const untouchable = new Proxy({}, { get: () => { throw new Error("database touched") } }) as unknown as PlatformDb
const ACTIVE = new Set(["gmail", "google_calendar", "google_drive", "google_sheets"])

/** Le faux texte : une phrase, son début court, et la même coupée au milieu d'un emoji. */
const TEXT = "Dupont quitte la société"
const WORDS = /dupont|quitte|société/i
const CTX = "AAAA-BBBB"

const member = (extra: Partial<McpDeps> = {}) => {
  const deps = { db: untouchable, org: ORG, caller: { kind: "member", identity: IDENTITY }, userAgent: "unit-test", journal: [], activeConnectors: async () => ACTIVE, adoptedConnectors: async () => ACTIVE, origin: "https://acme.test", ...extra }
  return connectDeps(deps as unknown as McpDeps)
}

beforeAll(() => registerConnectors([gmail.connector, googleCalendar.connector, googleDrive.connector, googleSheets.connector]))
afterAll(() => registerConnectors([]))

describe("a call refused at the assistants' door", () => {
  const event = { calendar_id: TEXT, summary: TEXT, start: { dateTime: TEXT }, attendees: [TEXT] }
  it.each<[string, string, Record<string, unknown>]>([
    ["call: the plain name of a function that engages", "acme_call", { function: "google_calendar.create_event", arguments: event }],
    ["call: a misspelt function", "acme_call", { function: "google_sheets.append_row", arguments: { values: [[TEXT]] } }],
    ["call: a sentence as the function", "acme_call", { function: `envoie : ${TEXT}`, arguments: {} }],
    ["call: a missing argument", "acme_call", { function: "google_calendar_act.create_event", arguments: { summary: TEXT } }],
    ["call: a misnamed argument, and a text as its name", "acme_call", { function: "google_calendar_act.create_event", arguments: { ...event, title: TEXT, [TEXT]: true } }],
    ["call: a field beside arguments", "acme_call", { function: "gmail.search", q: TEXT }],
    ["call: an object as the account, a sentence as the team", "acme_call", { function: "gmail.search", account: { body: TEXT }, team: TEXT, arguments: {} }],
    ["call: arguments as a text", "acme_call", { function: "gmail.search", arguments: TEXT }],
    ["call: an unknown conversation code", "acme_call", { ctx: "ZZZZ-ZZZZ", function: "gmail.search", arguments: { query: TEXT } }],
    ["call: a sentence as the code", "acme_call", { ctx: TEXT, function: "gmail.search", arguments: { query: TEXT } }],
    ["call: a long text, cut", "acme_call", { function: "gmail.create_draft", arguments: { text: `${TEXT} `.repeat(400) } }],
    ["call: a text cut inside an emoji", "acme_call", { function: "gmail.create_draft", arguments: { text: `${TEXT}\ud83d` } }],
    ["read: an argument beside the path", "acme_read", { path: "gmail.search", query: TEXT }],
    ["read: a function field", "acme_read", { function: "gmail.search", q: TEXT }],
    ["read: a function that writes", "acme_read", { path: "google_sheets.append_rows", arguments: { values: [[TEXT]] } }],
    ["read: a sentence as the path of a run", "acme_read", { path: TEXT, arguments: { query: TEXT } }],
    ["write: a function field", "acme_write", { function: "gmail.create_draft", body: TEXT }],
    ["write: a bad operation", "acme_write", { path: "ventes/notes", ops: [{ op: "bogus", text: TEXT }] }],
    ["find: a misnamed request", "acme_find", { q: TEXT }],
    ["context: a misnamed request", "acme_context", { question: TEXT }],
    ["feedback: a bad type", "acme_feedback", { type: "bogus", text: TEXT }],
    ["an unknown tool", "acme_send", { body: TEXT }],
    ["a sentence as the tool", `acme ${TEXT}`, { body: TEXT }],
  ])("should write none of the content: %s", async (_case, tool, args) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const session = await member()
    const sent = tool === "acme_context" || "ctx" in args ? args : { ctx: CTX, ...args }
    const refused = await session.callNamed(tool, sent)
    expect(refused.isError).toBe(true)
    expect(session.journal).toHaveLength(1)
    const [line] = session.journal
    expect(JSON.stringify(line)).not.toMatch(WORDS)
    expect(line).toMatchObject({ is_error: true, org_id: "org-1", user_id: "user-1", args_chars: expect.any(Number), args: { _refusal: "before" } })
  })

  it.each<[string, string, Record<string, unknown>]>([
    ["read: a sentence as the path", "acme_read", { path: TEXT }],
    ["read: a sentence as the section", "acme_read", { path: "journal", section: TEXT }],
  ])("should write none of the content once the schema has accepted it: %s", async (_case, tool, args) => {
    const session = await member()
    expect((await session.callNamed(tool, { ctx: CTX, ...args })).isError).toBe(true)
    expect(JSON.stringify(session.journal)).not.toMatch(WORDS)
    expect(session.journal[0]).toMatchObject({ is_error: true, args: { ctx: CTX, _refusal: "after" } })
  })

  it("should not keep a key given as an account, nor a tool that nothing serves", async () => {
    const key = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_")
    const session = await member()
    await session.call("call", { ctx: CTX, function: "gmail.search", account: key, arguments: { q: "x" } })
    await session.callNamed("dupont", { ctx: CTX })
    expect(JSON.stringify(session.journal)).not.toContain(key)
    expect(session.journal[1]).toMatchObject({ tool: "[unreadable]", error: "not_found: Refused before its arguments were accepted." })
  })

  it("should not keep the address of an unknown resource", async () => {
    const session = await member({ widgets: true })
    await expect(session.client.readResource({ uri: `ui://${encodeURIComponent("x")}/Dupont quitte` })).rejects.toThrow()
    expect(JSON.stringify(session.journal)).not.toMatch(WORDS)
    expect(session.journal[0]).toMatchObject({ method: "resources/read", is_error: true, args: { uri: "[withheld]", _refusal: "before" }, error: "not_found: Unknown resource." })
  })

  it("should still say what was asked and which declared fields were wrong", async () => {
    const session = await member()
    await session.call("call", { ctx: CTX, function: "google_calendar_act.create_event", arguments: { summary: TEXT, titre: TEXT } })
    expect(session.journal[0]).toMatchObject({
      tool: "acme_call",
      target: "google_calendar_act.create_event",
      ctx: CTX,
      args: { ctx: CTX, function: "google_calendar_act.create_event", arguments: { summary: "[withheld]", "[unknown]": "[withheld]" } },
      error: expect.stringMatching(/^invalid_arguments: Invalid arguments: .*calendar_id/),
    })
  })
})

describe("a call refused by a function, for the host's server and a background job", () => {
  const run = async (fn: string, args: Record<string, unknown>, refusal: boolean) => {
    const trace: CallTrace = refusal ? { refusal: refusalOf({ function: fn, arguments: args }, ["function", "arguments"], fn) } : {}
    const entry = openedEntry(IDENTITY, { method: "api", params: { function: fn, arguments: args }, userAgent: null })
    const deps = { functions: catalogFunctions(), db: untouchable, identity: IDENTITY, ctxCode: null, origin: "https://acme.test", activeConnectors: async () => ACTIVE, trace }
    const failure = (await runCall(deps, { function: fn, arguments: args }).then(() => null, (error: unknown) => error)) as { code: string; message: string }
    failedEntry(entry, { code: failure.code, message: `${failure.message} (${TEXT})` }, { ctx: null, host: null, resultChars: 0, trace })
    return entry
  }

  it("should write none of the content of a call of the host's server", async () => {
    const line = await run("google_calendar.create_event", { summary: TEXT }, true)
    expect(JSON.stringify(line)).not.toMatch(WORDS)
  })

  it("should take the longest value first, and a half emoji as it is written, out of the message of a job", async () => {
    // Sans ligne construite (un travail n'écrit pas d'arguments), les valeurs se retirent du message.
    const line = await run("google_calendar_act.create_event", { summary: "Dupont", description: TEXT, location: "Dupont\ud83d" }, false)
    expect(JSON.stringify(line)).not.toMatch(WORDS)
  })
})

describe("a refused line written before the rule", () => {
  it("should be told apart by its missing mark only, a served line never", () => {
    expect(isOldRefusal({ is_error: true }, { function: "gmail.search" })).toBe(true)
    expect(isOldRefusal({ is_error: true }, null)).toBe(true)
    expect(isOldRefusal({ is_error: true }, { arguments: { _refusal: "before" } })).toBe(true)
    expect(isOldRefusal({ is_error: true }, { _refusal: "after" })).toBe(false)
    expect(isOldRefusal({ is_error: false }, { function: "gmail.search" })).toBe(false)
  })
})

describe("a line read by someone else than its author", () => {
  const ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"
  const cut = (head: string) => ({ _truncated: true, head })

  it("should keep the content of a refusal to its author unless the line was built", () => {
    expect(["before", "after", "kept", undefined].map((mark) => keepsRefusedContent({ is_error: true }, { _refusal: mark }))).toEqual([false, false, true, true])
    expect(keepsRefusedContent({ is_error: false }, {})).toBe(false)
  })

  it.each<[string, { tool?: string; target: string; is_error: boolean }, unknown, boolean]>([
    ["an edited comment", { target: "comment.edit", is_error: false }, { arguments: { comment: ID, text: TEXT } }, true],
    ["the same by its former name", { target: "comment_act.edit", is_error: false }, { arguments: { comment: ID, text: TEXT } }, true],
    ["a comment that names its page", { target: "comment.add", is_error: false }, { arguments: { path: "ventes/a", text: TEXT } }, false],
    ["cut arguments that name their table", { target: "table.write", is_error: false }, cut('{"function":"table.write","arguments":{"table":"ventes/t","rows":['), false],
    ["cut arguments that do not", { target: "table.write", is_error: false }, cut('{"function":"table.write","arguments":{"rows":['), true],
    ["cut arguments with a column named path", { target: "table.write", is_error: false }, cut('{"function":"table.write","arguments":{"rows":[{"set":{"path":"ventes/t"}}],"note":"'), true],
    ["cut arguments run by read", { target: "table.rows", is_error: false }, cut('{"path":"table.rows","arguments":{"q":"'), true],
    ["several pages, cut", { target: "node.write_many", is_error: false }, cut('{"arguments":{"pages":[{"path":"ventes/a","ops":['), true],
    ["cut arguments of a third party", { target: "gmail.create_draft", is_error: false }, cut('{"arguments":{"text":"'), true],
    ["a call of a third party", { target: "gmail.search", is_error: false }, { arguments: { query: TEXT } }, true],
    ["a built refusal of a third party", { target: "gmail.search", is_error: true }, { _refusal: "before" }, false],
    ["the mail of the package", { target: "mail_act.send_draft", is_error: false }, { arguments: {} }, true],
    ["a function of the package without content", { target: "member.list", is_error: false }, { arguments: {} }, false],
    ["a cut page: the target names it", { tool: "write", target: "ventes/a", is_error: false }, cut('{"ops":['), false],
    ["a built refusal, without any content", { target: "comment.edit", is_error: true }, { _refusal: "after" }, false],
    ["a built refusal of a table", { target: "table.write", is_error: true }, { _refusal: "after" }, false],
    ["a refusal that keeps its content", { target: "table.write", is_error: true }, { arguments: { table: "ventes/t" }, _refusal: "kept" }, true],
  ])("should be hidden or not: %s", (_case, call, args, hidden) => {
    const line = { user_id: "lea", ...call }
    // Un contenu gardé, ou une page que rien ne dit ; une page nommée se juge ensuite sur les droits du lecteur, en base.
    expect(hidesContent({ userId: "ada", handle: "ada" }, line, args) || pagesTouched({ tool: "call", ...line, args }) === null).toBe(hidden)
    expect(hidesContent({ userId: "lea", handle: "lea" }, line, args)).toBe(false)
  })
})

describe("the calls whose content is what they write in a page", () => {
  const CONTENT = ["citation", "comment", "file", "node", "table", "upload"]
  it("should name every one of them: a new function counts as writing until it is said not to", () => {
    const writing = catalogFunctions().filter((fn) => fn.origin === "paquet" && CONTENT.includes(fn.connector) && writesInPage({ tool: "call", target: fn.name, is_error: false }))
    expect(writing.map((fn) => fn.name).sort()).toEqual(["file.keep", "node.import_tree", "node.write_many", "table.claim", "table.delete_rows", "table.import", "table.release", "table.write", "upload.link"])
    expect(writesInPage({ tool: "call", target: "node.removed_since", is_error: false })).toBe(true)
  })

  it.each([
    ["write", "ventes/a", false, true],
    ["write", "ventes/a", true, false],
    ["read", "ventes/a", false, false],
    ["call", "member.list", false, false],
  ])("should judge the tool %s on %s, refused %s: %s", (tool, target, is_error, writes) => {
    expect(writesInPage({ tool, target, is_error })).toBe(writes)
  })
})
