// La règle de lecture des dates d'un tableau (`docs/conception/tableaux.md § Dates et instants`) : chaque forme lue, et
// chaque refus mot à mot, hors CSV et dans un CSV.
import { describe, expect, it, vi } from "vitest"
import { checkImport, importProblemsText, inferTable } from "../../../packages/plateforme/schemas"
import { dayFirstOf, dayFirstText, readInOf, zonelessColumns } from "../../../packages/plateforme/schemas/csv-cells"
import { instantOf, isValidDate, readDate, readInText, spanOf, zoneOf, type DateType } from "../../../packages/plateforme/schemas/table-dates"
import { tableImportArgsSchema, tableImportBodySchema, tableWriteArgsSchema } from "../../../packages/plateforme/schemas/table-write"

const read = (type: DateType, value: unknown, csv = false) => {
  const found = readDate(type, value, { csv })
  return "value" in found ? found.value : found.refusal
}

const INSTANT = "2026-09-24T12:30:00.000Z"
const NO_TIME = "a date column holds no time: write 2026-09-24, or use a datetime column"
const NO_ZONE = "a time needs its time zone: write 2026-09-24T14:30:00+02:00"
const COARSER = "2026-09 or 2026 if that is all you know"
const DATE = `expected a date, e.g. 2026-09-24, or ${COARSER}`
const DATE_CSV = `expected a date, e.g. 2026-09-24 or 24/09/2026 (day first), or ${COARSER}`
const DATETIME = `expected a date and time, e.g. 2026-09-24T14:30:00+02:00, or 2026-09-24, ${COARSER}`

describe("spanOf", () => {
  const span = (type: DateType, value: unknown) => {
    const found = spanOf(type, value)
    return found && [new Date(found.start).toISOString(), new Date(found.end).toISOString(), found.precision]
  }

  it("should give the first and last millisecond of a year, a month and a day, in UTC, and one for an instant", () => {
    for (const type of ["date", "datetime"] as const) {
      expect(span(type, "2026")).toEqual(["2026-01-01T00:00:00.000Z", "2026-12-31T23:59:59.999Z", "year"])
      expect(span(type, "2026-12")).toEqual(["2026-12-01T00:00:00.000Z", "2026-12-31T23:59:59.999Z", "month"])
      expect(span(type, "2028-02")).toEqual(["2028-02-01T00:00:00.000Z", "2028-02-29T23:59:59.999Z", "month"])
      expect(span(type, "2026-09-24")).toEqual(["2026-09-24T00:00:00.000Z", "2026-09-24T23:59:59.999Z", "day"])
      expect([span(type, "0050")?.[0], span(type, "9999-12")?.[1]]).toEqual(["0050-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z"])
    }
    expect(span("datetime", "2026-09-24T14:30:00+02:00")).toEqual([INSTANT, INSTANT, "instant"])
  })

  it("should read nothing else: a number, a month that does not exist, a slashed date, a time without zone, an instant in a date column", () => {
    for (const type of ["date", "datetime"] as const) for (const value of [2026, "26", "20260", "2026-13", "2026-00", "2026-9", "2026-02-30", "09/2026", "24/09/2026", "2026-09-24T14:30", " 2026", "", null]) expect(span(type, value), String(value)).toBeNull()
    expect(span("date", INSTANT)).toBeNull()
  })
})

