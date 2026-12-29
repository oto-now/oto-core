// @vitest-environment node
// La lecture des `.md` et des CSV d'un import : elle rend la main aux autres requêtes, se borne à ce qu'une page ou un
// tableau peut porter et le dit avec quoi faire, et lit par morceaux exactement ce qu'elle lirait d'un tenant. Sans lui, une
// longue lecture ne se partagerait pas avec les autres requêtes.
import { strToU8, zipSync } from "fflate"
import { describe, expect, it } from "vitest"
import { columnNames, CSV_SEPARATORS, CsvReader, parseCsv } from "../../packages/plateforme/schemas/csv"
import { parseMarkdown, parseMarkdownSteps } from "../../packages/plateforme/server/nodes/markdown-parse"
import { Pace } from "../../packages/plateforme/server/pace"
import { inferredHeader } from "../../packages/plateforme/server/tables/import"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { rewriteLinks } from "../../packages/plateforme/server/transfer/links"

const SOURCE = 24_000_000
/** L'attente admise d'une autre tâche, large pour une machine chargée. */
const WAIT_MS = 1_000

const filled = (motif: string, size = SOURCE): Uint8Array => new Uint8Array(Buffer.alloc(size - (size % Buffer.byteLength(motif)), motif))
const nested = (one: (depth: number) => string): string => Array.from({ length: 200 }, (_, depth) => one(depth)).join("")

/** Ce que rend `work`, et la plus longue attente d'une autre tâche du processus pendant ce temps. */
async function besideOthers<T>(work: () => Promise<T>): Promise<{ result: T | Error; waited: number }> {
  let waited = 0
  let last = performance.now()
  const timer = setInterval(() => {
    waited = Math.max(waited, performance.now() - last)
    last = performance.now()
  }, 5)
  const result = await work().catch((error: Error) => error)
  await new Promise((resolve) => setTimeout(resolve, 10))
  clearInterval(timer)
  return { result, waited }
}

const TOO_LONG = "more than 1,000,000 characters; a page holds at most 300,000 characters: split it into several files"

describe("a page over what a page holds", () => {
  it.each([
    ["\n"],
    ["- a\n"],
    [nested((depth) => `${"  ".repeat(depth)}- a\n`)],
    [nested((depth) => `${"> ".repeat(depth + 1)}a\n`)],
    ["| a | b |\n| --- | --- |\n| 1 | 2 |\n\n"],
    ["[[a [b](c ![d"],
    ["**a _b ~~c `d "],
    ["a\n\n"],
    ["a"],
  ])("should be refused alone while others are served (%#)", async (motif) => {
    const source = filled(motif)
    const { result, waited } = await besideOthers(() => importPlan("md", source, "note.md"))
    expect(result).toMatchObject({ nodes: [{ path: "note", kind: "page", markdown: "", refusal: TOO_LONG }] })
    expect(waited).toBeLessThan(WAIT_MS)
  })

  it("should be refused on its number of lines, and leave the other files of a zip as they are", async () => {
    const zip = zipSync({ "a/longue.md": filled("a\n", 200_002), "a/b.md": strToU8("# Un\n\nUn texte."), "a/c.csv": strToU8("nom;ville\nAda;Valbrune") })
    const { nodes } = await importPlan("zip", zip, "a.zip")
    expect(nodes.map(({ path, title, markdown, csv, refusal }) => ({ path, title, markdown, csv, refusal }))).toEqual([
      { path: "a", title: "a", markdown: "" },
      { path: "a/b", title: "Un", markdown: "Un texte." },
      { path: "a/c", title: "c", markdown: "", csv: { headers: ["nom", "ville"], rows: [["Ada", "Valbrune"]] } },
      expect.objectContaining({ path: "a/longue", markdown: "", refusal: "too many lines; a page holds at most 300,000 characters: split it into several files" }),
    ])
  })
})

describe("a source over what an import reads", () => {
  const copies = (count: number, name: string, content: Uint8Array) => zipSync(Object.fromEntries(Array.from({ length: count }, (_, index) => [`${index}_${name}`, content])))

  it.each([
    ["lines of its .md files", () => copies(23, "p.md", filled("a\n", 180_000)), "The .md files of the source hold more than 2,000,000 lines: split it."],
    ["cells of its .csv files", () => copies(11, "t.csv", strToU8(`${"a,".repeat(99)}a\n`.repeat(5_000))), "The .csv files of the source hold more than 5,000,000 cells: split it."],
  ])("should be refused whole: %s", async (_, source, message) => {
    const zip = source()
    const { result, waited } = await besideOthers(() => importPlan("zip", zip, "a.zip"))
    expect(result).toMatchObject({ code: "too_large", message: expect.stringContaining(message) })
    expect(waited).toBeLessThan(WAIT_MS)
  })
})

