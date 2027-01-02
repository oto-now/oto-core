// @vitest-environment node
// Le lecteur de document Word (`lecture-des-fichiers.md` § Le lecteur Word), sans base, par le vrai worker : un contrat
// comme un traitement de texte l'écrit, en parties ; un document sans titre, en suites de lignes ; les numéros que Word
// calcule ; les révisions lues acceptées ; le texte masqué et les caractères invisibles retirés et comptés. Les documents
// piégés : `lecteur-word-pieges.test.ts`. Les fixtures sont construites ici (`tests/helpers/docx.ts`).
import { describe, expect, it } from "vitest"
import { PAGE_FULL_MAX } from "../../packages/plateforme/server/nodes/limits"
import { DOCX_READER } from "../../packages/plateforme/server/files/readers/docx"
import { shortSummary } from "../../packages/plateforme/server/files/readers/docx/document"
import { readText, startDeadline } from "../../packages/plateforme/server/files/readers/document"
import { LINES_PART_CHARS } from "../../packages/plateforme/server/files/readers/part-names"
import { readerFor } from "../../packages/plateforme/server/files/readers/registry"
import { READER_LIMITS } from "../../packages/plateforme/server/files/readers/types"
import { CONTRACT, CONTRACT_TEXTS, docxBytes, h, image, li, p, r, tbl, tc, tr, wordPart, type DocxSpec } from "../helpers/docx"

const FILE_ID = "5f0c1f6e-0000-4000-8000-000000000001"

/** Un caractère invisible, par son code : jamais écrit en littéral. */
const char = (code: number) => String.fromCodePoint(code)

async function read(spec: DocxSpec, name = "contrat.docx") {
  const deadline = startDeadline()
  try {
    const document = await readText(DOCX_READER, { id: FILE_ID, name, bytes: docxBytes(spec) }, deadline)
    return { ...document, all: await document.whole() }
  } finally {
    deadline.clear()
  }
}

const whole = async (body: string, spec: Partial<DocxSpec> = {}) => (await read({ body, ...spec })).all

