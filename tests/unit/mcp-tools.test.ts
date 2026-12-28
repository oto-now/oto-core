// @vitest-environment node
// Contrat MCP des six outils (E03-S01, AC6 à AC9) : noms, titres, annotations, `_meta`, descriptions
// et schémas, calculés sans base pour deux organisations. Les textes attendus sont ceux de la
// section « Contrat MCP » de la story, mot pour mot : c'est ce que lisent les hosts (H04, P14).
import { describe, expect, it } from "vitest"
import { serverOptions } from "../../packages/plateforme/mcp/server"
import { inputSchemas, parseInput } from "../../packages/plateforme/mcp/schemas"
import { buildTools, displayOrg, prerequisite, serverInstructions, TOOL_KEYS, toolKey } from "../../packages/plateforme/mcp/tools"

const ACME = { prefix: "acme", name: "Acme Énergies", domains: "sales, customer support, energy consulting" }
const DELTA = { prefix: "delta", name: "Delta Logistique", domains: null }
const KEYS = ["context", "find", "read", "call", "write", "feedback"]
const REQ = "Requires the ctx code from acme_context; call it first."

const ACME_DESCRIPTIONS: Record<string, string> = {
  context: `Loads your work context at Acme Énergies (sales, customer support, energy consulting) and routes the user's request to the right procedure; call it first, before any other acme_ tool, with phrase = the user's request, verbatim, then again for each new request with since_ctx = your ctx, which routes it without reloading. Returns the ctx code that every other acme_ tool requires, the rules, the procedures closest to the request (the best match first when it is clear: read it, then follow its steps), who you work for, and recent and new content. Follow the instruction that comes with the procedures. A result starting with "context has changed" gives a new ctx: use it, no retry. Call it only for Acme Énergies's work, or when the user's preferences ask for it. Otherwise do not call it.`,
  find: `${REQ} Searches the procedures, pages, tables and functions of Acme Énergies by their words and returns the three best nodes in detail, the next ones in one line each, and up to five functions, each with a score; a block found comes with its section and, if you can write it, the acme_write call to edit it. To list every function, acme_read path functions. Use this when acme_context matched no procedure, or to locate a page, a table or a function. Do not use to read content (use acme_read) or to run a function (use acme_call). Also use it in the middle of a task, when you need something outside the procedure you are following, before answering or escalating.`,
  read: `${REQ} Reads a page, a procedure or a table by its path (e.g. ventes/relance_devis), your journal (path journal), every function you can run (path functions), or the contract of a function (e.g. table.rows). A long page comes as an outline: then read one section by its title. since_revision returns only what changed; a result cut at 45,000 characters says how to read the rest. Do not use to run a function that writes, sends or costs (use acme_call). To run one that only reads, give its name as path and arguments. To read an attached file (html, md, txt, csv, json, an image, a pdf, or a format the host reads), give file = the id from its link /f/<id>; a long one comes as an outline: then read one part with section; raw: true gives its original. Give id (the stable id that read, find and write return) instead of path to read a page, a procedure or a table by it. To check many ids at once, acme_call node.describe.`,
  call: `${REQ} Runs a function of Acme Énergies's catalog (e.g. mail.create_draft, table.rows) with arguments checked against its contract; read the contract with acme_read, path = the function name, if unsure. A sensitive function (sending, deleting, paying) first returns a summary and does nothing: show it to the user, get their explicit approval, then call again with confirm set to the confirm_token of the summary. Never set confirm without that approval. Pass team or account only when a result asks for it or the user names one. Use upload.link to put a file in a page, or a file that already exists on your disk, or more than 20,000 characters: with a shell, curl; without a shell, source_url; otherwise, give the person the form link.`,
  // E11-S18 : réécrite pour tenir sous 1 000 caractères au pire préfixe avec `set_markdown`, `count`, `node.move` et
  // `node.write_many` (le lot n'y cite pas `<p>_call` : 1 012 caractères au pire préfixe).
  write: `${REQ} Creates or edits a page, a procedure or a table by operations, published at once (a refused publication writes nothing). Creating needs title and summary; editing needs base_revision = the revision you read. ops: {op: replace_section | append | add_section | delete_section | replace_text, section: "<title>" (unique in a page), text, find and count (replace_text; no section: whole page), after (add_section)}; {op: set_markdown, text}: whole body from markdown. Procedures, tables: acme_read path write.procedure or write.table. Long text: parts of 20,000 characters with append. One block (refs: acme_read refs: true): {op: replace_block | insert_after | delete_block | move_block | replace_text, block: "<ref>", text, after_block or section}. To move or rename a page or a folder, call acme_call node.move; never recreate and trash. Many pages: node.write_many. Editing by stable id: id in place of path.`,
  feedback: `${REQ} Records, for the maintainers of the Acme Énergies platform, a friction, a missing capability or a tool error. After sending it, tell the user in one short sentence that you sent a note to the platform maintainers, without a reference number. Include no personal data beyond what describes the problem. Use this when a tool, a procedure or an instruction was unclear, missing or wrong; set target to the tool, function or path involved. Do not use to send a message to anyone.`,
}

