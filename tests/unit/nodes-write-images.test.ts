// @vitest-environment node
// L'adresse des images qu'une écriture ajoute (`server/nodes/write-images.ts`, `schemas/image-address.ts`) : `https`
// seulement, celles que la page portait déjà gardées telles quelles. Fonctions pures, sans base.
import { describe, expect, it } from "vitest"
import { imageAddress } from "../../packages/plateforme/schemas/image-address"
import type { DocBlock } from "../../packages/plateforme/server/nodes/document"
import { applyOps } from "../../packages/plateforme/server/nodes/ops"
import { checkImages } from "../../packages/plateforme/server/nodes/write-images"

const block = (type: string, text: string | null, data: Record<string, unknown>, id: string): DocBlock => ({ id, type, text, data, key: null, position: 1, revision: 1, provenance: {} })
const image = (src: string, id = "a0000000-0000-4000-8000-000000000001") => block("image", null, { src, alt: "Plan" }, id)

/** Une page réécrite en entier par un texte, comme `write` l'applique avant la base. */
function rewritten(current: DocBlock[], text: string, tolerant = false) {
  const applied = applyOps(current, [{ op: "set_markdown", text }], { path: "ventes/devis", tolerant })
  return checkImages({ current, tolerant }, applied)
}

describe("imageAddress", () => {
  it("should keep an https address, write what would cut it in a link as %XX, and give null for any other", () => {
    expect(imageAddress("https://x.test/é/a.png?b=c&d=[e]#f")).toBe("https://x.test/é/a.png?b=c&d=[e]#f")
    expect(imageAddress("HTTPS://x.test/a.png")).toBe("HTTPS://x.test/a.png")
    expect(imageAddress("https://x.test/plan_(1).png")).toBe("https://x.test/plan_%281%29.png")
    expect(imageAddress("https://x.test/a b\"c'<d>\n\u200b.png")).toBe("https://x.test/a%20b%22c%27%3Cd%3E%0A%E2%80%8B.png")
    for (const src of ["", "a.png", "//x.test/a.png", "http://x.test/a.png", "data:image/png;base64,AAAA", "https://", "https:///a.png", " https://x.test/a.png"]) expect(imageAddress(src), src).toBeNull()
  })

  it("should refuse an address too long once written", () => {
    const at = (tail: string) => `https://x.test/${tail}`
    expect(imageAddress(at("a".repeat(1_985)))).toHaveLength(2_000)
    expect(imageAddress(at("a".repeat(1_986)))).toBeNull()
    expect(imageAddress(at("(".repeat(700)))).toBeNull()
  })
})

describe("checkImages", () => {
  it("should accept a new https image, ready for a link, and leave an attached image alone", () => {
    const { blocks } = rewritten([], "![Plan](https://x.test/plan_(1).png)")
    expect(blocks[0].data).toEqual({ src: "https://x.test/plan_%281%29.png", alt: "Plan" })
    const attached = block("image", null, { file_id: "f1000000-0000-4000-8000-000000000001" }, "b")
    expect(checkImages({ current: [], tolerant: false }, { blocks: [attached] }).blocks[0]).toBe(attached)
  })

  it("should refuse a new image at any other address, without repeating that address", () => {
    expect(() => rewritten([], "![Plan](http://x.test/p.png)")).toThrow("Image « Plan »: an image needs an https address of 2,000 characters at most. Attach the image to the page instead, or write its address as a link. Nothing was written.")
    expect(() => rewritten([], "![Plan](not-an-https-address)")).toThrow("stands for an address that read does not show")
  })

  it("should keep an image of before the rule, its id and its address, when the page is written back as read", () => {
    for (const src of ["http://x.test/p.png", "a.png", "https://x.test/plan_(1).png"]) {
      const old = image(src)
      const read = src.startsWith("https") ? "https://x.test/plan_%281%29.png" : "not-an-https-address"
      const { blocks } = rewritten([old], `Un texte neuf.\n\n![Plan](${read})`)
      expect(blocks[1], src).toMatchObject({ id: old.id, data: { src } })
    }
  })

  it("should keep the image of an imported file as text, its address included, and count it", () => {
    const { blocks, keptAsText } = rewritten([], "![Plan](http://x.test/p.png)\n\n![Vue](https://x.test/v.png)", true)
    expect(blocks.map(({ type, text }) => ({ type, text }))).toEqual([
      { type: "code", text: "![Plan](http://x.test/p.png)" },
      { type: "image", text: null },
    ])
    expect(keptAsText).toBe(1)
  })
})
