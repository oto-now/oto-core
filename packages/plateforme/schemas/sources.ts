// Les sources d'une page telles qu'on les écrit dans la clé `sources:` d'un frontmatter (`docs/conception/sources-d-une-page.md`
// § Écrire) : une entrée lue, la même entrée rendue, la liste d'un en-tête, et l'en-tête masqué pour le journal. Fonctions
// pures, lues en temps linéaire (`security-patterns.md § Validation des inputs`), sans base : ni droit, ni domaine de
// l'organisation, décidés par `server/nodes/sources.ts`. Sans ce module, chaque porte lirait et rendrait la clé à sa façon,
// et une source rendue par l'une ne se réécrirait pas par l'autre.
import { FILE_ADDRESS } from "./api"
import { closesFrontmatter, FRONTMATTER_LINES_MAX, frontmatterRanges, splitFrontmatter } from "./frontmatter"
import { isBlankLine } from "./blocks"
import { parseLink } from "./link-syntax"
import { normalizeTitle } from "./nodes"

/** La clé du frontmatter, sans casse ni accent. */
const SOURCES_KEY = "sources"

/** Une adresse gardée, en octets (`citations_target_url_check`) : ASCII une fois encodée, un caractère vaut un octet. */
const SOURCE_URL_MAX = 500

/** Ce qu'une source désigne : une page (et la clé d'un de ses blocs), un fichier, ou une adresse sous sa forme gardée. */
export type SourceTarget = { kind: "page"; path: string; key: string | null } | { kind: "file"; id: string } | { kind: "url"; url: string }

/** Une source : sa cible, son libellé et sa date (`AAAA-MM-JJ`), facultatifs. */
export type Source = { target: SourceTarget; label: string | null; date: string | null }

/** Une entrée lue : une source à poser, ou à retirer (`remove …`). */
export type SourceEntry = Source & { remove: boolean }

/** Ce qui empêche de lire une entrée, dit après « Source <rang> », sans recopier sa valeur. */
export type SourceProblem = { problem: string }

/** La clé `sources:` d'un fichier peut dire autre chose que les sources de la page : chaque refus de forme dit quoi en faire. */
const OTHER_USE = "If this key means something else, leave it out of the text."

const UNREADABLE: SourceProblem = {
  problem: `is not readable: write "[[path|label]] (2026-12-10)", "[label](${FILE_ADDRESS}/<id>)" or "https://…", label and date optional, with "remove " before it to remove it. ${OTHER_USE}`,
}

const FILE_PATH = new RegExp(`^${FILE_ADDRESS}/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$`, "i")

/** L'identifiant du fichier d'une adresse relative (`/f/<id>`) ; `null` pour toute autre. */
export const fileOfAddress = (address: string): string | null => FILE_PATH.exec(address)?.[1].toLowerCase() ?? null

/** Une adresse écrite : un fichier, ou une adresse `https` sous la forme que `URL` rend, jamais ouverte. */
export function addressTarget(text: string): Exclude<SourceTarget, { kind: "page" }> | SourceProblem {
  const file = fileOfAddress(text)
  if (file) return { kind: "file", id: file }
  if (/\s/.test(text) || !/^[a-z][a-z0-9+.-]*:/i.test(text)) return UNREADABLE
  const url = URL.canParse(text) ? new URL(text) : null
  if (url?.protocol !== "https:") return { problem: "is not an https address." }
  if (url.username !== "" || url.password !== "") return { problem: "is an address with a user name or a password: remove them." }
  if (url.href.length > SOURCE_URL_MAX) return { problem: `is an address of more than ${SOURCE_URL_MAX} bytes.` }
  return { kind: "url", url: url.href }
}

/** Où `](` sépare le libellé de l'adresse : devant une adresse d'abord, un nom de fichier pouvant porter `](` ; −1 sans lui. */
function addressStart(text: string): number {
  const starts = [`](${FILE_ADDRESS}/`, "](https://"].map((mark) => text.indexOf(mark)).filter((at) => at !== -1)
  return starts.length > 0 ? Math.min(...starts) : text.indexOf("](")
}