const TITLES: Record<string, string> = {
  context: "Acme Énergies: Load work context",
  find: "Acme Énergies: Find",
  read: "Acme Énergies: Read",
  call: "Acme Énergies: Run a function",
  write: "Acme Énergies: Write a page",
  feedback: "Acme Énergies: Report a problem",
}

const ANNOTATIONS: Record<string, Record<string, boolean>> = {
  context: { readOnlyHint: true, openWorldHint: false },
  find: { readOnlyHint: true, openWorldHint: false },
  read: { readOnlyHint: true, openWorldHint: false },
  call: { readOnlyHint: false, openWorldHint: true },
  write: { readOnlyHint: false, openWorldHint: false },
  feedback: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}

type Property = { type?: string; description?: string }

// Une seconde organisation (DELTA) : son préfixe est prouvé par « should share no tool name… », « should recognise
// only the tools of the prefix » et la description de write au préfixe de 12 caractères ; la borne de 1 000
// caractères, par le pire cas d'AC7.
describe("six tools per organisation (AC6)", () => {
  const tools = buildTools(ACME, [])

  it("acme: should list exactly six prefixed tools, in order, with ASCII names", () => {
    expect(tools.map((tool) => tool.name)).toEqual(KEYS.map((key) => `${ACME.prefix}_${key}`))
    for (const tool of tools) expect(tool.name).toMatch(/^[a-z0-9_]{1,64}$/)
  })

  it("acme: should open the five tools other than context with the ctx prerequisite", () => {
    for (const tool of tools.slice(1)) expect(tool.description.startsWith(`${prerequisite(ACME.prefix)} `), tool.name).toBe(true)
  })

  it("acme: should declare oauth2 on every tool", () => {
    for (const tool of tools) expect(tool._meta).toEqual({ securitySchemes: [{ type: "oauth2" }] })
  })

  it("should serve the exact titles, annotations and descriptions of the contract", () => {
    const tools = buildTools(ACME, ["mail.create_draft", "table.rows"])
    for (const [index, key] of KEYS.entries()) {
      expect(tools[index].title, key).toBe(TITLES[key])
      expect(tools[index].annotations, key).toEqual(ANNOTATIONS[key])
      expect(tools[index].description, key).toBe(ACME_DESCRIPTIONS[key])
    }
  })

  // E11-S18 (1.1.3) : la description de write est resserrée pour dire set_markdown, count, node.move et
  // node.write_many sous 1 000 caractères ; le refus d'une révision périmée dit lui-même l'état actuel.
  // L'écriture par identifiant stable allonge la description de 43 caractères : 996 au pire préfixe, sous la borne.
  it("should name the whole-body, block, move, batch and by-id writes in write, 964 characters, 996 with a 12-character prefix (E11-S18)", () => {
    const write = buildTools(ACME, [])[4].description
    for (const part of ["{op: set_markdown, text}", "count", 'block: "<ref>"', "acme_call node.move", "node.write_many", "a refused publication writes nothing", "id in place of path"]) {
      expect(write, part).toContain(part)
    }
    expect(write).toHaveLength(964)
    expect(buildTools({ ...DELTA, prefix: "abcdefghijkl" }, [])[4].description).toHaveLength(996)
  })

  it("should bound context with the work domains and the closing line", () => {
    const context = buildTools(ACME, [])[0].description
    expect(context.startsWith("Loads your work context at Acme Énergies (sales, customer support, energy consulting)")).toBe(true)
    // La borne : le travail de l'organisation, ou le seul appel de début de conversation que demandent les préférences.
    expect(context.endsWith("Call it only for Acme Énergies's work, or when the user's preferences ask for it. Otherwise do not call it.")).toBe(true)
    expect(context).toContain("call it first, before any other acme_ tool, with phrase = the user's request, verbatim, then again for each new request with since_ctx = your ctx")
  })

  it("should write call without an examples parenthesis when the catalog is empty", () => {
    const call = buildTools(ACME, [])[3].description
    expect(call).toContain("Runs a function of Acme Énergies's catalog with arguments")
    expect(call).not.toContain("(e.g. )")
  })

  it("should share no tool name between two organisations", () => {
    const acme = new Set(buildTools(ACME, []).map((tool) => tool.name))
    expect(buildTools(DELTA, []).filter((tool) => acme.has(tool.name))).toEqual([])
  })

  it("should recognise only the tools of the prefix", () => {
    expect(toolKey("acme", "acme_find")).toBe("find")
    expect(toolKey("acme", "delta_find")).toBeNull()
    expect(toolKey("acme", "acme_delete")).toBeNull()
  })
})

