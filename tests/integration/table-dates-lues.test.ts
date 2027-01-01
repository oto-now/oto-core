// @vitest-environment node
// Un mois, une année, ou un jour seul dans une colonne `datetime` : lus d'une ligne déjà rangée, jamais écrits
// (`docs/conception/tableaux.md § Dates et instants`, lot 3). Sur une vraie base, sous le rôle de l'application : filtres,
// lignes qu'une borne ne sait pas classer, tri, groupes, et chaque porte d'écriture qui refuse encore. Ces formes se
// sèment par la connexion d'administration : aucune fonction ne les range. Suite portable.
import { strToU8, zipSync } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { CellValue } from "../../packages/plateforme/schemas"
import { formatResult } from "../../packages/plateforme/mcp/result"
import type { CatalogFunction, FunctionOutput } from "../../packages/plateforme/server/catalog/define"
import type { Identity } from "../../packages/plateforme/server/identity"
import { resolveReferencesForScreen } from "../../packages/plateforme/server/nodes/references-screen"
import { tableAggregate } from "../../packages/plateforme/server/tables/aggregate"
import { tableClaim } from "../../packages/plateforme/server/tables/claim"
import { tableDeleteRows } from "../../packages/plateforme/server/tables/delete-rows"
import { exportTable } from "../../packages/plateforme/server/tables/export"
import { importLot, tableImport } from "../../packages/plateforme/server/tables/import"
import { tableRelease } from "../../packages/plateforme/server/tables/release"
import { tableRows } from "../../packages/plateforme/server/tables/rows"
import { tableGridRows, tableGridSummary } from "../../packages/plateforme/server/tables/screen"
import { tableWrite } from "../../packages/plateforme/server/tables/write"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { runImport } from "../../packages/plateforme/server/transfer/import"
import { writeUpload } from "../../packages/plateforme/server/uploads-write"
import { fixtureTables, PROSPECTS, runFunction } from "../factories/table-fixture"
import { seedTableFixture } from "../factories/table-fixture-sql"
import { writeAs } from "../factories/table-publish-sql"
import { BIG_TABLE_TIMEOUT, CASE_TIMEOUT, clientOf, fixtureRows, SEED_TIMEOUT, type FixtureRows } from "../factories/table-rows-sql"
import type { ReferenceOrgSql } from "../helpers/reference-org-sql"
import { dbSpy, type DbSpy } from "../helpers/spy-t1-c1a"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"

const PATH = PROSPECTS.path
const STATES = ["à traiter", "en cours", "validé"]
const HEADER = {
  columns: [
    { name: "jour", type: "date", required: true },
    { name: "echeance", type: "date" },
    { name: "relance", type: "datetime" },
    { name: "note", type: "text" },
    { name: "statut", type: "enum", required: true, options: STATES },
  ],
  key: "jour",
  lifecycle: { column: "statut", states: STATES, working: "en cours" },
  closed: false,
  proof: false,
}

type Given = { data?: Record<string, CellValue>; unwritten_claims?: number }
type Column = "echeance" | "relance"

/** La clé de la ligne de rang `index` : un jour, dans l'ordre des rangs. */
const keyAt = (index: number) => new Date(Date.UTC(2001, 0, 1 + index)).toISOString().slice(0, 10)