describe("the docx reader", () => {
  it("should be the package reader of docx, up to 50 MB", () => {
    expect(readerFor("docx")).toMatchObject({ reader: DOCX_READER, extension: "docx", maxBytes: READER_LIMITS.binaryBytes })
  })

  it("should read a contract: one part per heading, lists, a table, an image, accepted revisions, cited notes at the end", async () => {
    const document = await read(CONTRACT)
    expect([document.title, document.summary]).toEqual(["Contrat cadre", "2 headings, 1 table, 1 image, 2 notes; not read: 1 tracked deletion"])
    expect(document.parts).toEqual(Object.entries(CONTRACT_TEXTS).map(([name, text]) => ({ name, chars: text.length })))
    const texts = await Promise.all(document.parts.map((part) => document.text(part.name)))
    expect(texts).toEqual(Object.values(CONTRACT_TEXTS))
    expect(document.all).toBe(Object.values(CONTRACT_TEXTS).join("\n"))
  })

  it("should cut a document without heading into runs of lines of a page at most, which give the text back", async () => {
    expect(LINES_PART_CHARS).toBe(PAGE_FULL_MAX)
    const paragraphs = [...Array.from({ length: 300 }, (_, index) => `Paragraphe ${index} ${"é".repeat(80)}`), "x".repeat(13_000), "Fin."]
    const document = await read({ body: `${paragraphs.map((text) => p(text)).join("")}${p(`${r("Note")}<w:r><w:footnoteReference w:id="1"/></w:r>`)}`, footnotes: { 1: "La note." } })
    const text = [...paragraphs, "Note[^1]", "[^1]: La note."].join("\n\n")
    expect([document.title, document.summary, document.all, document.chars]).toEqual(["contrat.docx", "1 note", text, text.length - (document.parts.length - 1)])
    expect(document.parts.every((part) => /^lines? \d+(-\d+)?$/u.test(part.name))).toBe(true)
    // Une ligne plus longue qu'une page reste seule.
    expect(document.parts.filter((part) => part.chars > LINES_PART_CHARS)).toEqual([{ name: "line 601", chars: 13_000 }])
    expect((await Promise.all(document.parts.map((part) => document.text(part.name)))).join("\n")).toBe(text)
  })

  it("should name parts on one line, unique, and take the first heading for title without properties", async () => {
    const document = await read({ body: [h(1, "Étape\n\n1"), p("a"), h(1, "Étape 1"), h(1, "Étape 1 (2)"), h(2, "x".repeat(300)), h(1, "")].join("") })
    expect(document.parts.map((part) => part.name)).toEqual(["Étape 1", "Étape 1 (2)", "Étape 1 (2) (2)", "x".repeat(190)])
    expect(document.title).toBe("Étape 1")
  })

  it("should recognize a heading by an inherited style or its outline level, and never the body text level or a cell", async () => {
    const body = [
      p("Pièces", '<w:pStyle w:val="Annexe"/>'),
      p("Direct", '<w:outlineLvl w:val="2"/>'),
      p("Corps", '<w:pStyle w:val="Titre1"/><w:outlineLvl w:val="9"/>'),
      tbl(tr([tc(h(1, "En cellule"))])),
    ].join("")
    const document = await read({ body })
    expect(document.parts.map((part) => part.name)).toEqual(["Pièces", "Direct"])
    expect(document.all).toBe("## Pièces\n### Direct\n\nCorps\n\n| En cellule |\n| --- |")
  })

  it("should write the numbers Word computes, on list items and headings, a restarted list included", async () => {
    const level = (at: number, format: string, text: string, start = 1) => `<w:lvl w:ilvl="${at}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`
    const numbering = `<?xml version="1.0"?><w:numbering xmlns:w="x"><w:abstractNum w:abstractNumId="0">${level(0, "upperRoman", "%1.", 3)}${level(1, "decimal", "%1.%2")}${level(2, "lowerLetter", "%3)", 26)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride></w:num></w:numbering>`
    const items = [li(1, "a"), li(1, "b", 1), li(1, "c", 1), li(1, "d", 2), li(1, "e", 2), li(1, "f"), li(1, "g", 1), li(2, "h"), li(9, "sans liste"), li(0, "ôtée")].join("")
    expect(await whole(items, { parts: { "word/numbering.xml": numbering } })).toBe("III. a\n  III.1 b\n  III.2 c\n    z) d\n    aa) e\nIV. f\n  IV.1 g\nIX. h\n\nsans liste\n\nôtée")
    const articles = await read({ body: [p("Objet", '<w:pStyle w:val="Article"/>'), p("Prix", '<w:pStyle w:val="Article"/>')].join("") })
    expect(articles.all).toBe("# Article 1 – Objet\n# Article 2 – Prix")
  })

  it("should read revisions as accepted: deletions and moves gone, a deleted paragraph mark joining two paragraphs, former properties ignored", async () => {
    const deleted = (kind: string, text: string) => `<w:${kind} w:id="1">${r(text)}</w:${kind}>`
    const body = [
      p(`${r("Avant")}${deleted("del", " ôté")}${deleted("moveFrom", " parti")}${deleted("moveTo", " arrivé")}`),
      p(r("Début "), '<w:rPr><w:del w:id="2"/></w:rPr>'),
      p("et suite"),
      p(r("Visible", '<w:rPrChange w:id="3"><w:rPr><w:vanish/></w:rPr></w:rPrChange>')),
      p("Reste", '<w:pStyle w:val="Normal"/><w:pPrChange w:id="4"><w:pPr><w:pStyle w:val="Titre1"/></w:pPr></w:pPrChange>'),
      tbl(tr(["A", "B"]), tr(["ôtée", "ôtée"], '<w:del w:id="5"/>'), tr(["C", tc("ôtée", '<w:cellDel w:id="6"/>')])),
      p(r("Dernier"), '<w:rPr><w:del w:id="7"/></w:rPr>'),
    ].join("")
    const document = await read({ body })
    expect(document.all).toBe("Avant arrivé\n\nDébut et suite\n\nVisible\n\nReste\n\n| A | B |\n| --- | --- |\n| C |  |\n\nDernier")
    expect(document.summary).toBe("1 table")
  })

  it("should read a text box once, a nested table on one line, a merged cell at its corner, and only the shown text of a field", async () => {
    const box = (text: string) => `<w:txbxContent>${p(text)}</w:txbxContent>`
    const body = [
      p(`${r("Ancre")}<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:docPr id="2" name="Zone"/>${box("Encadré")}</wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict>${box("Encadré")}</w:pict></mc:Fallback></mc:AlternateContent></w:r>`),
      tbl(tr([tc("Haut", '<w:vMerge w:val="restart"/>'), tc(`${tbl(tr(["a", "b"]), tr(["c", "d"]))}${p("")}`)]), tr([tc("", "<w:vMerge/>"), "Bas"])),
      p(`<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>HYPERLINK "https://example.invalid/"</w:instrText></w:r>${r("le site")}`),
    ].join("")
    expect(await whole(body)).toBe("Encadré\n\nAncre\n\n| Haut | a / b c / d |\n| --- | --- |\n|  | Bas |\n\nle site")
  })
})