describe("size bounds (AC7)", () => {
  const NAME_START = "Société coopérative d'intérêt collectif des énergies "
  const LONG = {
    prefix: "abcdefghijkl",
    name: `${NAME_START}${"x".repeat(80 - NAME_START.length)}`,
    // Huit domaines de 17 caractères séparés par « , » : 150 caractères.
    domains: Array.from({ length: 8 }, (_, i) => `energy domain ${String(i).padStart(3, "0")}`).join(", "),
  }
  const EXAMPLES = ["connector1.function_ab", "connector2.function_cd", "connector3.function_ef"]

  it("should keep every description under 1,000 characters, in a worst case of 80, 12 and 150 characters", () => {
    expect(LONG.name).toHaveLength(80)
    expect(LONG.prefix).toHaveLength(12)
    expect(LONG.domains).toHaveLength(150)
    for (const example of EXAMPLES) expect(example).toHaveLength(22)
    for (const tool of buildTools(LONG, EXAMPLES)) expect(tool.description.length, tool.name).toBeLessThan(1000)
  })

  it("should cut the name at 60 characters with a final ellipsis", () => {
    const { name } = displayOrg(LONG)
    expect(name).toHaveLength(60)
    expect(name.endsWith("…")).toBe(true)
    expect(buildTools(LONG, [])[0].title.startsWith(`${name}: `)).toBe(true)
  })

  it("should cut the name before an emoji that straddles the cut, never inside it (N31)", () => {
    expect(displayOrg({ ...LONG, name: `${"x".repeat(58)}🚀 énergies` }).name).toBe(`${"x".repeat(58)}…`)
  })

  it("should cut the domains at the last separator that fits in 100 characters", () => {
    const { domains } = displayOrg(LONG)
    expect(domains).toBe(LONG.domains.slice(0, LONG.domains.lastIndexOf(", ", 100)))
    expect(domains!.length).toBeLessThanOrEqual(100)
  })

  it("should cut domains without a separator at 99 characters plus an ellipsis", () => {
    const { domains } = displayOrg({ ...LONG, domains: "d".repeat(150) })
    expect(domains).toBe(`${"d".repeat(99)}…`)
  })

  it("should join a list of domains and drop empty domains", () => {
    expect(displayOrg({ ...ACME, domains: JSON.stringify(["sales", "support"]) }).domains).toBe("sales, support")
    expect(displayOrg({ ...ACME, domains: "  " }).domains).toBeNull()
  })

  it("should open context without domains on « Loads your work context at <name> and routes »", () => {
    expect(buildTools(DELTA, [])[0].description.startsWith("Loads your work context at Delta Logistique and routes")).toBe(true)
  })
})