describe.skipIf(!sqlConfigured)(portable("dates of a table read at their precision"), { timeout: CASE_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql
  let fixture: FixtureRows
  let CLAIRE: Identity
  let PAUL: Identity

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedTableFixture(seed, { rules: [{ node: PATH, user: "paul", level: "read" }] })
    fixture = fixtureRows(seed, ref)
    CLAIRE = ref.identityOf("claire")
    PAUL = ref.identityOf("paul")
    await seed.admin`update platform.nodes set meta = ${seed.admin.json(HEADER)} where id = ${ref.nodeId(PATH)}`
    await Promise.all([clientOf(ref, CLAIRE), clientOf(ref, PAUL)])
  }, SEED_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SEED_TIMEOUT)

  /** Les lignes du tableau remplacées par celles-ci, telles quelles. */
  async function place(rows: Record<string, Given>): Promise<void> {
    const blocks = Object.entries(rows).map(([key, { data = {}, unwritten_claims = 0 }]) => ({
      key,
      data: { jour: key, statut: "à traiter", ...data },
      provenance: {},
      revision: 1,
      claimed_by: null,
      claimed_by_user: null,
      lease_until: null,
      unwritten_claims,
    }))
    await fixture.use(fixtureTables([], blocks))
  }
  /** Une ligne par valeur de la colonne, clés dans l'ordre donné ; `null` : une cellule vide. */
  const sow = (column: Column, values: readonly (string | null)[]) =>
    place(Object.fromEntries(values.map((value, index) => [keyAt(index), { data: value === null ? {} : { [column]: value } }])))
  const stored = () => seed.admin<{ key: string; data: Record<string, unknown>; revision: number }[]>`
    select key, data, revision from platform.blocks where node_id = ${ref.nodeId(PATH)} and type = 'row' and state = 'published' order by key collate "C"`

  const contextOf = async (identity: Identity, spy?: DbSpy) => ({ db: await clientOf(ref, identity, spy), identity, ctx: "WXYZ-2345", origin: "https://acme.test" })
  async function call(fn: CatalogFunction, args: Record<string, unknown>, identity: Identity = CLAIRE, spy?: DbSpy): Promise<FunctionOutput> {
    return runFunction(fn, await contextOf(identity, spy), { table: PATH, ...args })
  }
  const refusal = (run: Promise<unknown>): Promise<unknown> => run.then(() => "accepted", (error: unknown) => (error instanceof Error ? error.message : error))

  type ReadRow = { key: string; set: Record<string, CellValue> }
  const rowsOf = (output: FunctionOutput) => output.data?.rows as ReadRow[]
  /** Les valeurs de la colonne dans les lignes qui répondent, dans l'ordre servi ; « vide » sans valeur. */
  const values = async (column: Column, args: Record<string, unknown>) => rowsOf(await call(tableRows, { limit: 50, ...args })).map(({ set }) => set[column] ?? "vide")
  const answers = (column: Column, op: string, bound: unknown) => values(column, { filter: { [column]: { [op]: bound } } })

  describe("filters", () => {
    it("should answer each case of the table of the page, in a date and in a datetime column", async () => {
      const cells = ["2026-09-04", "2026-09", "2026-10", "04/09/2026", null]
      for (const column of ["echeance", "relance"] as const) {
        await sow(column, cells)
        const found = async (bound: string) => Object.fromEntries(await Promise.all(["eq", "gt", "gte", "lt", "lte", "ne"].map(async (op) => [op, await answers(column, op, bound)])))
        expect(await found("2026-09-04"), column).toEqual({
          eq: ["2026-09-04"],
          gt: ["2026-10"],
          gte: ["2026-09-04", "2026-10"],
          lt: [],
          lte: ["2026-09-04"],
          ne: ["2026-09", "2026-10", "04/09/2026", "vide"],
        })
        expect(await found("2026-09"), column).toEqual({
          eq: ["2026-09-04", "2026-09"],
          gt: ["2026-10"],
          gte: ["2026-09-04", "2026-09", "2026-10"],
          lt: [],
          lte: ["2026-09-04", "2026-09"],
          ne: ["2026-10", "04/09/2026", "vide"],
        })
        expect(await found("2026"), column).toMatchObject({ eq: ["2026-09-04", "2026-09", "2026-10"], gt: [], ne: ["04/09/2026", "vide"] })
        expect(await found("2026-10-01"), column).toMatchObject({ lt: ["2026-09-04", "2026-09"], gte: ["2026-10"], eq: [] })
        // Plusieurs valeurs de précisions mêlées : une des égalités suffit.
        expect(await answers(column, "in", ["2026-10", "2026-09-04"]), column).toEqual(["2026-09-04", "2026-10"])
        expect(await answers(column, "not_empty", true), column).toEqual(cells.slice(0, 4))
      }
    })

    it("should put an instant inside a day, a month and a year to its first and last millisecond, in UTC", async () => {
      const spans: [string, string, string][] = [
        ["2026-09-24", "2026-09-24T00:00:00.000Z", "2026-09-24T23:59:59.999Z"],
        ["2026-09", "2026-09-01T00:00:00.000Z", "2026-09-30T23:59:59.999Z"],
        ["2026", "2026-01-01T00:00:00.000Z", "2026-12-31T23:59:59.999Z"],
        // Février bissextile ou non, et décembre, que l'année suivante borne.
        ["2028-02", "2028-02-01T00:00:00.000Z", "2028-02-29T23:59:59.999Z"],
        ["2026-02", "2026-02-01T00:00:00.000Z", "2026-02-28T23:59:59.999Z"],
        ["2026-12", "2026-12-01T00:00:00.000Z", "2026-12-31T23:59:59.999Z"],
      ]
      for (const [bound, first, last] of spans) {
        const [before, after] = [new Date(Date.parse(first) - 1).toISOString(), new Date(Date.parse(last) + 1).toISOString()]
        await sow("relance", [before, first, last, after])
        const found = await Promise.all(["eq", "gt", "gte", "lt", "lte", "ne"].map((op) => answers("relance", op, bound)))
        expect(found, bound).toEqual([[first, last], [after], [first, last, after], [before], [before, first, last], [before, after]])
        // Dans l'autre sens, la cellule est la durée et la borne un instant.
        await sow("relance", [bound])
        const sides = await Promise.all([["gt", before], ["gte", first], ["lte", last], ["lt", after], ["gt", first], ["lt", last], ["eq", first]].map(([op, instant]) => answers("relance", op, instant)))
        expect(sides, bound).toEqual([[bound], [bound], [bound], [bound], [], [], []])
      }
    })

    it("should answer alike for two forms of one instant, as a cell and as a bound", async () => {
      const forms = ["2026-09-24T14:30:00+02:00", "2026-09-24T12:30:00.000Z"]
      await sow("relance", forms)
      for (const bound of forms) expect([await answers("relance", "eq", bound), await answers("relance", "gt", bound), await answers("relance", "ne", bound)]).toEqual([forms, [], []])
    })

    it("should refuse a bound that is not a date with the forms a filter reads, a month that does not exist included", async () => {
      await sow("echeance", ["2026-09"])
      const said = (column: Column, bound: unknown) => refusal(answers(column, "lte", bound))
      const date = "echeance is a date column: expected a date, e.g. 2026-09-24, or 2026-09 or 2026 if that is all you know"
      const datetime = "relance is a datetime column: expected a date and time, e.g. 2026-09-24T14:30:00+02:00, or 2026-09-24, 2026-09 or 2026 if that is all you know"
      for (const bound of ["09/24/2026", "24/09/2026", "09/2026", "2026-13", "2026-00", "2026-02-30", "2026-9"]) expect([await said("echeance", bound), await said("relance", bound)]).toEqual([`${date} (not "${bound}").`, `${datetime} (not "${bound}").`])
      expect(await said("echeance", 2026)).toBe("echeance is a date column: a number is not read as a date: write 2026-09-24 (not 2026).")
      expect(await said("echeance", "46289")).toBe('echeance is a date column: a number is not read as a date: write 2026-09-24 (not "46289").')
      expect(await said("echeance", "2026-09-24T14:30:00Z")).toBe('echeance is a date column: a date column holds no time: write 2026-09-24, or use a datetime column (not "2026-09-24T14:30:00Z").')
      expect(await said("relance", "2026-09-24T14:30")).toBe('relance is a datetime column: a time needs its time zone: write 2026-09-24T14:30:00+02:00 (not "2026-09-24T14:30").')
    })
  })

  describe("rows a bound cannot place", () => {
    const LATE = { echeance: { lt: "2026-09-04" } }
    const sentence = (count: number, keys: string, column = "echeance", bound = "2026-09-04") => `${count} row(s) left out: ${column} is not precise enough to compare with ${bound}: ${keys}`
    const leftLines = (output: FunctionOutput) => output.text.split("\n").filter((line) => line.includes("left out"))

    it("should say nothing when there is none, for the operators that place every date, and for a text that is not a date", async () => {
      await sow("echeance", ["2026-09-03", "2026-10", "04/09/2026", null])
      for (const output of [await call(tableRows, { filter: LATE }), await call(tableAggregate, { where: LATE }), await call(tableClaim, { worker: "w", filter: LATE })]) {
        expect([leftLines(output), "left_out" in (output.data ?? {})]).toEqual([[], false])
      }
      await sow("echeance", ["2026-09"])
      for (const filter of [{ eq: "2026-09-04" }, { ne: "2026-09-04" }, { in: ["2026-09-04"] }, { gte: "2026-09-01" }, { lte: "2026-09-30" }, { gt: "2026-09" }, { lt: "2026-09-01" }]) {
        expect(leftLines(await call(tableRows, { filter: { echeance: filter } })), JSON.stringify(filter)).toEqual([])
      }
    })

    it("should say the one row, whichever side is asked, by table.rows, table.aggregate and table.claim, which does not take it", async () => {
      for (const op of ["gt", "gte", "lt", "lte"]) {
        await sow("echeance", ["2026-09"])
        const filter = { echeance: { [op]: "2026-09-04" } }
        const outputs = [await call(tableRows, { filter }), await call(tableAggregate, { where: filter }), await call(tableClaim, { worker: "w", limit: 5, filter })]
        for (const output of outputs) {
          expect(leftLines(output), op).toEqual([sentence(1, keyAt(0))])
          expect(output.data?.left_out, op).toEqual([{ column: "echeance", bound: "2026-09-04", count: 1, keys: [keyAt(0)] }])
        }
        expect(outputs.map(({ data }) => data?.total ?? data?.claimed)).toEqual([0, 0, []])
        expect(await stored()).toMatchObject([{ revision: 1, data: { statut: "à traiter" } }])
      }
    })

    it("should name ten keys at most, then how many are left, in the three functions and on each page", async () => {
      await sow("echeance", ["2026-08-01", "2026-08-02", ...Array.from({ length: 12 }, () => "2026")])
      const keys = Array.from({ length: 10 }, (_, index) => keyAt(index + 2))
      const first = await call(tableRows, { filter: LATE, limit: 1 })
      const second = await call(tableRows, { filter: LATE, limit: 1, cursor: first.data?.next_cursor })
      for (const output of [first, second, await call(tableAggregate, { where: LATE }), await call(tableClaim, { worker: "w", filter: LATE })]) {
        expect(leftLines(output)).toEqual([sentence(12, `${keys.join(", ")}, … and 2 more`)])
        expect(output.data?.left_out).toEqual([{ column: "echeance", bound: "2026-09-04", count: 12, keys }])
      }
      expect([rowsOf(first)[0].key, rowsOf(second)[0].key]).toEqual([keyAt(0), keyAt(1)])
    })

    it("should keep the data of a full page and of many groups under the cap of a result, whatever the left out keys weigh", async () => {
      const long = (index: number) => `${String(index).padStart(3, "0")} ${"x".repeat(196)}`
      const cells = (index: number) => (index < 10 ? { echeance: "2026", relance: "2026-08-01" } : index < 20 ? { echeance: "2026-08-01", relance: "2026" } : { echeance: "2026-08-01", relance: "2026-08-01" })
      await seed.admin`update platform.nodes set meta = ${seed.admin.json({ ...HEADER, columns: [{ name: "nom", type: "text", required: true }, ...HEADER.columns.slice(1)], key: "nom" })} where id = ${ref.nodeId(PATH)}`
      try {
        await place(Object.fromEntries(Array.from({ length: 120 }, (_, index) => [long(index), { data: cells(index) }])))
        const filter = { ...LATE, relance: { lt: "2026-09-04" } }
        for (const output of [await call(tableRows, { filter, limit: 50 }), await call(tableAggregate, { where: filter, group_by: "nom" })]) {
          const served = formatResult(output, () => false).structuredContent
          expect(served).not.toHaveProperty("data_omitted")
          expect(served).toMatchObject({ total: 100, left_out: [{ count: 10 }, { count: 10 }] })
        }
      } finally {
        await seed.admin`update platform.nodes set meta = ${seed.admin.json(HEADER)} where id = ${ref.nodeId(PATH)}`
      }
    })

    it("should leave aside the rows another clause or q excludes", async () => {
      await place({
        "2001-01-01": { data: { echeance: "2026-09", note: "toiture", relance: "2026-09-01T00:00:00Z" } },
        "2001-01-02": { data: { echeance: "2026-09", note: "peinture", relance: "2026-09-01T00:00:00Z" } },
        "2001-01-03": { data: { echeance: "2026-09", note: "toiture", relance: "2026-10-01T00:00:00Z" } },
        "2001-01-04": { data: { echeance: "2026-09" } },
      })
      const filter = { ...LATE, relance: { lte: "2026-09" } }
      const keys = async (args: Record<string, unknown>) => ((await call(tableRows, args)).data?.left_out as { keys: string[] }[] | undefined)?.map((one) => one.keys)
      expect(await keys({ filter })).toEqual([["2001-01-01", "2001-01-02"]])
      expect(await keys({ filter, q: "toiture" })).toEqual([["2001-01-01"]])
      expect(await keys({ filter, q: "toiture absente", match: "any" })).toEqual([["2001-01-01"]])
      expect(await keys({ filter, q: "absente" })).toBeUndefined()
      expect((await call(tableAggregate, { where: { ...filter, note: "peinture" } })).data?.left_out).toMatchObject([{ count: 1, keys: ["2001-01-02"] }])
    })

    it("should say one sentence per column and bound, each row once", async () => {
      await place({
        "2001-01-01": { data: { echeance: "2026-09", relance: "2026" } },
        "2001-01-02": { data: { echeance: "2026-09-02", relance: "2026" } },
        "2001-01-03": { data: { echeance: "2026", relance: "2026-09-01" } },
      })
      const output = await call(tableRows, { filter: { echeance: { gte: "2026-09-01", lte: "2026-09-04" }, relance: { lt: "2026-09-02T10:00:00Z" } } })
      expect(leftLines(output)).toEqual([sentence(1, "2001-01-01"), sentence(1, "2001-01-02", "relance", "2026-09-02T10:00:00Z"), sentence(1, "2001-01-03", "echeance", "2026-09-01")])
    })

    it("should count rows of the queue only in table.claim, and tell nothing to who cannot write, reading no row", async () => {
      await place({
        "2001-01-01": { data: { echeance: "2026-09" } },
        "2001-01-02": { data: { echeance: "2026-09", statut: "validé" } },
        "2001-01-03": { data: { echeance: "2026-09" }, unwritten_claims: 3 },
        "2001-01-04": { data: { echeance: "2026-08" } },
      })
      const spy = dbSpy()
      expect(await refusal(call(tableClaim, { worker: "w", filter: LATE }, PAUL, spy))).toMatch(/is reserved to /)
      expect(spy.calls.filter((sent) => sent.tables.includes("blocks"))).toEqual([])
      const output = await call(tableClaim, { worker: "w", limit: 5, filter: LATE })
      expect((output.data?.claimed as ReadRow[]).map(({ key }) => key)).toEqual(["2001-01-04"])
      expect(leftLines(output)).toEqual([sentence(1, "2001-01-01")])
    })

    it("should give them to the screen under the same search and the set aside filter, the sums without them", async () => {
      await place({
        "2001-01-01": { data: { echeance: "2026-09", note: "toiture" } },
        "2001-01-02": { data: { echeance: "2026-09" }, unwritten_claims: 3 },
        "2001-01-03": { data: { echeance: "2026-08-01", note: "toiture" } },
      })
      const db = await clientOf(ref, CLAIRE)
      const grid = (selection: Record<string, unknown>) => tableGridRows(db, CLAIRE, { table: PATH, limit: 20, ...selection })
      const left = (...keys: string[]) => [{ column: "echeance", bound: "2026-09-04", count: keys.length, keys }]
      expect(await grid({ filter: LATE })).toMatchObject({ total: 1, count: 3, left_out: left("2001-01-01", "2001-01-02") })
      expect((await grid({ filter: LATE, q: "toiture" })).left_out).toEqual(left("2001-01-01"))
      expect((await grid({ filter: LATE, setAside: true })).left_out).toEqual(left("2001-01-02"))
      expect(await grid({})).not.toHaveProperty("left_out")
      const block = { id: "r1", ref: "r1", type: "reference", text: null, data: { path: PATH, view: { filter: LATE } }, key: null, position: 1, revision: 1, provenance: {} }
      expect((await resolveReferencesForScreen(db, CLAIRE, [block])).r1).toMatchObject({ kind: "view", total: 1, left_out: left("2001-01-01", "2001-01-02"), leftOutColumns: [] })
      const hidden = { ...block, data: { path: PATH, view: { filter: LATE, columns: ["note"] } } }
      expect((await resolveReferencesForScreen(db, CLAIRE, [hidden])).r1).toMatchObject({ leftOutColumns: [{ name: "echeance" }] })
      expect((await tableGridSummary(db, CLAIRE, { table: PATH, filter: LATE })).states?.[0]).toEqual({ state: "à traiter", count: 1 })
    })

    it("should send the same requests with and without such rows", async () => {
      const sent = async (cell: string) => {
        await sow("echeance", [cell, "2026-08-02"])
        const spy = dbSpy()
        await call(tableRows, { filter: LATE, sort: { column: "echeance" } }, CLAIRE, spy)
        await call(tableAggregate, { where: LATE }, CLAIRE, spy)
        await call(tableClaim, { worker: "w", filter: { echeance: { gt: "2026-09-04" } } }, CLAIRE, spy)
        return spy.calls.map(({ op, tables }) => [op, tables])
      }
      expect(await sent("2026-09")).toEqual(await sent("2026-08-01"))
    })
  })

  describe("order", () => {
    // Semées hors de l'ordre attendu ; `2026-09` deux fois, à égalité.
    const SOWN = ["2026-09-01", "04/09/2026", "2026-09", "2026-10", null, "2026-01-01", "2026", "2026-09", "2025-12-31"]
    const ASCENDING = ["2025-12-31", "2026", "2026-01-01", "2026-09", "2026-09", "2026-09-01", "2026-10"]

    it("should sort by the start, the less precise first, the other way down, then the texts that are not dates", async () => {
      for (const column of ["echeance", "relance"] as const) {
        await sow(column, SOWN)
        expect(await values(column, { sort: { column } }), column).toEqual([...ASCENDING, "04/09/2026", "vide"])
        expect(await values(column, { sort: { column, direction: "desc" } }), column).toEqual([...ASCENDING.toReversed(), "04/09/2026", "vide"])
      }
      await sow("relance", ["2026-09-01T00:00:00.001Z", "2026-09-01T02:00:00+02:00", "2026-09-01", "2026-09", "2026-08-31T23:59:59.999Z"])
      expect(await values("relance", { sort: { column: "relance" } })).toEqual(["2026-08-31T23:59:59.999Z", "2026-09", "2026-09-01", "2026-09-01T02:00:00+02:00", "2026-09-01T00:00:00.001Z"])
    })

    it("should break a tie by the ascending key in both directions, and serve the same order page after page", async () => {
      await sow("echeance", SOWN)
      for (const direction of ["asc", "desc"]) {
        const sort = { column: "echeance", direction }
        const whole = rowsOf(await call(tableRows, { sort, limit: 50 })).map(({ key }) => key)
        expect(whole.filter((key) => [keyAt(2), keyAt(7)].includes(key))).toEqual([keyAt(2), keyAt(7)])
        const paged: string[] = []
        let cursor: unknown
        do {
          const page = await call(tableRows, { sort, limit: 2, ...(cursor === undefined ? {} : { cursor }) })
          paged.push(...rowsOf(page).map(({ key }) => key))
          cursor = page.data?.next_cursor
        } while (cursor !== undefined)
        expect(paged).toEqual(whole)
      }
    })
  })

  it("should group two forms of one instant, never two precisions", async () => {
    await sow("relance", ["2026-09-24T02:00:00+02:00", "2026-09-24T00:00:00.000Z", "2026-09-24T00:00:00Z", "2026-09-24", "2026-09-24", "2026-09"])
    expect((await call(tableAggregate, { group_by: "relance" })).data?.groups).toEqual([
      { value: "2026-09-24T00:00:00.000Z", count: 3 },
      { value: "2026-09-24", count: 2 },
      { value: "2026-09", count: 1 },
    ])
  })

  describe("writing", () => {
    const DATE = (value: string) => `expected a date, e.g. 2026-09-24 (not "${value}")`
    const DATETIME = (value: string) => `expected a date and time, e.g. 2026-09-24T14:30:00+02:00 (not "${value}")`
    const CSV_DATE = (value: string) => `expected a date, e.g. 2026-09-24 or 24/09/2026 (day first) (not "${value}")`
    const NUMBER = (written: string) => `a number is not read as a date: write ${written} (not "2026")`
    const KEY = "2026-09-25"

    it("should still refuse these forms by every door, in the words of today", async () => {
      await place({ [KEY]: {} })
      const before = await stored()
      const set = async (cells: Record<string, string>, extra: Record<string, unknown> = {}) => ((await call(tableWrite, { rows: [{ key: KEY, set: cells }], ...extra })).data?.rows as { problems: string[] }[])[0].problems
      expect(await set({ echeance: "2026-09", relance: "2026-09-24" })).toEqual([`echeance: ${DATE("2026-09")}.`, `relance: ${DATETIME("2026-09-24")}.`])
      expect(await set({ echeance: "2026", relance: "2026-09" }, { time_zone: "Europe/Paris" })).toEqual([`echeance: ${NUMBER("2026-09-24")}.`, `relance: ${DATETIME("2026-09")}.`])
      expect(((await call(tableWrite, { rows: [{ key: "2026-09", set: {} }] })).data?.rows as unknown[])[0]).toMatchObject({ status: "refused", problems: [`key: ${DATE("2026-09")}.`] })

      const line = `line 2, column echeance: ${CSV_DATE("2026-09")}; line 2, column relance: ${DATETIME("2026-09-24")}`
      const csv = `jour;echeance;relance\n${KEY};2026-09;2026-09-24`
      expect(await refusal(call(tableImport, { csv }))).toContain(line)
      expect(await refusal(importLot(await contextOf(CLAIRE), { table: PATH, file_name: "f.csv", columns: ["jour", "echeance", "relance"], rows: [[KEY, "2026-09", "2026-09-24"]] }))).toContain(line)

      const [parent, name] = PATH.split("/")
      const source = { source_url: "https://exemple.test/dates", parent, source: "dates", collision: "overwrite" }
      const zipped = await runImport((await contextOf(CLAIRE)) as never, await importPlan("zip", zipSync({ [`${name}.csv`]: strToU8(csv) }), "dates.zip"), source as never)
      expect(zipped.report.refused).toEqual([{ path: PATH, reason: expect.stringContaining(line) }])
      const rows = [{ key: KEY, set: { echeance: "2026-09" } }]
      const tree = { format: "oto-tree", version: 1, exported_at: "2026-12-30T00:00:00Z", source: { org: "source" }, roots: [{ path: name, name }], nodes: [{ path: name, kind: "table", title: "Dates", summary: "Un essai.", table: { header: { ...HEADER, lifecycle: undefined }, rows } }] }
      const grown = await runImport((await contextOf(CLAIRE)) as never, await importPlan("json", strToU8(JSON.stringify(tree)), "dates.json"), source as never)
      expect(grown.report.refused).toEqual([{ path: `${PATH} (row ${KEY})`, reason: `echeance: ${DATE("2026-09")}.` }])
      const [{ revision }] = await seed.admin<{ revision: number }[]>`select revision from platform.nodes where id = ${ref.nodeId(PATH)}`
      const ticket = { userId: CLAIRE.user.id, email: null, ctx: null, kind: "csv", mode: "merge", path: PATH, name: "f.csv", title: null, summary: null, key: null, baseRevision: revision, publish: null } as const
      expect(await refusal(writeUpload(await clientOf(ref, CLAIRE), CLAIRE, ticket, { bytes: strToU8(csv), origin: "https://acme.test" }))).toContain(line)
      expect(await stored()).toEqual(before)
    })

    it("should refuse the change of type of a column that holds these forms", async () => {
      await place({ [KEY]: { data: { echeance: "2026-09", relance: "2026-09-24" } } })
      const before = await stored()
      for (const [name, type, from] of [["echeance", "datetime", "date"], ["relance", "date", "datetime"]]) {
        const [{ revision }] = await seed.admin<{ revision: number }[]>`select revision from platform.nodes where id = ${ref.nodeId(PATH)}`
        const { error } = await writeAs(ref, "claire", { path: PATH, base_revision: revision, header: { columns: [{ name, type }] }, publish: true })
        expect(String(error)).toContain(`its type cannot change from ${from} to ${type}`)
        await seed.admin`delete from platform.node_drafts where node_id = ${ref.nodeId(PATH)}`
      }
      expect(await stored()).toEqual(before)
    })

    it("should create a text column from a CSV of months", async () => {
      const made = await call(tableImport, { table: `${PATH}_mois`, csv: "nom;mois\nA;2026-09\nB;2026-10", create: { title: "Mois", summary: "Un essai." } })
      expect(made.data).toMatchObject({ created: 2, columns: [{ name: "nom" }, { name: "mois", type: "text" }] })
    })

    it("should write, release and delete the row whose key is 2026-09, and name no other", async () => {
      const key = "2026-09"
      await place({ [key]: {}, "2026-09-01": {} })
      expect((await call(tableWrite, { rows: [{ key, set: { note: "écrite" } }] })).data).toMatchObject({ rows: [{ key, status: "updated" }] })
      await call(tableClaim, { worker: "w", filter: { jour: "2026-09", note: "écrite" } })
      expect((await call(tableRelease, { key, worker: "w", state: "validé" })).data).toMatchObject({ key, released: true })
      expect((await call(tableDeleteRows, { keys: [key] })).data).toMatchObject({ deleted: [key] })
      expect((await stored()).map((row) => row.key)).toEqual(["2026-09-01"])
    })

    it("should write nothing for a cell sent as stored or an export brought back, and not call such a cell a fault of the row", async () => {
      await place({ [KEY]: { data: { echeance: "2026-09", relance: "2026-09-24" } }, "2026-09-26": { data: { echeance: "2026", relance: "2026" } } })
      const before = await stored()
      expect((await call(tableWrite, { rows: [{ key: KEY, set: { echeance: "2026-09", relance: "2026-09-24" } }] })).data).toMatchObject({ rows: [{ status: "unchanged" }] })
      const { content } = await exportTable(await clientOf(ref, CLAIRE), CLAIRE, { path: PATH })
      expect((await call(tableImport, { csv: content })).data).toMatchObject({ created: 0, updated: 0, unchanged: 2 })
      expect(await stored()).toEqual(before)
      const written = await call(tableWrite, { rows: [{ key: KEY, set: { note: "n" } }] })
      expect([written.data?.written, written.text.includes("fix it with set")]).toEqual([1, false])
    })

    it("should write a day over a day of another precision: 2026-09-24 is not midnight", async () => {
      await place({ [KEY]: { data: { relance: "2026-09-24" } } })
      const written = await call(tableWrite, { rows: [{ key: KEY, set: { relance: "2026-09-24T00:00:00Z" } }] })
      expect(written.data).toMatchObject({ rows: [{ status: "updated" }] })
      expect((await stored())[0].data.relance).toBe("2026-09-24T00:00:00.000Z")
      expect((await call(tableWrite, { rows: [{ key: KEY, set: { relance: "2026-09-24T02:00:00+02:00" } }] })).data).toMatchObject({ rows: [{ status: "unchanged" }] })
    })
  })

  it("should count every left out row among 5,000, sorted and filtered", { timeout: BIG_TABLE_TIMEOUT }, async () => {
    const forms = ["2026-09", "2026", "2026-08-01", "2026-09-04T10:00:00Z", "04/09/2026"]
    await sow("relance", Array.from({ length: 5_000 }, (_, index) => forms[index % forms.length]))
    const { data } = await call(tableRows, { filter: { relance: { gte: "2026-08", lte: "2026-09-04" } }, sort: { column: "relance", direction: "desc" }, limit: 1 })
    expect(data).toMatchObject({ total: 2_000, rows: [{ set: { relance: "2026-09-04T10:00:00Z" } }] })
    expect((data?.left_out as { bound: string; count: number }[]).map(({ bound, count }) => [bound, count])).toEqual([["2026-09-04", 1_000], ["2026-08", 1_000]])
  })
})
