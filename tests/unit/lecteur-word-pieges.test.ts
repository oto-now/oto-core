// @vitest-environment node
// Le lecteur de document Word devant un fichier hors bornes, abîmé ou qui n'est pas ce qu'il dit (`lecture-des-fichiers.md`
// § Le lecteur Word, § Sécurité), sans base, par le vrai worker. Pour chacun : le statut rendu, un serveur qui répond
// pendant la lecture, un journal sans rien du fichier ; et ce qui se lit quand même, sans connexion ni fichier écrit. Les
// fixtures sont construites ici (`tests/helpers/docx.ts`, `rawZip`) : aucun binaire commité.
import { existsSync } from "node:fs"
import { createServer } from "node:net"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { strToU8 } from "fflate"
import { afterEach, describe, expect, it, vi } from "vitest"
import { DOCX_READER, readDocx } from "../../packages/plateforme/server/files/readers/docx"
import { readText, startDeadline } from "../../packages/plateforme/server/files/readers/document"
import { READER_LIMITS } from "../../packages/plateforme/server/files/readers/types"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { CONTRACT, docxBytes, docxParts, h, nestedTables, p, r, rawDocxEntries, tbl, tc, tr, wordPart } from "../helpers/docx"
import { loggedText } from "../helpers/logs"
import { cfbBytes, deflated, deflatedRun, rawZip, xlsxBytes, type RawEntry } from "../helpers/xlsx"

const FILE_ID = "5f0c1f6e-0000-4000-8000-000000000001"
const NAME = "Dossier de Camille.docx"
/** Un mot propre à ces fichiers : ni un refus ni le journal ne le portent. */
const MARK = "Valbrune"
const HEAVY_TIMEOUT = 60_000
const MEGA = 1_048_576
const MAIN = "word/document.xml"

const bodyOf = (content: string) => wordPart("document", `<w:body>${content}</w:body>`)
const withMain = (xml: string) => docxBytes({ body: "", parts: { [MAIN]: xml } })

/** Le corps `data` à la place du sien, à la taille qu'on lui fait déclarer. */
const raw = (data: Uint8Array, declaredSize: number, more: Partial<RawEntry> = {}) => rawZip(rawDocxEntries({ body: "" }, { [MAIN]: { name: MAIN, data, method: 8, declaredSize, ...more } }))

/**
 * Lit un fichier comme `read {file}` : son texte ou son refus, ce que le serveur a écrit au journal, et le plus long temps
 * sans que le fil principal ne réponde.
 */
