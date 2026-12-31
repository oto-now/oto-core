// Ce que le lecteur du journal voit des lignes d'une autre personne : le contenu d'un appel de connecteur reste à son auteur ;
// celui des autres se juge sur le droit que le lecteur a aujourd'hui sur les pages nommées. Le chemin d'une page ne dit pas qui
// la lit : une page privée se range sous le dossier d'une équipe, un ancien chemin mène à une page devenue privée. Sans ce
// module, le journal servirait le contenu d'une page que son lecteur n'ouvre pas. Ce qu'un appel écrit dans une page se juge
// comme son brouillon, au niveau de l'écriture.
import { NODE_PATH_PATTERN } from "../schemas"
import { ACCESS_LEVELS, nodeLevels, type AccessLevel } from "./access"
import { ACT_SUFFIX, packageFunctions } from "./catalog/registry"
import type { PlatformDb } from "./db"
import { inTransaction } from "./errors"
import { HELP_PATH } from "./help"
import type { Identity } from "./identity"
import { isJsonObject } from "./json"
import { isTruncated } from "./journal-rows"
import { FUNCTIONS_PATH } from "./reserved-paths"

/** `tool` : son nom sans préfixe. */
export type JudgedLine = { id: number; ts: string; user_id: string | null; tool: string; target: string | null; is_error: boolean; args: unknown }

/** Les ids des lignes dont le contenu, et celles dont la cible, ne se montrent qu'à leur auteur. */
export type Withheld = { content: ReadonlySet<number>; target: ReadonlySet<number> }

const NONE: Withheld = { content: new Set(), target: new Set() }
/** Les fonctions natives qui touchent un contenu de l'arbre. */
const PAGE_FUNCTION = /^(citation|comment|file|node|table|upload)(_act)?\./
/** Les gestes sur une page dont les arguments ne portent rien de ce qui s'y écrit : la lecture suffit, comme pour un commentaire. */
const WITHOUT_PAGE_TEXT: ReadonlySet<string> = new Set(["node.discard_draft", "node.move", "node.public_link", "node.share", "node.trash"])
/** Les outils dont la cible est une page. */
const PAGE_TOOLS: ReadonlySet<string> = new Set(["write", "read", "admin_node"])
/** Ce que `read` sert sans page. */
const NO_PAGE: ReadonlySet<string> = new Set([FUNCTIONS_PATH, HELP_PATH, "journal"])
/** Un nom de fonction, que `read` décrit ou exécute. */
const FUNCTION_NAME = /^[a-z0-9_]+\.[a-z0-9_.]+$/
/** Un chemin tient en 1 000 caractères en base (`nodes_guard`). */
const PATH_CHARS = 1000
/** La page que nomment des arguments coupés : leur premier argument seulement, une cellule peut s'appeler `path`. */
const CUT_PLACE = /"arguments":\{"(?:table|path)":"([^"\\]*)"/
/** Les chaînes d'un texte JSON coupé qui ont la forme d'un chemin. */
const QUOTED_PATHS = /"([a-z0-9_/]{1,1000})"/g

const isPath = (value: string) => value.length <= PATH_CHARS && NODE_PATH_PATTERN.test(value)
const texts = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string")

/** Les pages qu'une fonction native dit toucher ; aucune quand l'appel ne les désigne que par un identifiant. */
function pagesOfCall(args: unknown): string[] {
  if (isTruncated(args)) return CUT_PLACE.exec(args.head)?.slice(1) ?? []
  const fields = isJsonObject(args) && isJsonObject(args.arguments) ? args.arguments : {}
  const listed = Array.isArray(fields.pages) ? fields.pages.filter(isJsonObject).flatMap((page) => texts(page.path)) : []
  return [...texts(fields.path), ...texts(fields.table), ...texts(fields.paths), ...texts(fields.parent), ...listed]
}

/**
 * L'appel servi d'une fonction qui n'est pas du paquet : ce qu'il envoie (un message, une recherche) peut venir d'une page
 * sans la nommer. Tout nom inconnu compte pour un connecteur : une fonction retirée, ou d'un connecteur privé.
 */
function isConnectorCall({ tool, target, is_error }: Pick<JudgedLine, "tool" | "target" | "is_error">): boolean {
  if (is_error || (tool !== "call" && tool !== "read")) return false
  if (target === null || !FUNCTION_NAME.test(target)) return tool === "call"
  const [prefix] = target.split(".")
  const connector = prefix.endsWith(ACT_SUFFIX) ? prefix.slice(0, -ACT_SUFFIX.length) : prefix
  return !packageFunctions().some((fn) => fn.connector === connector)
}

/** Ce que la ligne dit toucher, et qu'il faut lire pour la voir ; `null` quand rien ne le prouve : une page tue, ou un envoi par un connecteur. */
export function pagesTouched(line: Pick<JudgedLine, "tool" | "target" | "is_error" | "args">): string[] | null {
  const { target, args } = line
  if (isConnectorCall(line)) return null
  // Un refus construit ne porte aucun contenu : seuls les chemins qu'il nomme se jugent.
  if (target !== null && PAGE_FUNCTION.test(target)) {
    const pages = pagesOfCall(args)
    if (line.is_error) return pages.filter(isPath)
    return pages.length > 0 && pages.every(isPath) ? pages : null
  }
  if (!PAGE_TOOLS.has(line.tool) || target === null) return line.tool === "write" && !line.is_error ? null : []
  if (line.tool === "read" && (NO_PAGE.has(target.split("/")[0]) || FUNCTION_NAME.test(target))) return []
  if (isPath(target)) return [target]
  // Une cible coupée ne se relit plus ; celle d'un refus n'est qu'un repère (`[unreadable]`).
  return line.is_error ? [] : null
}

