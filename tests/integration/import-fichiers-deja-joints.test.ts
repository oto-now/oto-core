// @vitest-environment node
// Une page réimportée en `overwrite` (`transfert-d-arborescence.md`) réutilise ses fichiers déjà joints : même nom et
// mêmes octets, aucune copie de plus ; des octets changés font une copie neuve, l'ancienne restant à l'historique ; deux
// fichiers identiques de la source restent deux. Données inventées, bucket et téléchargement en mémoire.
import { strToU8 } from "fflate"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import type { SourceAnswer } from "../../packages/plateforme/server/uploads-fetch"
import { connectMcp } from "../helpers/mcp"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const storage = vi.hoisted(() => ({ store: null as MemoryFileStore | null }))
vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => storage.store,
}))

const TIMEOUT = 180_000
const SUITE = "files of a page imported again"
const HOST = `depot-${hex(4)}.test`

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let session: Awaited<ReturnType<typeof connectMcp>>
  let ctx: string
  let parent: string
  /** Les fichiers de la source : le nom et le texte de chacun, que chaque essai change entre deux imports. */
  let source: { id: string; name: string; text: string }[]
  /** Le fichier de la source qui ne se télécharge pas, s'il y en a un. */
  let missing: string | null = null

  const answer = (text: string, type: string): SourceAnswer => {
    const bytes = strToU8(text)
    return { status: 200, location: null, length: bytes.byteLength, type, body: (async function* () { yield bytes })(), discard: () => {} }
  }
  const pivot = () => JSON.stringify({
    format: "oto-tree",
    version: 1,
    exported_at: "2026-12-28T00:00:00Z",
    source: { org: "source" },
    roots: [{ path: "base", name: "pieces" }],
    nodes: [{ path: "pieces", kind: "page", title: "Pièces", summary: "Inventée.", blocks: source.map(({ id, name, text }) => ({ type: "file", text: null, data: { file_id: id, name, size: text.length, mime: "text/plain" }, key: null })) }],
    files: source.map(({ id, name, text }) => ({ id, name, size: text.length, url: `https://${HOST}/${id}` })),
  })

  /** Un import en `overwrite` ; rend les fichiers joints et ceux que la page publiée cite, dans l'ordre. */
  async function importAgain(): Promise<{ attached: string[]; cited: string[] }> {
    const called = await session.call("call", { ctx, function: "node.import_tree", arguments: { source_url: `https://${HOST}/base.json`, parent, space: "everyone", collision: "overwrite" } })
    expect(called.isError, called.text).toBe(false)
    const attached = await fx.admin<{ id: string }[]>`
      select f.id from platform.files f join platform.nodes n on n.id = f.node_id
       where n.org_id = ${o.org.id} and n.path = ${`${parent}/pieces`} and f.status = 'ready' order by f.created_at, f.id`
    const cited = await fx.admin<{ id: string }[]>`
      select b.data ->> 'file_id' as id from platform.blocks b join platform.nodes n on n.id = b.node_id
       where n.org_id = ${o.org.id} and n.path = ${`${parent}/pieces`} and b.type = 'file' order by b.position`
    return { attached: attached.map(({ id }) => id), cited: cited.map(({ id }) => id) }
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    storage.store = memoryFileStore()
    vi.stubGlobal("fetch", storage.store.fetch)
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (url) => {
        const address = String(url)
        if (address.includes("base.json")) return answer(pivot(), "application/json")
        const file = source.find(({ id }) => address.includes(id))
        if (!file || file.id === missing) throw new Error(`unknown address ${address}`)
        return answer(file.text, "text/plain")
      },
    })
    const ada = o.people.ada
    session = await connectMcp({ host: o.host }, { id: ada.id, email: ada.email, accessToken: (await fx.sessionFor(ada)).accessToken })
    ctx = (await session.openContext("Réimporte une page et ses fichiers")).code
  }, TIMEOUT)

  beforeEach(async () => {
    const ada = o.people.ada
    parent = `reprise_${hex(3)}`
    const identity = await resolveIdentity(fx.as(ada), o.host, { userId: ada.id, email: ada.email })
    await writeNodeLazily(fx.as(ada), identity, { path: parent, kind: "page", title: parent, summary: "Un dossier de Tout le monde.", space: "everyone" }, { kind: "agent", ctx: null })
  })

  afterAll(async () => {
    setTreeFetchDeps({})
    vi.unstubAllGlobals()
    await fx?.cleanup()
  }, TIMEOUT)

  it("should keep the attached copy when its name and bytes are the same", async () => {
    source = [{ id: "11111111-1111-4111-8111-111111111111", name: "note.txt", text: "Salut" }]
    const first = await importAgain()
    expect(first.attached).toHaveLength(1)
    expect(first.cited).toEqual(first.attached)
    expect(await importAgain()).toEqual(first)
  })

  it("should attach a new copy when the bytes changed at the same size, and keep the old one for the history", async () => {
    source = [{ id: "11111111-1111-4111-8111-111111111111", name: "note.txt", text: "Salut" }]
    const first = await importAgain()
    source = [{ ...source[0], text: "Adieu" }]
    const second = await importAgain()
    expect(second.attached).toHaveLength(2)
    expect(second.attached).toContain(first.cited[0])
    expect(second.cited).toHaveLength(1)
    expect(second.cited).not.toEqual(first.cited)
  })

  it("should keep two identical files of the source as two, at every import", async () => {
    source = ["1", "2"].map((n) => ({ id: `${n.repeat(8)}-1111-4111-8111-111111111111`, name: "note.txt", text: "Salut" }))
    const first = await importAgain()
    expect(new Set(first.cited).size).toBe(2)
    const second = await importAgain()
    expect(second.attached).toEqual(first.attached)
    expect([...second.cited].sort()).toEqual([...first.cited].sort())
  })

  it("should attach the file anew when the kept object cannot be read", async () => {
    source = [{ id: "11111111-1111-4111-8111-111111111111", name: "note.txt", text: "Salut" }]
    const first = await importAgain()
    vi.spyOn(console, "error").mockImplementation(() => {})
    await storage.store?.remove(`${o.org.id}/${first.cited[0]}`)
    const second = await importAgain()
    vi.restoreAllMocks()
    expect(second.cited).not.toEqual(first.cited)
  })

  it("should say again, at every import, a file that did not arrive, until the page holds it", async () => {
    const lost = { id: "22222222-2222-4222-8222-222222222222", name: "plan_2026_final.txt", text: "perdu" }
    source = [{ id: "11111111-1111-4111-8111-111111111111", name: "note.txt", text: "Salut" }, lost]
    const refusedBy = async (more: Record<string, unknown>) => {
      const called = await session.call("call", { ctx, function: "node.import_tree", arguments: { source_url: `https://${HOST}/base.json`, parent, space: "everyone", ...more } })
      expect(called.isError, called.text).toBe(false)
      return [...called.text.matchAll(/^- (\S+ \(file [^)]+\)): (.+)$/gm)].map(([, path, reason]) => ({ path, reason }))
    }
    missing = lost.id
    const path = `${parent}/pieces (file ${lost.name})`
    expect(await refusedBy({})).toEqual([{ path, reason: expect.stringContaining("could not download it") }])
    for (const more of [{}, { check_only: true }, { collision: "complete" }]) {
      expect(await refusedBy(more), JSON.stringify(more)).toEqual([{ path, reason: expect.stringContaining("did not arrive at an earlier import") }])
    }
    missing = null
    expect(await refusedBy({ collision: "overwrite" })).toEqual([])
    expect(await refusedBy({})).toEqual([])
  })
})
