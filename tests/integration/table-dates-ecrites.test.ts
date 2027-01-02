// @vitest-environment node
// Ce qu'un tableau range d'une date (`docs/conception/tableaux.md § Dates et instants`) : chaque forme à sa précision, dans
// les deux types, par `table.write` et par un CSV ; les refus mot à mot ; les types déduits d'un fichier ; l'égalité, le
// rejeu, les clés, l'export réimporté ; et ce qui est rangé, relu par les seules lectures. Sur une vraie base, sous le rôle
// de l'application. Suite portable. Chaque porte d'écriture : `table-dates-lues.test.ts`, « writing ».
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { CellValue } from "../../packages/plateforme/schemas"
import { spanOf } from "../../packages/plateforme/schemas/table-dates"
import type { CatalogFunction, FunctionOutput } from "../../packages/plateforme/server/catalog/define"
import type { Identity } from "../../packages/plateforme/server/identity"
import { tableAggregate } from "../../packages/plateforme/server/tables/aggregate"
import { exportTable } from "../../packages/plateforme/server/tables/export"
import { tableImport } from "../../packages/plateforme/server/tables/import"
import { tableRows } from "../../packages/plateforme/server/tables/rows"
import { tableWrite } from "../../packages/plateforme/server/tables/write"
import { valeurLisible } from "../../packages/plateforme/ui/tableau/cellule"
import { fixtureTables, PROSPECTS, runFunction } from "../factories/table-fixture"
import { seedTableFixture } from "../factories/table-fixture-sql"
import { CASE_TIMEOUT, clientOf, fixtureRows, SEED_TIMEOUT, type FixtureRows } from "../factories/table-rows-sql"
import type { ReferenceOrgSql } from "../helpers/reference-org-sql"
import { dbSpy, type DbSpy } from "../helpers/spy-t1-c1a"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"

const PATH = PROSPECTS.path
const HEADER = {
  columns: [
    { name: "jour", type: "date", required: true },
    { name: "echeance", type: "date" },
    { name: "relance", type: "datetime" },
    { name: "note", type: "text" },
  ],
  key: "jour",
  closed: false,
  proof: false,
}
const INSTANT = "2026-09-24T12:30:00.000Z"

// Les refus 1 à 5 de la page, mot pour mot.
const COARSER = "2026-09 or 2026 if that is all you know"
const NO_TIME = (value: string) => `a date column holds no time: write 2026-09-24, or use a datetime column (not "${value}")`
const NO_ZONE = (value: string) => `a time needs its time zone: write 2026-09-24T14:30:00+02:00, or pass time_zone, e.g. "Europe/Paris" (not "${value}")`
const NUMBER = (value: string | number) => `a number is not read as a date: write 2026-09-24 (not ${JSON.stringify(value)})`
const DATE = (value: string) => `expected a date, e.g. 2026-09-24, or ${COARSER} (not "${value}")`
const DATE_CSV = (value: string) => `expected a date, e.g. 2026-09-24 or 24/09/2026 (day first), or ${COARSER} (not "${value}")`
const DATETIME = (value: string) => `expected a date and time, e.g. 2026-09-24T14:30:00+02:00, or 2026-09-24, ${COARSER} (not "${value}")`

/** La clé de la ligne de rang `index` : un jour de 2001. */
const keyAt = (index: number) => new Date(Date.UTC(2001, 0, 1 + index)).toISOString().slice(0, 10)