/** La cible et le libellé écrits, hors date et hors `remove`. */
function targetAndLabel(text: string): { target: SourceTarget; label: string } | SourceProblem {
  if (text.startsWith("[[") && text.endsWith("]]")) {
    const inner = text.slice(2, -2)
    if (inner.includes("]")) return UNREADABLE
    const bar = inner.indexOf("|")
    const written = bar === -1 ? inner : inner.slice(0, bar)
    const link = parseLink(written, written)
    return link ? { target: { kind: "page", path: link.path, key: link.key }, label: bar === -1 ? "" : inner.slice(bar + 1) } : UNREADABLE
  }
  const at = text.startsWith("[") && text.endsWith(")") ? addressStart(text) : -1
  const target = addressTarget(at === -1 ? text : text.slice(at + 2, -1))
  return "problem" in target ? target : { target, label: at === -1 ? "" : text.slice(1, at) }
}

/** Un jour du calendrier, de l'an 1 à 9999, écrit `AAAA-MM-JJ`. */
function isDay(date: string): boolean {
  const instant = new Date(`${date}T00:00:00Z`)
  return !date.startsWith("0000") && !Number.isNaN(instant.getTime()) && instant.toISOString().startsWith(date)
}

/** Un caractère qu'une entrée, sur une ligne, ne porte pas. */
const BREAKS_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u

/** ` (2026-12-10)` : la date qui finit une entrée, espace compris. */
const DATE_CHARS = 13

/**
 * Une entrée lue, guillemets retirés : `[[chemin#clé|libellé]]`, `[libellé](/f/<id>)`, `[libellé](https://…)` ou l'adresse
 * seule, puis une date facultative ; `remove ` devant la retire. Le libellé reste entier : le service le juge, après l'avoir
 * comparé au nom du jour (un nom de fichier peut dépasser la borne d'un libellé).
 */
export function readSource(text: string): SourceEntry | SourceProblem {
  const written = text.trim()
  if (BREAKS_LINE.test(written)) return UNREADABLE
  const remove = written.startsWith("remove ")
  const whole = remove ? written.slice("remove ".length).trim() : written
  const dated = /^\s\((\d{4}-\d{2}-\d{2})\)$/.exec(whole.slice(-DATE_CHARS))
  if (dated && !isDay(dated[1])) return { problem: "has a date that does not exist." }
  const read = targetAndLabel(dated ? whole.slice(0, -DATE_CHARS).trim() : whole)
  if ("problem" in read) return read
  return { target: read.target, label: read.label.trim() || null, date: dated ? dated[1] : null, remove }
}

/** L'adresse ou le chemin d'une cible, tel qu'il s'écrit. */
const addressOf = (target: Exclude<SourceTarget, { kind: "page" }>): string => (target.kind === "file" ? `${FILE_ADDRESS}/${target.id}` : target.url)

/**
 * Une source dans la forme que `readSource` relit, sans guillemets : celle qui la réécrit. Un nom du jour qui n'y tient pas
 * (un titre de page qui porte `]`, un retour à la ligne, un nom de fichier qui porte `](https://`) ne se rend pas : la cible seule se relit.
 */
export function renderSource({ target, label: name, date }: Source): string {
  const label = name !== null && BREAKS_LINE.test(name) ? null : name
  const day = date === null ? "" : ` (${date})`
  if (target.kind !== "page") {
    const named = `[${label}](${addressOf(target)})`
    return `${label !== null && addressStart(named) === label.length + 1 ? named : addressOf(target)}${day}`
  }
  const link = `${target.path}${target.key === null ? "" : `#${target.key}`}`
  return `[[${link}${label === null || label.includes("]") ? "" : `|${label}`}]]${day}`
}

/** Un élément de liste sans ses guillemets facultatifs, échappements d'une chaîne entre guillemets doubles compris. */
function unquoted(item: string): string {
  const text = item.trim()
  const quote = text[0]
  if (text.length < 2 || !text.endsWith(quote)) return text
  if (quote === "'") return text.slice(1, -1).replaceAll("''", "'")
  if (quote !== '"') return text
  try {
    return String(JSON.parse(text))
  } catch {
    // Des guillemets non échappés dans le libellé : la ligne n'a qu'une entrée, ceux des bords la délimitent encore.
    return text.slice(1, -1)
  }
}

const LIST = `sources: takes one source per line, each after "- "; "- remove <source>" removes one, and a source you do not name stays. ${OTHER_USE}`

const UNREAD_HEADER = `The front matter holds sources: but cannot be read: write one key: value per line between two --- lines, or leave a blank line after --- if it is a separator. ${OTHER_USE}`

