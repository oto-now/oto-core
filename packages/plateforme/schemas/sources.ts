// Les sources d'une page telles qu'on les écrit dans la clé `sources:` d'un frontmatter (`docs/conception/sources-d-une-page.md`
// § Écrire) : une entrée lue, la même entrée rendue, la liste d'un en-tête, et l'en-tête masqué pour le journal. Fonctions
// pures, lues en temps linéaire (`security-patterns.md § Validation des inputs`), sans base : ni droit, ni domaine de
// l'organisation, décidés par `server/nodes/sources.ts`. Sans ce module, chaque porte lirait et rendrait la clé à sa façon,
// et une source rendue par l'une ne se réécrirait pas par l'autre.
import { FILE_ADDRESS } from "./api"
import { closesFrontmatter, FRONTMATTER_LINES_MAX, frontmatterRanges, splitFrontmatter } from "./frontmatter"
import { isBlankLine } from "./blocks"
import { parseLink } from "./link-syntax"
import { normalizeTitle, OP_TEXT_MAX } from "./nodes"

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

/** Un caractère qu'une entrée, sur une ligne, ne porte pas ; une moitié de paire de substitution non plus, que la base refuse. */
const BREAKS_LINE = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u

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
 * jusqu'à la première ligne vide. Une ligne vide après `---` en fait un séparateur. Rend l'indice de la ligne où il finit ;
 * `null` sans lui.
 */
