// @vitest-environment node
// Le texte d'un fichier servi en parties par `read` (`lecture-des-fichiers.md` § Trois paliers), sans base : chaque partie
// dans la clôture du texte entier, sous la phrase qui dit ce qu'il est, sous le plafond de 45 000 caractères ; les parties
// redonnent le texte.
import { describe, expect, it } from "vitest"
import { PlatformError } from "../../packages/plateforme/server/errors"
import type { Served } from "../../packages/plateforme/server/nodes/read-body"
import { FILE_NOTICE } from "../../packages/plateforme/server/nodes/read-fence"
import { paginate } from "../../packages/plateforme/server/nodes/read-pages"
import { MAX_RESULT_CHARS } from "../../packages/plateforme/server/tool-output"

const NODE = { id: "n-1", path: "ventes/devis", title: "Devis" }

/** Toutes les parties d'un corps, par leurs curseurs. */
function partsOf(served: Omit<Served, "blocks">): { text: string; data: Record<string, unknown> }[] {
  const out: { text: string; data: Record<string, unknown> }[] = []
  let cursor: string | undefined
  do {
    const { text, data } = paginate({ input: { file: "f-1", cursor } as never, node: NODE, prefix: "acme", header: "notes.md (60 KB)", served: { ...served, blocks: [] }, data: {}, nextActions: [], teamId: null })
    out.push({ text, data: data ?? {} })
    cursor = (data?.next_cursor as string | null | undefined) ?? undefined
  } while (cursor !== undefined)
  return out
}

const fence = { name: "notes.md", info: "markdown" }
const lines = (count: number, line: string) => Array.from({ length: count }, (_, index) => `${index} ${line}`).join("\n")

describe("the text of a file served in parts", () => {
  it("should carry the same fence and the same notice in every part, longer than any run of the whole text, under the limit", () => {
    // La suite d'accents graves est au milieu : les autres parties portent la même clôture qu'elle demande.
    const body = `${lines(1_500, '"guillemets" et \\ barres')}\n\`\`\`\`\n${lines(3_000, "x".repeat(30))}`
    const parts = partsOf({ body, fence, footer: ["Fin."] })
    expect(parts.length).toBeGreaterThan(3)
    const texts = parts.map(({ text }, index) => {
      const last = index === parts.length - 1
      const head = index === 0 ? "notes.md (60 KB)" : `# notes.md (continued, part ${index + 1} of ${parts.length})`
      const open = `${head}\n\n${FILE_NOTICE}\n\`\`\`\`\`markdown\n`
      const close = `\n\`\`\`\`\`\n\n${last ? "Fin." : `Continued (part ${index + 1} of ${parts.length}): `}`
      expect([text.startsWith(open), text.includes(close)]).toEqual([true, true])
      return text.slice(open.length, text.lastIndexOf(close))
    })
    expect(texts.join("\n")).toBe(body)
    for (const { text, data } of parts) expect(JSON.stringify({ ...data, text, next_actions: [] }).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
  })

  it("should serve a text that fits in one result in its fence alone", () => {
    expect(partsOf({ body: "a;b", fence, footer: [] })).toEqual([{ text: "notes.md (60 KB)\n\n```markdown\na;b\n```", data: {} }])
  })

  it("should put the lines around the fence of an outline in its first and last parts only", () => {
    const parts = partsOf({ body: lines(3_000, "x".repeat(20)), fence: { ...fence, before: "outline:", after: "Read one." }, footer: [] })
    expect(parts.map(({ text }) => [text.includes("\n\noutline:\nText of this file."), text.endsWith("\n```\nRead one.")])).toEqual([[true, false], [false, true]])
  })

  it("should refuse in parts a text whose fence would take the place of the text", () => {
    const run = (count: number) => () => partsOf({ body: `${"`".repeat(count)}\n${lines(3_000, "x".repeat(30))}`, fence, footer: [] })
    // La plus longue clôture admise se compte dans chaque partie : aucune ne passe le plafond.
    for (const { text, data } of run(999)()) expect(JSON.stringify({ ...data, text, next_actions: [] }).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(run(1_000)).toThrow(new PlatformError("too_large", 'notes.md holds a run of 1,000 backticks, too long to serve its text in parts: read it again with "raw": true.'))
  })

  it("should leave the parts of a page without fence nor notice, under its title", () => {
    const parts = partsOf({ body: lines(3_000, "x".repeat(20)), footer: [] })
    expect(parts[1].text.startsWith("# Devis (continued, part 2 of 2)\n\n")).toBe(true)
    expect(parts.some(({ text }) => text.includes("```") || text.includes(FILE_NOTICE))).toBe(false)
  })
})
