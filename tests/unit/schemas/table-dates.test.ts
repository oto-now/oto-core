// La règle de lecture des dates d'un tableau (`docs/conception/tableaux.md § Dates et instants`) : chaque forme lue, et
// chaque refus mot à mot, hors CSV et dans un CSV.
import { describe, expect, it } from "vitest"
import { checkImport, inferTable } from "../../../packages/plateforme/schemas"
import { dayFirstOf, dayFirstText } from "../../../packages/plateforme/schemas/csv-cells"
import { instantOf, isValidDate, readDate, type DateType } from "../../../packages/plateforme/schemas/table-dates"

const read = (type: DateType, value: unknown, csv = false) => {
  const found = readDate(type, value, { csv })
  return "value" in found ? found.value : found.refusal
}

const INSTANT = "2026-09-24T12:30:00.000Z"
const NO_TIME = "a date column holds no time: write 2026-09-24, or use a datetime column"
const NO_ZONE = "a time needs its time zone: write 2026-09-24T14:30:00+02:00"
const DATE = "expected a date, e.g. 2026-09-24"
const DATE_CSV = "expected a date, e.g. 2026-09-24 or 24/09/2026 (day first)"
const DATETIME = "expected a date and time, e.g. 2026-09-24T14:30:00+02:00"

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

  it("should refuse each other form in its own words, naming only what is read", () => {
    const cases: [DateType, unknown, string, string?][] = [
      ["date", "2026-09-24T14:30", NO_TIME],
      ["date", INSTANT, NO_TIME],
      ["date", "24/09/2026 14:30", DATE, NO_TIME],
      ["date", 46289, "a number is not read as a date: write 2026-09-24"],
      ["date", "46289", "a number is not read as a date: write 2026-09-24"],
      ["datetime", 1790253000, "a number is not read as a date: write 2026-09-24T14:30:00+02:00"],
      ["datetime", "46289,604", "a number is not read as a date: write 2026-09-24T14:30:00+02:00"],
      ...["09/24/2026", "24/09/26", "4/9/2026", "2026-02-30", "31/02/2026", "2026-09", "09/2026", "2026/09/24", "24.09.2026", "septembre", true].map((value): [DateType, unknown, string, string] => ["date", value, DATE, DATE_CSV]),
      ["datetime", "2026-09-24T14:30", NO_ZONE],
      ["datetime", "24/09/2026 14:30", DATETIME, NO_ZONE],
      ...["2026-09-24", "24/09/2026", "2026-09", "2026-09-24T25:00", "2026-02-30T10:00+02:00", "2026-09-24T14:30+2", "2026-09-24T14:30:00+24:00", "24/09/26", "09/24/2026 14:30 +0200"].map((value): [DateType, unknown, string] => ["datetime", value, DATETIME]),
    ]
    for (const [type, value, refusal, inCsv = refusal] of cases) expect([read(type, value), read(type, value, true)], `${type} ${String(value)}`).toEqual([refusal, inCsv])
  })

  it("should keep isValidDate and instantOf on the forms read out of a CSV", () => {
    expect(["2026-09-24", "24/09/2026", "2026-02-29", INSTANT].map(isValidDate)).toEqual([true, false, false, false])
    expect([instantOf("2026-09-24 14:30+02"), instantOf("24/09/2026 14:30 +0200"), instantOf("2026-09-24")]).toEqual([Date.parse(INSTANT), null, null])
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

  it("should infer datetime from instants in any form read, and leave times without a zone a text", () => {
    const rows = [["2026-09-24 14:30+02", "2026-09-24T14:30"], ["24/09/2026 15:30 +0200", "2026-09-25T14:30"]]
    expect(inferTable(rows, ["a", "b"]).columns.map(({ type }) => type)).toEqual(["datetime", "text"])
  })
})
