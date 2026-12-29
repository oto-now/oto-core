// @vitest-environment node
// L'import d'un ZIP (`server/transfer/zip.ts`, `zipPlan` de `formats.ts`) : ce qu'il lit d'une archive ordinaire, et ses
// bornes, contrôlées sur ce que l'archive annonce avant de décompresser. Sans eux, une borne changée refuserait une archive
// ordinaire, ou laisserait passer un travail sans limite.
import { strToU8, zipSync } from "fflate"
import { describe, expect, it } from "vitest"
import { TREE_IMPORT_BYTES_MAX, TREE_NODES_MAX } from "../../packages/plateforme/schemas/tree-transfer"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import type { Content } from "../../packages/plateforme/server/transfer/read-texts"
import { ZIP_DEPTH_MAX, ZIP_ENTRIES_MAX, ZIP_NAME_MAX, ZIP_TEXTS_MAX, zipEntries } from "../../packages/plateforme/server/transfer/zip"
import { deflated, rawZip, type RawEntry } from "../helpers/xlsx"

const PAGE = strToU8("# Une page\n\nSon texte.")
const planOf = (bytes: Uint8Array) => importPlan("zip", bytes, "archive.zip")
const named = (names: readonly string[]) => zipSync(Object.fromEntries(names.map((name) => [name, name.endsWith("/") ? new Uint8Array() : PAGE])))
/** Les octets d'un contenu, d'un tenant. */
async function bytesOf(content: Content): Promise<Buffer> {
  const pieces: Uint8Array[] = []
  for await (const piece of content) pieces.push(piece)
  return Buffer.concat(pieces)
}
const pages = (count: number, nameOf: (index: number) => string) => named(Array.from({ length: count }, (_, index) => nameOf(index)))

/** Le refus d'une archive, et le meilleur temps de trois passages : une machine chargée en ralentit un, pas les trois. */
async function refusal(bytes: Uint8Array): Promise<{ code: string; message: string; ms: number }> {
  const runs: { code: string; message: string; ms: number }[] = []
  while (runs.length < 3) {
    const from = performance.now()
    const error: unknown = await planOf(bytes).then(() => new Error("the archive was accepted"), (refused: unknown) => refused)
    runs.push({ ...(error as { code: string }), message: (error as Error).message, ms: performance.now() - from })
  }
  return runs.reduce((best, run) => (run.ms < best.ms ? run : best))
}

/** Une archive de `count` entrées vides, son répertoire et chaque en-tête compris. */
function emptyEntries(count: number, nameLength: number): Uint8Array {
  return rawZip(Array.from({ length: count }, (_, index): RawEntry => ({ name: `${String(index).padStart(nameLength - 1, "0")}/`, data: new Uint8Array(), method: 0, declaredSize: 0 })))
}

/** L'archive dont chaque entrée du répertoire désigne l'en-tête de la première. */
function onSameBytes(bytes: Uint8Array): Uint8Array {
  const out = Uint8Array.from(bytes)
  const view = new DataView(out.buffer)
  for (let at = view.getUint32(out.length - 6, true); view.getUint32(at, true) === 0x02014b50; at += 46 + view.getUint16(at + 28, true)) view.setUint32(at + 42, 0, true)
  return out
}

/** La même archive, son répertoire désigné par l'extension ZIP64. */
function asZip64(bytes: Uint8Array): Uint8Array {
  const end = bytes.length - 22
  const from = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const out = new Uint8Array(bytes.length + 76)
  out.set(bytes.subarray(0, end))
  const view = new DataView(out.buffer)
  view.setUint32(end, 0x06064b50, true)
  view.setBigUint64(end + 24, BigInt(from.getUint16(end + 8, true)), true)
  view.setBigUint64(end + 32, BigInt(from.getUint16(end + 10, true)), true)
  view.setBigUint64(end + 48, BigInt(from.getUint32(end + 16, true)), true)
  view.setUint32(end + 56, 0x07064b50, true)
  view.setBigUint64(end + 64, BigInt(end), true)
  view.setUint32(end + 76, 0x06054b50, true)
  view.setUint32(end + 84, 0xffffffff, true)
  view.setUint32(end + 92, 0xffffffff, true)
  return out
}

describe("importPlan on a zip", () => {
  const usual = named(["Base/index.md", "Base/Fiches.md", "Base/Fiches/Prix d'été.md", "Base/Fiches/index.md", "Base/Sans page/Note.markdown", "Base/Sans page/plan.png", "Base/.DS_Store", "__MACOSX/Base/._Fiches.md", "Base/vide/"])

  it("should give the nodes sorted, each folder without a page titled after it, hidden files left out in silence", async () => {
    const plan = await planOf(usual)
    expect(plan.nodes.map(({ path, title }) => [path, title])).toEqual([
      ["base", "Une page"],
      ["base/fiches", "Une page"],
      ["base/sans_page", "Sans page"],
      ["base/fiches/prix_d_ete", "Une page"],
      ["base/sans_page/note", "Une page"],
    ])
    expect(plan.notes).toEqual([
      "Ignored files, neither .md nor .csv: Base/Sans page/plan.png.",
      "Base/Fiches/index.md ignored: Base/Fiches.md already holds the page of that folder.",
    ])
  })

  it("should title a folder spelled several ways after the first file of the archive", async () => {
    expect((await planOf(named(["Été/b.md", "ete/a.md"]))).nodes.map(({ path, title }) => [path, title])).toEqual([["ete", "Été"], ["ete/a", "Une page"], ["ete/b", "Une page"]])
  })

  it("should read a ZIP64 archive as the same archive without the extension", async () => {
    const [plan, plan64] = await Promise.all([planOf(usual), planOf(asZip64(usual))])
    expect([plan64.nodes, plan64.notes]).toEqual([plan.nodes, plan.notes])
  })

  it("should read a name without the UTF-8 mark byte by byte, a stored file and an empty one", async () => {
    const { files } = zipEntries(rawZip([{ name: "é.md", data: PAGE, method: 0, declaredSize: PAGE.length, flags: 0 }, deflated("b.md", ""), { name: "c.md", data: new Uint8Array(), method: 0, declaredSize: 0 }]))
    expect(await Promise.all([...files].map(async ([name, content]) => [name, (await bytesOf(content)).length]))).toEqual([["Ã©.md", PAGE.length], ["b.md", 0], ["c.md", 0]])
  })

  it("should keep the last of two entries of the same name", async () => {
    const { files } = zipEntries(rawZip([deflated("a.md", "un"), deflated("a.md", "deux")]))
    expect(await Promise.all([...files.values()].map(async (content) => (await bytesOf(content)).toString()))).toEqual(["deux"])
  })
})

