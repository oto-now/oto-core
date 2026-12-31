// @vitest-environment node
// Les sources d'une page dans la clé `sources:` d'un frontmatter (`docs/conception/sources-d-une-page.md` § Écrire) : une
// entrée lue puis rendue dans la forme qui la réécrit, ce qui n'est pas lisible, et l'en-tête masqué pour le journal.
import { describe, expect, it } from "vitest"
import { maskSources, readSource, readSourceList, renderSource } from "../../../packages/plateforme/schemas/sources"
import { readingRatio } from "../../helpers/temps-lineaire"

const FILE = "3f2b8c1e-5d0a-4c6b-9a57-0c1d2e3f4a5b"
const MASK = "[masked]"
const listOf = (text: string) => readSourceList(text.split("\n"))
const masked = (text: string) => maskSources(text, MASK)

describe("an entry of sources:", () => {
  it.each([
    ["[[reunions/comite]]", { target: { kind: "page", path: "reunions/comite", key: null }, label: null, date: null }],
    ["[[reunions/comite#decisions|Transcription brute]] (2026-12-10)", { target: { kind: "page", path: "reunions/comite", key: "decisions" }, label: "Transcription brute", date: "2026-12-10" }],
    [`/f/${FILE}`, { target: { kind: "file", id: FILE }, label: null, date: null }],
    [`[Notes [v2](1).txt](/f/${FILE}) (2026-01-02)`, { target: { kind: "file", id: FILE }, label: "Notes [v2](1).txt", date: "2026-01-02" }],
    ["https://drive.example.com/d/abc", { target: { kind: "url", url: "https://drive.example.com/d/abc" }, label: null, date: null }],
    ["[Budget](https://drive.example.com/d/a_(b)) (2026-12-10)", { target: { kind: "url", url: "https://drive.example.com/d/a_(b)" }, label: "Budget", date: "2026-12-10" }],
  ])("should read %s, and give it back in the form that writes it again", (written, source) => {
    expect(readSource(written)).toEqual({ ...source, remove: false })
    expect(readSource(`remove ${written}`)).toEqual({ ...source, remove: true })
    // Même forme lue et rendue : `kind` de la table ci-dessus est un littéral que l'inférence élargit.
    expect(renderSource(source as Parameters<typeof renderSource>[0])).toBe(written)
  })

  it("should keep an address in the form URL gives it", () => {
    expect(readSource("https://DRIVE.example.com:443/é")).toMatchObject({ target: { url: "https://drive.example.com/%C3%A9" } })
  })

  it.each([
    ["http://example.com/a", "is not an https address"],
    ["https://lea@example.com/a", "a user name or a password"],
    [`https://example.com/${"é".repeat(100)}`, "more than 500 bytes"],
    ["https://example.com/a (2026-02-30)", "a date that does not exist"],
    ["une note libre", "is not readable"],
    ["[[]]", "is not readable"],
    ["", "is not readable"],
  ])("should refuse %s without its value", (written, problem) => {
    const read = readSource(written)
    expect(read).toEqual({ problem: expect.stringContaining(problem) })
    expect(JSON.stringify(read)).not.toMatch(/example\.com|note libre|2026-02-30/)
  })
})

