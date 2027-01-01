// La lecture d'une date, et d'une date et heure, d'un tableau (`docs/conception/tableaux.md § Dates et instants`) : une
// seule expression, lue par les valeurs et les filtres du service, le CSV et l'écran. Une date à barres ne se lit que
// dans un CSV, jour d'abord ; une heure sans fuseau, que dans celui que l'appel donne (`zoneOf`, `Intl` seul). Sans ce
// module, chaque porte aurait sa liste de formes et son refus. `readDate` dit ce qui se range ; `spanOf`, ce qu'une valeur
// rangée ou une borne de filtre désigne, mois et années compris, qu'aucune écriture ne range.

/** `2026-09-24` ou `24/09/2026`, puis au besoin une heure et un fuseau ; chaque caractère n'a qu'une lecture. */
const WRITTEN = /^(?:(\d{4})-(\d{2})-(\d{2})|(\d{2})\/(\d{2})\/(\d{4}))(?:([T ])(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?( ?)(?:(Z)|([+-]\d{2})(?::?(\d{2}))?)?)?$/

/** Un nombre écrit : le jour d'un tableur ou un nombre de secondes, qu'aucune règle ne départage. */
const NUMBER = /^-?\d+(?:[.,]\d+)?$/

/** Une année ou un mois : lus d'une cellule rangée et d'une borne de filtre, jamais écrits. */
const COARSE = /^(\d{4})(?:-(\d{2}))?$/

const DAY = "2026-09-24"
const INSTANT = "2026-09-24T14:30:00+02:00"
const COARSER = "2026-09 or 2026 if that is all you know"

/** La longueur d'un instant rangé, `2026-09-24T12:30:00.000Z`. */
const DATE_TIME_LENGTH = 24

export type DateType = "date" | "datetime"

/**
 * Une valeur lue, telle qu'elle se range (un instant en UTC), `dayFirst` pour une date à barres, `inZone` pour une heure
 * lue dans le fuseau de l'appel ; ou ce qui la refuse, sans la citer, `clock` quand le changement d'heure en est la cause.
 */
export type DateRead = { value: string; dayFirst: boolean; inZone?: true } | { refusal: string; clock?: ClockChange }

export const isDateType = (type: string): type is DateType => type === "date" || type === "datetime"

/** Un jour du calendrier (`2026-02-30` n'en est pas un), années 0 à 99 comprises. */
function exists(year: number, month: number, day: number): boolean {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

// ----------------------------------------------------------------------------------------------- Fuseau

/** Les noms IANA de trois lettres. `Intl` en lit d'autres, qui ne sont pas des noms IANA et ont plusieurs sens (`BST`, `IST`). */
const SHORT_ZONES = ["CET", "EET", "EST", "GMT", "HST", "MET", "MST", "PRC", "ROC", "ROK", "UCT", "UTC", "WET"]

/** Le décalage que rend `longOffset` : `GMT+02:00`, avec des secondes avant l'heure légale. */
const OFFSET = /GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/

const HOUR = 3_600_000
/** Aucun fuseau ne s'écarte d'UTC de plus de 16 heures. */
const FARTHEST = 16 * HOUR

/** Les décalages (ms) d'un jour du calendrier : avant et après `at`, l'instant du changement ; égaux sans changement. */
type DayOffsets = { before: number; after: number; at: number }

/** Un fuseau : son nom, et ses décalages un jour donné (minuit de ce jour, écrit en UTC). */
export type Zone = { name: string; dayOffsets: (midnight: number) => DayOffsets }

/**
 * Le fuseau d'un nom IANA ; `null` pour tout autre texte, décalage compris, qu'`Intl` lirait. Un formateur par fuseau, et
 * deux lectures par jour rencontré, gardées : deux changements ne sont jamais si proches qu'un jour en voie deux.
 */
export function zoneOf(name: string): Zone | null {
  if (!/^[A-Za-z]/.test(name) || (name.length === 3 && !SHORT_ZONES.includes(name.toUpperCase()))) return null
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat("en-US", { timeZone: name, timeZoneName: "longOffset" })
  } catch {
    // `Intl` refuse un nom inconnu en levant.
    return null
  }
  const offsetAt = (instant: number): number => {
    const [, sign, hours, minutes, seconds = "0"] = OFFSET.exec(format.format(instant)) ?? []
    return sign === undefined ? 0 : (sign === "-" ? -1 : 1) * (Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds)) * 1_000
  }
  const read = (midnight: number): DayOffsets => {
    let [from, to] = [midnight - FARTHEST, midnight + 24 * HOUR + FARTHEST]
    const [before, after] = [offsetAt(from), offsetAt(to)]
    while (before !== after && to - from > 1_000) {
      const middle = from + Math.floor((to - from) / 2_000) * 1_000
      if (offsetAt(middle) === before) from = middle
      else to = middle
    }
    return { before, after, at: to }
  }
  const days = new Map<number, DayOffsets>()
  const dayOffsets = (midnight: number): DayOffsets => {
    const known = days.get(midnight) ?? read(midnight)
    days.set(midnight, known)
    return known
  }
  return { name, dayOffsets }
}

