// @vitest-environment node
// Liens Markdown entre les fichiers d'un ZIP : syntaxe, résolution et contrôle, sur des noms inventés.
import { strToU8, zipSync } from "fflate"
import { describe, expect, it } from "vitest"
import { LABEL_MAX } from "../../packages/plateforme/schemas/link-syntax"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { fileLinkTargets, rewriteFileLinks } from "../../packages/plateforme/server/transfer/file-links"

const archive = (entries: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, strToU8(text)])))
const planOf = (entries: Record<string, string>) => importPlan("zip", archive(entries), "invented.zip")
const markdownOf = (plan: Awaited<ReturnType<typeof importPlan>>, path: string) => plan.nodes.find((node) => node.path === path)?.markdown
const escape = String.fromCharCode(92)

describe("rewriteFileLinks", () => {
  it("should leave fenced code, inline code and escaped links untouched", () => {
    const input = ["[visible](note.md)", "```md", "[code](note.md)", "```", "`[inline](note.md)`", `${escape}[escaped](note.md)`].join("\n")
    const seen: string[] = []
    const output = rewriteFileLinks(input, (target) => { seen.push(target); return "imported/note" }, () => {})
    expect(output).toBe(["[[imported/note|visible]]", "```md", "[code](note.md)", "```", "`[inline](note.md)`", `${escape}[escaped](note.md)`].join("\n"))
    expect(seen).toEqual(["note.md"])
  })

  it("should read plain, angle-bracket and titled links, but never images", () => {
    const input = "[plain](note.md) [angle](<dossier/note avec espaces.md>) [titled](note.md \"Titre\") ![image](image.md)"
    const seen: string[] = []
    const output = rewriteFileLinks(input, (target) => { seen.push(target); return "imported/note" }, () => {})
    expect(output).toBe("[[imported/note|plain]] [[imported/note|angle]] [[imported/note|titled]] ![image](image.md)")
    expect(seen).toEqual(["note.md", "dossier/note avec espaces.md", "note.md"])
  })

  it("should ignore schemes, absolute, protocol-relative and fragment targets", () => {
    const input = "[web](https://example.invalid/a.md) [mail](mailto:a@example.invalid) [data](data:text/plain,a) [root](/a.md) [network](//example.invalid/a.md) [fragment](#a) [encoded root](%2Fnote.md) [encoded scheme](https%3A%2F%2Fexample.invalid%2Fa.md) [relative](note.md)"
    const output = rewriteFileLinks(input, (target) => target === "note.md" ? "imported/note" : null, () => {})
    expect(output).toBe("[web](https://example.invalid/a.md) [mail](mailto:a@example.invalid) [data](data:text/plain,a) [root](/a.md) [network](//example.invalid/a.md) [fragment](#a) [encoded root](%2Fnote.md) [encoded scheme](https%3A%2F%2Fexample.invalid%2Fa.md) [[imported/note|relative]]")
  })

  it("should strip anchors and queries, decode targets and leave invalid encodings alone", () => {
    const seen: string[] = [], missing: string[] = []
    const output = rewriteFileLinks("[accent](Mon%20Dossier/Caf%C3%A9.md?x=1#part) [bad](bad%ZZ.md)", (target) => { seen.push(target); return "imported/note" }, (target) => missing.push(target))
    expect(seen).toEqual(["Mon Dossier/Café.md"])
    expect(output).toBe("[[imported/note|accent]] [bad](bad%ZZ.md)")
    expect(missing).toEqual([])
  })

  it("should clean and bound labels, including empty labels", () => {
    const long = "x".repeat(LABEL_MAX + 5)
    const input = `[a[b]|c](note.md) [](note.md) [${long}](note.md)`
    expect(rewriteFileLinks(input, () => "path", () => {})).toBe(`[[path|a b  c]] [[path]] [[path|${long.slice(0, LABEL_MAX)}]]`)
    expect(rewriteFileLinks("[code `x`](note.md) [|](note.md)", () => "path", () => {})).toBe("[[path|code `x`]] [[path]]")
  })

  it("should report only missing targets with a Markdown or CSV extension", () => {
    const input = "[a](absent.md) [b](absent.markdown) [c](absent.csv) [d](absent) [e](absent.txt)"
    const missing: string[] = []
    expect(rewriteFileLinks(input, () => null, (target) => missing.push(target))).toBe(input)
    expect(missing).toEqual(["absent.md", "absent.markdown", "absent.csv"])
  })
})

