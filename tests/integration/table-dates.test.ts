// @vitest-environment node
// Dates et instants d'un tableau (`docs/conception/tableaux.md § Dates et instants`), sur une vraie base, sous le rôle de
// l'application : le texte rangé qui l'emporte par toutes les fonctions à clé, les formes lues selon la porte, les
// doublons d'un CSV et les deux textes de `table.write`, deux formes d'un même instant. Les textes hors type se sèment
// par la connexion d'administration : aucune fonction ne les range. Suite portable.
import { strToU8, zipSync } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { CellValue } from "../../packages/plateforme/schemas"
import type { CatalogFunction, FunctionOutput } from "../../packages/plateforme/server/catalog/define"
import type { Identity } from "../../packages/plateforme/server/identity"
import { tableAggregate } from "../../packages/plateforme/server/tables/aggregate"
import { tableClaim } from "../../packages/plateforme/server/tables/claim"
import { tableDeleteRows } from "../../packages/plateforme/server/tables/delete-rows"
import { exportTable } from "../../packages/plateforme/server/tables/export"
import { importLot, importRows, tableImport } from "../../packages/plateforme/server/tables/import"
import { tableRelease } from "../../packages/plateforme/server/tables/release"
import { decideReview } from "../../packages/plateforme/server/tables/review"
import { tableRows } from "../../packages/plateforme/server/tables/rows"
import { tableWrite } from "../../packages/plateforme/server/tables/write"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { runImport } from "../../packages/plateforme/server/transfer/import"
import { writeUpload } from "../../packages/plateforme/server/uploads-write"
import type { ReferenceOrgSql } from "../helpers/reference-org-sql"
import { dbSpy, type DbSpy } from "../helpers/spy-t1-c1a"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"
import { fixtureTables, PROSPECTS, runFunction } from "../factories/table-fixture"
import { seedTableFixture } from "../factories/table-fixture-sql"
import { BIG_TABLE_TIMEOUT, CASE_TIMEOUT, clientOf, fixtureRows, SEED_TIMEOUT, type FixtureRows } from "../factories/table-rows-sql"

const PATH = PROSPECTS.path
const STATES = ["à traiter", "en cours", "à revoir", "validé", "écarté"]
const HEADER = {
  columns: [
    { name: "jour", type: "date", required: true },
    { name: "echeance", type: "date" },
    { name: "relance", type: "datetime" },
    { name: "note", type: "text" },
    { name: "statut", type: "enum", required: true, options: STATES },
  ],
  key: "jour",
  lifecycle: { column: "statut", states: STATES, working: "en cours", review: { state: "à revoir", approve: "validé", reject: "écarté" } },
  closed: false,
  proof: false,
}
const DATE_REFUSED = (value: string) => `expected a date, e.g. 2026-09-24, or 2026-09 or 2026 if that is all you know (not "${value}")`
const KEY_REFUSED = (value: string) => `key: ${DATE_REFUSED(value)}.`

type Given = { data?: Record<string, CellValue>; unwritten_claims?: number }