export function unreadHeaderEnd(lines: readonly string[]): number | null {
  if (lines[0]?.trimEnd() !== "---" || isBlankLine(lines[1] ?? "")) return null
  const close = lines.slice(0, FRONTMATTER_LINES_MAX).findIndex((line, at) => at > 0 && closesFrontmatter(line))
  const blank = close !== -1 ? close : lines.findIndex((line, at) => at > 0 && isBlankLine(line))
  const end = blank === -1 ? lines.length : blank
  return lines.slice(1, end).some((line) => /^["']?sources["']?\s*:/.test(normalizeTitle(line))) ? end : null
}

/** Le texte nomme la clé `sources:` quelque part, indentée ou entre guillemets compris ; ni `ressources:`, ni le mot seul. */
const namesSources = (text: string): boolean => /(?<![a-z0-9_])sources[\\"']*\s*:/.test(normalizeTitle(text))

/** La clé `sources:` en tête des lignes d'un texte ; `null` sans elle. */
export function readSourceList(lines: readonly string[]): SourceList | null {
  const front = splitFrontmatter(lines)
  if (!front) return unreadHeaderEnd(lines) === null ? null : { problem: UNREAD_HEADER }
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
 * Les sources d'un fichier importé : ses entrées lisibles, et le nombre de celles qui ne se lisent pas, laissées. `unread` :
 * l'en-tête entier ne se lit pas et reste dans le texte de la page ; rien n'en est laissé, rien ne se compte.
 */
export type FileSources = { entries: SourceEntry[]; left: number; unread?: true }

/** Ce que `upload.link` et `node.import_tree` disent d'un en-tête `unread`, après le chemin de sa page. */
export const UNREAD_IN_TEXT = "its front matter could not be read and stays in the text of the page"

/** Où finit une valeur entre guillemets ouverte à `at`, échappements compris ; -1 si rien ne la ferme. */
function quotedEnd(text: string, at: number): number {
  const quote = text[at]
  for (let end = at + 1; end < text.length; end++) {
    if (quote === '"' && text[end] === "\\") end++
    else if (text[end] === quote && (quote === '"' || text[end + 1] !== "'")) return end
    else if (text[end] === quote) end++
  }
  return -1
}

/**
 * Le nombre de valeurs d'une liste écrite entre crochets, un objet ou une liste imbriquée comptant pour une. Un guillemet
 * n'en ouvre une qu'à son début : l'apostrophe de « l'INSEE » est du texte. Chaque caractère est lu une fois.
 */
function flowCount(text: string): number {
  let count = 0
  let depth = 0
  let filled = false
  let before = ""
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (/\s/.test(char)) continue
    if (char === "#" && /\s/.test(text[at - 1] ?? " ")) {
      const end = text.indexOf("\n", at)
      at = end === -1 ? text.length : end
      continue
    }
    const quoted = (char === '"' || char === "'") && "[{,:".includes(before) ? quotedEnd(text, at) : -1
    if (quoted !== -1) at = quoted
    if (char === "," && depth <= 1) {
      if (filled) count++
      filled = false
    } else if (char !== "]" && char !== "}") filled ||= depth > 0
    if (char === "[" || char === "{") depth++
    if (char === "]" || char === "}") depth--
    before = char
  }
  return count + (filled ? 1 : 0)
}

const isItem = (line: string): boolean => /^[ \t]*-(?:[ \t]|$)/.test(line)
const indentOf = (line: string): number => line.length - line.trimStart().length

/**
 * Les éléments de premier niveau écrits sous une clé, commentaires ôtés : ce qui est plus indenté qu'eux leur appartient (la
 * liste d'un objet n'est pas une liste de sources). Une valeur sur la ligne de la clé, un objet ou un texte en est un ; une
 * liste entre crochets en donne un, vide, par valeur.
 */
function itemsOf(value: string, below: readonly string[]): string[][] {
  if (value.startsWith("[")) return Array.from({ length: flowCount([value, ...below].join("\n")) }, () => [])
  if (value !== "") return [[value]]
  const lines = below.filter((line) => !isBlankLine(line) && !line.trimStart().startsWith("#"))
  if (lines.length === 0) return []
  if (!isItem(lines[0])) return [lines]
  const top = indentOf(lines[0])
  const items: string[][] = []
  for (const line of lines) {
    if (isItem(line) && indentOf(line) <= top) items.push([line.trim()])
    else items[items.length - 1].push(line.trim())
  }
  return items
}

/**
 * La clé `sources:` d'un fichier importé, lue en mode tolérant : ce que `readSourceList` refuserait est laissé et compté (ce
 * qu'il lit se lit pareil), la clé d'un autre outil pouvant dire autre chose. `null` sans la clé.
 */
export function readFileSources(lines: readonly string[]): FileSources | null {
  const front = splitFrontmatter(lines)
  if (!front) return unreadHeaderEnd(lines) === null ? null : { entries: [], left: 0, unread: true }
  const strict = readSourceList(lines)
  if (strict && "entries" in strict) return { entries: strict.entries, left: 0 }
  const lists = frontmatterRanges(lines, front, SOURCES_KEY).map(({ at, end }) => {
    const written = lines[at].slice(lines[at].indexOf(":") + 1).trim()
    const value = written.startsWith("#") ? "" : written
    return { value, items: itemsOf(value, lines.slice(at + 1, end)) }
  })
  if (lists.length === 0) return null
  const items = lists.flatMap((list) => list.items)
  // Une valeur sur la ligne de la clé, ou la clé écrite deux fois : `write` refuse la liste entière.
  const read = lists.length > 1 || lists[0].value !== "" ? [] : items.map((item) => (item.length === 1 && /^-[ \t]/.test(item[0]) ? readSource(unquoted(item[0].slice(1))) : UNREADABLE))
  const entries = read.flatMap((entry) => ("problem" in entry ? [] : [entry]))
  return { entries, left: items.length - entries.length }
}

/** Une source sans libellé ni date dont la cible se relit telle quelle, une fois écrite ; sinon `null`. */
export function readTarget(target: SourceTarget): SourceTarget | null {
  const read = readSource(renderSource({ target, label: null, date: null }))
  if ("problem" in read || read.remove || read.label !== null || read.date !== null || read.target.kind !== target.kind) return null
  const same = target.kind !== "page" || (read.target.kind === "page" && read.target.path === target.path && read.target.key === target.key)
  return same ? read.target : null
}

/** Des sources en lignes d'un en-tête, celles que `readSourceList` relit. */
export const sourceLines = (entries: readonly SourceEntry[]): string[] => entries.map((entry) => `  - ${JSON.stringify(`${entry.remove ? "remove " : ""}${renderSource(entry)}`)}`)

/**
 * L'opération qui pose les entrées lues d'un fichier importé, à joindre à celles de son corps : un `set_markdown` réduit à
 * `sources:`, qui laisse le corps tel quel ; aucune sans entrée. Une entrée qui ferait dépasser la borne d'une opération y
 * tient en `?`, que l'écriture compte ; `left` ne passe pas par elle : l'appelant l'ajoute à `sources_left`.
 */
export function sourcesOp(sources: FileSources | null | undefined): { op: "set_markdown"; text: string }[] {
  if (!sources?.entries.length) return []
  let room = OP_TEXT_MAX / 2
  const lines = sourceLines(sources.entries).map((line) => ((room -= line.length) < 0 ? "  - ?" : line))
  return [{ op: "set_markdown", text: ["---", `${SOURCES_KEY}:`, ...lines, "---"].join("\n") }]
}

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
