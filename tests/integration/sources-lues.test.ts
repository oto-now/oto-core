// @vitest-environment node
// Les sources d'une page lues (`docs/conception/sources-d-une-page.md` § Lire), sur une vraie base : les lignes et les champs de
// `read`, ce qu'il tait à qui ne lit pas une cible, une ligne recopiée qui ne change rien, `citation.cited_by`, le coût d'une
// page sans source, l'écran (`nodeLinks`, `nodeHistory`), une page publique, une copie et un export. L'écriture est essayée par `sources-ecrites.test.ts`, la règle
// en base par `sources-d-une-page.test.ts`. Portable : O de `seedReferenceOrg`.
import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { runCall, runRead } from "../../packages/plateforme/server/calls"
import { loadNode, nodeLinks, readPublicNode, shareNode } from "../../packages/plateforme/server/index"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { duplicateNode } from "../../packages/plateforme/server/nodes/duplicate"
import { nodeCitedBy } from "../../packages/plateforme/server/nodes/cited-by"
import { nodeHistory } from "../../packages/plateforme/server/nodes/history"
import { readNode } from "../../packages/plateforme/server/nodes/read"
import { restoreRevision } from "../../packages/plateforme/server/nodes/restore"
import { writeNode } from "../../packages/plateforme/server/nodes/write"
import { MAX_DATA_CHARS, MAX_RESULT_CHARS } from "../../packages/plateforme/server/tool-output"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, spyDb, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const SUITE = "the sources of a page, read"