describe("the bounds of a zip to import", () => {
  it("should accept as many entries as the bound, attachments and folders counted", async () => {
    const entries = Array.from({ length: ZIP_ENTRIES_MAX - 1 }, (_, index): RawEntry => ({ name: `i/${index}.png`, data: new Uint8Array(), method: 0, declaredSize: 0 }))
    expect((await planOf(rawZip([...entries, deflated("a.md", "# A")]))).nodes.map((node) => node.path)).toEqual(["a"])
  })

  it("should refuse more entries than the bound, before unzipping", async () => {
    const bytes = emptyEntries(100_000, 90)
    expect(bytes.length).toBeLessThan(TREE_IMPORT_BYTES_MAX)
    const { code, message, ms } = await refusal(bytes)
    expect([code, message]).toEqual(["too_large", "The zip holds more than 65,535 files and folders: split it. Nothing was imported."])
    expect(ms).toBeLessThan(1_000)
  })

  it("should accept as many nodes as the bound, and refuse one more, folders counted", async () => {
    expect((await planOf(pages(TREE_NODES_MAX - 1, (index) => `d/${index}.md`))).nodes).toHaveLength(TREE_NODES_MAX)
    expect(await refusal(pages(TREE_NODES_MAX, (index) => `d/${index}.md`))).toMatchObject({ code: "too_large", message: "The zip gives more than 2000 nodes: split it." })
  })

  it("should refuse more folders than the bound, one file in each", async () => {
    const { code, message, ms } = await refusal(pages(ZIP_TEXTS_MAX, (index) => `d${index}/x.md`))
    expect([code, message]).toEqual(["too_large", "The zip gives more than 2000 nodes: split it."])
    expect(ms).toBeLessThan(1_000)
  })

  it("should refuse more text files than the bound", async () => {
    expect(await refusal(pages(ZIP_TEXTS_MAX + 1, (index) => `${index}.md`))).toMatchObject({ code: "too_large", message: "The zip holds more than 4000 .md and .csv files: split it. Nothing was imported." })
  })

  it("should accept folders one inside the other up to the bound, and refuse one more", async () => {
    expect((await planOf(named([`${"a/".repeat(ZIP_DEPTH_MAX)}x.md`]))).nodes).toHaveLength(ZIP_DEPTH_MAX + 1)
    const { code, message, ms } = await refusal(pages(300, (index) => `${"a/".repeat(1_000)}${index}.md`))
    expect([code, message]).toEqual(["too_large", "The zip holds more than 100 folders one inside the other: move the inner ones up, or split it. Nothing was imported."])
    expect(ms).toBeLessThan(1_000)
  })

  it("should refuse a path longer than the bound", async () => {
    expect(await refusal(named([`${"a".repeat(ZIP_NAME_MAX)}.md`]))).toMatchObject({ code: "too_large", message: expect.stringContaining("over 2048 characters: shorten its names") })
  })

  it("should refuse entries that share their bytes", async () => {
    const { code, message, ms } = await refusal(onSameBytes(rawZip(Array.from({ length: ZIP_TEXTS_MAX }, (_, index) => deflated(`${String(index).padStart(4, "0")}.md`, PAGE)))))
    expect([code, message]).toEqual(["invalid_arguments", "The source is not a readable zip file: some of its files overlap. Nothing was imported: make the zip again from the files."])
    expect(ms).toBeLessThan(1_000)
  })

  it.each([1, PAGE.length - 1, PAGE.length + 1])("should refuse a file that does not have the %i bytes it declares, never cut it", async (declaredSize) => {
    for (const entry of [{ ...deflated("a.md", PAGE), declaredSize }, { name: "a.md", data: PAGE, method: 0 as const, declaredSize }]) {
      expect(await refusal(rawZip([entry]))).toMatchObject({ code: "invalid_arguments", message: expect.stringMatching(/^The source is not a readable zip file: one of its files .+ make the zip again from the files\.$/) })
    }
  })

  it("should refuse a protected archive, a cut one and one whose list of files is damaged", async () => {
    const whole = rawZip([deflated("a.md", PAGE), deflated("b.md", PAGE)])
    const miscounted = Uint8Array.from(whole)
    miscounted[miscounted.length - 14] = 3
    const refusals = await Promise.all([rawZip([{ ...deflated("a.md", PAGE), flags: 0x801 }]), miscounted, whole.subarray(0, 60), strToU8("pas un zip")].map(refusal))
    expect(refusals.map(({ message }) => message.replace(/ Nothing was imported.*$/, ""))).toEqual([
      "The source is not a readable zip file: it is protected by a password.",
      "The source is not a readable zip file: its list of files is damaged.",
      "The source is not a readable zip file.",
      "The source is not a readable zip file.",
    ])
  })
})