describe("ZIP file links", () => {
  it("should resolve from each file folder, then from the ZIP root, without escaping it", async () => {
    const plan = await planOf({
      "alpha/start.md": "[local](note.md) [parent](../beta/note.md) [root](root.md) [outside](../../outside.md)",
      "alpha/note.md": "# Alpha note",
      "beta/start.md": "[local](note.md)",
      "beta/note.md": "# Beta note",
      "root.md": "# Root note",
    })
    expect(markdownOf(plan, "alpha/start")).toBe("[[alpha/note|local]] [[beta/note|parent]] [[root|root]] [outside](../../outside.md)")
    expect(markdownOf(plan, "beta/start")).toBe("[[beta/note|local]]")
    expect(plan.notes).toContain("Links to files that are not in the zip, left as they are: alpha/start.md -> ../../outside.md.")
  })

  it("should compare case and Unicode, accept extension variants and follow folders and CSV tables", async () => {
    const plan = await planOf({
      "start.md": "[note](caf%C3%A9/note.md) [case](CAFÉ/NOTE.MD) [folder](Café/) [index](Café/index.md) [bare](Café) [table](data.csv) [short](Café/Note)",
      "Café/Note.md": "# Note",
      "Café/index.md": "# Folder",
      "data.csv": "name\nvalue\n",
    })
    expect(markdownOf(plan, "start")).toBe("[[cafe/note|note]] [[cafe/note|case]] [[cafe|folder]] [[cafe|index]] [[cafe|bare]] [[data|table]] [[cafe/note|short]]")
  })

  it("should follow an ignored duplicate and give one bounded note for all missing files", async () => {
    const missing = Array.from({ length: 22 }, (_, index) => `[m${index}](missing${index}.md)`).join(" ")
    const plan = await planOf({ "start.md": `${missing} [ignored](folder/index.md)`, "folder.md": "# Folder", "folder/index.md": "# Index" })
    expect(markdownOf(plan, "start")).toContain("[[folder|ignored]]")
    const notes = plan.notes.filter((note) => note.startsWith("Links to files"))
    const shown = Array.from({ length: 20 }, (_, index) => `start.md -> missing${index}.md`).join(", ")
    expect(notes).toEqual([`Links to files that are not in the zip, left as they are: ${shown} and 2 more.`])
  })
})