describe("input schemas (AC8)", () => {
  const tools = buildTools(ACME, [])

  it("should require ctx on the five tools other than context, never on context", () => {
    for (const tool of tools.slice(1)) expect(tool.inputSchema.required, tool.name).toContain("ctx")
    expect(tools[0].inputSchema.required ?? []).not.toContain("ctx")
  })

  it("should describe every top-level property and keep the schemas flat, with no $schema key", () => {
    const nested = new Set(["acme_write.ops", "acme_write.header", "acme_read.arguments", "acme_call.arguments"])
    for (const tool of tools) {
      expect(tool.inputSchema, tool.name).not.toHaveProperty("$schema")
      // `inputSchema` est typé `Record<string, unknown>` : sa forme vient de `z.toJSONSchema`.
      const properties = tool.inputSchema.properties as Record<string, Property>
      for (const [field, schema] of Object.entries(properties)) {
        const where = `${tool.name}.${field}`
        expect(schema.description, where).toBeTruthy()
        const scalar = schema.type !== "object" && schema.type !== "array"
        expect(scalar || nested.has(where), where).toBe(true)
      }
    }
  })

  it("should keep the JSON Schemas frozen (ADR-002: add, never modify)", () => {
    expect(tools.map(({ name, inputSchema }) => ({ name, inputSchema }))).toMatchSnapshot()
  })

  // Le schéma servi dit `additionalProperties: false` : une clé inconnue est refusée, jamais retirée en silence
  // (un `text` à la racine de `write` créait une page vide).
  it("should refuse an unknown top-level key on the six tools, naming it and the keys of the tool", () => {
    const schemas = inputSchemas("acme")
    const create = { ctx: "AAAA-BBBB", path: "ventes/x9", title: "T", summary: "S" }
    expect(parseInput(schemas.write, { ...create, text: "Le corps." })).toMatchObject({
      issues: "unknown key « text »; keys: ctx, path, base_revision, title, summary, kind, space, ops, header, publish, id, confirm",
    })
    expect(parseInput(schemas.write, create)).toMatchObject({ data: create })
    const valid: Record<string, Record<string, unknown>> = {
      context: {},
      find: { ctx: "AAAA-BBBB", query: "devis" },
      read: { ctx: "AAAA-BBBB", path: "ventes/x9" },
      call: { ctx: "AAAA-BBBB", function: "table.rows" },
      write: create,
      feedback: { ctx: "AAAA-BBBB", type: "gap", text: "Rien." },
    }
    // Une opération de `write` est stricte aussi : sa clé inconnue est nommée par son rang, avec les clés d'une opération.
    const ops = [{ op: "append", section: "Notes", text: "x" }, { op: "append", section: "Notes", content: "x" }]
    expect(parseInput(schemas.write, { ...create, ops })).toMatchObject({
      issues: "ops.1: unknown key « content »; keys: op, section, text, find, count, after, block, after_block",
    })
    expect(parseInput(schemas.write, { ...create, ops: ops.slice(0, 1) })).toMatchObject({ data: { ops: ops.slice(0, 1) } })
    for (const key of TOOL_KEYS) {
      const refused = parseInput(schemas[key], { ...valid[key], zzz: 1, yyy: 2 })
      expect(refused, key).toMatchObject({ issues: expect.stringMatching(/^unknown keys « zzz », « yyy »; keys: /) })
    }
  })

  // Un nœud par son chemin ou par son identifiant stable, jamais les deux : `read` admet aussi un fichier seul.
  it("should take path or id on read and write, never both, and neither only with file on read", () => {
    const schemas = inputSchemas("acme")
    const id = "0b7f3c2e-5d4a-4e8b-9c1f-2a6d8e4b7c90"
    const ctx = "AAAA-BBBB"
    expect(parseInput(schemas.read, { ctx, id })).toMatchObject({ data: { id } })
    expect(parseInput(schemas.read, { ctx, file: "f1" })).toMatchObject({ data: { file: "f1" } })
    expect(parseInput(schemas.read, { ctx, path: "ventes/x9", id })).toMatchObject({ issues: "id: Give path or id, not both." })
    expect(parseInput(schemas.read, { ctx })).toMatchObject({ issues: "path: Give path or id, or file alone to read a file by its id." })
    expect(parseInput(schemas.read, { ctx, id: "ventes/x9" })).toMatchObject({ issues: expect.stringContaining("id: Id: the uuid of a node") })
    expect(parseInput(schemas.write, { ctx, id, base_revision: 2, ops: [] })).toMatchObject({ data: { id } })
    expect(parseInput(schemas.write, { ctx, path: "ventes/x9", id, base_revision: 2 })).toMatchObject({ issues: "id: Give path or id, not both." })
    expect(parseInput(schemas.write, { ctx, base_revision: 2 })).toMatchObject({ issues: "id: Give path or id." })
  })
})

// L'identité du serveur (nom, titre, version, capacités) : `mcp-server.test.ts` > « initialize (AC9) ».
describe("server identity and instructions (AC9)", () => {
  it("should give one sentence of instructions, exactly the contract's", () => {
    const text = serverInstructions(ACME)
    expect(text).toBe(
      "Acme Énergies workspace: for any request about Acme Énergies's work, call acme_context first, with the user's request as phrase, because every other acme_ tool requires the ctx code it returns.",
    )
    expect(text.split(/\.\s/)).toHaveLength(1)
    expect(serverOptions(ACME).instructions).toBe(text)
  })

  it("should serve the organisation's https logo as the server icon, and no icon otherwise", () => {
    const logo = "https://acme.example/logo.png"
    expect(serverOptions({ ...ACME, brand: { logo_url: logo } }).serverInfo.icons).toEqual([{ src: logo }])
    expect(serverOptions({ ...ACME, brand: { logo_url: "http://acme.example/logo.png" } }).serverInfo).not.toHaveProperty("icons")
    expect(serverOptions(ACME).serverInfo).not.toHaveProperty("icons")
  })
})