/** Une heure écrite sans fuseau : son jour, son heure, et le même texte lu en UTC (ms). */
type Local = { day: string; clock: string; utc: number }

/** Une heure que le changement d'heure rend double (ses deux écritures) ou absente (d'où à où saute l'horloge). */
export type ClockChange = { day: string; time: string; zone: string } & ({ kind: "twice"; written: [string, string] } | { kind: "absent"; from: string; to: string })

/** `02:30:00` sans ses secondes quand elles sont nulles. */
const brief = (clock: string): string => clock.replace(/:00(?:\.0+)?$/, "")

/** Une des deux écritures d'une heure double ; en UTC quand son décalage a des secondes, qu'aucune forme ne porte. */
function withOffset({ day, clock, utc }: Local, offset: number): string {
  if (offset % 60_000 !== 0) return new Date(utc - offset).toISOString()
  const minutes = Math.abs(offset) / 60_000
  const two = (value: number) => String(value).padStart(2, "0")
  return `${day}T${clock}${offset < 0 ? "-" : "+"}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`
}

/** L'instant d'une heure écrite sans fuseau, lue dans celui-ci ; jamais choisi quand elle y existe deux fois, ou pas. */
function instantIn(zone: Zone, local: Local): number | ClockChange {
  const { before, after, at } = zone.dayOffsets(Date.parse(local.day))
  if (before === after) return local.utc - before
  const [early, late] = [local.utc - before < at, local.utc - after >= at]
  if (early !== late) return local.utc - (early ? before : after)
  const change = { day: local.day, time: brief(local.clock), zone: zone.name }
  if (early) return { ...change, kind: "twice", written: [withOffset(local, before), withOffset(local, after)] }
  /** L'heure de l'horloge, avec son jour quand ce n'est pas celui de la valeur : un fuseau peut sauter un jour entier. */
  const shown = (offset: number) => {
    const [day, clock] = new Date(at + offset).toISOString().slice(0, 19).split("T")
    return day === local.day ? brief(clock) : `${day} ${brief(clock)}`
  }
  return { ...change, kind: "absent", from: shown(before), to: shown(after) }
}

/** Le refus d'une heure double ou absente. */
function clockRefusal(change: ClockChange): string {
  const where = `on ${change.day} in ${change.zone}`
  return change.kind === "twice"
    ? `${change.time} happens twice ${where}: write ${change.written.join(" or ")}`
    : `${change.time} does not exist ${where}: the clock goes from ${change.from} to ${change.to}`
}

/** Combien de valeurs ont été lues dans le fuseau de l'appel. */
export type ReadIn = { time_zone: string; count: number }

/** « Read in Europe/Paris: 3 value(s). » */
export const readInText = ({ time_zone, count }: ReadIn): string => `Read in ${time_zone}: ${count.toLocaleString("en-US")} value(s).`

// ---------------------------------------------------------------------------------------------- Lecture

/** Ce qu'un texte écrit, sans dire si sa colonne le prend : un jour réel, son heure (`null` sans elle), son instant ; `local` : il n'y manque que le fuseau. */
type Written = { day: string | null; slashed: boolean; time: { instant: number | null; local: Local | null } | null }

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
  const clock = `${hour}:${minute}:${second}${fraction}`
  const local = real && !zoned ? { day, clock, utc: Date.parse(`${day}T${clock}Z`) } : null
  return { day, slashed, time: { instant: Number.isNaN(instant) ? null : instant, local } }
}

type RefusalOptions = { read: Written | null; csv: boolean; zone: Zone | null | undefined; bound?: boolean }

