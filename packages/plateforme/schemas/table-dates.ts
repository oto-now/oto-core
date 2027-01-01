// La lecture d'une date, et d'une date et heure, d'un tableau (`docs/conception/tableaux.md § Dates et instants`) : une
// seule expression, lue par les valeurs et les filtres du service, le CSV et l'écran. Une date à barres ne se lit que
// dans un CSV, jour d'abord. Sans ce module, chaque porte aurait sa liste de formes et son refus.

/** `2026-09-24` ou `24/09/2026`, puis au besoin une heure et un fuseau ; chaque caractère n'a qu'une lecture. */
const WRITTEN = /^(?:(\d{4})-(\d{2})-(\d{2})|(\d{2})\/(\d{2})\/(\d{4}))(?:([T ])(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?( ?)(?:(Z)|([+-]\d{2})(?::?(\d{2}))?)?)?$/

/** Un nombre écrit : le jour d'un tableur ou un nombre de secondes, qu'aucune règle ne départage. */
const NUMBER = /^-?\d+(?:[.,]\d+)?$/

const DAY = "2026-09-24"
const INSTANT = "2026-09-24T14:30:00+02:00"

export type DateType = "date" | "datetime"

/** Une valeur lue, telle qu'elle se range (un instant en UTC), `dayFirst` pour une date à barres ; ou ce qui la refuse, sans la citer. */
export type DateRead = { value: string; dayFirst: boolean } | { refusal: string }

export const isDateType = (type: string): type is DateType => type === "date" || type === "datetime"

/** Un jour du calendrier (`2026-02-30` n'en est pas un), années 0 à 99 comprises. */
function exists(year: number, month: number, day: number): boolean {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Ce qu'un texte écrit, sans dire si sa colonne le prend : un jour réel, son heure (`null` sans elle), son instant ; `zoneless` : il n'y manque que le fuseau. */
type Written = { day: string | null; slashed: boolean; time: { instant: number | null; zoneless: boolean } | null }

function written(text: string): Written | null {
  const match = WRITTEN.exec(text)
  if (!match) return null
  const slashed = match[4] !== undefined
  const [year, month, date] = slashed ? [match[6], match[5], match[4]] : [match[1], match[2], match[3]]
  const day = exists(Number(year), Number(month), Number(date)) ? `${year}-${month}-${date}` : null
  const [separator, hour, minute, second = "00", fraction = "", space, utc, offsetHour, offsetMinute = "00"] = match.slice(7)
  if (separator === undefined) return { day, slashed, time: null }
  const zoned = utc !== undefined || offsetHour !== undefined
  // Une espace devant le fuseau s'écrit après une date à barres, jamais après une date ISO.
  if (slashed ? separator !== " " || (space === " ") !== zoned : space !== "") return null
  const real = day !== null && Number(hour) < 24 && Number(minute) < 60 && Number(second) < 60 && Math.abs(Number(offsetHour ?? 0)) < 24 && Number(offsetMinute) < 60
  const instant = real && zoned ? Date.parse(`${day}T${hour}:${minute}:${second}${fraction}${utc ?? `${offsetHour}:${offsetMinute}`}`) : Number.NaN
  return { day, slashed, time: { instant: Number.isNaN(instant) ? null : instant, zoneless: real && !zoned } }
}

/** Le refus d'une valeur qu'une colonne ne lit pas ; il ne propose que des formes lues. */
function refusalOf(type: DateType, value: unknown, { read, csv }: { read: Written | null; csv: boolean }): string {
  if (typeof value === "number" || (typeof value === "string" && NUMBER.test(value))) return `a number is not read as a date: write ${type === "date" ? DAY : INSTANT}`
  if (type === "date") return read?.time ? `a date column holds no time: write ${DAY}, or use a datetime column` : `expected a date, e.g. ${DAY}${csv ? " or 24/09/2026 (day first)" : ""}`
  return read?.time?.zoneless ? `a time needs its time zone: write ${INSTANT}` : `expected a date and time, e.g. ${INSTANT}`
}

/** La valeur d'une colonne `date` ou `datetime` ; `csv` : dans un CSV, où une date à barres se lit, jour d'abord. */
export function readDate(type: DateType, value: unknown, { csv = false }: { csv?: boolean } = {}): DateRead {
  const any = typeof value === "string" ? written(value) : null
  const read = any?.slashed && !csv ? null : any
  if (type === "date" && read?.day && !read.time) return { value: read.day, dayFirst: read.slashed }
  const instant = type === "datetime" ? (read?.time?.instant ?? null) : null
  if (read && instant !== null) return { value: new Date(instant).toISOString(), dayFirst: read.slashed }
  return { refusal: refusalOf(type, value, { read, csv }) }
}

/** Une date `YYYY-MM-DD` qui existe : les valeurs et les filtres du service, et l'adresse de l'écran (E07-S03). */
export function isValidDate(value: string): boolean {
  return "value" in readDate("date", value)
}

/** L'instant (ms) d'une date et heure avec son fuseau, hors CSV ; `null` sinon. */
export function instantOf(value: string): number | null {
  const read = readDate("datetime", value)
  return "value" in read ? Date.parse(read.value) : null
}