/** Ce que `sources:` demande : ses entrées dans l'ordre écrit, ou ce qui empêche de les lire, en une phrase entière. */
export type SourceList = { entries: SourceEntry[] } | SourceProblem

/**
 * Un en-tête que rien ne sépare de sa ligne `---` et qui porte `sources:` sans se lire : son auteur citait des sources, que
 * le corps de la page garderait en clair. Il va jusqu'à la ligne qui le ferme, à la place où un en-tête peut finir, sinon
 * jusqu'à la première ligne vide. Une ligne vide après `---` en fait un séparateur.
 */
function citesUnread(lines: readonly string[]): boolean {
  if (lines[0]?.trimEnd() !== "---" || isBlankLine(lines[1] ?? "")) return false
  const close = lines.slice(0, FRONTMATTER_LINES_MAX).findIndex((line, at) => at > 0 && closesFrontmatter(line))
  const end = close !== -1 ? close : lines.findIndex((line, at) => at > 0 && isBlankLine(line))
  return lines.slice(1, end === -1 ? lines.length : end).some((line) => /^["']?sources["']?\s*:/.test(normalizeTitle(line)))
}

/** Le texte nomme la clé `sources:` quelque part, indentée ou entre guillemets compris ; ni `ressources:`, ni le mot seul. */
const namesSources = (text: string): boolean => /(?<![a-z0-9_])sources[\\"']*\s*:/.test(normalizeTitle(text))

/** La clé `sources:` en tête des lignes d'un texte ; `null` sans elle. */
export function readSourceList(lines: readonly string[]): SourceList | null {
  const front = splitFrontmatter(lines)
  if (!front) return citesUnread(lines) ? { problem: UNREAD_HEADER } : null
  const ranges = frontmatterRanges(lines, front, SOURCES_KEY)
  if (ranges.length === 0) return null
  if (ranges.length > 1) return { problem: ONE_LIST }
  const items = lines.slice(ranges[0].at + 1, ranges[0].end).filter((line) => !isBlankLine(line))
  if (front.fields.get(SOURCES_KEY) !== "" || items.length === 0) return { problem: LIST }
  const entries: SourceEntry[] = []
  for (const [index, line] of items.entries()) {
    const item = line.trim()
    const read = /^-[ \t]/.test(item) ? readSource(unquoted(item.slice(1))) : UNREADABLE
    if ("problem" in read) return { problem: `Source ${index + 1} ${read.problem}` }
    entries.push(read)
  }
  return { entries }
}

/** Le refus de deux clés `sources:`, dans un en-tête ou dans deux opérations d'un même appel. */
export const ONE_LIST = "Give one sources: key per write, with every source under it."

/**
 * Un texte dont l'en-tête ne montre plus ses sources, pour le journal : la valeur et les entrées de `sources:` remplacées
 * par `mask` ; tout l'en-tête, jusqu'à la ligne qui le ferme ou jusqu'à la fin, quand il ne se lit pas ou nomme `sources:`
 * ailleurs qu'en clé de premier niveau. Un `---` suivi d'une ligne vide, sans `sources:`, est un séparateur : inchangé.
 */
export function maskSources(text: string, mask: string): string {
  const start = text.trimStart()
  if (!start.startsWith("---")) return text
  const lines = start.replace(/\r\n?/g, "\n").split("\n")
  if (lines[0].trimEnd() !== "---") return text
  const front = splitFrontmatter(lines)
  if (front) {
    const ranges = frontmatterRanges(lines, front, SOURCES_KEY)
    const inside = (at: number) => ranges.find((range) => at >= range.at && at < range.end)
    const head = lines.slice(0, front.end)
    // Nommée ailleurs qu'en clé de premier niveau (indentée, entre guillemets) : ce qui la suit ne se délimite pas.
    if (!head.some((line, at) => !inside(at) && namesSources(line))) {
      if (ranges.length === 0) return text
      const shown = head.flatMap((line, at) => (inside(at) === undefined ? [line] : inside(at)?.at === at ? [`${SOURCES_KEY}: ${mask}`] : []))
      return [...shown, ...lines.slice(front.end)].join("\n")
    }
  }
  const close = lines.findIndex((line, at) => at > 0 && closesFrontmatter(line))
  const end = close === -1 ? lines.length : close
  if (!front && isBlankLine(lines[1] ?? "") && !namesSources(lines.slice(0, end).join("\n"))) return text
  return ["---", mask, ...lines.slice(end)].join("\n")
}
