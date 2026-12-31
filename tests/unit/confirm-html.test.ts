// @vitest-environment node
// Un corps HTML mis en lignes avant l'accord (`confirm-html.ts`) : ce que l'analyseur ne lit pas refuse le tout, par la même
// erreur qu'un contenu qui ne peut pas être montré. Ce qu'il montre est joué dans `tests/unit/confirm-read.test.ts`.
import { afterEach, describe, expect, it, vi } from "vitest"
import { htmlLines } from "../../packages/plateforme/server/connectors/confirm-html"
import { HTML_CHARS_MAX, HTML_DEPTH_MAX, HtmlBudget } from "../../packages/plateforme/server/connectors/confirm-html-page"
import { fieldLines } from "../../packages/plateforme/server/connectors/confirm-fields"
import { oneLine, Unreadable } from "../../packages/plateforme/server/connectors/confirm-lines"

const broken = vi.hoisted(() => ({ on: false }))
// `parse5` est une dépendance du paquet, pas de la racine : la doublure le désigne chez lui.
vi.mock("../../packages/plateforme/node_modules/parse5", async (original) => {
  const real = await original<typeof import("../../packages/plateforme/node_modules/parse5")>()
  const parse: typeof real.parse = (html, options) => {
    if (broken.on) throw new RangeError("Invalid code point")
    return real.parse(html, options)
  }
  return { ...real, parse }
})

afterEach(() => {
  broken.on = false
  vi.restoreAllMocks()
})

const lines = (html: string) => htmlLines(html, "Text", new HtmlBudget())

describe("HTML that cannot be shown", () => {
  it("should refuse half characters, alone or in a row, and keep whole ones", () => {
    for (const html of ["\uDC00\uDC00", "<p>a\uD800</p>", "\uD800\uD800b"]) expect(() => lines(html), JSON.stringify(html)).toThrow(Unreadable)
    expect(lines("<p>\u{1F600}</p>")).toContain("\u{1F600}")
    expect(lines("&#xDC00;&#xDC00;x")).toContain("\uFFFD\uFFFDx")
  })

  it("should refuse a text on which the parser fails, whatever its error", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {})
    broken.on = true
    expect(() => lines("<p>secret</p>")).toThrow(Unreadable)
    expect(JSON.stringify(said.mock.calls)).not.toContain("secret")
  })
})

