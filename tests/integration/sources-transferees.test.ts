// @vitest-environment node
// Les sources d'une page à l'import d'un `.md` et au transfert d'une arborescence (`docs/conception/sources-d-une-page.md`
// § Import et export), sur une vraie base : les trois portes d'un `.md` (écran, `upload.link`, `node.import_tree`) et leur
// compte des entrées laissées, l'aller-retour d'un arbre en pivot et en ZIP, un export qui ne trahit aucune source cachée,
// les versions du pivot, et le journal. Le bucket est l'adaptateur en mémoire ; aucun réseau. Suite portable.
import { strToU8 } from "fflate"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { tableWriteArgsSchema } from "../../packages/plateforme/schemas/table-write"
import { treeExportArgsSchema, treeImportArgsSchema, treePivotSchema } from "../../packages/plateforme/schemas/tree-transfer"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { moveNode } from "../../packages/plateforme/server/nodes/move"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { tableWrite } from "../../packages/plateforme/server/tables/write"
import { MAX_DATA_CHARS } from "../../packages/plateforme/server/tool-output"
import { nodeExportTree, nodeImportTree, setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import type { SourceAnswer } from "../../packages/plateforme/server/uploads-fetch"
import { writeUpload } from "../../packages/plateforme/server/uploads-write"
import { importerUnePage } from "../../packages/plateforme/ui/coque/envoi-d-import"
import { connectMcp } from "../helpers/mcp"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const storage = vi.hoisted(() => ({ store: null as MemoryFileStore | null }))

vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => storage.store,
}))

const SETUP_TIMEOUT = 180_000
const SUITE = "the sources of a page, imported and exported"
const SAID = "Sources you cannot read do not travel."

type Session = { db: PlatformDb; identity: Identity }
type Person = "ada" | "marc"