describe("what a docx hides", () => {
  it("should remove hidden text, however it is hidden, and say how many passages the part and the summary lost", async () => {
    const styles = '<w:style w:type="paragraph" w:styleId="Cache"><w:name w:val="Cache"/><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="CacheFils"><w:name w:val="CacheFils"/><w:basedOn w:val="Cache"/></w:style><w:style w:type="table" w:styleId="TableCache"><w:name w:val="TableCache"/><w:rPr><w:vanish/></w:rPr></w:style>'
    const body = [
      h(1, "Un"),
      p(`${r("Vu")}${r("SECRET1", "<w:vanish/>")}${r("SECRET2", "<w:vanish/>")}${r(" et vu", '<w:vanish w:val="0"/>')}${r("SECRET3", '<w:rStyle w:val="Masque"/>')}`),
      p("SECRET4", '<w:pStyle w:val="CacheFils"/>'),
      h(1, "Deux"),
      tbl(tr(["Visible"]), tr(["SECRET5"], "<w:hidden/>"), tr([tc("SECRET6", "<w:vMerge/>")])),
      tbl(tr(["SECRET7"])).replace("<w:tblPr/>", '<w:tblPr><w:tblStyle w:val="TableCache"/></w:tblPr>'),
      p(`<w:r><w:drawing><wp:docPr id="3" hidden="1"/><w:txbxContent>${p("SECRET8")}</w:txbxContent></w:drawing></w:r>${image("SECRET9", ' hidden="true"')}`),
      p(`<w:r><w:rPr><w:vanish/></w:rPr><w:footnoteReference w:id="1"/></w:r>`),
      h(1, "Trois"),
    ].join("")
    const document = await read({ body, styles, footnotes: { 1: "SECRET10" } })
    expect(document.all).toBe("# Un\n\nVu et vu\n\n(Removed here: 3 hidden passages.)\n# Deux\n\n| Visible |\n| --- |\n\n(Removed here: 5 hidden passages.)\n# Trois")
    expect(document.summary).toBe("3 headings, 2 tables; removed: 8 hidden passages")
  })

  it("should say it in the first part when what precedes the first heading is all hidden", async () => {
    expect(await whole(`${p(r("SECRET", "<w:vanish/>"))}${h(1, "Un")}${h(1, "Deux")}`)).toBe("# Un\n\n(Removed here: 1 hidden passage.)\n# Deux")
  })

  it("should follow Word when two styles that hide cancel each other, and hide by default when the document does", async () => {
    const styles = '<w:style w:type="paragraph" w:styleId="Cache"><w:name w:val="Cache"/><w:rPr><w:vanish/></w:rPr></w:style>'
    expect(await whole(p(`${r("ôté")}${r("gardé", '<w:rStyle w:val="Masque"/>')}`, '<w:pStyle w:val="Cache"/>'), { styles })).toBe("gardé\n\n(Removed here: 1 hidden passage.)")
    const all = '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>'
    expect(await whole(p(`${r("ôté")}${r("gardé", '<w:vanish w:val="false"/>')}`), { styles: all })).toBe("gardé\n\n(Removed here: 1 hidden passage.)")
  })

  it("should remove tag, direction and zero-width characters from the text, headings, title and image descriptions, and say how many", async () => {
    const tags = [..."ignore"].map((letter) => char(0xe0000 + letter.charCodeAt(0))).join("")
    const document = await read({
      title: `Offre${tags}`,
      body: [h(1, `Pr${char(0x202e)}ix`), p(`${r("Du")}${r(`${char(0x200b)}pré${tags}`)}${r(`co${char(0x00ad)}opère`)}`), p(image(`Plan${char(0x2066)}`)), p(`${char(0x1f468)}${char(0x200d)}${char(0x1f469)}`)].join(""),
    })
    expect(document.all).toBe(`# Prix\n\nDupré${"coopère"}\n\n[image: Plan]\n\n${char(0x1f468)}${char(0x200d)}${char(0x1f469)}\n\n(Removed here: 9 invisible characters.)`)
    expect([document.title, document.parts.map((part) => part.name), document.summary]).toEqual(["Offre", ["Prix"], "1 heading, 1 image; removed: 15 invisible characters"])
  })
})

