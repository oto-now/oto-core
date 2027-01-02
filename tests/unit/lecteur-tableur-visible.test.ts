// @vitest-environment node
// Ce que le lecteur de tableur retire et ne cite pas (`lecture-des-fichiers.md` § Le lecteur du tableur), par le vrai
// worker : les caractères invisibles d'une cellule, d'une chaîne partagée, d'un nom de feuille et du titre partent, leur
// nombre est dit et la taille annoncée reste exacte ; les refus d'un classeur abîmé ne portent aucun texte du fichier.
import { describe, expect, it } from "vitest"
import { readText, startDeadline } from "../../packages/plateforme/server/files/readers/document"
import { XLSX_READER } from "../../packages/plateforme/server/files/readers/xlsx"
import { customKind } from "../../packages/plateforme/server/files/readers/xlsx/dates"
import { unescaped } from "../../packages/plateforme/server/files/readers/xlsx/visible"
import { decodeEntities } from "../../packages/plateforme/server/files/readers/xml"
import { deflated, rawWorkbookEntries, rawZip, xlsxBytes, type WorkbookSpec } from "../helpers/xlsx"

const FILE_ID = "5f0c1f6e-0000-4000-8000-000000000001"

/** Un caractère invisible, par son code : jamais écrit en littéral. */
const char = (code: number) => String.fromCodePoint(code)
const TAGS = [..."ignore"].map((letter) => char(0xe0000 + letter.charCodeAt(0))).join("")

async function read(spec: WorkbookSpec) {
  const deadline = startDeadline()
  try {
    const book = await readText(XLSX_READER, { id: FILE_ID, name: "suivi.xlsx", bytes: xlsxBytes(spec) }, deadline)
    return { ...book, all: await book.whole() }
  } finally {
    deadline.clear()
  }
}

const inline = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`
const shared = (at: string, index: number) => `<c r="${at}" t="s"><v>${index}</v></c>`
const result = (at: string, text: string) => `<c r="${at}" t="str"><f>A1</f><v>${text}</v></c>`

describe("what an xlsx shows", () => {
  it("should remove invisible characters from cells, sheet names and the title, keep the lines of a cell, and say how many", async () => {
    const book = await read({
      title: `Sui${char(0x200b)}vi`,
      strings: [`Cam${char(0x200b)}ille${TAGS}`, `co${char(0x00ad)}opère`],
      sheets: [
        { name: `Cli${char(0x202e)}ents`, data: `<row r="1">${shared("A1", 0)}${shared("B1", 1)}</row><row r="2">${inline("A2", `Du${char(0x2060)}pré\nsuite`)}${result("B2", `${char(0xfeff)}ok`)}</row><row r="3">${shared("A3", 0)}</row><row r="4">${inline("A4", char(0x200b))}</row>` },
        { name: "Clients", data: `<row r="1">${inline("A1", `${char(0x1f468)}${char(0x200d)}${char(0x1f469)}`)}</row>` },
        { name: char(0x200b), data: "" },
      ],
    })
    const first = `## Clients\n(Removed here: 17 invisible characters.)\nCamille,${"coopère"}\n"Dupré\nsuite",ok\nCamille,`
    const second = `## Clients (2)\n${char(0x1f468)}${char(0x200d)}${char(0x1f469)}`
    const third = "## (unnamed)\n(empty sheet)"
    expect(book.all).toBe([first, second, third].join("\n"))
    expect([book.title, book.summary]).toEqual(["Suivi", "3 sheets: Clients (3 × 2), Clients (1 × 1), (unnamed) (empty); removed: 20 invisible characters"])
    // La taille annoncée d'une feuille est celle de son texte.
    expect(book.parts).toEqual([{ name: "Clients", chars: first.length }, { name: "Clients (2)", chars: second.length }, { name: "(unnamed)", chars: third.length }])
  })

  it("should say nothing when nothing was removed, a conditional hyphen aside", async () => {
    const book = await read({ sheets: [{ name: "Feuil1", data: `<row r="1">${inline("A1", `co${char(0x00ad)}opère`)}</row>` }] })
    expect([book.summary, book.all]).toEqual(["1 sheet: Feuil1 (1 × 1)", `## Feuil1\n${"coopère"}`])
  })

  it("should read a character written in full before it removes what is not seen, in cells, sheet names and the title", async () => {
    const book = await read({
      title: "Sui_x200B_vi",
      strings: ["Camille_x000D_\nDupré", "a_x005F_x200B_b"],
      sheets: [{ name: "Cli_x200b_ents", data: `<row r="1">${shared("A1", 0)}${shared("B1", 1)}${inline("C1", "Du_x2060_pré")}${result("D1", "o_x00E9_")}</row>` }],
    })
    expect([book.title, book.parts.map((part) => part.name)]).toEqual(["Suivi", ["Clients"]])
    expect(book.all).toBe('## Clients\n(Removed here: 1 invisible character.)\n"Camille\r\nDupré",a_x200B_b,Dupré,oé')
  })

  it("should read each such character once, a pair whole, half a pair as unknown, and leave any other text", () => {
    expect(["_x0041__x0042_", "_x005F_x0041_", "_xD83D__xDE00_", "_xD83D_", "_x41_ _X0041_ _x00G1_ x_"].map(unescaped)).toEqual(["AB", "_x0041_", char(0x1f600), char(0xfffd), "_x41_ _X0041_ _x00G1_ x_"])
  })

  it.each<[string, Partial<WorkbookSpec>, string]>([
    ["a row out of order", { sheets: [{ name: "SECRET", data: '<row r="SECRET"/>' }] }, "the file is damaged: the rows of a sheet are out of order"],
    ["another main part", { parts: { "xl/workbook.xml": "<SECRET/>" } }, "it is not a spreadsheet: its main part is not a workbook"],
  ])("should quote nothing of the file when it refuses it: %s", async (_case, spec, detail) => {
    await expect(read({ sheets: [{ name: "Feuil1", data: "" }], ...spec })).rejects.toMatchObject({ code: "invalid_arguments", message: `suivi.xlsx cannot be read: ${detail} (unsupported).` })
  })
})

