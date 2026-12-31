// @vitest-environment node
// Ce que le service laisse lire des sources d'une page (`docs/conception/sources-d-une-page.md` § Lire), sans base : seule une
// adresse se lit sans page qui la porte.
import { describe, expect, it } from "vitest"
import { ACCESS_LEVELS } from "../../packages/plateforme/server/access"
import { readableSources, type CitedSources } from "../../packages/plateforme/server/nodes/sources"

const NONE = { node_id: null, key: null, file_id: null, url: null }

describe("readableSources", () => {
  it("should serve an address without a page that holds it, and count a file without one as hidden", () => {
    const address: CitedSources["sources"][number] = { columns: { ...NONE, url: "https://example.com/a" }, holder: null, label: null, source: { target: { kind: "url", url: "https://example.com/a" }, label: null, date: null } }
    const file = (holder: string | null): CitedSources["sources"][number] => ({ columns: { ...NONE, file_id: "f" }, holder, label: null, source: { target: { kind: "file", id: "f" }, label: "notes.txt", date: null } })
    const levels = new Map([["lue", ACCESS_LEVELS.read], ["cachée", ACCESS_LEVELS.none]])
    expect(readableSources({ sources: [address, file(null), file("lue"), file("cachée"), file("inconnue")], hidden: 1 }, levels)).toEqual({ sources: [address, file("lue")], hidden: 4 })
  })
})