describe("names found in real exports", () => {
  it("should read names with parentheses or dots, and lose no link after a malformed one", async () => {
    const plan = await planOf({
      "start.md": "[a](note%20(1).md) [b](<note (1).md>) [c](notes%20v1.2) [d](bad.md [e](note%20(1).md) [f](<never closed [g](notes%20v1.2.md) [h](notes%20v1.2.md 'x')",
      "note (1).md": "# Note",
      "notes v1.2.md": "# Notes",
    })
    expect(markdownOf(plan, "start")).toBe("[[note_1|a]] [[note_1|b]] [[notes_v1_2|c]] [d](bad.md [[note_1|e]] [f](<never closed [[notes_v1_2|g]] [[notes_v1_2|h]]")
  })

  it("should follow a [[Name]] link to the only file of that name, keep its label, and name the one it cannot find", async () => {
    const plan = await planOf({
      "Journal.md": "[[Ma note]] [[Ma note|la note]] [[Ma note#Un titre]] [[Perdue]] [[Double]] ![[Ma note]] `[[Ma note]]` [[Projets/Ma note\\|ici]]",
      "Projets/Ma note.md": "# Ma note",
      "a/Double.md": "# Un",
      "b/Double.md": "# Deux",
    })
    expect(markdownOf(plan, "journal")).toBe("[[projets/ma_note|Ma note]] [[projets/ma_note|la note]] [[projets/ma_note|Ma note#Un titre]] [[Perdue]] [[Double]] ![[Ma note]] `[[Ma note]]` [[projets/ma_note|ici]]")
    expect(plan.notes).toEqual(["Links to files that are not in the zip, left as they are: Journal.md -> Perdue, Journal.md -> Double."])
  })

  it("should keep the row key and the label of a [[path]] link as they are written", async () => {
    const plan = await planOf({ "base/start.md": "[[clients#acme]] [[clients#acme|Acme]] [[ailleurs/page#k]] [[clients]]", "base/clients.csv": "nom\nAcme\n" })
    expect(markdownOf(plan, "base/start")).toBe("[[base/clients#acme]] [[base/clients#acme|Acme]] [[ailleurs/page#k]] [[base/clients]]")
    expect(plan.notes).toEqual([])
  })
})

describe("file links in node.check", () => {
  it("should give each relative file target once per page and never code or external links", () => {
    const targets = fileLinkTargets([
      "[a](missing.md) [b](missing.md#anchor) [c](other.markdown) [d](table.csv) [e](no-extension) [f](https://example.invalid/a.md)",
      "[again](MISSING.MD)",
      "```md\n[code](code.md)\n```",
    ])
    expect(targets).toEqual(["missing.md", "other.markdown", "table.csv"])
  })
})

describe("hostile Markdown", () => {
  /** `count` fois la suite `end`, précédée d'autant de crochets ouvrants qu'elle en ferme : `size` caractères environ. */
  const nested = (end: string) => (size: number) => {
    const count = size / (end.length + 1)
    return `${"[".repeat(count)}a${end.repeat(count)}`
  }
  const repeated = (part: string) => (size: number) => part.repeat(size / part.length)
  const hostile: Record<string, (size: number) => string> = {
    ...Object.fromEntries(["[", "[a](", "[a](<", '[a](x "', "[[a"].map((part) => [`repeated ${part}`, repeated(part)])),
    ...Object.fromEntries(["](", "](x", "](<", "](<x", '](x "', "](x '", "](x ", "](()"].map((end) => [`nested ${end}`, nested(end)])),
    "one open target": (size) => `[a](${"(".repeat(size)}`,
    "closed brackets, then a long target": (size) => `${"[".repeat(size / 3)}a${"]".repeat(size / 3)}(${"x".repeat(size / 3)}`,
  }

  it.each(Object.entries(hostile))("should read a million-character line in linear time: %s", (_, textOf) => {
    const timeOf = (text: string) => {
      const start = performance.now()
      rewriteFileLinks(text, () => null, () => {})
      return performance.now() - start
    }
    timeOf(textOf(250_000))
    const quarter = Math.min(timeOf(textOf(250_000)), timeOf(textOf(250_000)))
    const whole = Math.min(timeOf(textOf(1_000_000)), timeOf(textOf(1_000_000)))
    expect(whole < 1_000 || whole / quarter < 10, `${whole.toFixed(0)} ms`).toBe(true)
  })

  it("should read a file name with brackets between angle brackets or encoded only, and leave a malformed line as written", () => {
    const read = (text: string) => rewriteFileLinks(text, (target) => (target === "a[1].md" ? "p/a" : null), () => {})
    expect([read("[t](<a[1].md>)"), read("[t](a%5B1%5D.md)"), read("[t](a[1].md)")]).toEqual(["[[p/a|t]]", "[[p/a|t]]", "[t](a[1].md)"])
    const malformed = "[a](".repeat(1_000)
    expect(rewriteFileLinks(malformed, () => "path", () => {})).toBe(malformed)
  })
})