/** Le refus d'une valeur qu'une colonne ne lit pas ; il ne propose que des formes lues (`bound` : par un filtre), et `time_zone` que là où l'appel le prend. */
function refusalOf(type: DateType, value: unknown, { read, csv, zone, bound = false }: RefusalOptions): string {
  if (typeof value === "number" || (typeof value === "string" && NUMBER.test(value))) return `a number is not read as a date: write ${type === "date" ? DAY : INSTANT}`
  if (type === "date") return read?.time ? `a date column holds no time: write ${DAY}, or use a datetime column` : `expected a date, e.g. ${DAY}${csv ? " or 24/09/2026 (day first)" : bound ? `, or ${COARSER}` : ""}`
  return read?.time?.local ? `a time needs its time zone: write ${INSTANT}${zone === null ? ', or pass time_zone, e.g. "Europe/Paris"' : ""}` : `expected a date and time, e.g. ${INSTANT}${bound ? `, or ${DAY}, ${COARSER}` : ""}`
}

/**
 * La valeur d'une colonne `date` ou `datetime` ; `csv` : dans un CSV, où une date à barres se lit, jour d'abord ; `zone` :
 * le fuseau d'une heure écrite sans le sien, `null` quand l'appel prend `time_zone` et ne le donne pas.
 */
export function readDate(type: DateType, value: unknown, { csv = false, zone }: { csv?: boolean; zone?: Zone | null } = {}): DateRead {
  const any = typeof value === "string" ? written(value) : null
  const read = any?.slashed && !csv ? null : any
  if (type === "date" && read?.day && !read.time) return { value: read.day, dayFirst: read.slashed }
  const instant = type === "datetime" ? (read?.time?.instant ?? null) : null
  if (read && instant !== null) return { value: new Date(instant).toISOString(), dayFirst: read.slashed }
  if (type === "datetime" && zone && read?.time?.local) {
    const found = instantIn(zone, read.time.local)
    if (typeof found !== "number") return { refusal: clockRefusal(found), clock: found }
    const utc = new Date(found).toISOString()
    // Hors des années 0000 à 9999, l'instant s'écrirait d'une forme que rien ne relit.
    return utc.length === DATE_TIME_LENGTH ? { value: utc, dayFirst: read.slashed, inZone: true } : { refusal: refusalOf(type, value, { read: null, csv, zone }) }
  }
  return { refusal: refusalOf(type, value, { read, csv, zone }) }
}

/** Les précisions d'une valeur, la moins précise d'abord. */
export const PRECISIONS = ["year", "month", "day", "instant"] as const

/** Ce qu'une valeur désigne : sa première et sa dernière milliseconde, en UTC ; un instant n'en a qu'une. */
export type DateSpan = { start: number; end: number; precision: (typeof PRECISIONS)[number] }

/** Le premier jour d'un mois (0 à 11, 12 : janvier suivant), années 0 à 99 comprises. */
const monthStart = (year: number, month: number): number => new Date(0).setUTCFullYear(year, month, 1)

/**
 * Ce qu'une cellule rangée ou une borne de filtre désigne dans une colonne `date` ou `datetime` ; `null` hors type. Seule
 * règle des filtres, du tri et de l'écran ; une écriture passe par `readDate`, qui refuse un mois et une année.
 */
export function spanOf(type: DateType, value: unknown): DateSpan | null {
  if (typeof value !== "string") return null
  const coarse = COARSE.exec(value)
  if (coarse) {
    const [year, month] = [Number(coarse[1]), coarse[2] === undefined ? null : Number(coarse[2])]
    if (month === null) return { start: monthStart(year, 0), end: monthStart(year, 12) - 1, precision: "year" }
    return month >= 1 && month <= 12 ? { start: monthStart(year, month - 1), end: monthStart(year, month) - 1, precision: "month" } : null
  }
  const read = written(value)
  if (!read?.day || read.slashed) return null
  if (!read.time) {
    const start = Date.parse(read.day)
    return { start, end: start + 24 * HOUR - 1, precision: "day" }
  }
  const { instant } = read.time
  return type === "datetime" && instant !== null ? { start: instant, end: instant, precision: "instant" } : null
}

/** Le refus d'une borne de filtre que `spanOf` ne lit pas, sans la citer. */
export function boundRefusal(type: DateType, value: unknown): string {
  const read = typeof value === "string" ? written(value) : null
  return refusalOf(type, value, { read: read?.slashed ? null : read, csv: false, zone: undefined, bound: true })
}

/** Une date `YYYY-MM-DD` qui existe, telle qu'une colonne `date` la range. */
export function isValidDate(value: string): boolean {
  return "value" in readDate("date", value)
}

/** L'instant (ms) d'une date et heure avec son fuseau, hors CSV ; `null` sinon. */
export function instantOf(value: string): number | null {
  const read = readDate("datetime", value)
  return "value" in read ? Date.parse(read.value) : null
}
