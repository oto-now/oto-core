// @vitest-environment node
// File de travail : mémoire de service et plafond de reprises (`docs/conception/tableaux.md` § File de travail :
// mémoire de service et plafond de reprises), sur une vraie base, sous le rôle de l'application. L'ordre, le plafond, ce
// qui remet le compte à zéro, la mise de côté et ses textes, les courses (`crossing`, une écriture jouée juste avant une
// autre), les droits sur les deux colonnes, l'attribut de plafond lu et jamais écrit, le plan de la requête des
// candidats. Une échéance passée se pose par la connexion d'administration : jamais d'attente réelle. Suite portable.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { CLAIM_LIMIT_REFUSED, isRecord, MAX_UNWRITTEN_CLAIMS, writableLifecycle } from "../../packages/plateforme/schemas/tables"
import type { CatalogFunction, FunctionOutput } from "../../packages/plateforme/server/catalog/define"
import type { Identity } from "../../packages/plateforme/server/identity"
import { tableClaim } from "../../packages/plateforme/server/tables/claim"
import { parseTableHeader } from "../../packages/plateforme/server/tables/header"
import { tableImport } from "../../packages/plateforme/server/tables/import"
import { tableRelease } from "../../packages/plateforme/server/tables/release"
import { decideReview } from "../../packages/plateforme/server/tables/review"
import { tableRows } from "../../packages/plateforme/server/tables/rows"
import { tableSchema } from "../../packages/plateforme/server/tables/schema"
import { tableWrite } from "../../packages/plateforme/server/tables/write"
import { collectTree } from "../../packages/plateforme/server/transfer/collect"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { adminAsCaller } from "../helpers/admin-sql"
import { nodeId } from "../helpers/reference-org"
import type { ReferenceOrgSql } from "../helpers/reference-org-sql"
import { dbSpy, type DbSpy, type SpyHook } from "../helpers/spy-t1-c1a"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"
import { fixtureTables, LEASE_EXPIRED, manyRows, PROSPECTS, PROSPECTS_HEADER, runFunction } from "../factories/table-fixture"
import { seedTableFixture } from "../factories/table-fixture-sql"
import { writeAs } from "../factories/table-publish-sql"
import { BIG_TABLE_TIMEOUT, CASE_TIMEOUT, clientOf, crossing, fixtureRows, SEED_TIMEOUT, type FixtureRows } from "../factories/table-rows-sql"

const WORKER = "claude-claire"
const SET_ASIDE = "3 claim(s) without a write (limit 3)"

/** Ce qu'un cas règle d'une ligne, au-delà de ses valeurs. */
type Service = { created_at?: string; updated_at?: string; last_claimed_at?: string; unwritten_claims?: number }

const day = (index: number) => `2026-09-${String(index).padStart(2, "0")}T08:00:00.000Z`
const keysOf = (output: FunctionOutput): unknown[] => (Array.isArray(output.data?.claimed) ? output.data.claimed.map((row) => row.key) : [])
const message = (run: Promise<unknown>): Promise<unknown> => run.then(() => "accepted", (error: unknown) => (error instanceof Error ? error.message : error))