describe.skipIf(!sqlConfigured)(portable("dates of a table written at their precision"), { timeout: CASE_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql
  let fixture: FixtureRows
  let CLAIRE: Identity

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedTableFixture(seed, {})
    fixture = fixtureRows(seed, ref)
    CLAIRE = ref.identityOf("claire")
    await seed.admin`update platform.nodes set meta = ${seed.admin.json(HEADER)} where id = ${ref.nodeId(PATH)}`
    await clientOf(ref, CLAIRE)
  }, SEED_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SEED_TIMEOUT)

  async function place(rows: Record<string, Record<string, CellValue>>): Promise<void> {
    const blocks = Object.entries(rows).map(([key, data]) => ({ key, data: { jour: key, ...data }, provenance: {}, revision: 1, claimed_by: null, claimed_by_user: null, lease_until: null, unwritten_claims: 0 }))
    await fixture.use(fixtureTables([], blocks))
  }
  const stored = () => seed.admin<{ key: string; data: Record<string, unknown>; revision: number }[]>`
    select key, data, revision from platform.blocks where node_id = ${ref.nodeId(PATH)} and type = 'row' and state = 'published' order by key collate "C"`
  const cells = async () => (await stored()).map(({ data }) => [data.echeance, data.relance])

  async function call(fn: CatalogFunction, args: Record<string, unknown>, spy?: DbSpy): Promise<FunctionOutput> {
    return runFunction(fn, { db: await clientOf(ref, CLAIRE, spy), identity: CLAIRE, ctx: "WXYZ-2345", origin: "https://acme.test" }, { table: PATH, ...args })
  }
  const write = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) => call(tableWrite, { rows, ...extra })
  const csv = (...lines: string[]) => call(tableImport, { csv: lines.join("\n") })
  const refusal = (run: Promise<unknown>): Promise<unknown> => run.then(() => "accepted", (error: unknown) => (error instanceof Error ? error.message : error))

  describe("each line of the table of the page", () => {
    it("should be stored as the page says by table.write and by a CSV, in both types", async () => {
      const iso = ["2026", "2026-09", "2026-09-24"]
      await place({})
      await write(iso.map((value, index) => ({ key: keyAt(index), set: { echeance: value, relance: value } })))
      expect(await cells()).toEqual(iso.map((value) => [value, value]))

      await place({})
      const read = await csv("jour;echeance;relance", ...[...iso, "09/2026", "04/09/2026"].map((value, index) => `${keyAt(index)};${value};${value}`))
      expect(await cells()).toEqual([...iso, "2026-09", "2026-09-04"].map((value) => [value, value]))
      // `09/2026` n'a pas de jour : ni compté, ni cité.
      expect(read.text.split("\n").filter((line) => line.startsWith("Read"))).toEqual(["Read day first: 2 value(s), e.g. 04/09/2026 → 2026-09-04."])

      const instants = ["2026-09-24T14:30+02:00", "2026-09-24 14:30:00+02"]
      await place({})
      await write(instants.map((relance, index) => ({ key: keyAt(index), set: { relance } })))
      await csv("jour;relance", ...[...instants, "24/09/2026 14:30 +0200"].map((relance, index) => `${keyAt(index + 2)};${relance}`))
      expect(await cells()).toEqual(Array.from({ length: 5 }, () => [undefined, INSTANT]))
    })

    it("should be refused in the words of the page by table.write, its key included, and by a CSV, in both types", async () => {
      /** Une valeur, son refus en `date` et en `datetime` (`null` : elle s'y range), et ceux d'un CSV s'ils diffèrent. */
      type Case = { value: string | number; date: string; datetime: string | null; csvDate?: string; csvDatetime?: string }
      const cases: Case[] = [
        { value: "2026-09-24T14:30+02:00", date: NO_TIME("2026-09-24T14:30+02:00"), datetime: null },
        { value: "2026-09-24T14:30", date: NO_TIME("2026-09-24T14:30"), datetime: NO_ZONE("2026-09-24T14:30") },
        { value: "24/09/2026 14:30", date: DATE("24/09/2026 14:30"), datetime: DATETIME("24/09/2026 14:30"), csvDate: NO_TIME("24/09/2026 14:30"), csvDatetime: NO_ZONE("24/09/2026 14:30") },
        ...["46289", "1790253000", 2026, 46289, 1790253000].map((value) => ({ value, date: NUMBER(value), datetime: NUMBER(value) })),
        ...["09/24/2026", "24/09/26", "4/9/2026", "2026-13", "13/2026"].map((value) => ({ value, date: DATE(value), datetime: DATETIME(value), csvDate: DATE_CSV(value) })),
      ]
      await place({})
      const problems = async (row: Record<string, unknown>) => ((await write([row])).data?.rows as { problems: string[] }[])[0].problems
      for (const { value, date, datetime, csvDate = date, csvDatetime = datetime } of cases) {
        const label = JSON.stringify(value)
        const set = { echeance: value, ...(datetime === null ? {} : { relance: value }) }
        expect(await problems({ key: keyAt(0), set }), label).toEqual([`echeance: ${date}.`, ...(datetime === null ? [] : [`relance: ${datetime}.`])])
        expect(await problems({ key: value, set: {} }), label).toEqual([`key: ${date}.`])
        if (typeof value === "number") continue
        const said = [`line 2, column echeance: ${csvDate}`, ...(csvDatetime === null ? [] : [`line 2, column relance: ${csvDatetime}`]), `line 2, column jour: ${csvDate}`]
        expect(await refusal(csv("jour;echeance;relance", `${value};${value};${datetime === null ? "" : value}`)), label).toBe(`Nothing was written: ${said.join("; ")}.`)
      }
      // Hors CSV, aucune date à barres, un mois compris.
      for (const value of ["09/2026", "24/09/2026"]) expect(await problems({ key: keyAt(0), set: { echeance: value, relance: value } })).toEqual([`echeance: ${DATE(value)}.`, `relance: ${DATETIME(value)}.`])
      expect(await stored()).toEqual([])
    })

    it("should need no time zone for a day, a month or a year, which time_zone neither moves nor counts", async () => {
      await place({})
      const zone = { time_zone: "Asia/Tokyo" }
      const given = ["2026-09-24", "2026-09", "2026", "2026-09-24T14:30"]
      const written = await write(given.map((relance, index) => ({ key: keyAt(index), set: { relance } })), zone)
      const imported = await call(tableImport, { csv: ["jour;relance", ...given.map((relance, index) => `${keyAt(index + 4)};${relance}`)].join("\n"), ...zone })
      expect([written.data?.read_in, imported.data?.read_in]).toEqual([{ time_zone: "Asia/Tokyo", count: 1 }, { time_zone: "Asia/Tokyo", count: 1 }])
      const kept = ["2026-09-24", "2026-09", "2026", "2026-09-24T05:30:00.000Z"]
      expect((await cells()).map(([, relance]) => relance)).toEqual([...kept, ...kept])
    })
  })

  it("should take the type of a new column from a day or an instant it holds, and name only the times without a zone", async () => {
    const columns: [string, string, string, string][] = [
      ["jours", "2026-09-24", "24/09/2026", "date"],
      ["jours_et_mois", "2026-09-24", "09/2026", "date"],
      ["mois", "2026-09", "10/2026", "text"],
      ["mois_et_annees", "2026-09", "2026", "text"],
      ["annees", "2026", "2027", "number"],
      ["jours_et_instants", "24/09/2026", "2026-09-24T14:30+02:00", "datetime"],
      ["heures_et_mois", "2026-09-24T14:30", "2026-09", "text"],
    ]
    const lines = [["nom", ...columns.map(([name]) => name)], ["A", ...columns.map(([, first]) => first)], ["B", ...columns.map(([, , second]) => second)]]
    const made = (suffix: string, extra: Record<string, unknown> = {}) =>
      call(tableImport, { table: `${PATH}_${suffix}`, csv: lines.map((line) => line.join(";")).join("\n"), create: { title: "Types", summary: "Un essai." }, ...extra })
    const types = (output: FunctionOutput) => (output.data?.columns as { type: string }[]).slice(1).map(({ type }) => type)
    const output = await made("types")
    expect(types(output)).toEqual(columns.map(([, , , type]) => type))
    expect(output.data?.times_without_zone).toEqual(["heures_et_mois"])
    expect(output.text).toContain("Created as text because their times have no time zone: heures_et_mois.")
    const zoned = await made("types_lus", { time_zone: "Europe/Paris" })
    expect([types(zoned).at(-1), zoned.data?.times_without_zone]).toEqual(["datetime", undefined])
    const rows = (await call(tableRows, { table: `${PATH}_types` })).data?.rows as { set: Record<string, CellValue> }[]
    expect(rows.map(({ set }) => [set.jours_et_mois, set.mois, set.annees, set.jours_et_instants])).toEqual([
      ["2026-09-24", "2026-09", 2026, "2026-09-24"],
      ["2026-09", "10/2026", 2027, INSTANT],
    ])
  })

  describe("writing again", () => {
    it("should write nothing for the same call, by table.write and by a CSV, in the requests a day takes", async () => {
      const again = async (given: string) => {
        await place({})
        const rows = [{ key: given, set: { echeance: given, relance: given } }]
        await write(rows)
        const before = await stored()
        const spy = dbSpy()
        expect((await call(tableWrite, { rows }, spy)).data).toMatchObject({ written: 0, rows: [{ status: "unchanged" }] })
        expect((await call(tableImport, { csv: `jour;echeance;relance\n${given};${given};${given}` }, spy)).data).toMatchObject({ created: 0, updated: 0, unchanged: 1 })
        expect(await stored()).toEqual(before)
        return spy.calls.map(({ op, tables }) => [op, tables])
      }
      const day = await again("2026-09-24")
      for (const given of ["2026", "2026-09"]) expect(await again(given), given).toEqual(day)
      await place({})
      const slashed = ["jour;echeance;relance", "09/2026;09/2026;24/09/2026"]
      expect((await csv(...slashed)).data).toMatchObject({ created: 1 })
      expect((await csv(...slashed)).data).toMatchObject({ created: 0, updated: 0, unchanged: 1 })
    })

    it("should write one precision over another and name it, and nothing for two forms of one instant", async () => {
      const key = keyAt(0)
      await place({ [key]: { echeance: "2026-09-24", relance: "2026-09-24T00:00:00.000Z" } })
      const steps = [["relance", "2026-09-24"], ["relance", "2026-09"], ["echeance", "2026-09"], ["relance", "2026-09-24T02:00+02:00"]]
      const said: string[] = []
      for (const [column, value] of steps) said.push((await write([{ key, set: { [column]: value } }])).text.split("\n")[1])
      expect(said).toEqual([
        `${key}: updated (revision 2): relance: 2026-09-24T00:00:00.000Z → 2026-09-24.`,
        `${key}: updated (revision 3): relance: 2026-09-24 → 2026-09.`,
        `${key}: updated (revision 4): echeance: 2026-09-24 → 2026-09.`,
        `${key}: updated (revision 5): relance: 2026-09 → 2026-09-24T00:00:00.000Z.`,
      ])
      expect((await write([{ key, set: { relance: "2026-09-24 00:00Z" } }])).data).toMatchObject({ rows: [{ status: "unchanged", revision: 5 }] })
    })

    it("should change nothing when an export comes back, every form in both types and as a key", async () => {
      await place({})
      await write([...["2026", "2026-09", "2026-09-24"].map((form) => ({ key: form, set: { echeance: form, relance: form } })), { key: keyAt(0), set: { relance: INSTANT } }])
      const before = await stored()
      const { content } = await exportTable(await clientOf(ref, CLAIRE), CLAIRE, { path: PATH })
      const back = await call(tableImport, { csv: content })
      expect([back.data, back.text.includes("Read")]).toMatchObject([{ created: 0, updated: 0, unchanged: 4 }, false])
      expect(await stored()).toEqual(before)
    })
  })

  describe("keys", () => {
    it("should refuse 09/2026 beside 2026-09 in a CSV before reading any row, and keep 2026-09 and 2026-09-01 two rows", async () => {
      await place({})
      const spy = dbSpy()
      expect(await refusal(call(tableImport, { csv: "jour;note\n09/2026;a\n2026-09;b" }, spy))).toBe('Nothing was written: line 3, column jour: "2026-09" is not a key: line 2 has it already.')
      expect(spy.calls.filter((sent) => sent.tables.includes("blocks"))).toEqual([])
      expect((await csv("jour;note", "2026-09;a", "2026-09-01;b", "2026;c")).data).toMatchObject({ created: 3 })
      expect((await write([{ key: "2026-09", set: { note: "mois" } }, { key: "2026-09-01", set: { note: "jour" } }])).data).toMatchObject({ written: 2 })
      expect((await stored()).map(({ key, data }) => [key, data.note])).toEqual([["2026", "c"], ["2026-09", "mois"], ["2026-09-01", "jour"]])
    })

    it("should let the stored text win over what it reads as, key and cell", async () => {
      await place({ "09/2026": { echeance: "09/2026", relance: "24/09/2026" } })
      const before = await stored()
      const back = await csv("jour;echeance;relance", "09/2026;09/2026;24/09/2026")
      expect([back.data, back.text.includes("Read")]).toMatchObject([{ created: 0, updated: 0, unchanged: 1 }, false])
      expect(await stored()).toEqual(before)
    })
  })

  // L'essai du retour en arrière : la version d'avant lit ces formes par `spanOf` et ses lecteurs, que l'écriture ne change pas.
  it("should be read whole after a return to the version before: filtered, sorted, shown and counted, key included", async () => {
    await place({})
    await write(["2026", "2026-09", "2026-09-24"].map((form) => ({ key: form, set: { echeance: form, relance: form } })))
    await csv("jour;echeance;relance", "10/2026;10/2026;10/2026", "04/10/2026;04/10/2026;04/10/2026", `${keyAt(0)};;24/09/2026 14:30 +0200`)
    const dated = ["2026", "2026-09", "2026-09-24", "2026-10", "2026-10-04"]
    const lines = await stored()
    expect(lines.map(({ key }) => key)).toEqual([keyAt(0), ...dated])
    for (const { key, data } of lines) {
      const spans = [spanOf("date", key), spanOf("datetime", data.relance), ...(key === keyAt(0) ? [] : [spanOf("date", data.echeance)])]
      expect(spans, key).not.toContain(null)
    }

    const keys = async (args: Record<string, unknown>) => ((await call(tableRows, args)).data?.rows as { key: string }[]).map(({ key }) => key)
    for (const column of ["jour", "echeance"]) {
      expect(await keys({ filter: { [column]: { gte: "2026" } }, sort: { column } }), column).toEqual(dated)
      expect(await keys({ filter: { [column]: "2026-09" } }), column).toEqual(["2026-09", "2026-09-24"])
    }
    expect(await keys({ sort: { column: "relance", direction: "desc" } })).toEqual(["2026-10-04", "2026-10", keyAt(0), "2026-09-24", "2026-09", "2026"])
    expect(await keys({ filter: { relance: "2026-09-24" }, sort: { column: "relance" } })).toEqual(["2026-09-24", keyAt(0)])
    expect((await call(tableRows, { filter: { relance: { lt: "2026-09-24" } } })).data).toMatchObject({ total: 0, left_out: [{ count: 2, keys: ["2026", "2026-09"] }] })

    for (const group_by of ["jour", "echeance", "relance"]) {
      const groups = (await call(tableAggregate, { group_by, where: { jour: { gte: "2026" } } })).data?.groups
      expect(groups, group_by).toHaveLength(dated.length)
      expect(groups, group_by).toEqual(expect.arrayContaining(dated.map((value) => ({ value, count: 1 }))))
    }

    const shown = lines.map(({ key, data }) => [valeurLisible({ name: "jour", type: "date", required: true }, key), valeurLisible({ name: "relance", type: "datetime", required: false }, String(data.relance))])
    expect(shown).toEqual([["1 janvier 2001", "24 septembre 2026 à 14:30"], ...["2026", "septembre 2026", "24 septembre 2026", "octobre 2026", "4 octobre 2026"].map((text) => [text, text])])
  })
})
