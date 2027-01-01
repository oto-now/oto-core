// @vitest-environment node
// L'espace d'arrivée et la validation à blanc d'un import d'arborescence (`transfert-d-arborescence.md` § Espace d'arrivée,
// § Validation à blanc), sur une vraie base : sans espace demandé, un arbre importé sous Tout le monde reste au Privé de
// son auteur, et la réponse le dit ; `space: "everyone"` l'ouvre, jamais hors de Tout le monde ; `check_only` n'écrit rien
// et dit qui verrait l'arbre, les chemins trop longs et les chemins pris ; les identifiants se relisent, l'arbre fût-il
// grand. Données inventées, aucun réseau.
import { strToU8 } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { formatResult } from "../../packages/plateforme/mcp/result"
import { tableWriteArgsSchema } from "../../packages/plateforme/schemas/table-write"
import { treeImportArgsSchema } from "../../packages/plateforme/schemas/tree-transfer"
import { nodeLevel } from "../../packages/plateforme/server/access"
import { findNode } from "../../packages/plateforme/server/nodes/lookup"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { publishedHeader } from "../../packages/plateforme/server/tables/meta"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { nodeImportTree, setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import { runImport } from "../../packages/plateforme/server/transfer/import"
import { nodeTree } from "../../packages/plateforme/server/transfer/inspect"
import { tableWrite } from "../../packages/plateforme/server/tables/write"
import type { SourceAnswer } from "../../packages/plateforme/server/uploads-fetch"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { dbSpy } from "../helpers/spy-t1-c1a"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const TIMEOUT = 180_000
const SUITE = "arrival space and dry run of a tree import"

type Session = { db: PlatformDb; identity: Identity }
type Page = { path: string; text?: string }

/** Un pivot de pages, chacune à son chemin relatif. */
const pivotOf = (pages: readonly Page[]) => ({
  format: "oto-tree",
  version: 1,
  exported_at: "2026-12-24T00:00:00Z",
  source: { org: "source" },
  roots: [{ path: pages[0].path, name: pages[0].path }],
  nodes: pages.map(({ path, text }) => ({ path, kind: "page", title: `Page ${path.slice(-40)}`, summary: "Une page inventée.", blocks: text ? [{ type: "paragraph", text, data: {}, key: null }] : [] })),
})

/** Un pivot d'un seul tableau, fermé à l'arrivée : seules ses lignes déjà là s'y écrivent une fois l'import fini. */
const tableau = (name: string, count: number) => {
  const columns = [{ name: "cle", type: "text" }, { name: "rang", type: "number" }]
  const rows = Array.from({ length: count }, (_, rank) => ({ key: `L${rank}`, set: { cle: `L${rank}`, rang: rank } }))
  return { ...pivotOf([{ path: name }]), nodes: [{ path: name, kind: "table", title: "Lignes", summary: "Un tableau inventé.", table: { header: { columns, key: "cle", closed: true }, rows } }] }
}

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let ada: Session
  let claire: Session
  let source = ""
  const shared = `annonces_${hex(3)}`

  const context = () => ({ db: ada.db, identity: ada.identity, ctx: null, origin: `https://${o.host}` })
  const write = (input: Record<string, unknown>) => writeNodeLazily(ada.db, ada.identity, input, { kind: "agent", ctx: null })
  async function importing(pages: readonly Page[], args: Record<string, unknown>) {
    source = JSON.stringify(pivotOf(pages))
    return nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...args }) as never)
  }
  const planOf = (pivot: unknown) => importPlan("json", strToU8(JSON.stringify(pivot)), "arbre.json")
  const rowsOf = async (path: string) => Number((await fx.admin`select count(*)::int as n from platform.blocks b join platform.nodes n on n.id = b.node_id where n.org_id = ${o.org.id} and n.path = ${path} and b.type = 'row' and b.state = 'published'`)[0].n)
  const headerOf = async (path: string) => {
    const found = await findNode(ada.db, ada.identity, path)
    return found ? publishedHeader(found.node) : null
  }
  const countUnder = async (path: string) => Number((await fx.admin`select count(*)::int as n from platform.nodes where org_id = ${o.org.id} and starts_with(path, ${`${path}/`})`)[0].n)

  /** Le niveau de Claire, simple membre, sur un nœud qu'Ada voit. */
  async function claireOn(path: string) {
    const found = await findNode(ada.db, ada.identity, path)
    if (!found) throw new Error(`no node ${path}`)
    return nodeLevel(claire.db, claire.identity, found.node.id)
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    const session = async (person: "ada" | "claire"): Promise<Session> => {
      const user = o.people[person]
      return { db: fx.as(user), identity: await resolveIdentity(fx.as(user), o.host, { userId: user.id, email: user.email }) }
    }
    ada = await session("ada")
    claire = await session("claire")
    await write({ path: shared, kind: "page", title: "Annonces", summary: "Un dossier de Tout le monde.", space: "everyone" })
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (): Promise<SourceAnswer> => {
        const bytes = strToU8(source)
        return { status: 200, location: null, length: bytes.byteLength, type: "application/json", body: (async function* () { yield bytes })(), discard: () => {} }
      },
    })
  }, TIMEOUT)

  afterAll(async () => {
    setTreeFetchDeps({})
    await fx?.cleanup()
  }, TIMEOUT)

  it("should keep a tree private to its author when no space is asked, and say so", async () => {
    const output = await importing([{ path: "prive", text: "Un." }, { path: "prive/note", text: "Deux." }], {})
    expect(await claireOn(`${shared}/prive/note`)).toBe(0)
    expect(output.data?.spaces).toEqual([{ path: `${shared}/prive`, space: "private" }])
    expect(output.text).toContain(`${shared}/prive: Space: your private space: only you see it.`)
    expect(output.text).toContain("No space was named")
  })

  it("should open the whole tree to the organisation when space is everyone, children included", async () => {
    const output = await importing([{ path: "ouvert", text: "Un." }, { path: "ouvert/note", text: "Deux." }], { space: "everyone" })
    expect([await claireOn(`${shared}/ouvert`), await claireOn(`${shared}/ouvert/note`)]).toEqual([1, 1])
    expect(output.data?.spaces).toEqual([{ path: `${shared}/ouvert`, space: "everyone" }])
    expect(output.text).not.toContain("No space was named")
  })

  it("should refuse space everyone under a parent outside the shared space, before writing anything", async () => {
    const own = `${shared}/prive`
    const before = await countUnder(own)
    await expect(importing([{ path: "refuse", text: "Un." }], { parent: own, space: "everyone" })).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(await countUnder(own)).toBe(before)
  })

  it("should not open a private page already there, nor what it receives, when space is everyone", async () => {
    const output = await importing([{ path: "prive" }, { path: "prive/ajout", text: "Trois." }], { space: "everyone" })
    expect(output.data?.refused).toEqual([{ path: `${shared}/prive/ajout`, reason: expect.stringContaining("space everyone creates in the shared space") }])
    expect(await claireOn(`${shared}/prive`)).toBe(0)
  })

  it("should write nothing with check_only, and tell who would see the tree and the paths taken", async () => {
    const pages = [{ path: "ouvert", text: "Autre." }, { path: "ouvert/neuf", text: "Neuf." }, { path: "ouvert/neuf/sous", text: "Sous." }]
    const before = await countUnder(shared)
    const unnamed = await importing(pages, { check_only: true })
    const everyone = await importing(pages, { check_only: true, space: "everyone", collision: "overwrite" })
    expect(await countUnder(shared)).toBe(before)
    expect(unnamed.data).toMatchObject({ check_only: true, created: [`${shared}/ouvert/neuf`, `${shared}/ouvert/neuf/sous`], skipped: [{ path: `${shared}/ouvert`, reason: "already there, with content" }] })
    expect(unnamed.text).toContain("only you would see it. No space was named")
    expect(everyone.data).toMatchObject({ updated: [`${shared}/ouvert`], skipped: [] })
    expect(everyone.text).toContain("every member can read it")
  })

  it("should name every arrival path over 200 characters, parent included, the same in the dry run and in the import", async () => {
    const long = `${"a".repeat(60)}/${"b".repeat(60)}/${"c".repeat(60)}`
    const pages = [{ path: "a".repeat(60) }, { path: long.slice(0, 121) }, { path: long, text: "Trop loin." }, { path: `${long}/fin`, text: "Dessous." }]
    const checked = await importing(pages, { check_only: true })
    const done = await importing(pages, {})
    const refused = checked.data?.refused as { path: string; reason: string }[]
    // Dans la source, ces chemins tiennent : c'est le parent d'arrivée qui les fait dépasser.
    expect(refused.map(({ path }) => path)).toEqual([`${shared}/${long}`, `${shared}/${long}/fin`].filter((path) => path.length > 200))
    expect(refused[0].reason).toMatch(/^path of \d+ characters once under its parent, 200 at most/)
    expect(done.data?.refused).toEqual(refused)
    expect(done.data?.created).toEqual(checked.data?.created)
  })

  it("should give the ids of a small import, and keep the refusals and node.tree ids of a large one within what an answer carries", async () => {
    const small = await importing([{ path: "petit", text: "Un." }], {})
    const node = await findNode(ada.db, ada.identity, `${shared}/petit`)
    expect(small.data?.ids).toEqual([{ path: `${shared}/petit`, id: node?.node.id }])

    const pages = [{ path: "grand" }, ...Array.from({ length: 260 }, (_, rank) => ({ path: `grand/une_page_au_nom_plutot_long_pour_remplir_la_reponse_${rank}` }))]
    const large = await importing(pages, {})
    expect(formatResult(large, () => false).structuredContent).toMatchObject({ cut: { created: 261, ids: 261 } })
    expect(large.text).toContain(`node.tree on ${shared}/grand lists every node with its id`)
    const ids = new Set<string>()
    let from: number | undefined
    do {
      const page = await nodeTree.run(context(), { path: `${shared}/grand`, ...(from === undefined ? {} : { continue_from: from }) } as never)
      const served = formatResult(page, () => false).structuredContent as { nodes?: { id: string }[]; continue_from?: number }
      for (const { id } of served.nodes ?? []) ids.add(id)
      from = served.continue_from
    } while (from !== undefined)
    expect(ids.size).toBe(261)
  })
  it("should stop in the middle of a table at the time limit, and go on from the row reached until every row is there", async () => {
    let clock = 0
    const now = () => (clock += 30_000)
    const args = { source_url: "https://exemple.test/x", parent: shared, source: "x" }
    const plan = await planOf(tableau("long", 230))
    const counts: number[] = []
    let next: string | null | undefined
    for (let guard = 0; next !== null && guard < 20; guard++) {
      const step = await runImport(context(), plan, { ...args, ...(next ? { continue_from: next } : {}) }, now)
      expect(step.report.refused).toEqual([])
      expect(step.report.skipped).toEqual([])
      counts.push(await rowsOf(`${shared}/long`))
      next = step.next
    }
    expect(next).toBeNull()
    expect(counts.filter((count) => count > 0 && count < 230).length).toBeGreaterThan(0)
    expect(counts.at(-1)).toBe(230)
    expect(await headerOf(`${shared}/long`)).toMatchObject({ header: { closed: true } })
  })

  it("should tell a table cut on the way is incomplete, leave its header open, and complete it with overwrite", async () => {
    // L'import coupé : le tableau est là, avec 50 de ses 120 lignes, et sa suite n'est jamais demandée.
    let clock = 0
    const args = { source_url: "https://exemple.test/x", parent: shared, source: "x" }
    const plan = await planOf(tableau("coupe", 120))
    let next: string | null | undefined
    do next = (await runImport(context(), plan, { ...args, ...(next ? { continue_from: next } : {}) }, () => (clock += 30_000))).next
    while (next && (await rowsOf(`${shared}/coupe`)) === 0)
    const present = await rowsOf(`${shared}/coupe`)
    expect(present).toBeLessThan(120)

    const relaunch = async (more: Record<string, unknown>) => {
      source = JSON.stringify(tableau("coupe", 120))
      return nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...more }) as never)
    }
    for (const output of [await relaunch({ check_only: true }), await relaunch({})]) {
      expect(output.data?.incomplete).toEqual([{ path: `${shared}/coupe`, present, wanted: 120 }])
      expect(output.text).toContain(`${shared}/coupe: ${present} of the 120 rows of the source.`)
      expect(output.text).toContain('collision "complete"')
    }
    expect(await headerOf(`${shared}/coupe`)).toMatchObject({ header: { closed: false } })
    const done = await relaunch({ collision: "overwrite" })
    expect([done.data?.incomplete, done.data?.refused, await rowsOf(`${shared}/coupe`)]).toEqual([[], [], 120])
    expect((await relaunch({})).data).toMatchObject({ incomplete: [], skipped: [{ path: `${shared}/coupe`, reason: "already there, with content" }] })
  })

  it("should add only the missing rows with complete, over several calls, and leave every row and page already there", async () => {
    // Un tableau coupé à 50 lignes sur 230, dont une changée depuis, et une page retouchée : `continue_from` est perdu.
    const at = `${shared}/complet`
    const pivot = (count: number, closed: boolean) => {
      const table = tableau("complet/lignes", count).nodes[0]
      return { ...pivotOf([{ path: "complet", text: "Le texte de la source." }]), nodes: [...pivotOf([{ path: "complet", text: "Le texte de la source." }]).nodes, { ...table, table: { ...table.table, header: { ...table.table.header, closed } } }] }
    }
    const importing = async (count: number, closed: boolean, more: Record<string, unknown> = {}) => {
      source = JSON.stringify(pivot(count, closed))
      return nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...more }) as never)
    }
    await importing(50, false)
    await tableWrite.run(context(), tableWriteArgsSchema.parse({ table: `${at}/lignes`, rows: [{ key: "L3", set: { rang: 999 } }] }) as never)
    const page = await findNode(ada.db, ada.identity, at)
    await write({ path: at, base_revision: page?.node.revision, ops: [{ op: "set_markdown", text: "Retouché depuis." }] })
    const revision = (await findNode(ada.db, ada.identity, at))?.node.revision

    const skipped = await importing(230, true)
    expect([skipped.data?.incomplete, await rowsOf(`${at}/lignes`)]).toEqual([[{ path: `${at}/lignes`, present: 50, wanted: 230 }], 50])
    expect(skipped.text).toContain('collision "complete"')
    const blank = await importing(230, true, { collision: "complete", check_only: true })
    expect([blank.data?.updated, blank.data?.incomplete, await rowsOf(`${at}/lignes`)]).toEqual([[`${at}/lignes`], [], 50])

    let clock = 0
    let next: string | null | undefined
    const counts: number[] = []
    const plan = await planOf(pivot(230, true))
    do {
      next = (await runImport(context(), plan, { source_url: "https://exemple.test/x", parent: shared, source: "x", collision: "complete", ...(next ? { continue_from: next } : {}) }, () => (clock += 30_000))).next
      counts.push(await rowsOf(`${at}/lignes`))
    } while (next && counts.length < 30)
    expect(counts.filter((count) => count > 50 && count < 230).length).toBeGreaterThan(0)
    expect(counts.at(-1)).toBe(230)
    const [changed] = await fx.admin`select b.data from platform.blocks b join platform.nodes n on n.id = b.node_id where n.org_id = ${o.org.id} and n.path = ${`${at}/lignes`} and b.key = 'L3' and b.state = 'published'`
    expect(changed.data).toMatchObject({ rang: 999 })
    expect(await headerOf(`${at}/lignes`)).toMatchObject({ header: { closed: true } })
    expect((await findNode(ada.db, ada.identity, at))?.node.revision).toBe(revision)
    expect((await importing(230, true, { collision: "complete" })).data).toMatchObject({ updated: [], incomplete: [], refused: [] })
  })

  it("should know again the rows of a table whose key is a number, however the source writes it", async () => {
    const numbered = (keys: (string | number)[]) => {
      const table = { header: { columns: [{ name: "numero", type: "number" }, { name: "rang", type: "number" }], key: "numero" }, rows: keys.map((key, rang) => ({ key, set: { rang } })) }
      return { ...pivotOf([{ path: "numeros" }]), nodes: [{ path: "numeros", kind: "table", title: "Numéros", summary: "Un tableau inventé.", table }] }
    }
    const again = async (keys: (string | number)[], more: Record<string, unknown> = {}) => {
      source = JSON.stringify(numbered(keys))
      return (await nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...more }) as never)).data
    }
    expect(await again([1, 2])).toMatchObject({ refused: [] })
    expect(await again(["1.0", 2])).toMatchObject({ refused: [], incomplete: [] })
    expect(await again([1, "2", 3])).toMatchObject({ incomplete: [{ path: `${shared}/numeros`, present: 2, wanted: 3 }] })
    expect(await again([1, "2", 3], { collision: "complete" })).toMatchObject({ refused: [], incomplete: [] })
    expect(await rowsOf(`${shared}/numeros`)).toBe(3)
  })

  it("should know, with complete, a row stored under a date that is not of the type, and never create one", async () => {
    const dated = (keys: string[]) => {
      const table = { header: { columns: [{ name: "jour", type: "date" }, { name: "rang", type: "number" }], key: "jour" }, rows: keys.map((key, rang) => ({ key, set: { rang } })) }
      return { ...pivotOf([{ path: "jours" }]), nodes: [{ path: "jours", kind: "table", title: "Jours", summary: "Un tableau inventé.", table }] }
    }
    const again = async (keys: string[], more: Record<string, unknown> = {}) => {
      source = JSON.stringify(dated(keys))
      return (await nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...more }) as never)).data
    }
    expect(await again(["2026-09-23"])).toMatchObject({ refused: [] })
    // Aucune fonction ne range ce texte : il se sème par la connexion d'administration.
    const found = await findNode(ada.db, ada.identity, `${shared}/jours`)
    await fx.admin`insert into platform.blocks (org_id, node_id, state, type, key, data) values (${o.org.id}, ${found!.node.id}, 'published', 'row', '24/09/2026', ${fx.admin.json({ rang: 1 })})`
    expect(await again(["2026-09-23", "24/09/2026"], { collision: "complete" })).toMatchObject({ updated: [], refused: [], incomplete: [] })
    expect(await again(["24/09/2026", "25/09/2026", "2026-09-26"], { collision: "complete" })).toMatchObject({
      refused: [{ path: `${shared}/jours (row 25/09/2026)`, reason: expect.stringContaining("expected a date") }],
    })
    expect(await rowsOf(`${shared}/jours`)).toBe(3)
  })

  it("should only create rows with complete: one that arrives meanwhile stays as it is, and a key the source repeats counts once", async () => {
    const at = `${shared}/course`
    const pivot = tableau("course", 4)
    const table = pivot.nodes[0].table
    table.header.closed = false
    table.rows.push({ key: "L2", set: { cle: "L2", rang: 22 } })
    const args = (more: Record<string, unknown> = {}) => treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...more }) as never
    source = JSON.stringify({ ...pivot, nodes: [{ ...pivot.nodes[0], table: { ...table, rows: table.rows.slice(0, 1) } }] })
    await nodeImportTree.run(context(), args())
    const node = (await findNode(ada.db, ada.identity, at))!.node

    // Une autre personne crée L1 entre la lecture des clés présentes et l'écriture des lignes.
    let arrived = false
    const spy = dbSpy(async (call) => {
      if (arrived || call.op !== "insert" || !call.tables.includes("blocks")) return
      arrived = true
      await fx.admin`insert into platform.blocks (org_id, node_id, state, type, key, data) values (${o.org.id}, ${node.id}, 'published', 'row', 'L1', ${fx.admin.json({ cle: "L1", rang: 999 })})`
    })
    source = JSON.stringify(pivot)
    const output = await nodeImportTree.run({ ...context(), db: spy.wrap(ada.db) }, args({ collision: "complete" }))
    expect(arrived).toBe(true)
    expect(output.data).toMatchObject({ refused: [] })
    expect(output.text).toContain(`${at} (row L1): created by another write during this import; left as it is.`)
    expect(output.text).not.toContain("999")
    const rows = await fx.admin`select key, (data->>'rang')::int as rang from platform.blocks where node_id = ${node.id} and type = 'row' and state = 'published' order by key`
    expect(rows.map(({ key, rang }) => [key, rang])).toEqual([["L0", 0], ["L1", 999], ["L2", 22], ["L3", 3]])
  })

  it("should never loosen the rules of a table already there, and say what it kept", async () => {
    const at = `${shared}/regles`
    const own = { column: "etat", states: ["ouvert", "pris", "clos"], working: "pris" }
    const lifecycle = { ...own, working: "clos" }
    const importing = async (rules: Record<string, unknown>, more: Record<string, unknown> = {}) => {
      const header = { columns: [{ name: "cle", type: "text" }, { name: "etat", type: "enum", options: ["ouvert", "pris", "clos"] }], key: "cle", ...rules }
      const nodes = [{ path: "regles", kind: "table", title: "Règles", summary: "Un tableau inventé.", table: { header, rows: [{ key: "A", set: { cle: "A" } }] } }]
      source = JSON.stringify({ ...pivotOf([{ path: "regles" }]), nodes })
      return nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...more }) as never)
    }
    await importing({ closed: true, proof: false })
    expect(await headerOf(at)).toMatchObject({ header: { closed: true, proof: false } })
    // Ce que le tableau n'a pas s'ajoute ; sa fermeture reste, et se dit.
    const added = await importing({ lifecycle: own, closed: false, proof: true })
    expect(added.text).toContain("kept its own rules where the source differs (closed)")
    expect(await headerOf(at)).toMatchObject({ header: { closed: true, proof: true, lifecycle: own } })
    // Un plafond propre déjà rangé, que toute écriture d'un cycle refuse, n'empêche pas d'ajouter une règle.
    const capped = { ...own, max_unwritten_claims: 5 }
    await fx.admin`update platform.nodes set meta = meta || ${fx.admin.json({ lifecycle: capped, proof: false })} where org_id = ${o.org.id} and path = ${at}`
    expect((await importing({ lifecycle, closed: false, proof: true })).data).toMatchObject({ refused: [] })
    expect(await headerOf(at)).toMatchObject({ header: { proof: true, lifecycle: capped } })
    for (const collision of ["skip", "complete"]) {
      const output = await importing({ lifecycle, closed: false, proof: false }, { collision })
      expect(output.text).toContain("(closed, proof, work queue)")
      expect(await headerOf(at)).toMatchObject({ header: { closed: true, proof: true, lifecycle: own } })
    }
    const over = await importing({ lifecycle, closed: false, proof: false }, { collision: "overwrite" })
    expect(over.text).toContain("(closed, proof)")
    expect(await headerOf(at)).toMatchObject({ header: { closed: true, proof: true, lifecycle } })
  })

  it("should say again, at every import, the rows the table refused", async () => {
    const pivot = tableau("refus", 3)
    Object.assign(pivot.nodes[0].table.rows[1].set, { rang: "pas un nombre" })
    const refused = [{ path: `${shared}/refus (row L1)`, reason: expect.any(String) }]
    const again = async (more: Record<string, unknown> = {}) => {
      source = JSON.stringify(pivot)
      return (await nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...more }) as never)).data
    }
    expect(await again()).toMatchObject({ refused, incomplete: [] })
    expect(await again()).toMatchObject({ refused: [], incomplete: [{ path: `${shared}/refus`, present: 2, wanted: 3 }] })
    expect(await again({ collision: "complete" })).toMatchObject({ refused, incomplete: [] })
    expect(await rowsOf(`${shared}/refus`)).toBe(2)
  })

  it("should tell before the import what a table of more than 5 000 rows will not do", async () => {
    source = JSON.stringify(tableau("enorme", 5_001))
    const output = await nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, check_only: true }) as never)
    expect(output.text).toContain(`${shared}/enorme: 5001 rows in the source`)
    expect(output.text).toContain("Refused: filter, q, sort, aggregates, a filtered claim, a CSV export.")
  })
})