describe.skipIf(!sqlConfigured)(portable("work queue: service memory and limit of claims"), { timeout: CASE_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql
  let fixture: FixtureRows
  let CLAIRE: Identity
  let LEA: Identity

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedTableFixture(seed, { rules: [{ node: PROSPECTS.path, user: "paul", level: "read" }] })
    fixture = fixtureRows(seed, ref)
    CLAIRE = ref.identityOf("claire")
    LEA = ref.identityOf("lea")
    await Promise.all([clientOf(ref, CLAIRE), clientOf(ref, LEA)])
  }, SEED_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SEED_TIMEOUT)

  /** Les prospects remplacés par ces lignes « à traiter », créées dans l'ordre donné sauf date contraire. */
  async function queue(rows: Record<string, Service>): Promise<void> {
    const keys = Object.keys(rows)
    const tables = fixtureTables([], manyRows(keys.length, (index) => ({ entreprise: keys[index], statut: "à traiter" })))
    for (const block of tables.blocks) {
      const given = block.node_id === nodeId(PROSPECTS.path) ? rows[String(block.key)] : undefined
      if (given) Object.assign(block, { created_at: day(keys.indexOf(String(block.key)) + 1), updated_at: day(1) }, given)
    }
    await fixture.use(tables)
  }

  async function call(fn: CatalogFunction, args: Record<string, unknown>, identity: Identity = CLAIRE, spy?: DbSpy): Promise<FunctionOutput> {
    const db = await clientOf(ref, identity, spy)
    return runFunction(fn, { db, identity, ctx: "WXYZ-2345", origin: "https://acme.test" }, { table: PROSPECTS.path, ...args })
  }
  const claim = (args: Record<string, unknown> = {}, identity?: Identity, spy?: DbSpy) => call(tableClaim, { worker: WORKER, ...args }, identity, spy)
  const release = (key: string, args: Record<string, unknown> = {}) => call(tableRelease, { key, worker: WORKER, ...args })
  const write = (key: string, set: Record<string, unknown>, identity?: Identity, spy?: DbSpy) => call(tableWrite, { rows: [{ key, set }] }, identity, spy)

  /** Le bail d'une ligne passé à l'échéance, sans attendre. */
  const expire = (key: string) => seed.admin`update platform.blocks set lease_until = ${LEASE_EXPIRED} where node_id = ${ref.nodeId(PROSPECTS.path)} and key = ${key}`
  /** Une réservation puis un relâchement, sans rien écrire, `times` fois. */
  async function goRound(key: string, times: number): Promise<void> {
    for (let turn = 0; turn < times; turn += 1) {
      expect(keysOf(await claim())).toEqual([key])
      await release(key)
    }
  }

  describe("order", () => {
    it("should serve a released row again although new rows keep coming, each new row ranking by its creation", async () => {
      await queue({ A: {}, B: {} })
      expect(keysOf(await claim())).toEqual(["A"])
      await release("A")
      const served: unknown[] = []
      for (let turn = 0; turn < 4; turn += 1) {
        // Une ligne neuve avant chaque réservation : servie d'abord, elle repousserait A sans fin.
        await call(tableWrite, { rows: [{ key: `Neuve ${turn}`, set: {} }] })
        const [key] = keysOf(await claim())
        served.push(key)
        await release(String(key), { state: "à revoir" })
      }
      expect(served).toEqual(["B", "A", "Neuve 0", "Neuve 1"])
    })

    it("should rank an expired lease by its last service, never at the head, with or without a filter", async () => {
      await queue({ A: {}, B: {}, C: {} })
      expect(keysOf(await claim())).toEqual(["A"])
      await expire("A")
      expect(keysOf(await claim({ limit: 3 }))).toEqual(["B", "C", "A"])

      await queue({ A: { last_claimed_at: day(9) }, B: { last_claimed_at: day(8) }, C: { created_at: day(10) }, D: { created_at: day(7) } })
      expect(keysOf(await claim({ limit: 4, filter: { statut: "à traiter" } }))).toEqual(["D", "B", "A", "C"])
    })

    it("should break a tie by the oldest update, then by the key, at the precision of the base", async () => {
      const created_at = day(1)
      await queue({ b: { created_at, updated_at: day(3) }, a: { created_at, updated_at: day(3) }, c: { created_at, updated_at: day(2) } })
      expect(keysOf(await claim({ limit: 3 }))).toEqual(["c", "a", "b"])
      // Deux services dans la même milliseconde : la base range à la microseconde, ce qu'un tri du service perdrait.
      await queue({ a: {}, b: {} })
      await seed.admin`
        update platform.blocks set last_claimed_at = ${day(1)}::text::timestamptz + case key when 'a' then interval '900 microseconds' else interval '100 microseconds' end
         where node_id = ${ref.nodeId(PROSPECTS.path)}`
      expect(keysOf(await claim({ limit: 2, filter: { statut: "à traiter" } }))).toEqual(["b", "a"])
    })
  })

  describe("limit", () => {
    it("should serve a row three times without a write, not four, and leave its values, state and revision alone once set aside", async () => {
      await queue({ A: {} })
      await goRound("A", MAX_UNWRITTEN_CLAIMS)
      const before = await fixture.row("A")
      expect(before).toMatchObject({ unwritten_claims: 3, data: { entreprise: "A", statut: "à traiter" } })
      const empty = await claim()
      expect(empty.text.split("\n")).toEqual([
        `No row « à traiter » left to claim in ${PROSPECTS.path}.`,
        "Set aside: 1 row(s) claimed too many times without a write: A. A write that changes a row puts it back in the queue.",
      ])
      expect(empty.data).toMatchObject({ claimed: [], left: 0, set_aside_count: 1, set_aside_keys: ["A"] })
      expect(await fixture.row("A")).toEqual(before)
      expect((await call(tableRows, { filter: { entreprise: "A" } })).data).toMatchObject({ rows: [{ key: "A", unwritten_claims: 3, set_aside: SET_ASIDE }] })
    })

    it("should count an expired lease like a release, without writing anything at the expiry", async () => {
      await queue({ A: {} })
      for (const count of [1, 2, 3]) {
        const output = await claim()
        expect(output.data?.claimed).toMatchObject([{ key: "A", unwritten_claims: count }])
        // Tenue, la ligne n'est pas de côté, même à sa troisième réservation.
        expect(output.data).toMatchObject({ left: 0, set_aside_count: 0 })
        expect(output.data).not.toHaveProperty("set_aside_keys")
        await expire("A")
      }
      expect(keysOf(await claim())).toEqual([])
      expect((await call(tableRows, { filter: { entreprise: "A" } })).data).toMatchObject({ rows: [{ set: { statut: "en cours" }, set_aside: SET_ASIDE }] })
    })

    it("should keep the date of the service and the count through a release, to any state, and say both in its answer", async () => {
      await queue({ A: {} })
      await claim()
      const taken = await fixture.row("A")
      const back = await release("A")
      expect(back.text).toBe("A released → « à traiter » (revision 3).\nNote: A goes back to « à traiter » after 1 claim(s) without a write (limit 3). Release it to another state if you are done with it.")
      expect(back.data).toMatchObject({ unwritten_claims: 1 })
      expect(back.data).not.toHaveProperty("set_aside")
      expect(await fixture.row("A")).toMatchObject({ last_claimed_at: taken?.last_claimed_at, unwritten_claims: 1 })
      await goRound("A", 1)
      await claim()
      const aside = await release("A")
      expect(aside.text.split("\n")[1]).toBe(`Note: A is set aside: ${SET_ASIDE}. A write that changes a row puts it back in the queue.`)
      expect(aside.data).toMatchObject({ unwritten_claims: 3, set_aside: SET_ASIDE })

      await queue({ B: { unwritten_claims: 2 } })
      await claim()
      const away = await release("B", { state: "à revoir" })
      expect(away.text).toBe("B released → « à revoir » (revision 3).")
      expect(away.data).toMatchObject({ unwritten_claims: 3 })
      expect(away.data).not.toHaveProperty("set_aside")
    })

    it("should name ten rows set aside at most, in the order of the queue, and serve the rest beside them, whatever the filter", async () => {
      const aside = Object.fromEntries(Array.from({ length: 13 }, (_, index) => [`Ligne ${String.fromCharCode(109 - index)}`, { unwritten_claims: 3 }]))
      await queue({ ...aside, Libre: {} })
      const output = await claim({ filter: { entreprise: "Libre" } })
      const first = Object.keys(aside).slice(0, 10)
      expect(output.data).toMatchObject({ claimed: [{ key: "Libre" }], left: 0, set_aside_count: 13, set_aside_keys: first })
      expect(output.text.split("\n").slice(-2)).toEqual([
        "Left in the queue: 0 row(s) to process.",
        `Set aside: 13 row(s) claimed too many times without a write: ${first.join(", ")}, … and 3 more. A write that changes a row puts it back in the queue.`,
      ])
    })
  })

  describe("what a write is", () => {
    /** Une ligne mise de côté, `A`, sous un en-tête à preuve. */
    const aside = () => queue({ A: { unwritten_claims: 3, last_claimed_at: day(9) } })
    const served = async () => keysOf(await claim())

    it("should put a row back in the queue at its rank after a write of table.write: a value, a comment, a verified empty, its state set again", async () => {
      await queue({ A: { unwritten_claims: 3, last_claimed_at: day(9) }, B: { created_at: day(8) }, C: { created_at: day(10) } })
      await write("A", { notes: { value: "Appelée", comment: "Appel du jour" } })
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0, last_claimed_at: expect.stringContaining("2026-09-09") })
      expect(keysOf(await claim({ limit: 3 }))).toEqual(["B", "A", "C"])

      await seed.admin`update platform.blocks set unwritten_claims = 3, lease_until = null, claimed_by = null, claimed_by_user = null, data = data || '{"statut": "à traiter"}'::jsonb where node_id = ${ref.nodeId(PROSPECTS.path)} and key = 'A'`
      await write("A", { notes: { value: "Appelée", comment: "Un autre appel" } })
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0 })

      await aside()
      await call(tableWrite, { rows: [{ key: "A", verified_empty: [{ column: "email", reason: "Aucune adresse" }] }] })
      expect(await served()).toEqual(["A"])

      await aside()
      await write("A", { statut: "à revoir" })
      await write("A", { statut: "à traiter" })
      expect(await served()).toEqual(["A"])
    })

    it("should not take an identical value for a write", async () => {
      await aside()
      const before = await fixture.row("A")
      expect((await write("A", { statut: "à traiter" })).text).toContain("unchanged")
      await call(tableImport, { csv: "entreprise;statut\nA;à traiter" })
      expect(await fixture.row("A")).toEqual(before)
      expect(await served()).toEqual([])
    })

    it("should count a pass written with its time, not the same date written again", async () => {
      const pass = (value: string) => write("A", { notes: { value, comment: "Passage de veille" } })
      await queue({ A: {} })
      await pass("2027-01-01")
      await goRound("A", 3)
      await pass("2027-01-01")
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 3 })
      expect(await served()).toEqual([])
      await pass("2027-01-01 14:00")
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0 })
      await goRound("A", 1)
      await pass("2027-01-01 18:00")
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0 })
    })

    it("should reset the count by an import that changes the row and by a decision of the review, the date kept", async () => {
      await aside()
      await call(tableImport, { csv: "entreprise;ville\nA;Valbrune" })
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0, last_claimed_at: expect.stringContaining("2026-09-09") })
      expect(await served()).toEqual(["A"])

      await release("A", { state: "à revoir" })
      const revision = Number((await fixture.row("A"))?.revision)
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 1 })
      const decided = await decideReview(await clientOf(ref, CLAIRE), CLAIRE, { table: PROSPECTS.path, key: "A", revision, decision: "approve" })
      expect(decided.outcome).toMatchObject({ outcome: "decided" })
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0 })
    })

    it("should start a row deleted then created again from nothing", async () => {
      await aside()
      await seed.admin`delete from platform.blocks where node_id = ${ref.nodeId(PROSPECTS.path)} and key = 'A'`
      await write("A", {})
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0, last_claimed_at: null })
    })
  })

  describe("claims and writes at once", () => {
    /**
     * Crochet : `run` une fois, entier, juste avant la première mise à jour de ligne de l'appel espionné. Préparé ici,
     * hors de la transaction de cet appel : une session ne s'ouvre pas dans celle d'une autre.
     */
    function justBefore(run: () => Promise<unknown>): SpyHook {
      let start = () => {}
      const ran = new Promise<void>((resolve) => (start = resolve)).then(run)
      let done = false
      return async (sent) => {
        if (done || sent.op !== "update" || !sent.tables.includes("blocks")) return
        done = true
        start()
        await ran
      }
    }

    it("should never give a row to two claims running at once, the count of each moving by one", async () => {
      await queue({ A: {}, B: {} })
      const spy = dbSpy(crossing(2, "update"))
      const outputs = await Promise.all([claim({ worker: "w1" }, CLAIRE, spy), claim({ worker: "w2" }, LEA, spy)])
      expect(outputs.flatMap(keysOf).sort()).toEqual(["A", "B"])
      for (const key of ["A", "B"]) expect(await fixture.row(key)).toMatchObject({ unwritten_claims: 1, revision: 2 })

      await queue({ A: {} })
      const alone = dbSpy(crossing(2, "update"))
      const both = await Promise.all([claim({ worker: "w1" }, CLAIRE, alone), claim({ worker: "w2" }, LEA, alone)])
      expect(both.flatMap(keysOf)).toEqual(["A"])
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 1, revision: 2 })
    })

    it("should let the write win when it commits first: the claim goes to the next row, the count stays at 0", async () => {
      await queue({ A: { unwritten_claims: 2 }, B: {} })
      const spy = dbSpy(justBefore(() => write("A", { notes: { value: "Vue", comment: "Course" } }, LEA)))
      expect(keysOf(await claim({}, CLAIRE, spy))).toEqual(["B"])
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0, claimed_by: null, data: { notes: "Vue", statut: "à traiter" } })
    })

    it("should let the claim win when it commits first: another person's write is refused, the holder's own is applied again", async () => {
      const set = { notes: { value: "Vue", comment: "Course" } }
      await queue({ A: {} })
      const refused = await write("A", set, LEA, dbSpy(justBefore(() => claim())))
      expect(refused.text).toMatch(/A: claimed by Claire Morel \(worker claude-claire\) until \d\d:\d\d UTC; nothing written\./)
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 1, claimed_by: WORKER })

      await queue({ A: {} })
      expect((await write("A", set, CLAIRE, dbSpy(justBefore(() => claim())))).text).toContain("A: updated (revision 3)")
      expect(await fixture.row("A")).toMatchObject({ unwritten_claims: 0, claimed_by: WORKER, data: { notes: "Vue" } })
    })
  })

  it("should let only who writes the row change the two columns, and nobody set them at the insertion", async () => {
    await queue({ A: {} })
    const table = ref.nodeId(PROSPECTS.path)
    const paul = ref.identityOf("paul")
    const change = (identity: Identity) =>
      adminAsCaller(seed.admin, identity.user.id, [], async (tx) => {
        const seen = await tx`select 1 from platform.blocks where node_id = ${table} and key = 'A'`
        const date = await tx`update platform.blocks set last_claimed_at = now() where node_id = ${table} and key = 'A' returning id`.then((rows) => rows.length)
        const count = await tx`update platform.blocks set unwritten_claims = 9 where node_id = ${table} and key = 'A' returning id`.then((rows) => rows.length)
        return { seen: seen.length, date, count }
      })
    // Paul lit le tableau de Ventes sans l'écrire ; Léa l'écrit.
    expect(await change(paul)).toEqual({ seen: 1, date: 0, count: 0 })
    expect(await change(LEA)).toEqual({ seen: 1, date: 1, count: 1 })
    expect(await message(claim({}, paul))).toContain(`Writing ${PROSPECTS.path} is reserved to team Ventes`)
    for (const column of ["last_claimed_at", "unwritten_claims"]) {
      const value = column === "last_claimed_at" ? day(1) : 2
      const row = { node_id: table, state: "published", type: "row", key: column, data: {}, [column]: value }
      await expect(adminAsCaller(seed.admin, LEA.user.id, [], (tx) => tx`insert into platform.blocks ${tx(row)}`)).rejects.toMatchObject({ code: "42501" })
    }
    await expect(seed.admin`update platform.blocks set unwritten_claims = -1 where node_id = ${table}`).rejects.toMatchObject({ code: "23514" })
  })

  it("should read a claim revision stored by an earlier version without serving it, the count alone deciding the note", async () => {
    await queue({ A: {} })
    await seed.admin`update platform.blocks set provenance = '{"statut": {"origin": "agent", "claim_revision": 1}}'::jsonb where node_id = ${ref.nodeId(PROSPECTS.path)} and key = 'A'`
    const read = await call(tableRows, { filter: { entreprise: "A" }, provenance: true })
    expect(read.data).toMatchObject({ rows: [{ provenance: { statut: { origin: "agent" } } }] })
    expect(JSON.stringify(read)).not.toContain("claim_revision")
    await claim()
    await write("A", { notes: { value: "Vue", comment: "Appel" } })
    expect((await release("A")).text).toBe("A released → « à traiter » (revision 4).")
  })

  describe("a limit declared by a table", () => {
    const parsed = (meta: unknown) => {
      const read = parseTableHeader(meta)
      if (!("header" in read)) throw new Error("the stored header was not read")
      return read.header
    }
    const declared = (limit: number) => ({ ...PROSPECTS_HEADER, lifecycle: { ...PROSPECTS_HEADER.lifecycle, max_unwritten_claims: limit } })

    it("should read a stored header that carries it, from 1 to 20, without using it nor naming it", async () => {
      expect([1, 20, 0, 21, 1.5].map((limit) => "header" in parseTableHeader(declared(limit)))).toEqual([true, true, false, false, false])
      const table = ref.nodeId(PROSPECTS.path)
      await queue({ A: { unwritten_claims: 2 } })
      await seed.admin`update platform.nodes set meta = ${seed.admin.json(declared(1))} where id = ${table}`
      try {
        const schema = await call(tableSchema, {})
        expect(schema.text).toContain("A row is set aside after 3 claim(s) without a write, until a write.")
        expect(JSON.stringify(schema)).not.toContain("max_unwritten_claims")
        expect(keysOf(await claim())).toEqual(["A"])
      } finally {
        await seed.admin`update platform.nodes set meta = ${seed.admin.json(PROSPECTS_HEADER)} where id = ${table}`
      }
    })

    it("should leave it out of an exported tree, which this version imports again", async () => {
      const table = ref.nodeId(PROSPECTS.path)
      await seed.admin`update platform.nodes set meta = ${seed.admin.json(declared(5))} where id = ${table}`
      try {
        const { pivot } = await collectTree(await clientOf(ref, CLAIRE), CLAIRE, [PROSPECTS.path], { store: null })
        expect(pivot.nodes[0].table?.header).toEqual(parsed(PROSPECTS_HEADER))
        const plan = await importPlan("json", new TextEncoder().encode(JSON.stringify(pivot)), "suivi.json")
        expect(plan.nodes).toHaveLength(1)
      } finally {
        await seed.admin`update platform.nodes set meta = ${seed.admin.json(PROSPECTS_HEADER)} where id = ${table}`
      }
    })

    it("should keep every setting of the screen usable on a table that stores it", async () => {
      const table = ref.nodeId(PROSPECTS.path)
      const store = (meta: typeof PROSPECTS_HEADER) => seed.admin`update platform.nodes set meta = ${seed.admin.json(meta)} where id = ${table} returning revision`
      const review = { ...PROSPECTS_HEADER.lifecycle.review, agents_may_decide: true }
      try {
        // Ce que l'écran envoie (`options-du-tableau.tsx`) : le cycle lu, réécrit sans le plafond, ou le seul attribut changé.
        const read = parseTableHeader(declared(5))
        if (!("header" in read) || !read.header.lifecycle) throw new Error("the stored header was not read")
        for (const header of [{ lifecycle: { ...writableLifecycle(read.header.lifecycle), review } }, { proof: false }, { closed: true }]) {
          const [{ revision }] = await store(declared(5))
          const { error } = await writeAs(ref, "claire", { path: PROSPECTS.path, base_revision: revision, header, publish: true }, { origin: { kind: "human" } as never })
          expect(error).toBeNull()
          const [{ meta }] = await seed.admin`select meta from platform.nodes where id = ${table}`
          expect(meta).toMatchObject(header)
        }
      } finally {
        await store(PROSPECTS_HEADER)
      }
    })

    it("should refuse it with one clear sentence by write, by the screen and by the import of a tree, and write nothing", async () => {
      const lifecycle = declared(5).lifecycle
      const stored = async () => (await seed.admin`select meta, revision from platform.nodes where id = ${ref.nodeId(PROSPECTS.path)}`)[0]
      const before = await stored()
      for (const kind of ["agent", "human"] as const) {
        const origin = kind === "agent" ? { kind, ctx: "WXYZ-2345" } : { kind }
        const { error } = await writeAs(ref, "claire", { path: PROSPECTS.path, base_revision: before.revision, header: { lifecycle }, publish: true }, { origin: origin as never })
        expect(error).toMatchObject({ code: "invalid_arguments", message: expect.stringContaining(CLAIM_LIMIT_REFUSED) })
      }
      const pivot = (header: unknown) =>
        new TextEncoder().encode(
          JSON.stringify({
            format: "oto-tree",
            version: 1,
            exported_at: day(1),
            source: { org: "acme" },
            roots: [{ path: "suivi", name: "suivi" }],
            nodes: [{ path: "suivi", kind: "table", title: "Suivi", summary: "Le suivi.", table: { header, rows: [] } }],
          }),
        )
      expect(await importPlan("json", pivot(PROSPECTS_HEADER), "suivi.json").then((plan) => plan.nodes.length)).toBe(1)
      await expect(importPlan("json", pivot(declared(5)), "suivi.json")).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining(CLAIM_LIMIT_REFUSED) })
      expect(await stored()).toEqual(before)
    })
  })

  it("should read the candidates of a big table along the index of the queue, without a sort, under the rights of a person", { timeout: BIG_TABLE_TIMEOUT }, async () => {
    await queue({ A: {} })
    const spy = dbSpy()
    await claim({}, CLAIRE, spy)
    const candidates = spy.calls.find((sent) => /order by coalesce\(blocks\.last_claimed_at/.test(sent.text ?? "") && !/array_agg/.test(sent.text ?? ""))
    if (!candidates?.text || !Array.isArray(candidates.values)) throw new Error("the query of the candidates was not seen")
    // La requête que le service vient d'envoyer, ses paramètres numérotés.
    let rank = 0
    const text = candidates.text.replace(/\?/g, () => `$${(rank += 1)}`)
    const values = candidates.values
    expect(rank).toBe(values.length)
    const table = ref.nodeId(PROSPECTS.path)
    const plan = await adminAsCaller(
      seed.admin,
      CLAIRE.user.id,
      [
        (tx) => tx`
          insert into platform.blocks (org_id, node_id, state, type, key, data, provenance, created_at, last_claimed_at)
          select ${ref.org.id}, ${table}, 'published', 'row', 'Ligne ' || i, jsonb_build_object('entreprise', 'Ligne ' || i, 'statut', case when i % 4 = 0 then 'à revoir' else 'à traiter' end), '{}'::jsonb,
                 timestamptz '2026-01-01' + i * interval '1 minute', case when i % 3 = 0 then timestamptz '2026-03-01' + i * interval '1 second' end
            from generate_series(1, 50000) as i`,
        "analyze platform.blocks",
      ],
      async (tx) => tx.unsafe(`explain (analyze, costs off, timing off) ${text}`, values as never[]),
    )
    const lines = plan.map((line) => String(Object.values(isRecord(line) ? line : {})[0])).join("\n")
    expect(lines).toContain("idx_blocks_node_id_last_claimed_at")
    expect(lines).not.toMatch(/\bSort\b/)
    expect(lines).toMatch(/Limit \(actual rows=50\b/)
  })
})