describe.skipIf(!sqlConfigured)(portable("dates and instants of a table"), { timeout: CASE_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql
  let fixture: FixtureRows
  let CLAIRE: Identity
  let PAUL: Identity

  const header = (proof: boolean) => seed.admin`update platform.nodes set meta = ${seed.admin.json({ ...HEADER, proof })} where id = ${ref.nodeId(PATH)}`

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedTableFixture(seed, { rules: [{ node: PATH, user: "paul", level: "read" }] })
    fixture = fixtureRows(seed, ref)
    CLAIRE = ref.identityOf("claire")
    PAUL = ref.identityOf("paul")
    await Promise.all([header(false), clientOf(ref, CLAIRE), clientOf(ref, PAUL)])
  }, SEED_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SEED_TIMEOUT)

  /** Les lignes du tableau remplacées par celles-ci, telles quelles, hors type comprises. */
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
  const stored = async () => {
    const rows = await seed.admin<{ key: string; data: Record<string, unknown>; revision: number }[]>`
      select key, data, revision from platform.blocks where node_id = ${ref.nodeId(PATH)} and type = 'row' and state = 'published' order by key collate "C"`
    return rows.map((row) => ({ ...row }))
  }

  const contextOf = async (identity: Identity, spy?: DbSpy) => ({ db: await clientOf(ref, identity, spy), identity, ctx: "WXYZ-2345", origin: "https://acme.test" })
  async function call(fn: CatalogFunction, args: Record<string, unknown>, identity: Identity = CLAIRE, spy?: DbSpy): Promise<FunctionOutput> {
    return runFunction(fn, await contextOf(identity, spy), { table: PATH, ...args })
  }
  const write = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) => call(tableWrite, { rows, ...extra })
  const csv = (...lines: string[]) => call(tableImport, { csv: lines.join("\n") })
  const refusal = (run: Promise<unknown>): Promise<unknown> => run.then(() => "accepted", (error: unknown) => (error instanceof Error ? error.message : error))
  const rowReads = (spy: DbSpy) => spy.calls.filter((sent) => sent.tables.includes("blocks"))

  describe("the stored text wins", () => {
    it("should change no cell and double no row when an export comes back into its table", async () => {
      await place({
        "24/09/2026": { data: { echeance: "24/09/2026", relance: "24/09/2026 14:30", note: "a" } },
        "09/24/2026": { data: { echeance: "2026-09", relance: "2026-09-24", note: "b" } },
        "2026-09-25": { data: { echeance: "2026-09-25", relance: "2026-09-25T10:00:00+02:00", note: "c" } },
      })
      const before = await stored()
      const { content } = await exportTable(await clientOf(ref, CLAIRE), CLAIRE, { path: PATH })
      const again = await csv(content)
      expect(again.data).toMatchObject({ created: 0, updated: 0, unchanged: 3 })
      // Rien n'a été lu jour d'abord : ces textes désignent ce qui est rangé.
      expect(again.text).not.toContain("Read day first")
      expect(await stored()).toEqual(before)
    })

    it("should read day first only what is not stored so, and say how many", async () => {
      await place({ "24/09/2026": { data: { echeance: "24/09/2026" } } })
      const done = await csv("jour;echeance;note", "24/09/2026;24/09/2026;z", "26/09/2026;04/09/2026;n")
      expect(done.text.split("\n").slice(0, 2)).toEqual([`${PATH}: 1 row(s) created, 1 updated, 0 unchanged.`, "Read day first: 2 value(s), e.g. 04/09/2026 → 2026-09-04."])
      expect(done.data).toMatchObject({ day_first: { count: 2, text: "04/09/2026", value: "2026-09-04" } })
      expect((await stored()).map(({ key, data }) => [key, data.echeance, data.note])).toEqual([
        ["2026-09-26", "2026-09-04", "n"],
        ["24/09/2026", "24/09/2026", "z"],
      ])
    })

    it("should write, release, decide and delete a row whose key is 24/09/2026", async () => {
      const key = "24/09/2026"
      await place({ [key]: {} })
      expect((await write([{ key, set: { note: "écrite" } }])).data).toMatchObject({ rows: [{ key, status: "updated" }] })
      expect((await write([{ key, set: { jour: key, note: "écrite" } }])).data).toMatchObject({ rows: [{ key, status: "unchanged" }] })
      expect((await write([{ key, set: { note: "autre" } }], { create_only: true })).text).toContain("a row with this key already exists")

      await call(tableClaim, { worker: "w" })
      expect((await call(tableRelease, { key, worker: "w", state: "à revoir" })).data).toMatchObject({ key, released: true })

      const [{ revision }] = await stored()
      const decided = await decideReview(await clientOf(ref, CLAIRE), CLAIRE, { table: PATH, key, revision, decision: "approve" })
      expect(decided.outcome).toMatchObject({ outcome: "decided", key, state: "validé" })

      const gone = await call(tableDeleteRows, { keys: [key, "25/09/2026", "2026-09-25"] })
      expect(gone.data).toMatchObject({ deleted: [key], not_found: ["2026-09-25"], refused: [{ key: "25/09/2026", reason: KEY_REFUSED("25/09/2026") }] })
      expect(await stored()).toEqual([])
    })

    it("should refuse an unknown key that is not a date with the same text by every function, and create nothing", async () => {
      await place({ "2026-09-24": {} })
      const key = "24/09/2026"
      const db = await clientOf(ref, CLAIRE)
      expect(await refusal(call(tableRelease, { key, worker: "w" }))).toBe(KEY_REFUSED(key))
      expect(await refusal(decideReview(db, CLAIRE, { table: PATH, key, revision: 1, decision: "approve" }))).toBe(KEY_REFUSED(key))
      // Ce qui ne désigne aucune ligne ne fusionne pas et ne se contredit pas : chacune ne refuse que la sienne.
      const written = await write([{ key, set: { note: "x" } }, { key, set: { note: "y" } }, { key: 46289, set: { note: "z" } }])
      expect(written.data).toMatchObject({
        rows: [
          { key, status: "refused", code: "invalid_arguments", problems: [KEY_REFUSED(key)] },
          { key, status: "refused", problems: [KEY_REFUSED(key)] },
          { key: 46289, status: "refused", problems: ["key: a number is not read as a date: write 2026-09-24 (not 46289)."] },
        ],
      })
      expect((await stored()).map((row) => row.key)).toEqual(["2026-09-24"])
    })

    it("should refuse only its row, not the whole call, for such a key on a table that requires the proof", async () => {
      await place({ "2026-09-24": {} })
      await header(true)
      try {
        const written = await write([{ key: "24/09/2026", set: { note: "nue" } }, { key: "2026-09-24", set: { note: { value: "prouvée", comment: "vue" } } }])
        expect(written.data).toMatchObject({ rows: [{ status: "refused", problems: [KEY_REFUSED("24/09/2026")] }, { status: "updated" }] })
      } finally {
        await header(false)
      }
    })

    it("should merge the two occurrences of a stored key that is not a date, and refuse the call when they disagree", async () => {
      const key = "24/09/2026"
      await place({ [key]: {} })
      const merged = await write([{ key, set: { note: "n" } }, { key, set: { echeance: "2026-09-30" } }])
      expect(merged.data).toMatchObject({ rows: [{ key, status: "updated", revision: 2 }] })
      expect(await refusal(write([{ key, set: { note: "a" } }, { key, set: { note: "b" } }]))).toMatch(/rows 1 and 2 have the same key but say different things of note/)
      expect(await stored()).toMatchObject([{ key, revision: 2, data: { note: "n", echeance: "2026-09-30" } }])
    })

    it("should create no row under such a key when its row goes away during the call", async () => {
      const key = "24/09/2026"
      await place({ [key]: {} })
      const spy = dbSpy(async (sent) => {
        if (sent.op === "update" && sent.tables.includes("blocks")) await seed.admin`delete from platform.blocks where node_id = ${ref.nodeId(PATH)} and key = ${key}`
      })
      const written = await call(tableWrite, { rows: [{ key, set: { note: "x" } }] }, CLAIRE, spy)
      expect(written.data).toMatchObject({ rows: [{ status: "refused", problems: [KEY_REFUSED(key)] }] })
      expect(await stored()).toEqual([])
    })

    it("should keep a cell sent as it is stored, and refuse another text that is not a date", async () => {
      await place({ "2026-09-24": { data: { echeance: "04/09/2026" } } })
      const set = async (echeance: string) => (await write([{ key: "2026-09-24", set: { echeance } }])).data
      expect(await set("04/09/2026")).toMatchObject({ rows: [{ status: "unchanged" }] })
      expect(await set("05/09/2026")).toMatchObject({ rows: [{ status: "refused", problems: [`echeance: ${DATE_REFUSED("05/09/2026")}.`] }] })
      expect(await set("2026-09-04")).toMatchObject({ rows: [{ status: "updated" }] })
    })
  })

  it("should tell nothing of a stored key to who cannot write, reading no row", async () => {
    await place({ "24/09/2026": {} })
    for (const key of ["24/09/2026", "25/09/2026"]) {
      const spy = dbSpy()
      const calls = [
        call(tableWrite, { rows: [{ key, set: { note: "x" } }] }, PAUL, spy),
        call(tableRelease, { key, worker: "w" }, PAUL, spy),
        call(tableDeleteRows, { keys: [key] }, PAUL, spy),
        call(tableImport, { csv: `jour;note\n${key};x` }, PAUL, spy),
        clientOf(ref, PAUL, spy).then((db) => decideReview(db, PAUL, { table: PATH, key, revision: 1, decision: "approve" })),
      ]
      const said = await Promise.all(calls.map(refusal))
      expect(new Set(said).size).toBe(1)
      expect(said[0]).toMatch(/is reserved to /)
      expect(rowReads(spy)).toEqual([])
    }
  })

  describe("the forms each door reads", () => {
    it("should refuse 04/09/2026 by table.write, a key and a filter, and read it in a CSV, whoever sends it", async () => {
      await place({ "2026-09-01": {} })
      expect((await write([{ key: "2026-09-01", set: { echeance: "04/09/2026" } }, { key: "04/09/2026", set: {} }])).data).toMatchObject({
        rows: [{ problems: [`echeance: ${DATE_REFUSED("04/09/2026")}.`] }, { problems: [KEY_REFUSED("04/09/2026")] }],
      })
      expect(await refusal(call(tableRows, { filter: { echeance: { lte: "04/09/2026" } } }))).toBe('echeance is a date column: expected a date, e.g. 2026-09-24, or 2026-09 or 2026 if that is all you know (not "04/09/2026").')

      await csv("jour;echeance;relance", "04/09/2026;05/09/2026;24/09/2026 14:30 +0200")
      await importLot(await contextOf(CLAIRE), { table: PATH, file_name: "f.csv", columns: ["jour", "echeance"], rows: [["06/09/2026", "07/09/2026"]] })
      expect((await stored()).map(({ key, data }) => [key, data.echeance, data.relance])).toEqual([
        ["2026-09-01", undefined, undefined],
        ["2026-09-04", "2026-09-05", "2026-09-24T12:30:00.000Z"],
        ["2026-09-06", "2026-09-07", undefined],
      ])
    })

    it("should read the CSV of a ZIP the same way, and say it in the report", async () => {
      const parent = PATH.split("/")[0]
      const zip = zipSync({ "Dates.csv": strToU8("nom;jour\nA;04/09/2026\nB;2026-09-05\n") })
      const { report } = await runImport((await contextOf(CLAIRE)) as never, await importPlan("zip", zip, "dates.zip"), { source_url: "https://exemple.test/dates.zip", parent, source: "dates.zip" } as never)
      expect([report.refused, report.notes]).toEqual([[], [expect.stringMatching(/dates: Read day first: 1 value\(s\), e\.g\. 04\/09\/2026 → 2026-09-04\.$/)]])
    })

    it("should designate the stored row in a tree brought back over itself, and refuse the other slashed dates by name", async () => {
      await place({ "24/09/2026": { data: { echeance: "24/09/2026" } }, "2026-09-25": { data: { echeance: "2026-09-25" } } })
      const [parent, name] = PATH.split("/")
      const rows = [{ key: "24/09/2026", set: { echeance: "24/09/2026" } }, { key: "26/09/2026", set: {} }, { key: "2026-09-25", set: { echeance: "05/09/2026" } }]
      const tree = { format: "oto-tree", version: 1, exported_at: "2026-12-30T00:00:00Z", source: { org: "source" }, roots: [{ path: name, name }], nodes: [{ path: name, kind: "table", title: "Dates", summary: "Un essai.", table: { header: { ...HEADER, lifecycle: undefined }, rows } }] }
      const before = await stored()
      const plan = await importPlan("json", strToU8(JSON.stringify(tree)), "dates.json")
      const { report } = await runImport((await contextOf(CLAIRE)) as never, plan, { source_url: "https://exemple.test/dates.json", parent, source: "dates.json", collision: "overwrite" } as never)
      expect(report.refused).toEqual([
        { path: `${PATH} (row 26/09/2026)`, reason: KEY_REFUSED("26/09/2026") },
        { path: `${PATH} (row 2026-09-25)`, reason: `echeance: ${DATE_REFUSED("05/09/2026")}.` },
      ])
      expect(await stored()).toEqual(before)
    })

    it("should refuse what a CSV cannot read, once the rows are read, in the words of the check", async () => {
      await place({ "2026-09-24": { data: { echeance: "09/24/2026" } } })
      expect(await refusal(csv("jour;echeance;relance", "24/09/2026;09/24/2026;2026-09-24T14:30", "25/09/2026;09/25/2026;", "26.09.2026;;"))).toBe(
        'Nothing was written: line 2, column relance: a time needs its time zone: write 2026-09-24T14:30:00+02:00, or pass time_zone, e.g. "Europe/Paris" (not "2026-09-24T14:30"); ' +
          'line 3, column echeance: expected a date, e.g. 2026-09-24 or 24/09/2026 (day first), or 2026-09 or 2026 if that is all you know (not "09/25/2026"); ' +
          'line 4, column jour: expected a date, e.g. 2026-09-24 or 24/09/2026 (day first), or 2026-09 or 2026 if that is all you know (not "26.09.2026").',
      )
      expect(await stored()).toMatchObject([{ key: "2026-09-24", revision: 1 }])
    })

    it("should refuse an unreadable date of a new table before creating it", async () => {
      const path = `${PATH}_neuf`
      const create = { title: "Neuf", summary: "Un essai.", header: { columns: [{ name: "nom", type: "text" as const }, { name: "jour", type: "date" as const }], key: "nom" } }
      const run = importRows(await contextOf(CLAIRE), { path, by: { kind: "human" }, comment: "c", create, headers: ["nom", "jour"], rows: [["a", "09/24/2026"]] })
      expect(await refusal(run)).toMatch(/^Nothing was written: line 2, column jour: expected a date/)
      expect(await seed.admin`select 1 from platform.nodes where org_id = ${ref.org.id} and path = ${path}`).toHaveLength(0)
    })
  })

  describe("two texts of one day", () => {
    it("should refuse them in a CSV before reading any row, even stored so", async () => {
      await place({ "24/09/2026": {}, "2026-09-24": {} })
      const spy = dbSpy()
      expect(await refusal(call(tableImport, { csv: "jour;note\n24/09/2026;a\n2026-09-24;b" }, CLAIRE, spy))).toBe('Nothing was written: line 3, column jour: "2026-09-24" is not a key: line 2 has it already.')
      expect(rowReads(spy)).toEqual([])
    })

    it("should keep them two rows in table.write, nothing merged", async () => {
      await place({ "24/09/2026": {}, "2026-09-24": {} })
      const written = await write([{ key: "24/09/2026", set: { note: "texte" } }, { key: "2026-09-24", set: { note: "jour" } }])
      expect(written.data).toMatchObject({ rows: [{ key: "24/09/2026", status: "updated" }, { key: "2026-09-24", status: "updated" }] })
      expect((await stored()).map(({ key, data }) => [key, data.note])).toEqual([["2026-09-24", "jour"], ["24/09/2026", "texte"]])
    })
  })

  describe("two forms of one instant", () => {
    it("should write nothing and leave the count of the queue", async () => {
      await place({
        "2026-09-24": { data: { relance: "2026-09-24T12:30:00.000Z" }, unwritten_claims: 2 },
        "2026-09-25": { data: { relance: "2026-09-24T14:30:00+02:00" }, unwritten_claims: 2 },
      })
      for (const relance of ["2026-09-24T14:30+02:00", "2026-09-24 14:30:00+02", "2026-09-24T14:30:00+0200"]) {
        const written = await write(["2026-09-24", "2026-09-25"].map((key) => ({ key, set: { relance } })))
        expect(written.data, relance).toMatchObject({ rows: [{ status: "unchanged" }, { status: "unchanged" }] })
      }
      expect((await csv("jour;relance", "24/09/2026;24/09/2026 14:30 +0200")).data).toMatchObject({ unchanged: 1 })
      expect(await fixture.row("2026-09-24")).toMatchObject({ revision: 1, unwritten_claims: 2, data: { relance: "2026-09-24T12:30:00.000Z" } })
      expect(await fixture.row("2026-09-25")).toMatchObject({ revision: 1, unwritten_claims: 2, data: { relance: "2026-09-24T14:30:00+02:00" } })
      expect((await write([{ key: "2026-09-24", set: { relance: "2026-09-24 15:30+02" } }])).data).toMatchObject({ rows: [{ status: "updated" }] })
      expect(await fixture.row("2026-09-24")).toMatchObject({ unwritten_claims: 0, data: { relance: "2026-09-24T13:30:00.000Z" } })
    })

    it("should make one group of them, and another of a text that is not an instant", async () => {
      await place({
        "2026-09-01": { data: { relance: "2026-09-24T14:30:00+02:00" } },
        "2026-09-02": { data: { relance: "2026-09-24T12:30:00.000Z" } },
        "2026-09-03": { data: { relance: "2026-09-24" } },
        "2026-09-04": {},
      })
      expect((await call(tableAggregate, { group_by: "relance" })).data?.groups).toEqual([
        { value: "2026-09-24T12:30:00.000Z", count: 2 },
        { value: "2026-09-24", count: 1 },
        { empty: true, count: 1 },
      ])
    })
  })

  describe("the time zone of the call", () => {
    const PARIS = { time_zone: "Europe/Paris" }
    const DAY = "2026-09-24"
    const NO_ZONE = (proposed: string) => `relance: a time needs its time zone: write 2026-09-24T14:30:00+02:00${proposed} (not "2026-09-24T14:30").`
    const PROPOSED = ', or pass time_zone, e.g. "Europe/Paris"'
    const relances = async () => Object.fromEntries((await stored()).map(({ key, data }) => [key, data.relance]))

    it("should store in UTC the times written without one, leave the others theirs, say how many, and write nothing again", async () => {
      await place({ [DAY]: {}, "2026-01-24": {}, "2026-09-25": {} })
      const rows = [
        { key: DAY, set: { relance: "2026-09-24T14:30" } },
        { key: "2026-01-24", set: { relance: { value: "2026-01-24 14:30:00", comment: "vu" } } },
        { key: "2026-09-25", set: { relance: "2026-09-24T14:30:00-04:00" } },
      ]
      const written = await write(rows, PARIS)
      expect(written.text.split("\n").slice(0, 2)).toEqual([`${PATH}: 3 row(s) written (0 created, 3 updated), 0 unchanged, 0 refused.`, "Read in Europe/Paris: 2 value(s)."])
      expect(written.data).toMatchObject({ read_in: { time_zone: "Europe/Paris", count: 2 } })
      expect(await relances()).toEqual({ [DAY]: "2026-09-24T12:30:00.000Z", "2026-01-24": "2026-01-24T13:30:00.000Z", "2026-09-25": "2026-09-24T18:30:00.000Z" })
      const before = await stored()
      expect((await write(rows, PARIS)).data).toMatchObject({ written: 0, rows: [{ status: "unchanged" }, { status: "unchanged" }, { status: "unchanged" }] })
      expect(await stored()).toEqual(before)
    })

    it("should say nothing when no value was read so, and not count a text sent as it is stored", async () => {
      await place({ [DAY]: { data: { relance: "2026-09-24T14:30" } } })
      for (const relance of ["2026-09-24T14:30", "2026-09-24T12:30:00Z"]) {
        const written = await write([{ key: DAY, set: { relance } }], PARIS)
        expect([written.text.includes("Read in"), written.data?.read_in]).toEqual([false, undefined])
      }
      await place({ [DAY]: { data: { relance: "2026-09-24T14:30" } } })
      const again = await call(tableImport, { csv: `jour;relance\n${DAY};2026-09-24T14:30`, ...PARIS })
      expect([again.text.includes("Read in"), again.data?.unchanged, await relances()]).toEqual([false, 1, { [DAY]: "2026-09-24T14:30" }])
    })

    it("should refuse its row only, in the words of the page, for an hour that happens twice or does not exist, and count no refused row", async () => {
      await place({})
      const written = await write([{ key: "2026-10-25", set: { relance: "2026-10-25T02:30" } }, { key: "2026-03-29", set: { relance: "2026-03-29T02:30", note: "x" } }, { key: DAY, set: { relance: "2026-09-24T14:30" } }, { key: "2026-09-25", set: { relance: "2026-09-25T14:30", echeance: "x" } }], PARIS)
      expect(written.data).toMatchObject({
        read_in: { count: 1 },
        rows: [
          { status: "refused", problems: ["relance: 02:30 happens twice on 2026-10-25 in Europe/Paris: write 2026-10-25T02:30:00+02:00 or 2026-10-25T02:30:00+01:00."] },
          { status: "refused", problems: ["relance: 02:30 does not exist on 2026-03-29 in Europe/Paris: the clock goes from 02:00 to 03:00."] },
          { status: "created" },
          { status: "refused" },
        ],
      })
      expect(Object.keys(await relances())).toEqual([DAY])
    })

    it("should merge two writings of one instant under one key, once read in the zone, and count them once", async () => {
      await place({ [DAY]: {} })
      const rows = ["2026-09-24T14:30", "2026-09-24T14:30"].map((relance, index) => ({ key: DAY, set: { relance: index === 0 ? relance : `${relance}+02:00` } }))
      expect((await write(rows, PARIS)).data).toMatchObject({ read_in: { count: 1 }, rows: [{ status: "updated" }] })
      expect(await refusal(write(rows, { time_zone: "UTC" }))).toMatch(/say different things of relance/)
      expect(await relances()).toEqual({ [DAY]: "2026-09-24T12:30:00.000Z" })
    })

    it("should refuse, in either order, a text that designates the stored one beside the instant it would read as", async () => {
      await place({ [DAY]: { data: { relance: "2026-09-24T14:30" } } })
      const rows = ["2026-09-24T14:30", "2026-09-24T14:30+02:00"].map((relance) => ({ key: DAY, set: { relance } }))
      for (const given of [rows, rows.toReversed()]) expect(await refusal(write(given, PARIS))).toMatch(/say different things of relance/)
      expect(await relances()).toEqual({ [DAY]: "2026-09-24T14:30" })
    })

    it("should ignore a bare time equal to the stored instant on a table that requires the proof", async () => {
      await place({ [DAY]: { data: { relance: "2026-09-24T12:30:00.000Z" } } })
      await header(true)
      try {
        expect((await write([{ key: DAY, set: { relance: "2026-09-24T14:30" } }], PARIS)).data).toMatchObject({ rows: [{ status: "unchanged" }] })
        expect(await refusal(write([{ key: DAY, set: { relance: "2026-09-24T14:31" } }], PARIS))).toMatch(/new value without its proof/)
      } finally {
        await header(false)
      }
    })

    it("should propose time_zone by table.write and table.import, and by no other door", async () => {
      await place({ [DAY]: {} })
      const given = "2026-09-24T14:30"
      expect((await write([{ key: DAY, set: { relance: given } }])).data).toMatchObject({ rows: [{ problems: [NO_ZONE(PROPOSED)] }] })
      expect(await refusal(csv("jour;relance", `${DAY};${given}`))).toContain(`column ${NO_ZONE(PROPOSED)}`)

      expect(await refusal(call(tableRows, { filter: { relance: { gte: given } } }))).toBe(`relance is a datetime column: ${NO_ZONE("").slice("relance: ".length)}`)
      const lot = { table: PATH, file_name: "f.csv", columns: ["jour", "relance"], rows: [[DAY, given]] }
      expect(await refusal(importLot(await contextOf(CLAIRE), lot))).toContain(`column ${NO_ZONE("")}`)
      const [parent, name] = PATH.split("/")
      const source = { source_url: "https://exemple.test/dates", parent, source: "dates", collision: "overwrite" }
      const tree = { format: "oto-tree", version: 1, exported_at: "2026-12-30T00:00:00Z", source: { org: "source" }, roots: [{ path: name, name }], nodes: [{ path: name, kind: "table", title: "Dates", summary: "Un essai.", table: { header: { ...HEADER, lifecycle: undefined }, rows: [{ key: DAY, set: { relance: given } }] } }] }
      const { report } = await runImport((await contextOf(CLAIRE)) as never, await importPlan("json", strToU8(JSON.stringify(tree)), "dates.json"), source as never)
      expect(report.refused).toEqual([{ path: `${PATH} (row ${DAY})`, reason: NO_ZONE("") }])
      const text = strToU8(`jour;relance\n${DAY};${given}\n`)
      const zipped = await runImport((await contextOf(CLAIRE)) as never, await importPlan("zip", zipSync({ [`${name}.csv`]: text }), "dates.zip"), source as never)
      expect(zipped.report.refused).toEqual([{ path: PATH, reason: expect.stringContaining(`column ${NO_ZONE("")}`) }])
      const [{ revision }] = await seed.admin<{ revision: number }[]>`select revision from platform.nodes where id = ${ref.nodeId(PATH)}`
      const ticket = { userId: CLAIRE.user.id, email: null, ctx: null, kind: "csv", mode: "merge", path: PATH, name: "f.csv", title: null, summary: null, key: null, baseRevision: revision, publish: null } as const
      expect(await refusal(writeUpload(await clientOf(ref, CLAIRE), CLAIRE, ticket, { bytes: text, origin: "https://acme.test" }))).toContain(`column ${NO_ZONE("")}`)
      expect(await relances()).toEqual({ [DAY]: undefined })
    })

    it("should read them in a CSV, by the function and by the lot of the screen, with one read of the rows", async () => {
      await place({ [DAY]: {} })
      const spy = dbSpy()
      const text = ["jour;relance", "24/09/2026;24/09/2026 14:30", "25/09/2026;2026-09-25T14:30", "26/09/2026;2026-09-26T14:30Z"].join("\n")
      const done = await call(tableImport, { csv: text, ...PARIS }, CLAIRE, spy)
      expect(done.text.split("\n").slice(0, 3)).toEqual([`${PATH}: 2 row(s) created, 1 updated, 0 unchanged.`, "Read day first: 4 value(s), e.g. 24/09/2026 14:30 → 2026-09-24T12:30:00.000Z.", "Read in Europe/Paris: 2 value(s)."])
      expect(done.data).toMatchObject({ read_in: { time_zone: "Europe/Paris", count: 2 } })
      const before = await stored()
      expect((await call(tableImport, { csv: text, ...PARIS })).data).toMatchObject({ created: 0, updated: 0, unchanged: 3 })
      // Un export revient sans rien changer, lu dans un autre fuseau ou non.
      const { content } = await exportTable(await clientOf(ref, CLAIRE), CLAIRE, { path: PATH })
      const back = await call(tableImport, { csv: content, time_zone: "America/New_York" })
      expect([back.data?.unchanged, back.data?.read_in, await stored()]).toEqual([3, undefined, before])
      expect(rowReads(spy).filter(({ op }) => op === "select")).toHaveLength(1)

      const lot = { table: PATH, file_name: "f.csv", columns: ["jour", "relance"], ...PARIS }
      const sent = await importLot(await contextOf(CLAIRE), { ...lot, rows: [["2026-09-27", "27/09/2026 14:30"]] })
      expect([sent.data.read_in, (await relances())["2026-09-27"]]).toEqual([{ time_zone: "Europe/Paris", count: 1 }, "2026-09-27T12:30:00.000Z"])
      // Le service rejoue la règle du changement d'heure.
      expect(await refusal(importLot(await contextOf(CLAIRE), { ...lot, rows: [["2026-03-29", "2026-03-29T02:30"]] }))).toBe("Nothing was written: line 2, column relance: 02:30 does not exist on 2026-03-29 in Europe/Paris: the clock goes from 02:00 to 03:00.")
    })

    it("should create a datetime column from such times with time_zone, and a text one it names without", async () => {
      const text = (hour: string) => `nom;vu;note\nA;${hour};x\nB;25/09/2026 09:00;y`
      const create = { title: "Heures", summary: "Un essai." }
      const made = (path: string, extra: Record<string, unknown>, hour = "24/09/2026 14:30") => call(tableImport, { table: path, csv: text(hour), create, ...extra })
      const values = (path: string) => seed.admin<{ vu: string }[]>`
        select b.data->>'vu' as vu from platform.blocks b join platform.nodes n on n.id = b.node_id where n.org_id = ${ref.org.id} and n.path = ${path} and b.type = 'row' order by b.key`

      const zoned = await made(`${PATH}_heures`, PARIS)
      expect(zoned.data).toMatchObject({ columns: [{ name: "nom" }, { name: "vu", type: "datetime" }, { name: "note" }], read_in: { count: 2 } })
      expect(zoned.data?.times_without_zone).toBeUndefined()
      expect((await values(`${PATH}_heures`)).map(({ vu }) => vu)).toEqual(["2026-09-24T12:30:00.000Z", "2026-09-25T07:00:00.000Z"])

      const bare = await made(`${PATH}_textes`, {})
      expect(bare.text.split("\n").at(-1)).toBe('Created as text because their times have no time zone: vu. With time_zone, e.g. "Europe/Paris", such a column is created as datetime.')
      expect(bare.data).toMatchObject({ columns: [{ name: "nom" }, { name: "vu", type: "text" }, { name: "note" }], times_without_zone: ["vu"] })
      expect((await values(`${PATH}_textes`)).map(({ vu }) => vu)).toEqual(["24/09/2026 14:30", "25/09/2026 09:00"])

      // La clé ne peut pas être `datetime` : rien ne propose de la lire ainsi.
      const keyed = await made(`${PATH}_cle`, { key: "vu" })
      expect([keyed.data?.key, keyed.data?.times_without_zone, keyed.text.includes("Created as text")]).toEqual(["vu", undefined, false])

      // Une heure double refuse la création au lieu d'en faire un texte.
      expect(await refusal(made(`${PATH}_double`, PARIS, "25/10/2026 02:30"))).toMatch(/^Nothing was written: line 2, column vu: 02:30 happens twice on 2026-10-25 in Europe\/Paris/)
      expect(await seed.admin`select 1 from platform.nodes where org_id = ${ref.org.id} and path = ${`${PATH}_double`}`).toHaveLength(0)
    })
  })

  it("should name the columns an upload link and a ZIP create as text for want of a time zone, and not the key", async () => {
    const said = "Created as text because their times have no time zone: vu."
    const text = (key: string) => strToU8(`${key};vu;note\n2026-09-24T14:30;24/09/2026 14:30;x\n2026-09-25T09:00;2026-09-25T09:00;y\n`)
    const parent = PATH.split("/")[0]
    const db = await clientOf(ref, CLAIRE)
    const ticket = { userId: CLAIRE.user.id, email: null, ctx: null, kind: "csv", mode: "create", path: `${parent}/par_lien`, name: "f.csv", title: "Par lien", summary: "Un essai.", key: "debut", baseRevision: null, publish: null } as const
    const sent = await writeUpload(db, CLAIRE, ticket, { bytes: text("debut"), origin: "https://acme.test" })
    expect([sent.data.rows?.times_without_zone, sent.text.includes(said), sent.text.includes("time_zone")]).toEqual([["vu"], true, false])

    const source = { source_url: "https://exemple.test/heures.zip", parent, source: "heures.zip" }
    const plan = await importPlan("zip", zipSync({ "par_zip.csv": text("debut") }), "heures.zip")
    const { report } = await runImport((await contextOf(CLAIRE)) as never, plan, source as never)
    expect([report.refused, report.notes]).toEqual([[], [`${parent}/par_zip: ${said}`]])
    // Un tableau déjà là n'est pas créé : rien ne se dit de ses colonnes.
    const again = await runImport((await contextOf(CLAIRE)) as never, plan, { ...source, collision: "overwrite" } as never)
    expect(again.report.notes).toEqual([])
  })

  it("should import 5,000 dated rows with one read of the rows", { timeout: BIG_TABLE_TIMEOUT }, async () => {
    const day = (index: number) => new Date(Date.UTC(2000, 0, 1 + index)).toISOString().slice(0, 10)
    await place(Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [day(index), { data: { echeance: day(index) } }])))
    const rows = Array.from({ length: 5_000 }, (_, index) => day(index).split("-").reverse().join("/")).map((text) => [text, text])
    const spy = dbSpy()
    const outcome = await importRows(await contextOf(CLAIRE, spy), { path: PATH, by: { kind: "human" }, comment: "c", headers: ["jour", "echeance"], rows })
    expect(outcome).toMatchObject({ created: 0, updated: 0, unchanged: 5_000, dayFirst: { count: 10_000 } })
    expect(rowReads(spy)).toHaveLength(1)
  })
})