const url = (name: string) => `https://sources.example.test/${name}`
const front = (...entries: string[]) => ["---", "sources:", ...entries.map((entry) => `  - ${JSON.stringify(entry)}`), "---"].join("\n")

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let memory: MemoryFileStore
  const sessions = new Map<Person, Session>()
  const served = new Map<string, { bytes: Uint8Array; type: string }>()

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    for (const person of ["ada", "marc"] as const) {
      const user = o.people[person]
      sessions.set(person, { db: fx.as(user), identity: await resolveIdentity(fx.as(user), o.host, { userId: user.id, email: user.email }) })
    }
    memory = memoryFileStore()
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (address): Promise<SourceAnswer> => {
        const external = served.get(address.href)
        const answer = external ? new Response(external.bytes, { headers: { "content-type": external.type } }) : await memory.fetch(address.href)
        const bytes = new Uint8Array(await answer.arrayBuffer())
        return { status: answer.status, location: null, length: bytes.byteLength, type: answer.headers.get("content-type"), body: (async function* () { yield bytes })(), discard: () => {} }
      },
    })
  }, SETUP_TIMEOUT)
  beforeEach(() => {
    storage.store = memory
  })
  afterEach(() => vi.unstubAllGlobals())
  afterAll(async () => {
    setTreeFetchDeps({})
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  const as = (person: Person): Session => {
    const found = sessions.get(person)
    if (!found) throw new Error(`no session for ${person}`)
    return found
  }
  const context = (person: Person) => ({ ...as(person), ctx: null, origin: `https://${o.host}` })
  const exportTree = (paths: string[], person: Person = "ada", format: "json" | "zip" = "json") => nodeExportTree.run(context(person), treeExportArgsSchema.parse({ paths, format }) as never)
  const importTree = (args: Record<string, unknown>) => nodeImportTree.run(context("ada"), treeImportArgsSchema.parse(args) as never)
  const write = (path: string, more: Record<string, unknown> = {}) =>
    writeNodeLazily(as("ada").db, as("ada").identity, { path, kind: "page", title: `Titre ${path.split("/").at(-1)}`, summary: "Une page.", space: "everyone", ...more }, { kind: "agent", ctx: null })
  const cite = (...entries: string[]) => [{ op: "set_markdown", text: front(...entries) }]
  const rowOf = async (path: string) => (await fx.admin<{ id: string; revision: number; summary: string }[]>`select id, revision, summary from platform.nodes where org_id = ${o.org.id} and path = ${path}`)[0]
  const edit = async (path: string, ops: unknown) => writeNodeLazily(as("ada").db, as("ada").identity, { path, base_revision: (await rowOf(path)).revision, ops }, { kind: "agent", ctx: null })
  /** Les sources publiées d'une page, dans l'ordre : cible, libellé, date. */
  const stored = async (path: string) =>
    (await fx.admin<{ line: string }[]>`
      select concat_ws(' ', t.path || coalesce('#' || c.target_key, ''), c.target_file_id::text, c.target_url, '«' || c.label || '»', c.dated_on::text) as line
        from platform.citations c join platform.nodes n on n.id = c.node_id left join platform.nodes t on t.id = c.target_node_id
       where n.org_id = ${o.org.id} and n.path = ${path} and c.state = 'published' order by c.position`).map((row) => row.line)
  const bodyOf = async (path: string) =>
    (await fx.admin<{ text: string | null }[]>`
      select b.text from platform.blocks b join platform.nodes n on n.id = b.node_id
       where n.org_id = ${o.org.id} and n.path = ${path} and b.state = 'published' order by b.position`).map((row) => row.text)
  const pivotAt = async (address: unknown) => JSON.parse(await (await memory.fetch(String(address))).text())
  const serve = (name: string, content: string, type = "text/markdown") => {
    served.set(`https://exemple.test/${name}`, { bytes: strToU8(content), type })
    return `https://exemple.test/${name}`
  }
  /** Un `.md` importé par l'écran : la vraie requête du navigateur, servie par la vraie porte. */
  async function byScreen(texte: string, path: string) {
    const { accessToken } = await fx.sessionFor(o.people.ada)
    vi.stubGlobal("fetch", async (address: string, init: RequestInit) =>
      handlePlateforme(new Request(`https://${o.host}${address}`, { ...init, headers: { ...init.headers, origin: `https://${o.host}` } }), { accessToken, host: o.host, verifyToken: fx.verifyToken }),
    )
    return importerUnePage({ nom: "note.md", texte }, [path])
  }
  const byLink = (texte: string, path: string, more: { mode?: "create" | "replace"; baseRevision?: number } = {}) => {
    const ticket = { userId: o.people.ada.id, email: o.people.ada.email, ctx: null, kind: "md" as const, mode: "create" as const, path, name: "note.md", title: "Note", summary: "Une note.", key: null, baseRevision: null, publish: null, ...more }
    return writeUpload(as("ada").db, as("ada").identity, ticket, { bytes: strToU8(texte), origin: `https://${o.host}` })
  }

  /** Un arbre sous un dossier, son chemin à la source n'étant pas le nom de sa racine : une page qui cite tout, une sans texte, un tableau. */
  async function tree() {
    const at = `src_${hex(3)}`
    const base = `${at}/base`
    for (const path of [at, `${at}/dehors`, base]) await write(path)
    await write(`${base}/cible`, { ops: [{ op: "set_markdown", text: "## Objet\n\nLe texte." }] })
    await write(`${base}/suivi`, { kind: "table", header: { columns: [{ name: "nom", type: "text" }], key: "nom" } })
    await tableWrite.run(context("ada"), tableWriteArgsSchema.parse({ table: `${base}/suivi`, rows: [{ key: "A", set: {} }] }) as never)
    const entries = [`[[${base}/cible|Transcription]] (2026-12-10)`, `[[${base}/cible#objet]]`, `[Dossier "A"](${url("a")}) (2026-01-02)`, `[[${base}/suivi]]`, url("b")]
    await write(`${base}/note`, { ops: [{ op: "set_markdown", text: `${front(...entries)}\n\nLe corps.` }] })
    await write(`${base}/nue`, { ops: cite(url("nue")) })
    return { at, base }
  }
  const arrived = (to: string) => [`${to}/cible «Transcription» 2026-12-10`, `${to}/cible#objet`, `${url("a")} «Dossier "A"» 2026-01-02`, `${to}/suivi`, url("b")]
  const arrival = async () => {
    const path = `arr_${hex(3)}`
    await write(path)
    return path
  }

  it.each(["json", "zip"] as const)("should give the same sources back at their arrival paths through a %s export, and never twice", async (format) => {
    const { base } = await tree()
    const parent = await arrival()
    const exported = await exportTree([base], "ada", format)
    expect(exported.text).toContain(SAID)
    expect(exported.data).toMatchObject({ sources_not_carried: [] })
    expect(exported.text.includes("This file carries sources (version 3 of the format): the platform that imports it must read that version.")).toBe(format === "json")
    if (format === "json") expect(treePivotSchema.parse(await pivotAt(exported.data?.url)).version).toBe(3)
    const args = { source_url: String(exported.data?.url), parent, space: "everyone" }
    const first = await importTree(args)
    expect(first.data).toMatchObject({ refused: [], sources_left: [] })
    const to = `${parent}/base`
    expect(await stored(`${to}/note`)).toEqual(arrived(to))
    expect(await bodyOf(`${to}/note`)).toEqual(["Le corps."])
    expect([await stored(`${to}/nue`), await bodyOf(`${to}/nue`)]).toEqual([[url("nue")], []])

    // Repris : une page qui n'a que des sources n'est pas vide, rien ne se réécrit ; remplacé, rien ne double.
    const { revision } = await rowOf(`${to}/nue`)
    expect((await importTree(args)).data).toMatchObject({ created: [], updated: [] })
    expect((await rowOf(`${to}/nue`)).revision).toBe(revision)
    await edit(`${to}/nue`, [{ op: "insert_after", text: "Écrit depuis." }])
    await importTree({ ...args, collision: "overwrite" })
    expect(await stored(`${to}/note`)).toEqual(arrived(to))
    expect([await stored(`${to}/nue`), await bodyOf(`${to}/nue`)]).toEqual([[url("nue")], ["Écrit depuis."]])

    // À côté : les chemins de cette copie-là. Déversé : la racine n'est pas créée, ses pages si.
    await importTree({ ...args, collision: "suffix" })
    expect(await stored(`${to}_2/note`)).toEqual(arrived(`${to}_2`))
    const poured = await arrival()
    await importTree({ ...args, parent: poured, root_folder: false })
    expect(await stored(`${poured}/note`)).toEqual(arrived(poured))
  })

  it("should leave a file and a page outside the export, and say them", async () => {
    const { at, base } = await tree()
    const { id } = await rowOf(`${base}/cible`)
    const [file] = await fx.admin<{ id: string }[]>`
      insert into platform.files (org_id, node_id, name, mime, size, status, created_by) values (${o.org.id}, ${id}, 'notes.txt', 'text/plain', 3, 'ready', ${o.people.ada.id}) returning id`
    await edit(`${base}/cible`, cite(`[[${at}/dehors]]`, `/f/${file.id}`))
    const output = await exportTree([base])
    expect(output.data?.sources_not_carried).toEqual([
      { from: `${base}/cible`, source: `[[${at}/dehors|Titre dehors]]` },
      { from: `${base}/cible`, source: `[notes.txt](/f/${file.id})` },
    ])
    expect(output.text).toContain("Sources not carried: a file, or a page outside the export (2):")
    const pivot = await pivotAt(output.data?.url)
    expect(treePivotSchema.parse(pivot).nodes.find((node) => node.path === "base/cible")).not.toHaveProperty("sources")
    // Ni l'identifiant d'une ligne, ni sa place.
    expect(JSON.stringify(pivot.nodes.map((node: { sources?: unknown }) => node.sources))).not.toMatch(/position|"id"/)
  })

  it.each(["json", "zip"] as const)("should give the same %s file and the same report when a source is one the person cannot read as when there is none", async (format) => {
    const base = `cache_${hex(3)}`
    const hidden = `secret_${hex(3)}`
    for (const path of [base, `${base}/page`, `${base}/fermee`, hidden]) await write(path, { ops: [{ op: "set_markdown", text: "Texte." }] })
    for (const path of [hidden, `${base}/fermee`]) {
      await fx.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${o.org.id}, ${(await rowOf(path)).id}, ${o.people.marc.id}, 'none')`
    }
    // Une archive porte l'heure de ses entrées : la même pour les deux.
    const now = new Date()
    const seen = async () => {
      vi.useFakeTimers({ toFake: ["Date"], now })
      try {
        const { text, data } = await exportTree([base], "marc", format)
        const bytes = new Uint8Array(await (await memory.fetch(String(data?.url))).arrayBuffer())
        return { text: text.replace(String(data?.url), "<url>"), data: { ...data, url: null }, file: Buffer.from(bytes).toString("latin1") }
      } finally {
        vi.useRealTimers()
      }
    }
    const without = await seen()
    await edit(`${base}/page`, cite(`[[${hidden}|MOTCACHE]] (2026-12-10)`, `[[${base}/fermee]]`))
    expect(await stored(`${base}/page`)).toHaveLength(2)
    expect(await seen()).toEqual(without)
    if (format === "json") expect(JSON.parse(without.file)).toMatchObject({ version: 1 })
    expect(without.text).toContain(SAID)
  })

  it("should import a version 2 as before, refuse sources in it, and count the entries of a version 3 that do not stand here", async () => {
    const parent = await arrival()
    const node = (path: string, more: Record<string, unknown> = {}) => ({ path, kind: "page", title: "T", summary: "S.", blocks: [{ type: "paragraph", text: "Texte.", data: {}, key: null }], ...more })
    const pivot = (version: number, nodes: unknown[]) => JSON.stringify({ format: "oto-tree", version, exported_at: "2026-12-30T00:00:00Z", source: { org: "source" }, roots: [{ path: "loin/kb", name: "kb" }], nodes })
    const args = (name: string, version: number, nodes: unknown[]) => ({ source_url: serve(name, pivot(version, nodes), "application/json"), parent })
    expect((await importTree(args("v2.json", 2, [node("kb")]))).data).toMatchObject({ created: [`${parent}/kb`], refused: [], sources_left: [] })
    await expect(importTree(args("v2s.json", 2, [node("kb", { sources: [{ url: url("a") }] })]))).rejects.toMatchObject({ message: expect.stringContaining("sources needs version 3 of the format") })

    // Hors de l'arbre, un chemin qui existe ici est un autre contenu ; une adresse de l'organisation se cite par sa page.
    const sources = [{ path: "kb" }, { path: "ventes" }, { path: "kb/absente" }, { url: "http://sources.example.test/a" }, { path: "kb", date: "hier" }, { url: `https://${o.host}/n/ventes` }, { url: url("a"), label: "A" }]
    const output = await importTree(args("v3.json", 3, [node("kb"), node("kb/note", { sources })]))
    expect(await stored(`${parent}/kb/note`)).toEqual([`${parent}/kb`, `${url("a")} «A»`])
    expect(output.data).toMatchObject({ refused: [], sources_left: [{ path: `${parent}/kb/note`, count: 5 }] })
    expect(output.text).toContain(`${parent}/kb/note: 5`)
  })

  it("should set the sources of a .md through the three doors, and count the entries left without stopping the import", async () => {
    const parent = await arrival()
    const cited = await arrival()
    const entries = [`[[${cited}|Compte rendu]]`, url("a"), "Rapport INSEE 2024", "[[private/absent]]", "[[nulle/part]]", `[[${cited}]]`, `remove ${url("z")}`]
    const texte = `${front(...entries).replace("---", "---\ntitle: Note")}\n\n# Note\n\nLe corps.`
    const kept = [`${cited} «Compte rendu»`, url("a")]

    expect(await byScreen(texte, `${parent}/ecran`)).toEqual({ chemin: `${parent}/ecran`, conserves: 0, sourcesLaissees: 5, enTeteGarde: false })
    const linked = await byLink(texte, `${parent}/lien`)
    expect(linked.data).toMatchObject({ path: `${parent}/lien`, sources_left: 5 })
    expect(linked.text).toContain("5 entries of sources: left out.")
    const imported = await importTree({ source_url: serve("note.md", texte), parent })
    expect(imported.data).toMatchObject({ created: [`${parent}/note`], refused: [], sources_left: [{ path: `${parent}/note`, count: 5 }] })
    for (const door of ["ecran", "lien", "note"]) expect([await stored(`${parent}/${door}`), await bodyOf(`${parent}/${door}`)], door).toEqual([kept, ["Le corps."]])
    // Un nombre, jamais laquelle ni pourquoi.
    expect(JSON.stringify([linked, imported])).not.toMatch(/nulle|absent|INSEE/)

    // Le corps remplacé par lien garde les sources qu'il ne nomme pas.
    const { revision } = await rowOf(`${parent}/lien`)
    await byLink(`${front(url("b"))}\nAutre corps.`, `${parent}/lien`, { mode: "replace", baseRevision: revision })
    expect([await stored(`${parent}/lien`), await bodyOf(`${parent}/lien`)]).toEqual([[...kept, url("b")], ["Autre corps."]])
    // Au-delà de 20, la suite est laissée ; `write`, lui, refuse toujours.
    const many = Array.from({ length: 23 }, (_, at) => url(`n${at}`))
    expect((await byLink(`${front(...many)}\nCorps.`, `${parent}/plein`)).data.sources_left).toBe(3)
    expect(await stored(`${parent}/plein`)).toEqual(many.slice(0, 20))
    await expect(edit(`${parent}/plein`, cite("Rapport INSEE 2024"))).rejects.toMatchObject({ code: "invalid_arguments" })
  })

  it.each([
    ["a number", "sources: 3", 1],
    ["a list on one line", 'sources: ["INSEE, 2024", Eurostat]', 2],
    ["objects", "sources:\n  - title: INSEE\n    year: 2024\n  - title: Eurostat", 2],
    ["nothing", "sources: []", 0],
    ["400 values", `sources: [${Array.from({ length: 400 }, (_, at) => `ref${at}`).join(", ")}]`, 400],
    ["values with apostrophes", "sources: [Rapport de l'INSEE, Note d'Eurostat]", 2],
    ["an object with a list of its own", "sources:\n  - title: INSEE\n    tags:\n      - a\n      - b", 1],
    ["an object with addresses of its own", `sources:\n  - title: INSEE\n    mirrors:\n      - ${url("a")}\n      - ${url("b")}`, 1],
  ])("should import the whole .md of another tool whose sources: holds %s", async (_what, key, left) => {
    const parent = await arrival()
    const texte = `---\ntitle: Autre outil\n${key}\ntags: [a]\n---\n\n## Partie\n\nLe corps.`
    expect(await byScreen(texte, `${parent}/ecran`)).toEqual({ chemin: `${parent}/ecran`, conserves: 0, sourcesLaissees: left, enTeteGarde: false })
    const output = await importTree({ source_url: serve("autre.md", texte), parent })
    expect(output.data).toMatchObject({ created: [`${parent}/autre`], refused: [], sources_left: left ? [{ path: `${parent}/autre`, count: left }] : [] })
    expect((await byLink(texte, `${parent}/lien`)).data.sources_left).toBe(left || undefined)
    for (const door of ["ecran", "autre", "lien"]) expect([await stored(`${parent}/${door}`), await bodyOf(`${parent}/${door}`)]).toEqual([[], ["Partie", "Le corps."]])
  })

  it("should carry a source whose page has a path of more than 200 characters", async () => {
    const { at, base } = await tree()
    let deep = at
    for (const digit of ["1", "2", "3"]) await write((deep = `${deep}/${digit.repeat(60)}`))
    await moveNode(as("ada").db, as("ada").identity, { path: base, new_path: `${deep}/base` })
    expect(`${deep}/base/cible`.length).toBeGreaterThan(200)
    const parent = await arrival()
    const output = await importTree({ source_url: String((await exportTree([`${deep}/base`])).data?.url), parent, space: "everyone" })
    expect(output.data).toMatchObject({ refused: [], sources_left: [] })
    expect(await stored(`${parent}/base/note`)).toEqual(arrived(`${parent}/base`))
  })

  it("should keep the address of an export in its data when many sources do not travel", async () => {
    const at = `src_${hex(3)}`
    const out = Array.from({ length: 20 }, (_, index) => `${at}/dehors_${index}_${"x".repeat(40)}`)
    for (const path of [at, `${at}/base`, ...out]) await write(path)
    for (let index = 0; index < 8; index++) await write(`${at}/base/p${index}`, { ops: cite(...out.map((path) => `[[${path}]]`)) })
    const { data } = await exportTree([`${at}/base`])
    expect(JSON.stringify(data).length).toBeLessThan(MAX_DATA_CHARS)
    expect(data).toMatchObject({ url: expect.stringContaining("https://"), cut: { sources_not_carried: 160 } })
  })

  it("should import a .md whose sources: hold more values than operations could count, or half a surrogate pair", async () => {
    const parent = await arrival()
    const long = await byLink(`---\nsources: [${"a,".repeat(495_000)}]\n---\nCorps.`, `${parent}/longue`)
    expect([long.data.sources_left, await bodyOf(`${parent}/longue`)]).toEqual([495_000, ["Corps."]])
    const half = `${String.fromCharCode(92)}ud800`
    const texte = `---\nsources:\n  - "[a${half}](${url("a")})"\n  - ${url("b")}\n---\nCorps.`
    const output = await importTree({ source_url: serve("moitie.md", texte), parent })
    expect(output.data).toMatchObject({ refused: [], sources_left: [{ path: `${parent}/moitie`, count: 1 }] })
    expect(await stored(`${parent}/moitie`)).toEqual([url("b")])
  })

  it("should count the entries of a .md that has no body", async () => {
    const parent = await arrival()
    const output = await importTree({ source_url: serve("vide.md", "---\ntitle: Vide\nsources: 3\n---\n"), parent })
    expect(output.data).toMatchObject({ created: [`${parent}/vide`], refused: [], sources_left: [{ path: `${parent}/vide`, count: 1 }] })
  })

  it("should not say updated a page that a .md without a body leaves as it is", async () => {
    const parent = await arrival()
    await write(`${parent}/vide`)
    await write(`${parent}/plein`, { ops: [{ op: "set_markdown", text: "Texte." }] })
    const revisions = async () => [(await rowOf(`${parent}/vide`)).revision, (await rowOf(`${parent}/plein`)).revision]
    const before = await revisions()
    for (const [key, left] of [["sources: 3", 1], ["sources: []", 0], ["sources:\n  - \"[[nulle/part]]\"", 1]] as const) {
      for (const name of ["vide", "plein"]) {
        const args = { source_url: serve(`${name}.md`, `---\ntitle: T\nsummary: Une page.\n${key}\n---\n`), parent, collision: "overwrite" }
        // À blanc, une entrée lisible peut encore être refusée : seule l'écriture le dit.
        if (!key.includes("[[")) expect((await importTree({ ...args, check_only: true })).data, `${name} ${key}`).toMatchObject({ updated: [] })
        expect((await importTree(args)).data, `${name} ${key}`).toMatchObject({ updated: [], refused: [], sources_left: left ? [{ path: `${parent}/${name}`, count: left }] : [] })
      }
    }
    expect([await revisions(), await bodyOf(`${parent}/plein`)]).toEqual([before, ["Texte."]])
    // Une source écrite, elle, met la page à jour sans toucher au corps.
    const output = await importTree({ source_url: serve("plein.md", `${front(url("a"))}\n`), parent, collision: "overwrite" })
    expect(output.data).toMatchObject({ updated: [`${parent}/plein`] })
    expect([await stored(`${parent}/plein`), await bodyOf(`${parent}/plein`)]).toEqual([[url("a")], ["Texte."]])
  })

  it("should say apart, at each door, a header that cannot be read and stays in the text, and count nothing left for it", async () => {
    const parent = await arrival()
    const texte = "---\nsources:\n  - Rapport\nligne libre\n---\n\nLe corps."
    const said = (path: string) => `${path}: its front matter could not be read and stays in the text of the page.`
    expect(await byScreen(texte, `${parent}/ecran`)).toEqual({ chemin: `${parent}/ecran`, conserves: 0, sourcesLaissees: 0, enTeteGarde: true })
    const linked = await byLink(texte, `${parent}/lien`)
    expect(linked.data).toMatchObject({ front_matter_unread: true })
    expect(linked.data).not.toHaveProperty("sources_left")
    expect(linked.text).toContain(said(`${parent}/lien`))
    const imported = await importTree({ source_url: serve("garde.md", texte), parent })
    expect(imported.data).toMatchObject({ created: [`${parent}/garde`], sources_left: [] })
    expect(imported.text).toContain(said(`${parent}/garde`))
    for (const door of ["ecran", "lien", "garde"]) expect((await bodyOf(`${parent}/${door}`)).join("\n"), door).toContain("ligne libre")
  })

  it("should show no entry of a long header that an import sends in several pieces", async () => {
    const parent = await arrival()
    const MARK = "MOTLONG"
    const texte = `---\nsources:\n${Array.from({ length: 1500 }, (_, at) => `  - "[[${MARK}/${at}|${"x".repeat(40)}]]"${at % 100 === 99 ? "\n" : ""}`).join("\n")}\n---\n\nLisible.`
    expect(texte.length).toBeGreaterThan(80_000)
    expect(await byScreen(texte, `${parent}/long`)).toMatchObject({ enTeteGarde: true })
    const rows = await vi.waitFor(async () => {
      const found = await fx.admin<{ line: string }[]>`select to_jsonb(j)::text as line from platform.journal j where org_id = ${o.org.id} and args::text like ${`%${parent}/long%`}`
      expect(found.length).toBeGreaterThan(0)
      return found
    })
    for (const { line } of rows) expect(line).not.toContain(MARK)
  })

  it("should leave and count an address or a path of a file that does not read back as one", async () => {
    const parent = await arrival()
    const node = (path: string, more: Record<string, unknown> = {}) => ({ path, kind: "page", title: "T", summary: "S.", blocks: [{ type: "paragraph", text: "Texte.", data: {}, key: null }], ...more })
    const sources = [{ url: "[[ventes]]" }, { url: `/f/${(await rowOf(parent)).id}` }, { url: `remove ${url("a")}` }, { url: `[A](${url("a")})` }, { url: `${url("a")} (2026-01-02)` }, { path: "kb", key: "a|b" }, { path: "kb", key: "a]] [[ventes" }, { url: url("b") }, { path: "kb", key: "objet" }]
    const content = JSON.stringify({ format: "oto-tree", version: 3, exported_at: "2026-12-30T00:00:00Z", source: { org: "source" }, roots: [{ path: "loin/kb", name: "kb" }], nodes: [node("kb"), node("kb/note", { sources })] })
    const output = await importTree({ source_url: serve("formes.json", content, "application/json"), parent })
    expect(await stored(`${parent}/kb/note`)).toEqual([url("b"), `${parent}/kb#objet`])
    expect(output.data).toMatchObject({ refused: [], sources_left: [{ path: `${parent}/kb/note`, count: 7 }] })
  })

  it("should show no entry in the journal, whatever the door, read or not", async () => {
    const parent = await arrival()
    const MARK = "MOTCITE"
    const entries = [`[${MARK}](${url(MARK)})`, `[[${MARK}]]`, MARK]
    const read = `${front(...entries)}\n\nLisible.`
    // Une ligne que l'en-tête n'admet pas : il reste au corps, comme avant, et ne donne pas le résumé de la page.
    const unread = `---\nsources:\n${entries.map((entry) => `  - ${entry}`).join("\n")}\nligne libre\n---\n\nLisible.`
    expect(await byScreen(read, `${parent}/lu`)).toMatchObject({ sourcesLaissees: 2 })
    expect(await byScreen(unread, `${parent}/non_lu`)).toMatchObject({ sourcesLaissees: 0, enTeteGarde: true })
    expect((await rowOf(`${parent}/non_lu`)).summary).toBe("Lisible.")
    expect((await bodyOf(`${parent}/non_lu`)).join("\n")).toContain("Lisible.")

    const { ada } = o.people
    const mcp = await connectMcp({ host: o.host }, { id: ada.id, email: ada.email, accessToken: (await fx.sessionFor(ada)).accessToken })
    const { code } = await mcp.openContext("Importe")
    const imported = await mcp.call("call", { ctx: code, function: "node.import_tree", arguments: { source_url: serve("arbre.md", read), parent } })
    expect(imported.isError, imported.text).toBe(false)
    await mcp.flush()
    const lines = await vi.waitFor(async () => {
      const rows = await fx.admin<{ line: string }[]>`select to_jsonb(j)::text as line from platform.journal j where org_id = ${o.org.id} and args::text like ${`%${parent}%`}`
      for (const part of ["/lu", "/non_lu", "import_tree"]) expect(rows.some(({ line }) => line.includes(part)), part).toBe(true)
      return rows
    })
    for (const { line } of lines) expect(line).not.toContain(MARK)
    expect(lines.some(({ line }) => line.includes("[masked]"))).toBe(true)
  })
})
