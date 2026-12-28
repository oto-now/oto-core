// @vitest-environment node
// Les fichiers joints d'un arbre importé (`transfert-d-arborescence.md`), par un vrai appel MCP : chacun relu à son adresse
// signée, puis joint à la page d'arrivée. Cette adresse ne reste nulle part après l'import, qu'un fichier arrive ou non :
// ni dans la base (journal compris), ni dans la réponse, ni au log. Données inventées, bucket et téléchargement en mémoire.
import { strToU8 } from "fflate"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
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
const SUITE = "signed addresses of the files of an imported tree"
/** Ce que porte chaque adresse signée, et rien d'autre. */
const SIGNATURE = `signature${hex(8)}`
const parent = `reprise_${hex(3)}`
const HOST = `depot-${hex(4)}.test`
const FILES = [
  { id: "11111111-1111-4111-8111-111111111111", name: "arrive.txt" },
  { id: "22222222-2222-4222-8222-222222222222", name: "refuse.txt" },
  { id: "33333333-3333-4333-8333-333333333333", name: "coupe.txt" },
  { id: "44444444-4444-4444-8444-444444444444", name: "interdit.exe" },
] as const

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let session: Awaited<ReturnType<typeof connectMcp>>

  const answer = (status: number, text: string, type: string): SourceAnswer => {
    const bytes = strToU8(text)
    return { status, location: null, length: bytes.byteLength, type, body: (async function* () { yield bytes })(), discard: () => {} }
  }
  const pivot = JSON.stringify({
    format: "oto-tree",
    version: 1,
    exported_at: "2026-12-28T00:00:00Z",
    source: { org: "source" },
    roots: [{ path: "base", name: `fichiers_${hex(3)}` }],
    nodes: [{ path: "base", kind: "page", title: "Pièces", summary: "Inventée.", blocks: FILES.map(({ id, name }) => ({ type: "file", text: null, data: { file_id: id, name, size: 5, mime: "text/plain" }, key: null })) }],
    files: FILES.map(({ id, name }) => ({ id, name, size: 5, url: `https://${HOST}/${name}?X-Amz-Signature=${SIGNATURE}` })),
  })

  /** Les tables de la plateforme dont une ligne contient `text`. */
  async function tablesWith(text: string): Promise<string[]> {
    const tables = await fx.admin<{ name: string }[]>`select tablename as name from pg_tables where schemaname = 'platform' order by 1`
    const found: string[] = []
    for (const { name } of tables) {
      const [row] = await fx.admin<{ here: boolean }[]>`select exists (select 1 from platform.${fx.admin(name)} t where t::text like ${`%${text}%`}) as here`
      if (row.here) found.push(name)
    }
    return found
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
        if (address.includes("base.json")) return answer(200, pivot, "application/json")
        if (address.includes("refuse.txt")) return answer(403, `Denied: ${address}`, "text/plain")
        if (address.includes("coupe.txt")) throw new Error(`connection reset: ${address}`)
        return answer(200, "Salut", "text/plain")
      },
    })
    const ada = o.people.ada
    const identity = await resolveIdentity(fx.as(ada), o.host, { userId: ada.id, email: ada.email })
    await writeNodeLazily(fx.as(ada), identity, { path: parent, kind: "page", title: "Reprise", summary: "Un dossier de Tout le monde.", space: "everyone" }, { kind: "agent", ctx: null })
    session = await connectMcp({ host: o.host }, { id: ada.id, email: ada.email, accessToken: (await fx.sessionFor(ada)).accessToken })
  }, TIMEOUT)

  afterAll(async () => {
    setTreeFetchDeps({})
    vi.unstubAllGlobals()
    await fx?.cleanup()
  }, TIMEOUT)

  it("should attach the file that arrives, name the others, and keep no signed address anywhere", async () => {
    const logs: unknown[] = []
    for (const method of ["error", "warn", "log", "info"] as const) vi.spyOn(console, method).mockImplementation((...said) => void logs.push(...said))
    const { code } = await session.openContext("Importe un arbre et ses fichiers")
    const source = `https://${HOST}/base.json?X-Amz-Signature=${SIGNATURE}`
    const called = await session.call("call", { ctx: code, function: "node.import_tree", arguments: { source_url: source, parent, space: "everyone" } })
    await session.flush()
    vi.restoreAllMocks()

    expect(called.isError, called.text).toBe(false)
    const files = await fx.admin<{ name: string; status: string }[]>`select name, status from platform.files where org_id = ${o.org.id}`
    expect(files.map(({ name, status }) => ({ name, status }))).toEqual([{ name: "arrive.txt", status: "ready" }])
    for (const { name } of FILES.slice(1)) expect(called.text).toContain(name)

    expect(await tablesWith("node.import_tree")).toContain("journal")
    const said = [JSON.stringify(called), ...logs.map((one) => (one instanceof Error ? `${one.message}\n${one.stack}` : JSON.stringify(one)))].join("\n")
    for (const secret of [SIGNATURE, HOST]) {
      expect(await tablesWith(secret)).toEqual([])
      expect(said).not.toContain(secret)
    }
  })
})