async function served(bytes: Uint8Array) {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  let last = performance.now()
  let stalled = 0
  const beat = setInterval(() => {
    const now = performance.now()
    stalled = Math.max(stalled, now - last)
    last = now
  }, 10)
  const deadline = startDeadline()
  const started = performance.now()
  try {
    const outcome = await readText(DOCX_READER, { id: FILE_ID, name: NAME, bytes }, deadline).then(
      async (document) => ({ parts: document.parts, title: document.title, summary: document.summary, text: await document.whole() }),
      (error: unknown) => (error instanceof PlatformError ? { code: error.code, reason: error.details?.reason, message: error.message } : { error }),
    )
    return { outcome, stalled: Math.max(stalled, performance.now() - last), elapsed: performance.now() - started, logged: loggedText(errors) }
  } finally {
    clearInterval(beat)
    deadline.clear()
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("a docx out of bounds, damaged or of another kind", () => {
  const dtd = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;"><!ENTITY f SYSTEM "file:///etc/passwd">]>'
  const paragraph = `<w:p><w:r><w:t>${MARK}`
  const cases: [string, () => Uint8Array, string, string][] = [
    ["a part that says it is 80 MB", () => raw(deflatedRun(80 * MEGA, 0x61, `<w:document><w:body>${paragraph}`), 80 * MEGA), "too_large", "it unzips to more than 64 MB"],
    ["a part of 80 MB that says 120 bytes", () => raw(deflatedRun(80 * MEGA, 0x61, `<w:document><w:body>${paragraph}`), 120), "too_large", "it unzips to more than 64 MB"],
    ["a DOCTYPE in the body", () => withMain(`${dtd}<w:document><w:body>${p(`&b;&f;${MARK}`)}</w:body></w:document>`), "rejected_dtd", "its XML declares a DOCTYPE, which is refused"],
    ["a DOCTYPE in the styles", () => docxBytes({ body: p(MARK), parts: { "word/styles.xml": `${dtd}<w:styles/>` } }), "rejected_dtd", "its XML declares a DOCTYPE, which is refused"],
    ["a DOCTYPE in the relations", () => docxBytes({ body: p(MARK), parts: { "_rels/.rels": `${dtd}<Relationships/>` } }), "rejected_dtd", "its XML declares a DOCTYPE, which is refused"],
    ["21 nested tables", () => withMain(bodyOf(nestedTables(21, p(MARK)))), "too_large", "its tables are nested more than 20 deep"],
    ["100,000 nested elements", () => withMain(bodyOf(`${"<w:sdt>".repeat(100_000)}${p(MARK)}${"</w:sdt>".repeat(100_000)}`)), "too_large", "its XML is nested more than 512 deep"],
    ["a tag of 9 MB", () => raw(deflatedRun(9 * MEGA, 0x61, `<w:document><w:body><w:p w:rsid="${MARK}`, `"/></w:body></w:document>`), 9 * MEGA), "unsupported", "the file is damaged: an XML tag runs over 1 MB"],
    ["two parts of the same name", () => rawZip([...rawDocxEntries({ body: p("Un") }), deflated("WORD/document.xml", bodyOf(p(MARK)))]), "unsupported", "the file is damaged: two of its parts have the same name"],
    ["a password", () => cfbBytes("EncryptedPackage"), "encrypted", "it is protected by a password; ask for a copy without one"],
    ["a part encrypted by the ZIP", () => raw(strToU8(MARK), 8, { flags: 1 }), "encrypted", "its parts are encrypted"],
    ["an old binary document", () => cfbBytes("WordDocument"), "unsupported", "it is an old binary Office file, not docx; save it as docx"],
    ["a text renamed", () => strToU8(MARK), "unsupported", "it is not a ZIP archive, so not a valid docx file"],
    ["a spreadsheet renamed", () => xlsxBytes({ sheets: [{ name: MARK, data: "" }] }), "unsupported", "it is not a Word document"],
    ["tags that do not match", () => withMain(bodyOf(`<w:p><w:r><w:t>${MARK}</w:r></w:t></w:p>`)), "unsupported", "the file is damaged: its XML is not well formed"],
    ["a body cut short", () => withMain(`<w:document><w:body>${p(MARK)}`), "unsupported", "the file is damaged: its XML is not well formed"],
    ["bytes that do not inflate", () => raw(new Uint8Array(64).fill(0xff), 500), "unsupported", "the file is damaged: one of its parts does not inflate"],
    ["a compression method named by its part", () => rawZip(rawDocxEntries({ body: "", parts: { "_rels/.rels": (docxParts({ body: "" })["_rels/.rels"] as string).replace(MAIN, `word/${MARK}.xml`), [`word/${MARK}.xml`]: "" } }).map((entry) => (entry.name.includes(MARK) ? { ...entry, method: 99 as never } : entry))), "unsupported", "one of its parts uses compression method 99"],
    ["nothing but hidden text", () => docxBytes({ body: p(r(MARK, "<w:vanish/>")) }), "empty", "all its text is hidden"],
    ["no text at all", () => docxBytes({ body: p("") }), "empty", "it holds no text"],
  ]

  it.each(cases)(
    "should refuse %s, the server answering meanwhile and nothing of the file in the log",
    async (_, build, reason, detail) => {
      const { outcome, stalled, logged } = await served(build())
      expect(outcome).toEqual({ code: reason === "too_large" ? "too_large" : "invalid_arguments", reason, message: `${NAME} cannot be read: ${detail} (${reason}).` })
      expect(logged).toBe("")
      expect(stalled).toBeLessThan(2_000)
    },
    HEAVY_TIMEOUT,
  )

  it("should log a reader that throws by the id of the file, its format and a code, without its name nor its content", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const throwing = `require("node:worker_threads").parentPort.on("message", () => { throw new Error("${MARK}") })`
    const deadline = startDeadline()
    const failed = await readText({ types: DOCX_READER.types, read: (input) => readDocx(input, throwing) }, { id: FILE_ID, name: NAME, bytes: docxBytes(CONTRACT) }, deadline).catch((error: Error) => error.message)
    deadline.clear()
    expect(failed).toBe(`${NAME} cannot be read: its reader failed; retry later (failed).`)
    expect(loggedText(errors)).toBe(`[platform] files: reader failed: file ${FILE_ID}, format docx, cause worker_threw`)
  })
})

describe("a docx that is read all the same", () => {
  it("should read 20 nested tables, a style that is its own parent and a table that claims a thousand columns", async () => {
    const styles = '<w:style w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:styleId="B"><w:basedOn w:val="A"/></w:style>'
    const { outcome } = await served(docxBytes({ body: `${nestedTables(20, p(MARK))}${p("Boucle", '<w:pStyle w:val="A"/>')}${tbl(tr([tc("Large", '<w:gridSpan w:val="1000"/>')]))}`, styles }))
    expect(outcome).toMatchObject({ summary: "21 tables", text: `| ${MARK} |\n| --- |\n\nBoucle\n\n| Large |${"  |".repeat(62)}\n|${" --- |".repeat(63)}` })
  })

  it("should follow no external relation, open no connection and write no file, whatever the names of its parts", async () => {
    let connections = 0
    const server = createServer((socket) => {
      connections++
      socket.destroy()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`
    const external = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}" TargetMode="External"/>`
    const relations = [external("rId20", "image", url), external("rId21", "attachedTemplate", url), external("rId22", "footnotes", "file:///etc/passwd"), external("rId23", "hyperlink", url)].join("")
    const escape = `../../../../sorti-${process.pid}.txt`
    const body = `${p(`<w:hyperlink r:id="rId23">${r("Lien")}</w:hyperlink><w:r><w:drawing><wp:docPr descr="Logo"/><a:blip r:link="rId20"/></w:drawing></w:r><w:r><w:footnoteReference w:id="1"/></w:r>`)}<w:altChunk r:id="rId20"/>`
    try {
      const { outcome } = await served(docxBytes({ body, relations, parts: { [escape]: MARK, "word/../../autre.xml": MARK } }))
      expect(outcome).toMatchObject({ text: "Lien[image: Logo][^1]", summary: "1 image, 1 note" })
      expect(connections).toBe(0)
      expect([path.resolve(escape), path.resolve("word", escape)].map(existsSync)).toEqual([false, false])
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it("should not take a part of the archive for the target of an external relation", async () => {
    const rels = '<Relationships><Relationship Id="rId1" Type="x/footnotes" Target="notes.xml" TargetMode="External"/></Relationships>'
    const notes = wordPart("footnotes", `<w:footnote w:id="1">${p(MARK)}</w:footnote>`)
    const { outcome } = await served(docxBytes({ body: p('<w:r><w:t>Texte</w:t><w:footnoteReference w:id="1"/></w:r>'), parts: { "word/_rels/document.xml.rels": rels, "word/notes.xml": notes } }))
    expect(outcome).toMatchObject({ text: "Texte[^1]" })
  })

  it(
    "should read tens of megabytes of text and tens of thousands of headings within the deadline, cut at 2,000,000 characters, the server answering meanwhile",
    async () => {
      const long = docxBytes({ body: p("Lorem ipsum ").repeat(700_000) })
      const many = docxBytes({ body: Array.from({ length: 50_000 }, (_, index) => h(1, `Titre ${index}`)).join("") })
      const first = await served(long)
      const second = await served(many)
      console.info(`700,000 paragraphs: ${Math.round(first.elapsed)} ms; 50,000 headings: ${Math.round(second.elapsed)} ms`)
      expect(first.outcome).toMatchObject({ text: expect.stringMatching(/^Lorem ipsum\n\nLorem/u) })
      expect((first.outcome as { text: string }).text.length).toBe(READER_LIMITS.textChars)
      expect(second.outcome).toMatchObject({ summary: "50,000 headings", text: expect.stringMatching(/# Titre 49999$/u) })
      expect((second.outcome as { parts: unknown[] }).parts.length).toBe(2_000)
      // Le serveur n'attend pas la lecture : son plus long silence en est loin.
      expect(first.stalled).toBeLessThan(first.elapsed / 2)
      expect([first.logged, second.logged]).toEqual(["", ""])
    },
    HEAVY_TIMEOUT,
  )
})