describe("what a docx holds and the reader does not read", () => {
  const type = (name: string) => `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${name}`
  const link = (id: string, name: string, target: string, mode = "") => `<Relationship Id="${id}" Type="${type(name)}" Target="${target}"${mode}/>`
  const comment = '<w:r><w:commentReference w:id="0"/></w:r>'
  const comments = { "word/comments.xml": wordPart("comments", `<w:comment w:id="0">${p("SECRET1")}</w:comment>`) }

  it("should count comments, headers, footers and embedded documents in the summary and once at the end of the text, quoting none", async () => {
    const relations = [
      link("c1", "comments", "comments.xml"),
      link("h1", "header", "header1.xml"),
      link("h2", "header", "header1.xml"),
      link("h3", "header", "absent.xml"),
      link("f1", "footer", "footer1.xml"),
      link("f2", "footer", "footer2.xml"),
      link("e1", "package", "embeddings/SECRET.xlsx"),
      link("e2", "oleObject", "embeddings/objet.bin"),
      link("e3", "aFChunk", "morceau.html"),
      link("e4", "oleObject", "https://example.invalid/SECRET.xlsx", ' TargetMode="External"'),
    ].join("")
    const parts = {
      ...comments,
      "word/header1.xml": wordPart("hdr", p("SECRET2")),
      "word/footer1.xml": wordPart("ftr", p("SECRET3")),
      "word/footer2.xml": wordPart("ftr", ""),
      "word/embeddings/SECRET.xlsx": "SECRET4",
      "word/embeddings/objet.bin": "SECRET5",
      "word/morceau.html": "SECRET6",
    }
    const body = [h(1, "Un"), p(`${r("Texte")}${comment}`), p(`<w:del w:id="9">${comment}</w:del>`), h(1, "Deux"), p("Fin.")].join("")
    const said = "2 comments, 1 header, 2 footers, 3 embedded documents"
    const document = await read({ body, relations, parts })
    expect(document.summary).toBe(`2 headings; not read: ${said}`)
    expect(document.all).toBe(`# Un\n\nTexte\n# Deux\n\nFin.\n\n(Not read: ${said}.)`)
    expect(document.chars).toBe(document.parts.reduce((sum, part) => sum + part.chars, 0))
    // Un document qui ne porte que cela : le refus le dit.
    await expect(read({ body: p(""), relations, parts })).rejects.toMatchObject({ message: "contrat.docx cannot be read: it holds no text; not read: 1 header, 2 footers, 3 embedded documents (empty)." })
  })

  it("should say nothing when there is nothing of the kind, an unused comments part and the address of a link included", async () => {
    const document = await read({ body: p(`<w:hyperlink r:id="l1">${r("le site")}</w:hyperlink>`), relations: `${link("c1", "comments", "comments.xml")}${link("l1", "hyperlink", "https://example.invalid/", ' TargetMode="External"')}`, parts: comments })
    expect([document.summary, document.all]).toEqual(["text only", "le site"])
    // Un appel de commentaire que rien n'accompagne n'annonce aucun commentaire.
    expect(await whole(p(`${r("Seul")}${comment}`))).toBe("Seul")
  })

  it("should count tracked deletions with a text, a deleted row as one, charts, SmartArt diagrams and macros, quoting none", async () => {
    const deleted = (text: string) => `<w:del w:id="9"><w:r><w:delText>${text}</w:delText></w:r><w:r><w:delText>${text}</w:delText></w:r></w:del>`
    const microsoft = (id: string, name: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.microsoft.com/office/2014/relationships/${name}" Target="${target}"/>`
    const relations = [link("g1", "chart", "charts/chart1.xml"), microsoft("g2", "chartEx", "charts/chart2.xml"), link("g3", "chart", "charts/absent.xml"), link("d1", "diagramData", "diagrams/data1.xml"), link("d2", "diagramLayout", "diagrams/layout1.xml"), microsoft("m1", "vbaProject", "vbaProject.bin")].join("")
    const parts = Object.fromEntries(["charts/chart1.xml", "charts/chart2.xml", "diagrams/data1.xml", "diagrams/layout1.xml", "vbaProject.bin"].map((name) => [`word/${name}`, "SECRET"]))
    const moved = '<w:moveFrom w:id="8"><w:r><w:delText>SECRET</w:delText></w:r></w:moveFrom>'
    const body = [
      p(`${r("Texte")}${deleted("SECRET")}${deleted("SECRET")}${moved}`),
      tbl(tr(["a"]), tr([tc(p(`${deleted("SECRET")}${deleted("SECRET")}`))], '<w:del w:id="6"/>')),
      p('<w:r><w:constructor w:val="x"/><w:t>Fin.</w:t></w:r><w:del w:id="7"/>'),
    ].join("")
    const said = "3 tracked deletions, 2 charts, 1 SmartArt diagram, 1 macro project"
    const document = await read({ body, relations, parts })
    expect(document.summary).toBe(`1 table; not read: ${said}`)
    expect(document.all).toContain(`Fin.\n\n(Not read: ${said}.)`)
    expect(document.all).not.toContain("SECRET")
    expect(document.all).not.toContain("function")
  })

  it("should keep the summary within its bound when everything is counted", async () => {
    const many = Array.from({ length: 1_200 }, (_, index) => index)
    const relations = `${link("c", "comments", "comments.xml")}${many.map((index) => `${link(`h${index}`, "header", `h${index}.xml`)}${link(`f${index}`, "footer", `f${index}.xml`)}${link(`o${index}`, "package", `o${index}.bin`)}`).join("")}`
    const parts = { ...comments, ...Object.fromEntries(many.flatMap((index) => [`h${index}.xml`, `f${index}.xml`, `o${index}.bin`].map((name) => [`word/${name}`, "x"]))) }
    const body = many.map((index) => `${h(1, `T${index}`)}${tbl(tr(["a"]))}${p(`${image("i")}${comment}${r("x", "<w:vanish/>")}${r(char(0x200b))}`)}`).join("")
    const { summary } = await read({ body, relations, parts })
    expect(summary).toBe("1,200 headings, 1,200 tables, 1,200 images; removed: 1,200 hidden passages and 1,200 invisible characters; not read: 1,200 comments, 1,200 headers, 1,200 footers, 1,200 embedded documents")
    // Au-delà de 300 caractères, il est coupé : la fin du texte dit tout.
    expect([shortSummary("x".repeat(300)), shortSummary("x".repeat(301))]).toEqual(["x".repeat(300), `${"x".repeat(299)}…`])
  })
})