describe("the sources: key of a front matter", () => {
  it("should read one entry per line, quoted or not, and nothing without the key", () => {
    const read = listOf("---\ntitle: Comité\nsources:\n  - \"[[a|\\\"B\\\"]]\"\n  - 'https://example.com/a'\n- [[c]]\nsummary: S\n---\nCorps")
    expect(read).toMatchObject({ entries: [{ label: '"B"' }, { target: { kind: "url" } }, { target: { path: "c" } }] })
    expect(listOf("---\ntitle: Comité\n---\nCorps")).toBeNull()
    expect(listOf("Corps\nsources:\n- https://example.com/a")).toBeNull()
    expect(listOf("---\n\nsources: voir plus bas")).toBeNull()
  })

  it.each([
    ["---\nsources:\n---", "one source per line"],
    ["---\nsources: []\n---", "one source per line"],
    ["---\nsources: https://example.com/a\n---", "one source per line"],
    ["---\nsources:\n  - https://example.com/a\nsources:\n  - https://example.com/b\n---", "Give one sources: key per write"],
    ["---\nsources:\n  - https://example.com/a\n  - texte libre\n---", "Source 2 is not readable"],
    ["---\nsources:\n  - https://example.com/a\nCorps sans fin d'en-tête", "cannot be read"],
  ])("should refuse %j", (text, problem) => {
    expect(listOf(text)).toEqual({ problem: expect.stringContaining(problem) })
  })

  // Des fichiers réels, où la clé dit autre chose.
  it.each([
    ["---\ntitle: T\nsources: 3\n---", "one source per line"],
    ["---\nsources:\n  - Rapport INSEE 2024\n---", "Source 1 is not readable"],
    ["---\nSources : INSEE\n---\nCorps", "one source per line"],
    ["---\nune ligne libre\nSources : INSEE\n---\nCorps", "or leave a blank line after --- if it is a separator"],
    // Une ligne vide dans l'en-tête ne cache pas la clé qui la suit.
    ["---\nune ligne libre\n\nsources:\n  - https://example.com/a\n---\nCorps", "or leave a blank line after --- if it is a separator"],
  ])("should tell what to do with a key that means something else: %j", (text, problem) => {
    const read = listOf(text)
    expect(read).toEqual({ problem: expect.stringContaining(problem) })
    expect(read).toEqual({ problem: expect.stringMatching(/If this key means something else, leave it out of the text\.$/) })
    expect(JSON.stringify(read)).not.toContain("INSEE")
  })

  it("should leave a separator alone, however far the next one is", () => {
    expect(listOf("---\n\nune ligne libre\nSources : INSEE\n---\nCorps")).toBeNull()
    expect(listOf(`---\nune ligne libre\n\n${"Texte.\n".repeat(200)}Sources : INSEE\n---`)).toBeNull()
  })
})

describe("a text for the journal", () => {
  const entries = "sources:\n  - \"[[cache|SECRET]] (2026-12-10)\"\n  - https://example.com/SECRET"

  it("should mask the entries of sources: and keep the rest", () => {
    expect(masked(`---\ntitle: Comité\n${entries}\nsummary: S\n---\n\n# Corps`)).toBe(`---\ntitle: Comité\nsources: ${MASK}\nsummary: S\n---\n\n# Corps`)
    expect(masked(`\n---\r\n${entries.replaceAll("\n", "\r\n")}\r\n---\r\nCorps`)).toBe(`---\nsources: ${MASK}\n---\nCorps`)
  })

  it.each([
    ["never closed", `---\n${entries}\n\nCorps`],
    ["indented", `---\nmeta:\n  ${entries.replaceAll("\n", "\n  ")}\n---\nCorps`],
    ["with a line that is no key", `---\n${entries}\nune ligne libre\n---\nCorps`],
    ["with a quoted key", `---\n"sources":\n  - https://example.com/SECRET\n---\nCorps`],
    ["in capitals", `---\n${entries.replace("sources", "SOURCES")}\n---\nCorps`],
  ])("should let nothing out of a front matter %s", (_what, text) => {
    expect(masked(text)).toContain(MASK)
    expect(masked(text)).not.toContain("SECRET")
  })

  it("should leave a text without sources as it is", () => {
    for (const text of ["---\nressources: 3 jours\n---\nCorps", "---\n\nNos sources d'eau\n\nSuite", "# Titre\n\nCorps", "---\ntitle: Comité\n---\nCorps", "---\n\nUn séparateur\n\n---", "", "---"]) expect(masked(text)).toBe(text)
  })
})

describe("hostile texts", () => {
  it.each([
    ["brackets", (size: number) => "[".repeat(size)],
    ["a label that never ends", (size: number) => `[${"](".repeat(size / 2)}`],
    ["spaces before a date", (size: number) => `https://example.com/a${" ".repeat(size)}(2026-12-10`],
  ])("should read an entry of %s in linear time", (_what, text) => {
    expect(readingRatio(readSource, text(50_000), text(200_000)).linear).toBe(true)
  })

  it.each([
    ["many keys", (size: number) => `---\n${"sources:\n".repeat(size / 9)}---\n`],
    ["many entries", (size: number) => `---\nsources:\n${"- a\n".repeat(size / 4)}`],
    ["blank lines", (size: number) => `---\nsources:\n${"\n".repeat(size)}x`],
  ])("should read and mask a front matter of %s in linear time", (_what, text) => {
    const both = (value: string) => [readSourceList(value.split("\n")), masked(value)]
    expect(readingRatio(both, text(50_000), text(200_000)).linear).toBe(true)
  })
})