const url = (name: string) => `https://sources.example.test/${name}`
type Target = { path: string; id: string; title: string }
type Cited = { page?: string; key?: string; file?: string; url?: string; label?: string; date?: string }

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: 60_000 }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql
  /** Une page que Léa ne lit pas. */
  let hidden: { path: string; id: string }
  let count = 0

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
    hidden = { path: "support/faq", id: ref.nodeId("support/faq") }
  }, SETUP_TIMEOUT)
  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const read = (person: Person, path: string, more: Record<string, unknown> = {}) => readNode(dbOf(person), ref.identityOf(person), { path, ...more })
  const lineOf = (text: string, start: string) => text.split("\n").find((line) => line.startsWith(start))
  async function page(title?: string, under = "ventes/devis"): Promise<Target> {
    const path = `${under === "" ? "" : `${under}/`}l${String(++count).padStart(3, "0")}`
    await ref.addNodes([{ path }])
    const id = ref.nodeId(path)
    const [row] = await seed.admin<{ title: string }[]>`update platform.nodes set title = coalesce(${title ?? null}, title) where id = ${id} returning title`
    return { path, id, title: row.title }
  }
  async function file(nodeId: string | null, name = "notes.txt", status = "ready"): Promise<string> {
    const [row] = await seed.admin<{ id: string }[]>`
      insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at)
      values (${ref.org.id}, ${nodeId}, ${name}, 'text/plain', 3, ${status}, ${ref.people.paul.id}, ${nodeId ? null : new Date(Date.now() + 3_600_000)}) returning id`
    return row.id
  }
  /** Des sources posées par la connexion d'administration, dans l'ordre, sans contrôle de droit. */
  async function plant(node: string, sources: Cited[], state = "published") {
    for (const [at, one] of sources.entries())
      await seed.admin`
        insert into platform.citations (org_id, node_id, state, position, target_node_id, target_key, target_file_id, target_url, label, dated_on)
        values (${ref.org.id}, ${node}, ${state}, ${at + 1}, ${one.page ?? null}, ${one.key ?? null}, ${one.file ?? null}, ${one.url ?? null}, ${one.label ?? null}, ${one.date ?? null})`
  }
  const rowsOf = (node: string) => seed.admin`select to_jsonb(c) as row from platform.citations c where node_id = ${node} and state = 'published' order by position`
  const deps = (person: Person) => ({ db: dbOf(person), identity: ref.identityOf(person), ctxCode: null, origin: "https://acme.test", activeConnectors: async () => new Set<string>() })
  const citedBy = (person: Person, args: Record<string, unknown>) => runCall(deps(person), { function: "citation.cited_by", arguments: args })
  const resultOf = (answer: { data?: unknown }) => (answer.data as { result: { total: number; pages: { path: string; title: string }[]; continue_from?: number } }).result

  it("should show the sources in the form that writes them, by their name of today, and in fields", async () => {
    const [node, cited] = [await page(), await page("Comité")]
    const notes = await file(cited.id)
    await plant(node.id, [{ page: cited.id, key: "objet", label: "Transcription", date: "2026-12-10" }, { page: cited.id }, { file: notes }, { url: url("a"), label: "Dossier" }, { url: url("b") }, { page: hidden.id, label: "Nom caché", date: "2026-01-02" }])
    const { text, data } = await read("lea", node.path)
    const lines = text.split("\n")
    const at = lines.findIndex((line) => line.startsWith("links out"))
    expect(lines[at + 1]).toBe(
      `sources (6): [[${cited.path}#objet|Transcription]] (2026-12-10) · [[${cited.path}|Comité]] · [notes.txt](/f/${notes}) · [Dossier](${url("a")}) · ${url("b")} · 1 not accessible to you`,
    )
    expect(data).toMatchObject({ sources_total: 6, sources_hidden: 1 })
    expect(data?.sources).toEqual([
      { kind: "page", path: cited.path, key: "objet", name: "Transcription", date: "2026-12-10" },
      { kind: "page", path: cited.path, name: "Comité" },
      { kind: "file", file: notes, name: "notes.txt" },
      { kind: "url", url: url("a"), name: "Dossier" },
      { kind: "url", url: url("b") },
    ])
    // Rien de la source cachée, sauf son nombre ; ni l'identifiant d'une ligne, ni sa place.
    expect(JSON.stringify([text, data])).not.toMatch(/Nom caché|support\/faq|2026-01-02/)
    expect(JSON.stringify(data?.sources)).not.toMatch(/position|"id"/)

    // Déplacée et renommée, la page citée suit ; à la corbeille, elle rejoint le nombre.
    await seed.admin`update platform.nodes set title = 'Comité de juin' where id = ${cited.id}`
    expect(lineOf((await read("lea", node.path)).text, "sources")).toContain(`[[${cited.path}|Comité de juin]]`)
    await seed.admin`update platform.nodes set deleted_at = now() where id = ${cited.id}`
    expect(lineOf((await read("lea", node.path)).text, "sources")).toBe(`sources (6): [Dossier](${url("a")}) · ${url("b")} · 4 not accessible to you`)
  })

  it("should show the sources of the draft with draft: true, and none of them without it", async () => {
    const node = await page()
    await plant(node.id, [{ url: url("a") }])
    // Aucun brouillon ouvert : celles de la page publiée.
    expect(lineOf((await read("lea", node.path, { draft: true })).text, "sources")).toBe(`sources (1): ${url("a")}`)
    const [{ revision }] = await seed.admin<{ revision: number }[]>`select revision from platform.nodes where id = ${node.id}`
    const ops = [{ op: "set_markdown", text: `---\nsources:\n  - ${url("b")}\n---` }]
    await writeNode(dbOf("lea"), ref.identityOf("lea"), { path: node.path, base_revision: revision, publish: false, ops }, { kind: "human" })
    expect(lineOf((await read("lea", node.path, { draft: true })).text, "sources")).toBe(`sources (2): ${url("a")} · ${url("b")}`)
    expect((await read("lea", node.path)).data?.sources).toEqual([{ kind: "url", url: url("a") }])
  })

  it("should list the pages that cite the page, 20 at most, and count those the caller reads alone", async () => {
    const cited = await page()
    const citing: Target[] = []
    for (let at = 0; at < 22; at++) citing.push(await page(`Citante ${at}`))
    for (const one of citing) await plant(one.id, [{ page: cited.id }, { page: cited.id, key: "autre" }])
    await plant(hidden.id, [{ page: cited.id }])
    // Un brouillon ne cite pas encore ; une page à la corbeille ne cite plus.
    await plant((await page()).id, [{ page: cited.id }], "draft")
    const trashed = await page()
    await plant(trashed.id, [{ page: cited.id }])
    await seed.admin`update platform.nodes set deleted_at = now() where id = ${trashed.id}`

    const { text, data } = await read("lea", cited.path)
    const line = lineOf(text, "cited as source by") ?? ""
    expect(line).toMatch(new RegExp(`^cited as source by \\(22\\): ${citing[0].path} — Citante 0 · `))
    expect(line).toMatch(/ · … and 2 more: citation\.cited_by lists them all$/)
    expect(data?.cited_as_source_by).toEqual(citing.slice(0, 20).map(({ path, title }) => ({ path, title })))
    expect(data?.cited_as_source_by_total).toBe(22)
    expect(text).not.toContain("support/faq")
    expect(resultOf(await citedBy("lea", { path: cited.path }))).toEqual({ total: 22, pages: citing.map(({ path, title }) => ({ path, title })) })
    await seed.admin`delete from platform.citations where node_id = ${hidden.id}`
  })

  it("should change nothing when each source of read is copied back as it is, whatever its name holds", async () => {
    const names = ["Simple", "A ] B", "A | B", 'Dit "ainsi"', "'Entre apostrophes'", "Note # 3", "Un · deux", "Point: final", "Au (2026-01-02)", "[[Double]]", "remove tout", "Deux\nlignes", "Fin \\", "- tiret", "é".repeat(200)]
    const node = await page()
    const holder = await page()
    const sources: Cited[] = []
    for (const name of names) sources.push({ page: (await page(name)).id })
    sources.push({ file: await file(holder.id, "a](b) # c.txt") }, { file: await file(holder.id, "x](https://y.txt"), date: "2026-12-10" })
    sources.push({ page: holder.id, key: "bloc", label: "Garde # moi", date: "2026-12-10" }, { url: url("a?b=(c)#d"), label: "Un ] deux" }, { page: hidden.id, label: "Nom caché" })
    await plant(node.id, sources)
    const before = await rowsOf(node.id)
    const { text, data } = await read("lea", node.path)
    const line = lineOf(text, "sources") ?? ""
    expect(line).toMatch(/^sources \(20\): /)
    // Les entrées, telles que la ligne les écrit : on la coupe devant chaque forme d'une source.
    const entries = line.replace(/^sources \(20\): /, "").split(/ · (?=\[\[ventes|\/f\/|\[[^\]]*.*?\]\((?:\/f|https)|1 not accessible)/).slice(0, -1)
    expect(entries).toHaveLength(19)
    expect(data?.sources).toHaveLength(19)
    for (const write of [(entry: string) => entry, (entry: string) => JSON.stringify(entry), (entry: string) => `'${entry.replaceAll("'", "''")}'`]) {
      const [{ revision }] = await seed.admin<{ revision: number }[]>`select revision from platform.nodes where id = ${node.id}`
      const markdown = ["---", "sources:", ...entries.map((entry) => `  - ${write(entry)}`), "---"].join("\n")
      const answer = await writeNode(dbOf("lea"), ref.identityOf("lea"), { path: node.path, base_revision: revision, ops: [{ op: "set_markdown", text: markdown }] }, { kind: "agent", ctx: null })
      expect(answer.data?.sources).toEqual({ added: 0, updated: 0, removed: 0, kept: 19, not_accessible: 1 })
      const strip = (rows: readonly { row?: unknown }[]) => rows.map(({ row }) => ({ ...(row as object), id: null }))
      expect(strip(await rowsOf(node.id))).toEqual(strip(before))
    }
  })

  it("should answer the same not_found for a target unknown or unreadable, by call as by read", async () => {
    const trashed = await page()
    const files = [await file(hidden.id), await file(trashed.id), await file(null), await file((await page()).id, "a.txt", "pending"), randomUUID()]
    await seed.admin`update platform.nodes set deleted_at = now() where id = ${trashed.id}`
    // Citées par une page que Léa lit : la réponse ne le dit pas.
    await plant((await page()).id, [{ page: hidden.id }, { page: trashed.id }, ...files.slice(0, 4).map((id) => ({ file: id }))])
    const refusals = async (args: Record<string, unknown>, named: string) => {
      const said = [await failureOf(citedBy("lea", args)), await failureOf(runRead(deps("lea"), { path: "citation.cited_by", arguments: args }))]
      return said.map((failure) => ({ code: failure?.code, message: failure?.message.replaceAll(named, "X") }))
    }
    const unknown = await refusals({ path: "ventes/devis/inconnue" }, "ventes/devis/inconnue")
    expect(unknown.map((one) => one.code)).toEqual(["not_found", "not_found"])
    for (const { path } of [hidden, trashed]) expect(await refusals({ path }, path), path).toEqual(unknown)
    const [absent, ...others] = await Promise.all([...files].reverse().map((id) => refusals({ file: id }, id)))
    expect(absent.map((one) => one.code)).toEqual(["not_found", "not_found"])
    for (const one of others) expect(one).toEqual(absent)
  })

  it("should answer for an address cited by a hidden page alone as for one never cited", async () => {
    await plant(hidden.id, [{ url: url("rare") }])
    const [rare, never] = [await citedBy("lea", { url: url("rare") }), await citedBy("lea", { url: url("jamais") })]
    const plain = (answer: unknown) => JSON.stringify(answer).replaceAll("/rare", "/jamais")
    expect(plain(rare)).toBe(plain(never))
    expect(resultOf(rare)).toEqual({ total: 0, pages: [] })
    // Paul la lit : c'est bien le droit qui la tait à Léa.
    expect(resultOf(await citedBy("paul", { url: url("rare") })).total).toBe(1)
    await seed.admin`delete from platform.citations where node_id = ${hidden.id}`
  })

  it("should judge each side in the service, on a connection whose policies hide nothing", async () => {
    const [node, cited] = [await page(), await page()]
    await plant(node.id, [{ page: hidden.id, label: "Nom caché" }, { file: await file(hidden.id, "caché.txt") }, { url: url("a") }])
    await plant(hidden.id, [{ page: cited.id }])
    // Une transaction demandée dans une autre la reprend, comme le client du paquet.
    const within = new AsyncLocalStorage<unknown>()
    const tx = (fn: (sql: unknown) => Promise<unknown>) => (within.getStore() ? fn(within.getStore()) : seed.admin.begin((sql) => within.run(sql, () => fn(sql))))
    const open = { tx } as unknown as PlatformDb
    const seen = await readNode(open, ref.identityOf("lea"), { path: node.path })
    expect(seen.data?.sources).toEqual([{ kind: "url", url: url("a") }])
    expect(seen.data?.sources_hidden).toBeGreaterThanOrEqual(2)
    expect(JSON.stringify(seen)).not.toMatch(/caché|support\/faq/)
    expect((await readNode(open, ref.identityOf("lea"), { path: cited.path })).data).not.toHaveProperty("cited_as_source_by")
    expect(resultOf(await runCall({ ...deps("lea"), db: open }, { function: "citation.cited_by", arguments: { path: cited.path } }))).toEqual({ total: 0, pages: [] })
    await seed.admin`delete from platform.citations where node_id = ${hidden.id}`
  })

  it("should find what cites a file or an address, under the form kept, and refuse a call without one target", async () => {
    const [node, holder] = [await page("Compte rendu"), await page()]
    const notes = await file(holder.id)
    await plant(node.id, [{ file: notes }, { url: url("dossier") }])
    const pages = [{ path: node.path, title: "Compte rendu" }]
    for (const args of [{ file: notes }, { url: `https://${ref.org.host}/f/${notes}` }, { url: "https://SOURCES.example.test:443/dossier" }]) expect(resultOf(await citedBy("lea", args)), JSON.stringify(args)).toEqual({ total: 1, pages })
    const { text } = await runRead(deps("lea"), { path: "citation.cited_by", arguments: { file: notes } })
    expect(text).toContain(`Pages that you can read and that cite the file notes.txt as a source (1):\n- ${node.path} — Compte rendu`)
    for (const args of [{}, { path: node.path, url: url("a") }, { url: "http://sources.example.test/a" }]) expect(await failureOf(citedBy("lea", args)), JSON.stringify(args)).toMatchObject({ code: "invalid_arguments" })
  })

  it("should give 200 pages per answer, then the rest from continue_from, their rights read in one query", async () => {
    const parent = await page()
    const paths = Array.from({ length: 205 }, (_, at) => `${parent.path}/n${String(at).padStart(3, "0")}`)
    await ref.addNodes(paths.map((path) => ({ path })))
    await seed.admin`
      insert into platform.citations (org_id, node_id, state, position, target_url)
      select org_id, id, 'published', 1, ${url("beaucoup")} from platform.nodes where org_id = ${ref.org.id} and path = any(${paths})`
    const spied = spyDb(dbOf("lea"))
    const first = resultOf(await runCall({ ...deps("lea"), db: spied.db }, { function: "citation.cited_by", arguments: { url: url("beaucoup") } }))
    expect([first.total, first.pages.length, first.continue_from]).toEqual([205, 200, 200])
    const rest = resultOf(await citedBy("lea", { url: url("beaucoup"), continue_from: 200 }))
    expect([...first.pages, ...rest.pages].map((one) => one.path)).toEqual(paths)
    expect(rest.continue_from).toBeUndefined()
    expect(spied.sent.length).toBeLessThan(12)
  })

  it("should read a page without source in as many queries as before, and one with both sides without one per page", async () => {
    const queries = async (target: Target) => {
      const spied = spyDb(dbOf("lea"))
      await readNode(spied.db, ref.identityOf("lea"), { path: target.path })
      return spied.sent.map((query) => String(query.detail))
    }
    const bare = await queries(await page())
    // Les liens sortants et entrants se lisaient déjà chacun par une instruction : les citations s'y joignent.
    expect(bare.filter((query) => /platform\.citations/.test(query))).toHaveLength(2)
    expect(bare.filter((query) => /platform\.citations/.test(query) && /platform\.links/.test(query))).toHaveLength(2)

    const costOf = async (each: number) => {
      const node = await page()
      const holder = await page()
      const cites: Cited[] = [{ page: holder.id }]
      for (let at = 0; at < each; at++) {
        cites.push({ page: (await page()).id })
        await plant((await page()).id, [{ page: node.id }])
      }
      await plant(node.id, cites)
      return (await queries(node)).length
    }
    const one = await costOf(1)
    expect(await costOf(8)).toBe(one)
    // Des droits à lire, et les pages à nommer : jamais une lecture par page.
    expect(one - bare.length).toBeLessThanOrEqual(3)
  })

  it("should give the screen the published sources and the citing pages the person reads, the others by their number alone", async () => {
    const [node, cited, citing] = [await page(), await page("Comité"), await page("Citante")]
    const notes = await file(cited.id)
    await plant(node.id, [{ page: hidden.id, label: "Nom caché", date: "2026-01-02" }, { page: cited.id, key: "objet", date: "2026-12-10" }, { file: notes }, { url: url("a") }, { file: await file(hidden.id, "caché.txt") }])
    await plant(node.id, [{ url: url("brouillon") }], "draft")
    for (const one of [citing, hidden]) await plant(one.id, [{ page: node.id }])
    const seen = await nodeLinks(dbOf("lea"), ref.identityOf("lea"), { path: node.path })
    expect(seen.sources).toEqual([
      { kind: "page", path: cited.path, key: "objet", name: "Comité", date: "2026-12-10" },
      { kind: "file", file: notes, name: "notes.txt" },
      { kind: "url", url: url("a") },
    ])
    expect([seen.sources_total, seen.sources_hidden]).toEqual([5, 2])
    expect(seen.cited_as_source_by).toEqual([{ id: citing.id, kind: "page", path: citing.path, title: "Citante" }])
    expect(seen.cited_as_source_by_total).toBe(1)
    expect(JSON.stringify(seen)).not.toMatch(/caché|support\/faq|2026-01-02|brouillon|position/)
    const bare = await nodeLinks(dbOf("lea"), ref.identityOf("lea"), { path: (await page()).path })
    expect(Object.keys(bare).sort()).toEqual(["links_in", "links_in_total", "links_out", "links_out_total"])
    await seed.admin`delete from platform.citations where node_id = ${hidden.id}`
  })

  it("should give the screen the rest of the citing pages by 20, the hidden ones neither listed nor counted, as citation.cited_by orders them", async () => {
    const cited = await page()
    const parent = await page()
    const paths = Array.from({ length: 45 }, (_, at) => `${parent.path}/s${String(at).padStart(3, "0")}`)
    // Semées à rebours : l'ordre rendu est celui du chemin, pas celui de l'écriture.
    await ref.addNodes([...paths].reverse().map((path) => ({ path })))
    await seed.admin`
      insert into platform.citations (org_id, node_id, state, position, target_node_id)
      select org_id, id, 'published', 1, ${cited.id} from platform.nodes where org_id = ${ref.org.id} and path = any(${paths})`
    await plant(hidden.id, [{ page: cited.id }])
    const rest = (person: Person, from: unknown) => nodeCitedBy(dbOf(person), ref.identityOf(person), { path: cited.path, continue_from: from })
    const first = await nodeLinks(dbOf("lea"), ref.identityOf("lea"), { path: cited.path })
    const [second, third, beyond] = [await rest("lea", "20"), await rest("lea", "40"), await rest("lea", "60")]
    expect([first.cited_as_source_by_total, second.total, third.total]).toEqual([45, 45, 45])
    expect([second.pages.length, second.continue_from, third.pages.length]).toEqual([20, 40, 5])
    expect(third).not.toHaveProperty("continue_from")
    expect(beyond).toEqual({ total: 45, pages: [] })
    const shown = [...(first.cited_as_source_by ?? []), ...second.pages, ...third.pages]
    expect(shown.map((one) => one.path)).toEqual(paths)
    expect(second.pages[0]).toEqual({ id: ref.nodeId(paths[20]), kind: "page", path: paths[20], title: paths[20] })
    expect(resultOf(await citedBy("lea", { path: cited.path })).pages.map((one) => one.path)).toEqual(paths)
    // Ada lit la page que Léa ne lit pas : c'est bien le droit qui la tait.
    expect((await rest("ada", 0)).total).toBe(46)
    for (const from of ["-1", "x", "1.5"]) await expect(rest("lea", from)).rejects.toMatchObject({ code: "invalid_arguments" })
    await expect(nodeCitedBy(dbOf("lea"), ref.identityOf("lea"), { path: hidden.path })).rejects.toMatchObject({ code: "not_found" })
    await seed.admin`delete from platform.citations where node_id = ${hidden.id}`
  })

  it("should read the screen of a page without source in 15 queries, as before its sources, and never one per source or citing page", async () => {
    const queries = async (target: Target) => {
      const spied = spyDb(dbOf("lea"))
      await loadNode(spied.db, ref.identityOf("lea"), { path: target.path })
      await nodeLinks(spied.db, ref.identityOf("lea"), { path: target.path })
      return spied.sent.length
    }
    const costOf = async (each: number) => {
      const node = await page()
      const cites: Cited[] = []
      for (let at = 0; at < each; at++) {
        cites.push({ page: (await page()).id })
        await plant((await page()).id, [{ page: node.id }])
      }
      await plant(node.id, cites)
      return queries(node)
    }
    expect(await queries(await page())).toBe(15)
    expect(await costOf(8)).toBe(await costOf(1))
  })

  it("should tell the history that a page has sources, hidden ones included, and keep them when a version is restored", async () => {
    const path = `ventes/devis/l${String(++count).padStart(3, "0")}`
    const write = (input: Record<string, unknown>) => writeNode(dbOf("lea"), ref.identityOf("lea"), { path, ...input }, { kind: "human" })
    await write({ title: "Versions", summary: "Deux versions.", ops: [{ op: "add_section", section: "A", text: "a1" }] })
    await write({ base_revision: 1, ops: [{ op: "replace_text", section: "A", find: "a1", text: "a2" }] })
    const history = (more: Record<string, unknown> = {}) => nodeHistory(dbOf("lea"), ref.identityOf("lea"), { path, ...more })
    expect(await history()).not.toHaveProperty("has_sources")
    const [node] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    await plant(node.id, [{ page: hidden.id }])
    expect((await history()).has_sources).toBe(true)
    await restoreRevision(dbOf("lea"), ref.identityOf("lea"), { path, revision: 1, base_revision: 2 })
    expect(await rowsOf(node.id)).toHaveLength(1)
  })

  it("should keep the fields under their ceiling with 20 long sources and 20 long citing pages", async () => {
    const node = await page()
    await plant(node.id, Array.from({ length: 20 }, (_, at) => ({ url: `${url(String(at))}${"z".repeat(440)}`, label: "é".repeat(200) })))
    for (let at = 0; at < 20; at++) await plant((await page("T".repeat(200))).id, [{ page: node.id }])
    const { text, data } = await read("lea", node.path)
    expect(JSON.stringify(data).length).toBeLessThanOrEqual(MAX_DATA_CHARS)
    expect(lineOf(text, "sources")).toContain("sources (20): ")
    expect(data).toMatchObject({ sources_total: 20, sources_hidden: 0, cited_as_source_by_total: 20 })
  })

  /** Une page dont l'en-tête est long : 20 sources, 20 pages citantes et, demandés, 50 enfants résumés ; `body` : ses paragraphes. */
  async function crowded(body: number, children: number): Promise<Target> {
    const node = await page()
    await plant(node.id, Array.from({ length: 20 }, (_, at) => ({ url: `${url(String(at))}${"z".repeat(440)}`, label: "\"".repeat(200) })))
    const citing: Target[] = []
    for (let at = 0; at < 20; at++) citing.push(await page("T".repeat(200)))
    for (const one of citing) await plant(one.id, [{ page: node.id }])
    const under = Array.from({ length: children }, (_, at) => `${node.path}/e${at}${"x".repeat(170)}`)
    await ref.addNodes(under.map((path) => ({ path, summary: "S".repeat(200) })))
    // Autant de liens entrants : l'en-tête et les champs qu'une page a sans aucune source.
    for (const one of citing) {
      const [block] = await ref.addBlocks(one.path, "published", [{ type: "paragraph", text: `[[${node.path}]]` }])
      await seed.admin`insert into platform.links (org_id, source_node_id, source_block_id, target_node_id, target_path) values (${ref.org.id}, ${one.id}, ${block}, ${node.id}, ${node.path})`
    }
    if (body > 0) await ref.addBlocks(node.path, "published", Array.from({ length: body }, (_, at) => ({ type: "paragraph" as const, text: `Paragraphe ${at} ${"m".repeat(400)}` })))
    return node
  }

  it.each([[0, 0], [28, 0], [28, 50], [2, 50]])("should stay under the ceiling of a result with a long header, and lose nothing: %i paragraphs, %i children", async (body, children) => {
    const node = await crowded(body, children)
    const texts: string[] = []
    let cursor: string | undefined
    do {
      const { text, data } = await read("lea", node.path, cursor === undefined ? {} : { cursor })
      expect(JSON.stringify({ ...data, text, next_actions: ["acme_write"] }).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
      texts.push(text)
      cursor = (data?.next_cursor as string | null | undefined) ?? undefined
    } while (cursor !== undefined && texts.length < 10)
    expect(texts.length).toBeLessThanOrEqual(3)
    const outside = "(not part of the page content) "
    const written = texts.join("\n").split("\n")
    // Après le texte, chaque ligne se dit hors du contenu ; à sa place dans l'en-tête, elle n'a rien à dire.
    const below = texts[0].includes("sources and pages citing this one: at the end of the text")
    expect(written.filter((line) => line.startsWith(outside))).toHaveLength(below ? 2 : 0)
    if (children > 0) expect(below).toBe(true)
    const lines = written.map((line) => (line.startsWith(outside) ? line.slice(outside.length) : line))
    // Chacune une fois et entière : la dernière source et la dernière page citante y sont.
    for (const start of ["sources (20): ", "cited as source by (20): "]) expect(lines.filter((line) => line.startsWith(start))).toHaveLength(1)
    expect(lines.find((line) => line.startsWith("sources (20): "))?.split(url("")).length).toBe(21)
    expect(lines.filter((line) => line.startsWith("Paragraphe "))).toHaveLength(body)
  })

  it("should give neither a source nor a number on a public page", async () => {
    const [node, citing] = [await page(undefined, ""), await page()]
    await plant(node.id, [{ url: url("publique"), label: "Libellé source" }, { page: hidden.id }])
    await plant(citing.id, [{ page: node.id }])
    const { data } = await shareNode(dbOf("ada"), ref.identityOf("ada"), { path: node.path, include_children: true })
    const view = await readPublicNode(ref.org.host, data.share.token)
    expect(view.node.path).toBe(node.path)
    expect(JSON.stringify(view)).not.toMatch(/source|cited|citation|hidden|sources\.example/i)
  })

  it("should tell the author of a copy how many of its sources they cannot read, and say nothing without one", async () => {
    const [node, open] = [await page(), await page()]
    await plant(node.id, [{ url: url("a") }, { page: hidden.id }, { file: await file(hidden.id) }])
    await plant(open.id, [{ url: url("a") }])
    const copy = await duplicateNode(dbOf("lea"), ref.identityOf("lea"), { path: node.path })
    expect(copy.data).toMatchObject({ count: 1, sources_hidden: 2 })
    expect(await rowsOf(copy.data.id)).toHaveLength(3)
    expect((await duplicateNode(dbOf("lea"), ref.identityOf("lea"), { path: open.path })).data).not.toHaveProperty("sources_hidden")
  })
})
