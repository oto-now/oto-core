// @vitest-environment node
// Les fichiers d'une page importée suivent le droit d'écrire la page (`transfert-d-arborescence.md`) : une personne qui la
// lit seulement ne télécharge ni ne joint rien, une personne qui l'écrit importe comme avant, et un droit retiré pendant
// un téléchargement arrête le dépôt. Données inventées, bucket et téléchargement en mémoire.
import { strToU8 } from "fflate"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { treeImportArgsSchema } from "../../packages/plateforme/schemas/tree-transfer"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { nodeImportTree, setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import type { SourceAnswer } from "../../packages/plateforme/server/uploads-fetch"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const storage = vi.hoisted(() => ({ store: null as MemoryFileStore | null }))
vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => storage.store,
}))

const TIMEOUT = 180_000
const SUITE = "files of an imported page, and the right to write it"
const IDS = ["1", "2"].map((n) => `${n.repeat(8)}-1111-4111-8111-111111111111`)
type Who = "ada" | "claire"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  const people = {} as Record<Who, { db: PlatformDb; identity: Identity }>
  let parent: string
  /** Les fichiers téléchargés, et ce qu'un essai fait pendant l'un d'eux. */
  let downloads: string[]
  let during: (id: string) => Promise<void>

  const answer = (text: string, type: string): SourceAnswer => {
    const bytes = strToU8(text)
    return { status: 200, location: null, length: bytes.byteLength, type, body: (async function* () { yield bytes })(), discard: () => {} }
  }
  const pivot = JSON.stringify({
    format: "oto-tree",
    version: 1,
    exported_at: "2026-12-28T00:00:00Z",
    source: { org: "source" },
    roots: [{ path: "base", name: "pieces" }],
    nodes: [{ path: "pieces", kind: "page", title: "Pièces", summary: "Inventée.", blocks: IDS.map((id, rank) => ({ type: "file", text: null, data: { file_id: id, name: `note_${rank}.txt`, size: 5, mime: "text/plain" }, key: null })) }],
    files: IDS.map((id, rank) => ({ id, name: `note_${rank}.txt`, size: 5, url: `https://exemple.test/${id}` })),
  })

  const importing = (who: Who, collision: "skip" | "overwrite") =>
    nodeImportTree.run({ ...people[who], ctx: null, origin: `https://${o.host}` }, treeImportArgsSchema.parse({ source_url: "https://exemple.test/base.json", parent, space: "everyone", collision }) as never)

  /** Les lignes `files` de la page, tout état compris. */
  const attached = () => fx.admin<{ status: string }[]>`
    select f.status from platform.files f join platform.nodes n on n.id = f.node_id where n.org_id = ${o.org.id} and n.path = ${`${parent}/pieces`}`

  /** Le niveau de toute l'organisation sur la page. */
  const organisation = async (level: "read" | "write") => {
    await fx.admin`delete from platform.access_rules r using platform.nodes n where n.id = r.node_id and n.org_id = ${o.org.id} and n.path = ${`${parent}/pieces`}`
    await fx.admin`insert into platform.access_rules (org_id, node_id, subject_org, level) select org_id, id, true, ${level} from platform.nodes where org_id = ${o.org.id} and path = ${`${parent}/pieces`}`
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    for (const who of ["ada", "claire"] as const) {
      const user = o.people[who]
      people[who] = { db: fx.as(user), identity: await resolveIdentity(fx.as(user), o.host, { userId: user.id, email: user.email }) }
    }
    storage.store = memoryFileStore()
    vi.stubGlobal("fetch", storage.store.fetch)
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (url) => {
        const id = IDS.find((one) => String(url).includes(one))
        if (!id) return answer(pivot, "application/json")
        downloads.push(id)
        await during(id)
        return answer("Salut", "text/plain")
      },
    })
  }, TIMEOUT)

  beforeEach(async () => {
    parent = `droits_${hex(3)}`
    downloads = []
    during = async () => {}
    const { db, identity } = people.ada
    await writeNodeLazily(db, identity, { path: parent, kind: "page", title: parent, summary: "Un dossier.", space: "everyone" }, { kind: "agent", ctx: null })
    await writeNodeLazily(db, identity, { path: `${parent}/pieces`, kind: "page", title: "Pièces", summary: "Une page.", space: "everyone" }, { kind: "agent", ctx: null })
  })

  afterAll(async () => {
    setTreeFetchDeps({})
    vi.unstubAllGlobals()
    await fx?.cleanup()
  }, TIMEOUT)

  it.each(["skip", "overwrite"] as const)("should download and attach nothing for a reader (%s)", async (collision) => {
    await organisation("read")
    const objects = storage.store?.objects.size
    const { text, data } = await importing("claire", collision)
    expect(data?.refused).toMatchObject([{ path: `${parent}/pieces` }])
    expect(text).not.toContain("(file note_")
    expect({ rows: await attached(), downloads, objects: storage.store?.objects.size }).toEqual({ rows: [], downloads: [], objects })
  })

  it("should attach the files for a writer who is not the author, and write the page", async () => {
    await organisation("write")
    const { data } = await importing("claire", "skip")
    expect({ refused: data?.refused ?? [], updated: data?.updated }).toEqual({ refused: [], updated: [`${parent}/pieces`] })
    expect((await attached()).map(({ status }) => status)).toEqual(["ready", "ready"])
  })

  it("should attach the files of a page the import creates", async () => {
    const page = `${parent}/pieces`
    await fx.admin`delete from platform.nodes where org_id = ${o.org.id} and path = ${page}`
    const { data } = await importing("ada", "skip")
    expect({ refused: data?.refused ?? [], created: data?.created }).toEqual({ refused: [], created: [page] })
    expect(await attached()).toHaveLength(2)
  })

  it("should stop attaching once the right to write is gone, during a download", async () => {
    await organisation("write")
    during = async (id) => {
      if (id === IDS[1]) await organisation("read")
    }
    const { data } = await importing("claire", "skip")
    expect((data?.refused as { path: string }[]).map(({ path }) => path)).toEqual([`${parent}/pieces (file note_1.txt)`, `${parent}/pieces`])
    expect(await attached()).toHaveLength(1)
  })
})