describe("readDate", () => {
  it("should read an ISO day, and an ISO instant with its time zone, everywhere", () => {
    for (const csv of [false, true]) {
      expect(read("date", "2026-09-24", csv)).toBe("2026-09-24")
      const instants = ["T14:30+02:00", " 14:30:00+02", "T14:30:00.000+0200", "T12:30Z", " 12:30:00Z", "T12:30:00.123456789Z", "T07:00-05:30"].map((rest) => read("datetime", `2026-09-24${rest}`, csv))
      expect(instants).toEqual([INSTANT, INSTANT, INSTANT, INSTANT, INSTANT, "2026-09-24T12:30:00.123Z", INSTANT])
    }
  })

  it("should read a date with slashes, day first, in a CSV only", () => {
    expect(readDate("date", "04/09/2026", { csv: true })).toEqual({ value: "2026-09-04", dayFirst: true })
    expect(readDate("datetime", "24/09/2026 14:30 +0200", { csv: true })).toEqual({ value: INSTANT, dayFirst: true })
    expect(read("date", "04/09/2026")).toBe(DATE)
    expect([read("date", "24/09/2026 14:30 +0200"), read("datetime", "24/09/2026 14:30 +0200")]).toEqual([DATE, DATETIME])
  })

  it("should keep a year, a month and a day at their precision in both types, and read 09/2026 in a CSV only, never as read day first", () => {
    for (const type of ["date", "datetime"] as const) {
      for (const csv of [false, true]) for (const value of ["2026", "0050", "2026-09", "2026-09-24"]) expect(readDate(type, value, { csv }), `${type} ${value}`).toEqual({ value, dayFirst: false })
      expect(readDate(type, "09/2026", { csv: true })).toEqual({ value: "2026-09", dayFirst: false })
      expect(readDate(type, "04/09/2026", { csv: true })).toEqual({ value: "2026-09-04", dayFirst: true })
      expect([read(type, "09/2026"), read(type, "24/09/2026")]).toEqual(type === "date" ? [DATE, DATE] : [DATETIME, DATETIME])
      // Seul un texte de quatre chiffres est une année.
      for (const value of [2026, 46289, 1790253000, "46289", "1790253000", "26", "-2026", "2026,5"]) expect([read(type, value), read(type, value, true)], String(value)).toEqual(Array(2).fill("a number is not read as a date: write 2026-09-24"))
    }
  })

  it("should refuse each other form in its own words, naming only what is read", () => {
    const cases: [DateType, unknown, string, string?][] = [
      ["date", "2026-09-24T14:30", NO_TIME],
      ["date", INSTANT, NO_TIME],
      ["date", "24/09/2026 14:30", DATE, NO_TIME],
      ["date", 46289, "a number is not read as a date: write 2026-09-24"],
      ["date", "46289", "a number is not read as a date: write 2026-09-24"],
      ["datetime", 1790253000, "a number is not read as a date: write 2026-09-24"],
      ["datetime", "46289,604", "a number is not read as a date: write 2026-09-24"],
      ...["09/24/2026", "24/09/26", "4/9/2026", "2026-02-30", "31/02/2026", "2026-13", "13/2026", "00/2026", "9/2026", "2026/09/24", "24.09.2026", "septembre", true].map((value): [DateType, unknown, string, string] => ["date", value, DATE, DATE_CSV]),
      ["datetime", "2026-09-24T14:30", NO_ZONE],
      ["datetime", "24/09/2026 14:30", DATETIME, NO_ZONE],
      ...["31/02/2026", "2026-13", "13/2026", "2026-09-24T25:00", "2026-02-30T10:00+02:00", "2026-09-24T14:30+2", "2026-09-24T14:30:00+24:00", "24/09/26", "09/24/2026 14:30 +0200"].map((value): [DateType, unknown, string] => ["datetime", value, DATETIME]),
    ]
    for (const [type, value, refusal, inCsv = refusal] of cases) expect([read(type, value), read(type, value, true)], `${type} ${String(value)}`).toEqual([refusal, inCsv])
  })

  it("should keep isValidDate and instantOf on the forms read out of a CSV", () => {
    expect(["2026-09-24", "24/09/2026", "2026-02-29", INSTANT, "2026-09", "2026"].map(isValidDate)).toEqual([true, false, false, false, false, false])
    expect([instantOf("2026-09-24 14:30+02"), instantOf("24/09/2026 14:30 +0200"), instantOf("2026-09-24"), instantOf("2026")]).toEqual([Date.parse(INSTANT), null, null, null])
  })
})