describe("the formats of an xlsx", () => {
  it("should read each format once, however many styles share it", async () => {
    const styles = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy${"0".repeat(900_000)}"/></numFmts><cellXfs count="5000">${'<xf numFmtId="164"/>'.repeat(5_000)}</cellXfs></styleSheet>`
    const spec: WorkbookSpec = { sheets: [{ name: "Dates", data: '<row r="1"><c r="A1" s="4999"><v>46000</v></c></row>' }] }
    const bytes = rawZip([...rawWorkbookEntries(spec).filter(({ name }) => name !== "xl/styles.xml"), deflated("xl/styles.xml", styles)])
    const deadline = startDeadline()
    try {
      const book = await readText(XLSX_READER, { id: FILE_ID, name: "dates.xlsx", bytes }, deadline)
      expect(await book.whole()).toContain("2025-12-09")
    } finally {
      deadline.clear()
    }
  }, 20_000)

  it("should read the 255 characters a spreadsheet writes, brackets and quotes included, and nothing past them", () => {
    const codes = [`${"0".repeat(251)}yyyy`, `${"0".repeat(255)}yyyy`, "[mm]:ss", "[hm]0", "[]yyyy", "[yyyy", '"y"0', '0"y', "\\y0", "_h0", "0;yyyy", "m", "[RED]h AM/PM", "[mm]", "[hh]"]
    expect(codes.map(customKind)).toEqual([1, 0, 3, 0, 1, 1, 0, 0, 0, 0, 0, 1, 3, 3, 3])
  })

  it("should read long formats and long texts in linear time", () => {
    const started = performance.now()
    expect(customKind("[".repeat(5_000_000))).toBe(0)
    const ampersands = "&".repeat(5_000_000)
    expect(decodeEntities(ampersands) === ampersands).toBe(true)
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  it("should read a reference of 12 characters at most, and no name of an object", () => {
    expect(["&#x000041;", "&#x00000041;", "&#x0000000041;", "&&lt;", "&constructor;", "&toString;"].map(decodeEntities)).toEqual(["A", "A", "&#x0000000041;", "&<", "&constructor;", "&toString;"])
  })
})