describe("a CSV over what a table holds", () => {
  it.each([
    ["lines", "a,b\n", "5,999,999 lines; 5,000 at most per import: split it into several files, each starting with the header line"],
    ["columns", ",", "24,000,001 columns; 100 at most: keep only the columns the table needs, or split it into several files"],
    ["characters of a cell", "a", "line 1: a cell of more than 10,000 characters; 10,000 at most: shorten it, a long text belongs in a page"],
  ])("should be refused alone while others are served, on its %s", async (_, motif, refusal) => {
    const source = filled(motif)
    const { result, waited } = await besideOthers(() => importPlan("csv", source, "suivi.csv"))
    expect(result).toMatchObject({ nodes: [{ path: "suivi", kind: "table", refusal: expect.stringContaining(refusal) }] })
    expect(waited).toBeLessThan(WAIT_MS)
  })

  it("should name the line of a quote never closed, over the bounds or not", async () => {
    for (const rest of [strToU8("x"), filled("x,y\n")]) {
      const { result, waited } = await besideOthers(() => importPlan("csv", new Uint8Array(Buffer.concat([strToU8('a,b\n1,"'), rest])), "suivi.csv"))
      expect(result).toMatchObject({ code: "invalid_arguments", message: "suivi.csv: line 2: a quote is never closed. Nothing was imported." })
      expect(waited).toBeLessThan(WAIT_MS)
    }
  })

  it("should count data lines, and take a table of the largest size", async () => {
    const lines = (count: number) => strToU8(["n", ...Array.from({ length: count }, (_, index) => String(index))].join("\n"))
    const [full] = (await importPlan("csv", lines(5_000), "a.csv")).nodes
    expect([full.csv?.rows.length, full.refusal]).toEqual([5_000, undefined])
    const [over] = (await importPlan("csv", lines(5_001), "a.csv")).nodes
    expect([over.csv, over.refusal]).toEqual([undefined, "5,001 lines; 5,000 at most per import: split it into several files, each starting with the header line"])
  })

  it("should refuse too many columns before naming them", async () => {
    await expect(inferredHeader(Array.from({ length: 101 }, () => "a"), [], undefined)).rejects.toMatchObject({ code: "too_large", message: expect.stringContaining("101 columns; 100 at most") })
  })
})

describe("the same text, read in pieces", () => {
  it("should read a CSV cut anywhere as it reads it whole", () => {
    const texts = ['\uFEFFa;"b ""c"" d"\r\n1;"x\r\ny"\r\n\r\n', '"a"b;c\n;;\n"";"', "a\rb\r\r\nc", '"""";"é;😀"\n']
    for (const text of texts) {
      for (const separator of CSV_SEPARATORS) {
        for (let cut = 0; cut <= text.length; cut++) {
          const reader = new CsvReader(separator)
          reader.push(text.slice(0, cut))
          reader.push(text.slice(cut))
          expect(reader.end()).toEqual(parseCsv(text, separator))
        }
      }
    }
  })

  it("should give each column its own name", () => {
    const names = columnNames(Array.from({ length: 50_000 }, () => "Note"))
    expect([names[0], names[1], names[49_999], new Set(names).size]).toEqual(["note", "note_2", "note_50000", 50_000])
  })

  it("should parse a markdown text by steps as it does at once", async () => {
    const text = "# T\n\n- a\n  - b\n\n> q\n\n| a |\n| --- |\n| 1 |\n\n```ts\nx\n"
    expect(await new Pace().run(parseMarkdownSteps(text, { tolerant: true }))).toEqual(parseMarkdown(text, { tolerant: true }))
  })

  it("should relink a page to the first root of its source while others are served", async () => {
    const names = Array.from({ length: 1_990 }, (_, index) => `p${String(index).padStart(4, "0")}.md`)
    const linksTo = (path: string) => Array.from({ length: 800 }, () => `[[${path}]] `.repeat(100).trim()).join("\n\n")
    const { nodes, relink } = await importPlan("zip", zipSync({ ...Object.fromEntries(names.map((name) => [name, strToU8("Un texte.")])), "q.md": strToU8(linksTo("x")) }), "a.zip")
    const page = nodes.find(({ path }) => path === "q")
    const { result, waited } = await besideOthers(async () => rewriteLinks(page?.markdown ?? "", relink, () => {}))
    expect(result === linksTo("p0000/x")).toBe(true)
    expect(waited).toBeLessThan(WAIT_MS)
  })

  it("should relink every link of a line", () => {
    expect(rewriteLinks("[[a]] et [[b#c|d]] `[[a]]` [[z]].", (path) => (path === "z" ? null : `x/${path}`), () => {})).toBe("[[x/a]] et [[x/b#c|d]] `[[a]]` [[z]].")
  })
})

describe("a long work in steps", () => {
  it("should let others run between two steps, and stop past its limit", async () => {
    const busy = (ms: number) => {
      for (const from = performance.now(); performance.now() - from < ms; );
    }
    let others = 0
    const timer = setInterval(() => others++, 1)
    const work = function* () {
      for (let step = 0; step < 5; step++) {
        busy(25)
        yield
      }
      return "done"
    }
    expect(await new Pace().run(work())).toBe("done")
    clearInterval(timer)
    expect(others).toBeGreaterThan(1)
    await expect(new Pace(30, () => new Error("too long")).run(work())).rejects.toThrow("too long")
  })
})