/**
 * L'appel servi qui écrit dans une page : son contenu demande le niveau de l'écriture sur elle, comme un brouillon. Une
 * fonction de contenu compte pour telle si elle n'est ni une lecture, ni un commentaire, ni un geste sans texte : une
 * nouvelle, ou une retirée, l'est d'office. Un refus construit ne porte aucun contenu.
 */
export function writesInPage({ tool, target, is_error }: Pick<JudgedLine, "tool" | "target" | "is_error">): boolean {
  if (is_error) return false
  if (tool === "write") return true
  if (target === null || !PAGE_FUNCTION.test(target) || target.startsWith("comment.") || WITHOUT_PAGE_TEXT.has(target)) return false
  return packageFunctions().find((fn) => fn.name === target)?.class !== "read"
}

/** Toute chaîne de ces arguments qui a la forme d'un chemin, à toute profondeur, clés comprises. */
function pathsIn(value: unknown): string[] {
  if (isTruncated(value)) return [...value.head.matchAll(QUOTED_PATHS)].flatMap((match) => (isPath(match[1]) ? [match[1]] : []))
  if (typeof value === "string") return isPath(value) ? [value] : []
  if (value === null || typeof value !== "object") return []
  return Object.entries(value).flatMap(([key, item]) => [...(isPath(key) ? [key] : []), ...pathsIn(item)])
}

/** Un chemin aujourd'hui : le niveau du lecteur, et depuis quand il désigne à coup sûr la même page. */
type Place = { level: AccessLevel; since: number }

/**
 * Les pages de ces chemins, anciens chemins et corbeille compris, jugées en un lot ; un chemin que plusieurs portent vaut le plus bas de leurs niveaux.
 * `nodeLevels` ramène à la lecture une page dont un ancêtre manque : ce qui y est écrit reste alors à son auteur.
 * Une page a pu prendre l'adresse d'une page effacée. Chaque déplacement date l'ancien chemin (`nodes_aliases_sync`) : le
 * dernier est l'arrivée au chemin d'aujourd'hui, à défaut la création. L'arrivée à un ancien chemin ne se connaît pas
 * toujours : il ne vaut que depuis le départ, où la base le réserve à cette page.
 */
async function placesOf(db: PlatformDb, identity: Identity, paths: readonly string[]): Promise<Map<string, Place>> {
  if (paths.length === 0) return new Map()
  const org = identity.org.id
  const rows = await inTransaction(db, "journal: pages", (sql) => sql<{ path: string; id: string; since: number }[]>`
    select n.path, n.id, extract(epoch from coalesce(
             (select max(m.created_at) from platform.node_aliases m where m.org_id = n.org_id and m.node_id = n.id), n.created_at))::float8 * 1000 as since
      from platform.nodes n where n.org_id = ${org} and n.path = any(${paths})
    union
    select a.old_path, n.id, extract(epoch from a.created_at)::float8 * 1000
      from platform.node_aliases a join platform.nodes n on n.org_id = a.org_id and n.id = a.node_id
     where a.org_id = ${org} and a.old_path = any(${paths})`)
  const levels = await nodeLevels(db, identity, [...new Set(rows.map((row) => row.id))], { trashed: true })
  const places = new Map<string, Place>()
  for (const row of rows) {
    const known = places.get(row.path)
    const level = levels.get(row.id) ?? ACCESS_LEVELS.none
    places.set(row.path, { level: known && known.level < level ? known.level : level, since: Math.max(row.since, known?.since ?? row.since) })
  }
  return places
}

/**
 * Ce que ce lecteur ne voit pas de ces lignes : le contenu d'une ligne se montre à un autre que son auteur s'il lit
 * aujourd'hui chaque page qu'elle touche, ou y écrit quand l'appel y a écrit (`writesInPage`), et qu'elle n'en nomme
 * aucune qu'il ne lit pas. La cible ne demande que la lecture. Un chemin qui ne mène nulle part,
 * ou à une page arrivée là après la ligne, ne prouve rien. Deux lectures pour toutes les lignes.
 */
export async function withheldLines(db: PlatformDb, identity: Identity, lines: readonly JudgedLine[]): Promise<Withheld> {
  const judged = lines.flatMap((line) => (line.user_id === identity.user.id ? [] : [{ line, touched: pagesTouched(line), named: pathsIn(line.args) }]))
  if (judged.length === 0) return NONE
  const places = await placesOf(db, identity, [...new Set(judged.flatMap(({ touched, named }) => [...(touched ?? []), ...named]))])
  const below = (level: AccessLevel, line: JudgedLine) => (path: string) => {
    const place = places.get(path)
    return place === undefined || place.level < level || place.since > Date.parse(line.ts)
  }
  const unread = (line: JudgedLine) => below(ACCESS_LEVELS.read, line)
  const contentLevel = (line: JudgedLine) => (writesInPage(line) ? ACCESS_LEVELS.write : ACCESS_LEVELS.read)
  const unreadName = (path: string) => (places.get(path)?.level ?? ACCESS_LEVELS.read) < ACCESS_LEVELS.read
  const content = judged.filter(({ line, touched, named }) => touched === null || touched.some(below(contentLevel(line), line)) || named.some(unreadName))
  const target = judged.filter(({ line, touched }) => line.target !== null && PAGE_TOOLS.has(line.tool) && !FUNCTION_NAME.test(line.target) && (touched === null || (touched.includes(line.target) && unread(line)(line.target))))
  return { content: new Set(content.map(({ line }) => line.id)), target: new Set(target.map(({ line }) => line.id)) }
}