describe("HTML read within bounds", () => {
  const nested = (depth: number) => `${"<div>".repeat(depth)}deep`

  it("should read a large message whole", () => {
    const row = '<tr><td style="padding:4px"><a href="https://a.example/p?x=1&amp;y=2">Read</a><img src="https://a.example/i.png" alt="x"></td></tr>\n'
    const html = `<table>${row.repeat(Math.ceil(396_000 / row.length))}</table>`
    const shown = lines(html).join("\n")
    expect(shown.match(/Read/g)).toHaveLength(html.match(/<tr>/g)?.length ?? 0)
    expect(shown).toContain("https://a.example/p?x=1&y=2")
  })

  it("should refuse a page too large, too deep or with too many elements, and say what to do", () => {
    const cases: [string, RegExp][] = [
      ["x".repeat(HTML_CHARS_MAX + 1), /too large; simplify it, or do this in the service itself/],
      [nested(HTML_DEPTH_MAX), /nested too deeply; simplify it/],
      ["<br>".repeat(80_000), /too many elements; simplify it/],
      [`<p ${Array.from({ length: 80_000 }, (_, index) => `a${index}`).join(" ")}>x</p>`, /too many elements/],
      ["<!---->".repeat(80_000), /too many elements/],
    ]
    for (const [html, why] of cases) {
      expect(() => lines(html), String(why)).toThrow(why)
      expect(() => lines(html), String(why)).toThrow(Unreadable)
    }
    expect(lines(nested(HTML_DEPTH_MAX - 10))).toContain("deep")
    // Des éléments refermés ne comptent plus dans l'imbrication.
    expect(lines("<b><i><p>x</b></i></p>".repeat(1_000)).join("")).toContain("x")
  })

  it("should count every page of one approval together", () => {
    const budget = new HtmlBudget()
    const half = "x".repeat(HTML_CHARS_MAX / 2 + 1)
    htmlLines(half, "Text", budget)
    expect(() => htmlLines(half, "Text", budget)).toThrow(/too large/)
    // Un commentaire relu et le document d'un cadre comptent aussi.
    expect(() => lines("<!--[if mso]>".repeat(20_000))).toThrow(/too large/)
    expect(() => lines(`<iframe srcdoc="${nested(HTML_DEPTH_MAX)}"></iframe>`)).toThrow(/nested too deeply/)
  })

  it("should take a time that grows with the length of a value, not with its square", () => {
    const blanks = " ".repeat(300_000)
    const [commas, opened] = [",".repeat(300_000), "(".repeat(300_000)]
    const at = performance.now()
    expect(oneLine(`a${blanks}b`)).toBe(`a${blanks}b`)
    expect(lines(`<a href="a${blanks}b">x</a>`).join("")).toContain(`a${blanks}b`)
    expect(lines(`<img srcset="a${commas}b ${opened}">`).join("")).toContain(`a${commas}b`)
    // Un temps au carré demanderait des dizaines de secondes.
    expect(performance.now() - at).toBeLessThan(5_000)
    const long = Array.from({ length: 10_001 }, () => 1)
    expect(() => fieldLines({ kind: "value", path: "v", label: "V" }, long, {}, new HtmlBudget())).toThrow(/more than 10000 items/)
  })
})

describe("what a page holds beside its text", () => {
  it("should show what some versions of Outlook only display, text and addresses", () => {
    expect(lines('<p>Hello</p><!--[if mso]><p>Pay <a href="https://b.example">here</a></p><img alt="Logo"><![endif]-->')).toEqual([
      "Text:", "```text", "Hello", "```",
      "Shown by some versions of Outlook only:", "```text", "Pay here", "```",
      "Addresses in what some versions of Outlook only show:", "```text", "https://b.example", "```",
      "Texts of images, links and fields in what some versions of Outlook only show:", "```text", "Logo", "```",
    ])
    // Quelle que soit la condition, et même si tout le texte est là.
    for (const opening of ["[if (gte mso 9)|(IE)]", " [IF !mso]", "[if false]"]) expect(lines(`<!--${opening}>Only<![endif]-->`), opening).toEqual(["Text: none", "Shown by some versions of Outlook only:", "```text", "Only", "```"])
    expect(lines("<!--[if mso]>a<!--[if gte mso 9]>b<![endif]-->").join("\n")).toContain("a\nb")
    // L'autre forme laisse son contenu dans la page ; un commentaire ordinaire ne s'affiche nulle part, mais part : son nombre est dit.
    expect(lines("<!--[if !mso]><!-->All<!--<![endif]--><!-- note -->")).toEqual(["Text:", "```text", "All", "```", "Comments in the HTML version, sent but never displayed: 1"])
  })

  it("should show the title and the style of a vector image, which hide nothing there", () => {
    const shown = lines("<p>Hello</p><svg><title>Pay 200</title><style>Pay 300</style></svg>").join("\n")
    expect(shown).toContain("Pay 200")
    expect(shown).toContain("Pay 300")
  })

  it("should show the document of a frame, and the texts of links, options and fields", () => {
    expect(lines(`<p>a</p><iframe srcdoc="<a href='https://c.example' title='More'>b</a>"></iframe><input placeholder="Name"><option label="One">`)).toEqual([
      "Text:", "```text", "a\n\nb", "```",
      "Addresses in the HTML version:", "```text", "https://c.example", "```",
      "Texts of images, links and fields in the HTML version:", "```text", "Name\nOne\nMore", "```",
    ])
  })
})
