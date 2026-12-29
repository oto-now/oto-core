// @vitest-environment node
// Les dates et l'auteur d'origine d'un arbre repris (`transfert-d-arborescence.md` § Dates et auteur d'origine), sur une
// vraie base : réservés à un administrateur qui les demande ; servis à côté des dates d'ici, sur les pages et les lignes ;
// la modification d'origine se tait après une écriture faite ici ; aucune session ne les écrit ; un nom s'en retire.
// Données inventées, aucun réseau.
import { strToU8 } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { forgetOrigins } from "../../packages/plateforme/cli/origins-forget.mjs"
import { treeImportArgsSchema } from "../../packages/plateforme/schemas/tree-transfer"
import { loadNode, readNode } from "../../packages/plateforme/server/nodes/read"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { tableRows } from "../../packages/plateforme/server/tables/rows"
import { tableWrite } from "../../packages/plateforme/server/tables/write"
import { nodeImportTree, setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { runImport } from "../../packages/plateforme/server/transfer/import"
import type { SourceAnswer } from "../../packages/plateforme/server/uploads-fetch"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const TIMEOUT = 180_000
const SUITE = "original dates and authors of a tree taken over"

const CREATED = "2025-03-03T09:00:00+01:00"
const UPDATED = "2025-04-02T18:30:00+02:00"
const origin = { created_at: CREATED, updated_at: UPDATED, created_by: "Inès Valmont", updated_by: "Paul Orsel" }
const served = { created_at: "2025-03-03T08:00:00+00:00", updated_at: "2025-04-02T16:30:00+00:00", created_by: "Inès Valmont", updated_by: "Paul Orsel", taken_over_at: expect.any(String) }
const createdOnly = { created_at: served.created_at, created_by: "Inès Valmont", taken_over_at: expect.any(String) }

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  const people = {} as Record<"ada" | "claire", { db: PlatformDb; identity: Identity }>

  const context = (person: "ada" | "claire") => ({ ...people[person], ctx: null, origin: `https://${o.host}` })
  const write = (input: Record<string, unknown>) => writeNodeLazily(people.ada.db, people.ada.identity, input, { kind: "agent", ctx: null })

  /** Deux pages dans un ordre qui n'est pas l'alphabétique, et un tableau dont une ligne n'a pas d'origine. */
  const pivot = (base: string, change: Record<string, unknown> = {}) => ({
    format: "oto-tree",
    version: 2,
    exported_at: "2026-12-28T00:00:00Z",
    source: { org: "source" },
    roots: [{ path: base, name: base }],
    nodes: [
      { path: base, kind: "page", title: "Base", summary: "Inventée.", blocks: [{ type: "paragraph", text: "Un texte.", data: {}, key: null }], origin },
      { path: `${base}/zeste`, kind: "page", title: "Zeste", summary: "Inventée.", blocks: [] },
      { path: `${base}/abricot`, kind: "page", title: "Abricot", summary: "Inventée.", blocks: [], origin: { created_by: "Inès Valmont" } },
      {
        path: `${base}/suivi`,
        kind: "table",
        title: "Suivi",
        summary: "Inventé.",
        table: {
          header: { columns: [{ name: "cle", type: "text" }, { name: "note", type: "text" }], key: "cle", closed: true },
          rows: [{ key: "A", set: { cle: "A", note: "Une" }, origin }, { key: "B", set: { cle: "B", note: "Deux" } }],
        },
        origin,
      },
    ],
    ...change,
  })

  async function importing(source: unknown, args: Record<string, unknown>, person: "ada" | "claire" = "ada") {
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (): Promise<SourceAnswer> => {
        const bytes = strToU8(JSON.stringify(source))
        return { status: 200, location: null, length: bytes.byteLength, type: "application/json", body: (async function* () { yield bytes })(), discard: () => {} }
      },
    })
    return nodeImportTree.run(context(person), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", ...args }) as never)
  }

  /** Un dossier de Tout le monde, neuf, où un arbre arrive. */
  async function folder(): Promise<string> {
    const path = `origines_${hex(4)}`
    await write({ path, kind: "page", title: "Reprise", summary: "Un dossier.", space: "everyone" })
    return path
  }
  const read = (path: string, person: "ada" | "claire" = "ada") => readNode(people[person].db, people[person].identity, { path })
  const rowsOf = async (table: string) => {
    const output = await tableRows.run(context("ada"), { table } as never)
    return Object.fromEntries((output.data?.rows as { key: string; origin?: unknown }[]).map((row) => [row.key, row.origin]))
  }
  const under = async (path: string) => (await fx.admin<{ path: string }[]>`select path from platform.nodes where org_id = ${o.org.id} and starts_with(path, ${`${path}/`}) and deleted_at is null order by position, path`).map((row) => row.path)

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    for (const person of ["ada", "claire"] as const) {
      const user = o.people[person]
      people[person] = { db: fx.as(user), identity: await resolveIdentity(fx.as(user), o.host, { userId: user.id, email: user.email }) }
    }
  }, TIMEOUT)

  afterAll(async () => {
    setTreeFetchDeps({})
    await fx?.cleanup()
  }, TIMEOUT)

  it("should refuse, before any write, a member who asks for them and a source that carries them without asking", async () => {
    const parent = await folder()
    await expect(importing(pivot("base"), { parent, space: "everyone", take_over: true }, "claire")).rejects.toMatchObject({ code: "forbidden" })
    await expect(importing(pivot("base"), { parent, space: "everyone" })).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("3 node(s) and 1 row(s)") })
    expect(await under(parent)).toEqual([])
  })

  it.each([
    ["a date in the future", { nodes: [{ path: "base", kind: "page", title: "B", summary: "S.", origin: { created_at: "2999-01-01T00:00:00Z" } }] }, "nodes.0.origin.created_at"],
    ["a date without its offset", { nodes: [{ path: "base", kind: "page", title: "B", summary: "S.", origin: { created_at: "2025-03-03T09:00:00" } }] }, "nodes.0.origin.created_at"],
    ["an update before the creation", { nodes: [{ path: "base", kind: "page", title: "B", summary: "S.", origin: { created_at: UPDATED, updated_at: CREATED } }] }, "nodes.0.origin"],
    ["an email address as a name", { nodes: [{ path: "base", kind: "page", title: "B", summary: "S.", origin: { created_by: "ines@exemple.test" } }] }, "nodes.0.origin.created_by"],
    ["a name with a line separator", { nodes: [{ path: "base", kind: "page", title: "B", summary: "S.", origin: { created_by: "Inès\u2028id: autre" } }] }, "nodes.0.origin.created_by"],
    ["a name with an invisible character", { nodes: [{ path: "base", kind: "page", title: "B", summary: "S.", origin: { updated_by: "Inès\u202exyz" } }] }, "nodes.0.origin.updated_by"],
    ["an empty origin", { nodes: [{ path: "base", kind: "page", title: "B", summary: "S.", origin: {} }] }, "nodes.0.origin"],
    ["an origin in version 1", { version: 1 }, "version 2"],
  ])("should refuse the whole source for %s, naming the field", async (_, change, said) => {
    const parent = await folder()
    await expect(importing(pivot("base", change), { parent, take_over: true })).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining(said) })
    expect(await under(parent)).toEqual([])
  })

  it("should serve the origin of pages and rows next to the date and author of the import, in the order of the source", async () => {
    const parent = await folder()
    const output = await importing(pivot("base"), { parent, space: "everyone", take_over: true })
    expect(output.data).toMatchObject({ refused: [], skipped: [], problems: [] })
    expect(await under(parent)).toEqual(expect.arrayContaining([`${parent}/base`]))
    expect((await loadNode(people.ada.db, people.ada.identity, { path: `${parent}/base` })).children.map((child) => child.title)).toEqual(["Zeste", "Abricot", "Suivi"])

    const page = await read(`${parent}/base`)
    expect(page.data).toMatchObject({ origin: served })
    expect(page.text).toContain("origin: created 2025-03-03 by Inès Valmont, updated 2025-04-02 by Paul Orsel (as given by the platform it was taken over from on ")
    expect(Date.parse(String(page.data?.updated_at))).toBeGreaterThan(Date.now() - TIMEOUT)
    expect((await read(`${parent}/base/zeste`)).data).not.toHaveProperty("origin")
    expect((await read(`${parent}/base/abricot`)).data?.origin).toEqual({ created_by: "Inès Valmont", taken_over_at: expect.any(String) })
    // Le tableau, fermé après ses lignes : la dernière écriture de l'import ne fait pas taire sa modification d'origine.
    expect((await read(`${parent}/base/suivi`)).data).toMatchObject({ origin: served })
    expect(await rowsOf(`${parent}/base/suivi`)).toEqual({ A: served, B: undefined })
  })

  it("should keep the creation and stop serving the update once a page or a row is changed here", async () => {
    const parent = await folder()
    await importing(pivot("base"), { parent, space: "everyone", take_over: true })
    const { node } = { node: await loadNode(people.ada.db, people.ada.identity, { path: `${parent}/base` }) }
    await write({ path: `${parent}/base`, base_revision: node.revision, ops: [{ op: "set_markdown", text: "Un autre texte." }] })
    await tableWrite.run(context("ada"), { table: `${parent}/base/suivi`, rows: [{ key: "A", set: { note: "Changée" } }] } as never)
    expect((await read(`${parent}/base`)).data?.origin).toEqual(createdOnly)
    expect((await rowsOf(`${parent}/base/suivi`)).A).toEqual(createdOnly)
  })

  it("should give no origin to a page that was already there, even overwritten, and replace the update of one taken over", async () => {
    const parent = await folder()
    await write({ path: `${parent}/base`, kind: "page", title: "Déjà là", summary: "Née ici.", space: "everyone", ops: [{ op: "set_markdown", text: "D'ici." }] })
    await importing(pivot("base"), { parent, space: "everyone", take_over: true, collision: "overwrite" })
    expect((await read(`${parent}/base`)).data).not.toHaveProperty("origin")

    const later = { ...origin, created_at: "2024-01-01T00:00:00Z", updated_at: "2025-05-05T10:00:00Z", updated_by: "Lou Marchal" }
    const again = pivot("base")
    again.nodes[3] = { ...again.nodes[3], origin: later, table: { header: { columns: [{ name: "cle", type: "text" }, { name: "note", type: "text" }], key: "cle", closed: true }, rows: [{ key: "A", set: { cle: "A", note: "Trois" }, origin: later }] } } as never
    await importing(again, { parent, space: "everyone", take_over: true, collision: "overwrite" })
    const replaced = { ...served, updated_at: "2025-05-05T10:00:00+00:00", updated_by: "Lou Marchal" }
    expect((await read(`${parent}/base/suivi`)).data?.origin).toEqual(replaced)
    expect((await rowsOf(`${parent}/base/suivi`)).A).toEqual(replaced)
  })

  it("should keep the original update of a page created by one call and filled by the next", async () => {
    const parent = await folder()
    const plan = await importPlan("json", strToU8(JSON.stringify(pivot("base"))), "arbre.json")
    // Chaque lecture de l'horloge avance d'une minute : un appel fait une étape, puis rend la main.
    let clock = 0
    const now = () => (clock += 60_000)
    let next: string | undefined
    let calls = 0
    do {
      const run = await runImport(context("ada"), plan, { source_url: "x", parent, space: "everyone", take_over: true, source: "arbre.json", ...(next ? { continue_from: next } : {}) }, now)
      expect(run.report.refused).toEqual([])
      next = run.next ?? undefined
      calls++
    } while (next)
    expect(calls).toBeGreaterThan(4)
    expect((await read(`${parent}/base`)).data?.origin).toEqual(served)
    expect((await read(`${parent}/base/suivi`)).data?.origin).toEqual(served)
    expect((await rowsOf(`${parent}/base/suivi`)).A).toEqual(served)
  })

  it("should take the rows of a following batch into the same table, in place, and range its new pages after those already there", async () => {
    const parent = await folder()
    const first = pivot("base")
    const [page, , , table] = first.nodes
    if (!table.table) throw new Error("no table in the source")
    // Un tableau en plusieurs lots ne se ferme qu'au dernier : fermé, il refuserait les lignes à venir.
    table.table.header.closed = false
    await importing(first, { parent, space: "everyone", take_over: true })
    const titles = async () => (await loadNode(people.ada.db, people.ada.identity, { path: `${parent}/base` })).children.map((child) => child.title)
    const following = { ...first, nodes: [{ ...table, table: { ...table.table, rows: [{ key: "C", set: { cle: "C", note: "Trois" }, origin }] } }] }
    const output = await importing(following, { parent, space: "everyone", take_over: true, collision: "overwrite" })
    expect(output.data).toMatchObject({ refused: [] })
    expect(await titles()).toEqual(["Zeste", "Abricot", "Suivi"])
    expect((await read(`${parent}/base/suivi`)).data?.origin).toEqual(served)
    expect(await rowsOf(`${parent}/base/suivi`)).toEqual({ A: served, B: undefined, C: served })

    await importing({ ...first, nodes: [{ ...page, path: "base/aneth", title: "Aneth" }] }, { parent, space: "everyone", take_over: true })
    expect(await titles()).toEqual(["Zeste", "Abricot", "Suivi", "Aneth"])
    expect((await read(`${parent}/base`)).data?.origin).toEqual(served)
  })

  it("should give no origin to a row born here, even overwritten by the source, and name it in the answer", async () => {
    const parent = await folder()
    const first = pivot("base")
    const [, , , table] = first.nodes
    if (!table.table) throw new Error("no table in the source")
    table.table.header.closed = false
    await importing(first, { parent, space: "everyone", take_over: true })
    const suivi = `${parent}/base/suivi`
    await tableWrite.run(context("ada"), { table: suivi, rows: [{ key: "C", set: { cle: "C", note: "D'ici" } }] } as never)
    table.table.rows = [{ key: "C", set: { cle: "C", note: "De la source" }, origin }]
    const output = await importing(first, { parent, space: "everyone", take_over: true, collision: "overwrite" })
    expect((await rowsOf(suivi)).C).toBeUndefined()
    expect(output.data?.without_origin).toEqual([`${suivi} (row C)`])
    expect(output.text).toContain("Already there before the import: they keep no original date or name")
  })

  it("should let no session write an origin, nor a person who cannot read a content see its origin", async () => {
    const parent = await folder()
    await importing(pivot("base"), { parent, space: "private", take_over: true })
    const [node] = await fx.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${o.org.id} and path = ${`${parent}/base`}`
    const seen = (person: "ada" | "claire") => people[person].db.tx((sql) => sql`select node_id from platform.node_origins where node_id = ${node.id}`)
    expect({ ada: (await seen("ada")).length, claire: (await seen("claire")).length }).toEqual({ ada: 1, claire: 0 })
    await expect(people.ada.db.tx((sql) => sql`update platform.node_origins set created_by = 'Autre' where node_id = ${node.id}`)).rejects.toMatchObject({ code: "42501" })
    await expect(people.ada.db.tx((sql) => sql`select platform.take_over_node(${node.id}, '{}'::jsonb, true)`)).rejects.toMatchObject({ code: "42501" })
    await expect(people.claire.db.tx((sql) => sql`select platform.take_over_node(${node.id}, '{}'::jsonb, true)`, "server")).rejects.toMatchObject({ code: "42501" })
  })

  it("should find a name whatever its spaces and the writing of its accents", async () => {
    const mark = hex(4)
    const [{ slug }] = await fx.admin<{ slug: string }[]>`select slug from platform.orgs where id = ${o.org.id}`
    const parent = await folder()
    const page = (path: string, by: string) => ({ path, kind: "page", title: "Une page", summary: "Inventée.", origin: { created_by: by } })
    const spelt = [`Inès  ${mark}`, `Inès ${mark}`.normalize("NFD"), `Inès\u00a0${mark}`]
    await importing(pivot("base", { nodes: [page("base", "Une autre"), ...spelt.map((name, rank) => page(`base/p${rank}`, name))] }), { parent, space: "everyone", take_over: true })
    expect((await forgetOrigins(fx.admin, { slug, name: ` INÈS ${mark}\n`, apply: true })).nodes).toBe(3)
    expect((await forgetOrigins(fx.admin, { slug, name: `Inès ${mark}`, apply: false })).nodes).toBe(0)
  })

  it("should count, then remove, a name from every origin of the organisation, keeping the dates", async () => {
    const parent = await folder()
    const name = `Inès ${hex(4)}`
    const named = { ...origin, created_by: name }
    const source = pivot("base")
    source.nodes[0] = { ...source.nodes[0], origin: named } as never
    source.nodes[3] = { ...source.nodes[3], table: { header: { columns: [{ name: "cle", type: "text" }], key: "cle", closed: false }, rows: [{ key: "A", set: { cle: "A" }, origin: named }] } } as never
    await importing(source, { parent, space: "everyone", take_over: true })
    const [{ slug }] = await fx.admin<{ slug: string }[]>`select slug from platform.orgs where id = ${o.org.id}`
    const found = { nodes: 1, rows: 1, paths: [`${parent}/base`, `${parent}/base/suivi`] }
    expect(await forgetOrigins(fx.admin, { slug, name: name.toUpperCase(), apply: false })).toEqual(found)
    expect((await read(`${parent}/base`)).data?.origin).toMatchObject({ created_by: name })
    expect(await forgetOrigins(fx.admin, { slug, name: name.toUpperCase(), apply: true })).toEqual(found)
    const kept = { created_at: served.created_at, updated_at: served.updated_at, updated_by: served.updated_by, taken_over_at: served.taken_over_at }
    expect((await read(`${parent}/base`)).data?.origin).toEqual(kept)
    expect((await rowsOf(`${parent}/base/suivi`)).A).toEqual(kept)
  })
})
