// @vitest-environment node
// Le relevé d'une arborescence (`transfert-d-arborescence.md` § Relevé de contrôle), sur une vraie base : ce que la
// validation à blanc compte dans la source est ce que `node.count` compte une fois l'arbre importé, tableau de plus de
// 5 000 lignes compris ; `node.check` lit toutes les lignes ; ce qu'on ne lit pas ne se compte pas. Données inventées,
// aucun réseau.
import { strToU8 } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { treeImportArgsSchema } from "../../packages/plateforme/schemas/tree-transfer"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { nodeImportTree, setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import { checkTree, nodeCheck } from "../../packages/plateforme/server/transfer/inspect"
import { nodeCount } from "../../packages/plateforme/server/transfer/tally"
import type { SourceAnswer } from "../../packages/plateforme/server/uploads-fetch"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const TIMEOUT = 180_000
const SUITE = "tally of a tree"
/** Au-delà des 5 000 lignes qu'une lecture filtrée admet ; la dernière par clé cite un chemin absent. */
const ROWS = 5_060

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  const people = {} as Record<"ada" | "claire", { db: PlatformDb; identity: Identity }>
  const parent = `reprise_${hex(3)}`
  const root = `${parent}/base`

  const context = (person: "ada" | "claire") => ({ ...people[person], ctx: null, origin: `https://${o.host}` })
  const count = (person: "ada" | "claire", path: string) => nodeCount.run(context(person), { path } as never)

  /** Une page, une procédure, un tableau court à une cellule vide, un tableau long. */
  function source(): string {
    const page = (path: string, kind: string, text: string) => ({ path, kind, title: `Titre ${path}`, summary: "Inventé.", blocks: [{ type: "paragraph", text, data: {}, key: null }] })
    const table = (path: string, rows: unknown[]) => ({
      path,
      kind: "table",
      title: `Titre ${path}`,
      summary: "Inventé.",
      table: { header: { columns: [{ name: "cle", type: "text" }, { name: "note", type: "text" }], key: "cle", closed: false }, rows },
    })
    const row = (rank: number) => {
      const cle = `L${String(rank).padStart(5, "0")}`
      return { key: cle, set: { cle, note: rank === ROWS - 1 ? "base/absente" : `Note ${rank}` } }
    }
    return JSON.stringify({
      format: "oto-tree",
      version: 1,
      exported_at: "2026-12-28T00:00:00Z",
      source: { org: "source" },
      roots: [{ path: "base", name: "base" }],
      nodes: [
        page("base", "page", "Accueil."),
        page("base/accueillir", "procedure", "Saluer."),
        table("base/court", [{ key: "A", set: { cle: "A", note: "Une note" } }, { key: "B", set: {} }]),
        table("base/long", Array.from({ length: ROWS }, (_, rank) => row(rank))),
      ],
    })
  }

  const importing = (args: Record<string, unknown>) =>
    nodeImportTree.run(context("ada"), treeImportArgsSchema.parse({ source_url: "https://exemple.test/base.json", parent, space: "everyone", ...args }) as never)

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    for (const person of ["ada", "claire"] as const) {
      const user = o.people[person]
      people[person] = { db: fx.as(user), identity: await resolveIdentity(fx.as(user), o.host, { userId: user.id, email: user.email }) }
    }
    await writeNodeLazily(people.ada.db, people.ada.identity, { path: parent, kind: "page", title: "Reprise", summary: "Un dossier de Tout le monde.", space: "everyone" }, { kind: "agent", ctx: null })
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (): Promise<SourceAnswer> => {
        const bytes = strToU8(source())
        return { status: 200, location: null, length: bytes.byteLength, type: "application/json", body: (async function* () { yield bytes })(), discard: () => {} }
      },
    })
  }, TIMEOUT)

  afterAll(async () => {
    setTreeFetchDeps({})
    await fx?.cleanup()
  }, TIMEOUT)

  it("should count in the source, before the import, what node.count finds after it, a table over 5,000 rows included", async () => {
    const planned = await importing({ check_only: true })
    let run = await importing({})
    while (run.data?.continue_from) run = await importing({ continue_from: run.data.continue_from })
    const arrived = await count("ada", root)

    const totals = { nodes: { page: 1, procedure: 1, table: 2 }, rows: ROWS + 2, cells: 2 * ROWS + 3, files: 0, file_bytes: 0 }
    const tables = [{ path: "court", rows: 2, cells: 3 }, { path: "long", rows: ROWS, cells: 2 * ROWS }]
    expect({ source: planned.data?.source, tables: planned.data?.source_tables }).toEqual({ source: totals, tables: tables.map((table) => ({ ...table, path: `base/${table.path}` })) })
    expect(arrived.data).toEqual({ path: root, ...totals, broken_links: 1, tables: tables.map((table) => ({ ...table, path: `${root}/${table.path}` })) })
    expect(planned.text).toContain("In the source, to compare with node.count after the import: 1 page, 1 procedure, 2 tables (5,062 rows, 10,123 cells filled), 0 attached files (0 bytes).")
    expect(arrived.text).toContain(`Under ${root}, that you can read, itself included: 1 page, 1 procedure, 2 tables (5,062 rows, 10,123 cells filled), 0 attached files (0 bytes).`)
  })

  it("should read every row of a long table in node.check", async () => {
    const checked = await nodeCheck.run(context("ada"), { path: root } as never)
    expect(checked.data?.problems).toEqual([`${root}/long: links to base/absente, which does not exist or that you cannot read`])
  })

  it("should check a large tree call after call, each problem said once", async () => {
    // Chaque lecture de l'horloge avance d'une minute : un appel contrôle un nœud, puis rend la main ; le tableau long
    // s'arrête à sa première page, et la réponse le dit.
    let clock = 0
    const now = () => (clock += 60_000)
    const said: string[] = []
    const stops: (number | null)[] = []
    const partial: string[] = []
    let next: number | null = 0
    while (next !== null) {
      const check = await checkTree(people.ada.db, people.ada.identity, root, { from: next, now })
      said.push(...check.findings.map((finding) => finding.path))
      partial.push(...check.partial)
      stops.push((next = check.next))
    }
    expect({ said, stops }).toEqual({ said: [], stops: [1, 2, 3, null] })
    expect(partial).toEqual([`${root}/long: reading stopped by the time limit after its first 1,000 rows, the others are not checked.`])
  })

  it("should leave a table it could not finish to the next call, which reads it whole", async () => {
    // Trois lectures de l'horloge avant le tableau long (le départ, puis un nœud chacune), le temps écoulé à sa deuxième page.
    let reads = 0
    const now = () => (++reads > 4 ? 60_000 : 0)
    const first = await checkTree(people.ada.db, people.ada.identity, root, { now })
    expect(first).toMatchObject({ findings: [], next: 3, partial: [] })
    const second = await checkTree(people.ada.db, people.ada.identity, root, { from: 3 })
    expect(second).toMatchObject({ next: null, partial: [], findings: [{ path: `${root}/long`, link: true }] })
  })

  it("should stop at 2,000 problems, say so, and never say that nothing is to fix", async () => {
    const path = `${parent}/absents`
    const header = { columns: [{ name: "cle", type: "text" }, { name: "note", type: "text" }], key: "cle" }
    await writeNodeLazily(people.ada.db, people.ada.identity, { path, kind: "table", title: "Absents", summary: "Inventé.", space: "everyone", header }, { kind: "agent", ctx: null })
    await fx.admin`
      insert into platform.blocks (org_id, node_id, state, type, key, data)
      select n.org_id, n.id, 'published', 'row', 'L' || lpad(i::text, 5, '0'), jsonb_build_object('cle', 'L' || lpad(i::text, 5, '0'), 'note', 'absents/page_' || i)
        from platform.nodes n, generate_series(1, 9000) i where n.org_id = ${o.org.id} and n.path = ${path}`
    const checked = await nodeCheck.run(context("ada"), { path } as never)
    expect(checked.data?.problems).toHaveLength(2_000)
    expect(checked.data?.partial).toContain(`${path}: reading stopped at 2,000 problems after its first 5,000 rows, the others are not checked.`)
    expect((await count("ada", path)).data?.broken_links).toBeNull()
    expect(checked.text).not.toContain("Nothing to fix")
  })

  it("should say the same thing of a link to nothing and of a link to a content the caller cannot read", async () => {
    const path = `${parent}/liens`
    const hidden = `${parent}/cachee`
    await writeNodeLazily(people.ada.db, people.ada.identity, { path: hidden, kind: "page", title: "Cachée", summary: "Privée.", space: "private" }, { kind: "agent", ctx: null })
    await writeNodeLazily(people.ada.db, people.ada.identity, { path, kind: "page", title: "Liens", summary: "Deux liens.", space: "everyone", ops: [{ op: "insert_after", text: `Voir [[${hidden}]] et [[${parent}/nulle_part]].` }] }, { kind: "agent", ctx: null })
    const said = async (person: "ada" | "claire") => (await nodeCheck.run(context(person), { path } as never)).data?.problems
    const line = (target: string) => `${path}: links to ${target}, which does not exist or that you cannot read`
    expect({ ada: await said("ada"), claire: await said("claire") }).toEqual({ ada: [line(`${parent}/nulle_part`)], claire: [line(hidden), line(`${parent}/nulle_part`)] })
  })

  it("should count the attached files of the tree with their bytes, and nothing a person cannot read", async () => {
    const [page] = await fx.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${o.org.id} and path = ${root}`
    for (const [size, status] of [[1_200, "ready"], [800, "ready"], [500, "pending"]] as const) {
      await fx.admin`insert into platform.files (org_id, node_id, name, mime, size, status, created_by) values (${o.org.id}, ${page.id}, 'note.txt', 'text/plain', ${size}, ${status}, ${o.people.ada.id})`
    }
    await writeNodeLazily(people.ada.db, people.ada.identity, { path: `${root}/a_moi`, kind: "page", title: "À moi", summary: "Privée.", space: "private" }, { kind: "agent", ctx: null })
    const seen = async (person: "ada" | "claire") => {
      const { data } = await count(person, root)
      return { pages: (data?.nodes as { page: number }).page, files: data?.files, bytes: data?.file_bytes }
    }
    expect({ ada: await seen("ada"), claire: await seen("claire") }).toEqual({ ada: { pages: 2, files: 2, bytes: 2_000 }, claire: { pages: 1, files: 2, bytes: 2_000 } })
    await expect(count("claire", `${root}/a_moi`)).rejects.toMatchObject({ code: "not_found" })
  })
})
