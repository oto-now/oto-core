// @vitest-environment node
// Un corps HTML mis en lignes avant l'accord (`confirm-html.ts`) : ce que l'analyseur ne lit pas refuse le tout, par la même
// erreur qu'un contenu qui ne peut pas être montré. Ce qu'il montre est joué dans `tests/unit/confirm-read.test.ts`.
import { afterEach, describe, expect, it, vi } from "vitest"
import { htmlLines } from "../../packages/plateforme/server/connectors/confirm-html"
import { Unreadable } from "../../packages/plateforme/server/connectors/confirm-lines"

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

describe("HTML that cannot be shown", () => {
  it("should refuse half characters, alone or in a row, and keep whole ones", () => {
    for (const html of ["\uDC00\uDC00", "<p>a\uD800</p>", "\uD800\uD800b"]) expect(() => htmlLines(html, "Text"), JSON.stringify(html)).toThrow(Unreadable)
    expect(htmlLines("<p>\u{1F600}</p>", "Text")).toContain("\u{1F600}")
    expect(htmlLines("&#xDC00;&#xDC00;x", "Text")).toContain("\uFFFD\uFFFDx")
  })

  it("should refuse a text on which the parser fails, whatever its error", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {})
    broken.on = true
    expect(() => htmlLines("<p>secret</p>", "Text")).toThrow(Unreadable)
    expect(JSON.stringify(said.mock.calls)).not.toContain("secret")
  })
})