describe("a time read in the time zone of the call", () => {
  const readIn = (name: string, value: string, csv = false) => {
    const found = readDate("datetime", value, { csv, zone: zoneOf(name) })
    return "value" in found ? found.value : found.refusal
  }

  it("should know the IANA names only: no offset, no other abbreviation Intl reads", () => {
    for (const name of ["Europe/Paris", "UTC", "America/New_York", "Australia/Lord_Howe", "GMT", "CET", "Etc/GMT+2", "US/Eastern"]) expect(zoneOf(name)?.name, name).toBe(name)
    for (const name of ["+02:00", "-0330", "+02", "GMT+2", "CEST", "BST", "bst", "IST", "PST", "Paris", "Europe/Paris ", "", "Europe/Nowhere"]) expect(zoneOf(name), name).toBeNull()
  })

  it("should read a time without its zone at the offset of its day, in every form, and say so", () => {
    for (const written of ["2026-09-24T14:30", "2026-09-24 14:30:00", "2026-09-24T14:30:00.000"]) expect(readIn("Europe/Paris", written), written).toBe(INSTANT)
    expect(readIn("Europe/Paris", "2026-01-24T14:30")).toBe("2026-01-24T13:30:00.000Z")
    expect([readIn("Europe/Paris", "24/09/2026 14:30", true), readIn("Europe/Paris", "24/09/2026 14:30")]).toEqual([INSTANT, DATETIME])
    expect(readDate("datetime", "24/09/2026 14:30", { csv: true, zone: zoneOf("Europe/Paris") })).toEqual({ value: INSTANT, dayFirst: true, inZone: true })
    expect([readIn("UTC", "2026-09-24T14:30"), readIn("America/New_York", "2026-09-24T14:30"), readIn("Asia/Kolkata", "2026-09-24T14:30")]).toEqual(["2026-09-24T14:30:00.000Z", "2026-09-24T18:30:00.000Z", "2026-09-24T09:00:00.000Z"])
  })

  it("should leave a value its own zone, and read nothing else than without the zone", () => {
    const zone = zoneOf("America/New_York")
    for (const own of ["2026-09-24T14:30+02:00", "2026-09-24T12:30Z"]) expect(readDate("datetime", own, { zone })).toEqual({ value: INSTANT, dayFirst: false })
    for (const value of ["2026-09-24", "2026-09-24T25:00", "2026-02-30T10:00", "2026-09", "46289", 46289]) expect(readDate("datetime", value, { zone })).toEqual(readDate("datetime", value))
    expect(readDate("date", "2026-09-24T14:30", { zone })).toEqual({ refusal: NO_TIME })
    // Un instant hors des années 0000 à 9999 s'écrirait d'une forme que rien ne relit.
    expect(readDate("datetime", "9999-12-31T23:30", { zone })).toEqual({ refusal: DATETIME })
  })

  it("should refuse the hour that happens twice and the hour that does not exist in Paris, at their exact bounds", () => {
    const twice = (time: string, clock = `${time}:00`) => `${time} happens twice on 2026-10-25 in Europe/Paris: write 2026-10-25T${clock}+02:00 or 2026-10-25T${clock}+01:00`
    expect(["01:59", "02:00", "02:30", "02:59", "03:00"].map((time) => readIn("Europe/Paris", `2026-10-25T${time}`))).toEqual(["2026-10-24T23:59:00.000Z", twice("02:00"), twice("02:30"), twice("02:59"), "2026-10-25T02:00:00.000Z"])
    expect(readIn("Europe/Paris", "25/10/2026 02:59:59", true)).toBe(twice("02:59:59", "02:59:59"))
    const absent = (time: string) => `${time} does not exist on 2026-03-29 in Europe/Paris: the clock goes from 02:00 to 03:00`
    expect(["01:59", "02:00", "02:30", "02:59", "03:00"].map((time) => readIn("Europe/Paris", `2026-03-29T${time}`))).toEqual(["2026-03-29T00:59:00.000Z", absent("02:00"), absent("02:30"), absent("02:59"), "2026-03-29T01:00:00.000Z"])
  })

  it("should say the offsets and the hours of the zone and the day given, and propose only instants it reads back", () => {
    expect(["01:29", "01:30", "01:59", "02:00"].map((time) => readIn("Australia/Lord_Howe", `2026-04-05T${time}`))).toEqual([
      "2026-04-04T14:29:00.000Z",
      "01:30 happens twice on 2026-04-05 in Australia/Lord_Howe: write 2026-04-05T01:30:00+11:00 or 2026-04-05T01:30:00+10:30",
      "01:59 happens twice on 2026-04-05 in Australia/Lord_Howe: write 2026-04-05T01:59:00+11:00 or 2026-04-05T01:59:00+10:30",
      "2026-04-04T15:30:00.000Z",
    ])
    expect(readIn("Australia/Lord_Howe", "2026-10-04T02:15")).toBe("02:15 does not exist on 2026-10-04 in Australia/Lord_Howe: the clock goes from 02:00 to 02:30")
    expect(readIn("America/New_York", "2026-11-01T01:30")).toBe("01:30 happens twice on 2026-11-01 in America/New_York: write 2026-11-01T01:30:00-04:00 or 2026-11-01T01:30:00-05:00")
    expect(readIn("America/New_York", "2026-03-08T02:30")).toBe("02:30 does not exist on 2026-03-08 in America/New_York: the clock goes from 02:00 to 03:00")
    // Un jour entier sauté, et un décalage à la seconde, d'avant l'heure légale.
    expect(readIn("Pacific/Apia", "2011-12-30T12:00")).toBe("12:00 does not exist on 2011-12-30 in Pacific/Apia: the clock goes from 00:00 to 2011-12-31 00:00")
    expect(readIn("Europe/Paris", "1911-03-10T23:55")).toBe("23:55 happens twice on 1911-03-10 in Europe/Paris: write 1911-03-10T23:45:39.000Z or 1911-03-10T23:55:00+00:00")
    for (const [name, value] of [["Europe/Paris", "2026-10-25T02:30"], ["Australia/Lord_Howe", "2026-04-05T01:45"], ["America/New_York", "2026-11-01T01:30"], ["Europe/Paris", "1911-03-10T23:55"]]) {
      const found = readDate("datetime", value, { zone: zoneOf(name) })
      const proposed = "clock" in found && found.clock?.kind === "twice" ? found.clock.written : []
      expect(new Set(proposed.map(instantOf)).size, name).toBe(2)
    }
  })

  it("should propose time_zone only where the call takes it and does not give it", () => {
    expect(readDate("datetime", "2026-09-24T14:30", { zone: null })).toEqual({ refusal: `${NO_ZONE}, or pass time_zone, e.g. "Europe/Paris"` })
    expect(readDate("datetime", "2026-09-24T14:30")).toEqual({ refusal: NO_ZONE })
  })

  it("should refuse the call whose time_zone is not an IANA name, with an example, by the three doors", () => {
    const body = { table: "a/b", file_name: "f.csv", columns: ["nom"], rows: [["A"]] }
    const doors = (time_zone: unknown) => [
      tableWriteArgsSchema.safeParse({ table: "a/b", rows: [{ key: "A" }], time_zone }),
      tableImportArgsSchema.safeParse({ table: "a/b", csv: "nom\nA", time_zone }),
      tableImportBodySchema.safeParse({ ...body, time_zone }),
    ]
    expect(doors("Europe/Paris").map(({ success }) => success)).toEqual([true, true, true])
    for (const parsed of doors("A".repeat(65))) expect(parsed.error?.issues[0]).toMatchObject({ code: "too_big", path: ["time_zone"] })
    for (const wrong of ["+02:00", "Paris", ""]) {
      for (const parsed of doors(wrong)) expect(parsed.error?.issues, wrong).toMatchObject([{ path: ["time_zone"], message: 'expected an IANA time zone name, e.g. "Europe/Paris" or "UTC" (an offset is not one)' }])
    }
  })

  it("should build one formatter for a whole file, not one per value", () => {
    const real = Intl.DateTimeFormat
    let built = 0
    vi.stubGlobal("Intl", { ...Intl, DateTimeFormat: class extends real { constructor(...args: ConstructorParameters<typeof real>) { super(...args); built++ } } })
    try {
      const rows = Array.from({ length: 1_000 }, (_, index) => [String(index), new Date(Date.UTC(2020, 0, 1, index)).toISOString().slice(0, 16)])
      const checked = checkImport({ columns: [{ name: "n", type: "text" }, { name: "vu", type: "datetime" }], key: "n", names: ["n", "vu"], rows, zone: zoneOf("America/New_York") })
      expect([built, checked.dates.flat().length]).toEqual([1, 1_000])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("the dates of a CSV", () => {
  const columns = [{ name: "jour", type: "date" as const }, { name: "vu", type: "datetime" as const }]
  const plan = (rows: string[][]) => ({ columns, key: "jour", names: ["jour", "vu"], rows })

  it("should say what it reads day first, and nothing without a date with slashes", () => {
    const first = dayFirstOf(checkImport(plan([["2026-09-01", ""], ["04/09/2026", "24/09/2026 14:30 +0200"]])).dates)
    expect(first && dayFirstText(first)).toBe("Read day first: 2 value(s), e.g. 24/09/2026 14:30 +0200 → 2026-09-24T12:30:00.000Z.")
    expect(dayFirstOf(checkImport(plan([["2026-09-01", INSTANT]])).dates)).toBeNull()
  })

  it("should make two texts of one day a duplicate, and refuse an unreadable date at once on the screen", () => {
    expect(checkImport(plan([["24/09/2026", ""], ["2026-09-24", ""], ["09/24/2026", ""]])).problems).toMatchObject([
      { kind: "key", line: 3, first: 2 },
      { kind: "value", line: 4, column: "jour", type: "date" },
    ])
  })

  it("should count and cite day first only the dates that have a day", () => {
    const checked = checkImport(plan([["09/2026", "09/2026"], ["10/2026", "24/09/2026"]]))
    expect(checked.rows.map(({ values }) => values)).toEqual([{ jour: "2026-09", vu: "2026-09" }, { jour: "2026-10", vu: "2026-09-24" }])
    expect(dayFirstOf(checked.dates)).toEqual({ count: 1, text: "24/09/2026", value: "2026-09-24" })
    expect(checkImport(plan([["09/2026", ""], ["2026-09", ""]])).problems).toMatchObject([{ kind: "key", line: 3, first: 2 }])
    expect(checkImport(plan([["2026-09", ""], ["2026-09-01", ""], ["2026", ""]])).problems).toEqual([])
  })

  it("should infer a date from a day at least and a datetime from an instant at least, a text from months, a number from years", () => {
    const cases: [string, string[], string][] = [
      ["days", ["2026-09-24", "24/09/2026"], "date"],
      ["a day and months", ["2026-09", "09/2026", "2026-09-24"], "date"],
      ["a day and years", ["2026", "24/09/2026"], "date"],
      ["months", ["2026-09", "10/2026"], "text"],
      ["months and years", ["2026", "2026-09"], "text"],
      ["years", ["2026", "2027"], "number"],
      ["days and instants", ["2026-09-24", "2026-09-24T14:30Z"], "datetime"],
      ["months and an instant", ["09/2026", "24/09/2026 14:30 +0200"], "datetime"],
      ["a day and a number", ["2026-09-24", "46289"], "text"],
      ["times without a zone and months", ["2026-09", "2026-09-24T14:30"], "text"],
    ]
    const rows = [0, 1, 2].map((line) => cases.map(([, cells]) => cells[line] ?? ""))
    const names = cases.map(([name]) => name)
    const inferred = inferTable(rows, names)
    expect(inferred.columns.map(({ name, type }) => [name, type])).toEqual(cases.map(([name, , type]) => [name, type]))
    // Une colonne de mois n'a aucune heure : rien à dire d'un fuseau.
    expect(zonelessColumns(inferred, rows)).toEqual(["times without a zone and months"])
    expect(inferTable(rows, names, [], zoneOf("Europe/Paris")).columns.at(-1)?.type).toBe("datetime")
    // Une heure double compte pour un instant : la colonne n'est pas un texte, et le contrôle la refuse.
    expect(inferTable([["2026-10"], ["2026-10-25T02:30"]], ["vu"], [], zoneOf("Europe/Paris")).columns[0].type).toBe("datetime")
  })

  it("should infer datetime from instants in any form read, and leave times without a zone a text", () => {
    const rows = [["2026-09-24 14:30+02", "2026-09-24T14:30"], ["24/09/2026 15:30 +0200", "2026-09-25T14:30"]]
    expect(inferTable(rows, ["a", "b"]).columns.map(({ type }) => type)).toEqual(["datetime", "text"])
  })

  it("should infer datetime from times without a zone once given one, and name them without", () => {
    const rows = [["2026-09-24T14:30", "24/09/2026 14:30", "2026-10-25T02:30", "2026-09-24T14:30", ""], ["2026-09-24T14:30Z", "", "", "midi", ""]]
    const names = ["a", "b", "c", "d", "e"]
    const types = (zone?: string) => inferTable(rows, names, [], zone === undefined ? null : zoneOf(zone)).columns.map(({ type }) => type)
    expect(types()).toEqual(["text", "text", "text", "text", "text"])
    expect(zonelessColumns(inferTable(rows, names), rows)).toEqual(["b", "c"])
    // L'heure double ne fait pas un texte de sa colonne : le contrôle la refuse, en la nommant.
    expect(types("Europe/Paris")).toEqual(["datetime", "datetime", "datetime", "text", "text"])
  })

  it("should count what it reads in the zone, and name an hour that happens twice without citing it again", () => {
    const zone = zoneOf("Europe/Paris")
    const checked = checkImport({ ...plan([["2026-09-01", "2026-09-24T14:30"], ["2026-09-02", "24/09/2026 14:30"], ["2026-09-03", INSTANT]]), zone })
    const readIn = readInOf(checked.dates, zone)
    expect(readIn && readInText(readIn)).toBe("Read in Europe/Paris: 2 value(s).")
    expect(readInOf(checkImport({ ...plan([["2026-09-03", INSTANT]]), zone }).dates, zone)).toBeNull()
    expect(importProblemsText(checkImport({ ...plan([["2026-09-01", "2026-10-25T02:30"]]), zone }).problems)).toBe(
      "line 2, column vu: 02:30 happens twice on 2026-10-25 in Europe/Paris: write 2026-10-25T02:30:00+02:00 or 2026-10-25T02:30:00+01:00",
    )
  })
})
