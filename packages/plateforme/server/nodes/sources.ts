// Les sources qu'une écriture de `write` pose ou retire (`docs/conception/sources-d-une-page.md` § Écrire) : les entrées de
// `sources:` (`schemas/sources.ts`) résolues, jugées par les droits du service en un lot, refusées par leur rang avant toute
// écriture, puis passées à `set_citations`, qui rejuge tout dans la transaction du brouillon ; et ce que la réponse en dit.
// Les mêmes sources lues par `read` (`citedByPage`, `readableSources`) et comptées pour l'auteur d'une copie (`hiddenSources`).
// Une source que l'appelant ne lit pas ne sort d'ici que par un nombre ; `id` et `position` d'une ligne n'en sortent jamais.
import { chars } from "../../schemas/blocks"
import { normalizeHost } from "../../schemas/link-origin"
import { LABEL_MAX } from "../../schemas/link-syntax"
import { fileOfAddress, renderSource, type Source, type SourceEntry, type SourceTarget } from "../../schemas/sources"
import { ACCESS_LEVELS, nodeLevels, nodesReaders, type AccessLevel } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction, isPlatformError, PlatformError } from "../errors"
import { withoutInvisible } from "../files/readers/invisible"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { resolveBlockRef } from "./document"
import { nodesAt, publishedRefs, type TargetNode } from "./link-resolution"
import type { NodeRow } from "./lookup"
import { plural } from "./op-kit"

/** Sources au plus d'une page (`citations_position_check`), celles que l'appelant ne lit pas comprises. */
const SOURCES_MAX = 20

/** Une source citée ou à citer : ses colonnes, la page qui décide sa lecture (nulle pour une adresse) et sa forme servie. */
type Cited = { columns: Columns; holder: string | null; source: Source }
type Columns = { node_id: string | null; key: string | null; file_id: string | null; url: string | null }

/** Ce que l'écriture change : le nombre d'ajouts, les sources déjà citées telles qu'elles étaient, celles qu'on ne lit pas, les avertissements ; `left`, les entrées d'un import laissées, un nombre. */
export type SourcesChange = { added: number; updated: string[]; removed: string[]; kept: string[]; notAccessible: number; warnings: string[]; left: number }

type SetEntry = Partial<Record<keyof Columns | "label" | "dated_on", string>>

/** Ce que `set_citations` reçoit ; `ranks` : le rang écrit de chaque entrée, celles de `set` puis celles de `remove`. */
export type PreparedSources = { set: SetEntry[]; remove: SetEntry[]; ranks: number[]; change: SourcesChange }

const refused = (sentence: string): PlatformError => new PlatformError("invalid_arguments", `${sentence} Nothing was written.`)

/** Une cible inconnue, illisible, à la corbeille, en transit, pas prête ou purgée : une seule phrase, qui ne dit pas laquelle. */
const notAvailable = (rank: number) => refused(`Source ${rank} is not available.`)
const notCited = (rank: number) => refused(`Source ${rank} is not cited by this page.`)

function tooMany(total: number, hidden: number): PlatformError {
  const unseen = hidden > 0 ? `, ${hidden} of them not accessible to you` : ""
  return refused(`A page has ${SOURCES_MAX} sources at most: this one would have ${total}${unseen}.`)
}

const keyOf = ({ node_id, key, file_id, url }: Columns): string => JSON.stringify([node_id, key, file_id, url])

const given = (values: Record<string, string | null>): SetEntry => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null))

/** Les domaines de l'organisation. */
export async function orgHosts(sql: Tx, orgId: string): Promise<Set<string>> {
  const domains = await sql<{ host: string }[]>`select host from platform.org_domains where org_id = ${orgId}`
  return new Set(domains.map((row) => row.host))
}

/** Une adresse d'un domaine de l'organisation : le fichier qu'elle sert, `null` si elle n'en sert pas ; `undefined` pour toute autre adresse. */
export function orgFileOf(address: string, hosts: ReadonlySet<string>): string | null | undefined {
  const url = new URL(address)
  if (!hosts.has(normalizeHost(url.hostname) ?? "")) return undefined
  return url.search === "" && url.hash === "" ? fileOfAddress(url.pathname) : null
}

/**
 * Une adresse d'un domaine de l'organisation échapperait aux droits de ce qu'elle montre : seule celle d'un fichier,
 * `https://<domaine>/f/<id>`, est lue, comme ce fichier ; toute autre est refusée.
 */
function withinOrg(entry: SourceEntry, rank: number, hosts: ReadonlySet<string>): SourceEntry {
  if (entry.target.kind !== "url") return entry
  const id = orgFileOf(entry.target.url, hosts)
  if (id === undefined) return entry
  if (id === null) throw refused(`Source ${rank} is an address of this organisation: cite its page as [[path]], or its file as /f/<id>.`)
  return { ...entry, target: { kind: "file", id } }
}

type FileRow = { id: string; node_id: string | null; name: string; status: string }
type CitedRow = Columns & { label: string | null; date: string | null; path: string | null; title: string | null; file_name: string | null; holder: string | null }

/** Une ligne lue, dans la forme servie ; sans libellé, le nom du jour de sa cible. */
function citedOf(row: CitedRow): Cited & { label: string | null } {
  const { node_id, key, file_id, url, label, date, path, holder } = row
  const target: SourceTarget = path !== null ? { kind: "page", path, key } : file_id !== null ? { kind: "file", id: file_id } : { kind: "url", url: url ?? "" }
  return { columns: { node_id, key, file_id, url }, holder, label, source: { target, label: label ?? row.title ?? row.file_name, date } }
}

/** Les sources que la base rend à l'appelant, dans l'ordre, et le nombre de celles qu'elle lui tait. */
export type CitedSources = { sources: (Cited & { label: string | null })[]; hidden: number }

type PageFacts = { rows: CitedRow[]; hidden: number; links: { target_path: string; target_key: string | null }[] }

/**
 * Ce qu'une page cite : ses sources dans l'état donné (aucune pour `null`) et, demandés, ses liens publiés. Une seule
 * instruction : `read` d'une page sans source ne coûte aucune requête de plus.
 */
export async function citedByPage(sql: Tx, node: { id: string; org_id: string }, of: { state: "published" | "draft" | null; links: boolean }): Promise<CitedSources & Pick<PageFacts, "links">> {
  const [facts] = await sql<PageFacts[]>`
    select (select coalesce(json_agg(json_build_object(
                     'node_id', c.target_node_id, 'key', c.target_key, 'file_id', c.target_file_id, 'url', c.target_url, 'label', c.label,
                     'date', to_char(c.dated_on, 'YYYY-MM-DD'), 'path', n.path, 'title', n.title, 'file_name', f.name,
                     'holder', coalesce(c.target_node_id, f.node_id)) order by c.position), '[]')
              from platform.citations c
              left join platform.nodes n on n.id = c.target_node_id
              left join platform.files f on f.id = c.target_file_id
             where c.org_id = ${node.org_id} and c.node_id = ${node.id} and c.state = ${of.state}) as rows,
           platform.hidden_citations(${node.id}, ${of.state}) as hidden,
           (select coalesce(json_agg(json_build_object('target_path', l.target_path, 'target_key', l.target_key)), '[]')
              from platform.links l where ${of.links} and l.org_id = ${node.org_id} and l.source_node_id = ${node.id}) as links`
  return { sources: (facts?.rows ?? []).map(citedOf), hidden: facts?.hidden ?? 0, links: facts?.links ?? [] }
}

/** Une source se lit si la page qui la porte se lit ; seule une adresse n'en a pas. Un filtre de liste compare `nodeLevels` à 1 seulement (`security-patterns.md § Droits dans le service`). */
const readsSource = (levels: ReadonlyMap<string, AccessLevel>, { columns, holder }: Pick<Cited, "columns" | "holder">): boolean => columns.url !== null || readsHolder(levels, holder)
const readsHolder = (levels: ReadonlyMap<string, AccessLevel>, holder: string | null): boolean => holder !== null && (levels.get(holder) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read

/** Les sources que le service laisse lire, sur les niveaux des pages qui les portent ; les autres rejoignent le nombre. */
export function readableSources({ sources, hidden }: CitedSources, levels: ReadonlyMap<string, AccessLevel>): CitedSources {
  const readable = sources.filter((source) => readsSource(levels, source))
  return { sources: readable, hidden: hidden + sources.length - readable.length }
}

/** Le nombre de sources publiées de ces pages que l'appelant ne lit pas : ce qu'on dit à l'auteur d'une copie. */
export async function hiddenSources(db: PlatformDb, identity: Identity, nodeIds: readonly string[]): Promise<number> {
  const ids = [...nodeIds]
  const [facts] = await inTransaction(db, "sources: hidden", (sql) => sql<{ hidden: number; holders: (string | null)[] }[]>`
    select (select coalesce(sum(platform.hidden_citations(id, 'published')), 0)::int from unnest(${ids}::uuid[]) as id) as hidden,
           (select coalesce(json_agg(coalesce(c.target_node_id, f.node_id)), '[]')
              from platform.citations c left join platform.files f on f.id = c.target_file_id
             where c.org_id = ${identity.org.id} and c.node_id = any(${ids}::uuid[]) and c.state = 'published' and c.target_url is null) as holders`)
  const holders = facts?.holders ?? []
  const levels = await nodeLevels(db, identity, [...new Set(holders.filter((id) => id !== null))])
  return (facts?.hidden ?? 0) + holders.filter((holder) => !readsHolder(levels, holder)).length
}

/** Pages par requête de `sourcesOfPages` : la base juge chaque ligne, une requête reste sous son délai. */
const PAGES_PER_READ = 200

/** Les sources publiées de ces pages que l'appelant lit, par page (`node.export_tree`) ; les autres ne se comptent pas. */
export async function sourcesOfPages(db: PlatformDb, identity: Identity, nodeIds: readonly string[]): Promise<Map<string, CitedSources["sources"]>> {
  const cited = new Map<string, CitedSources["sources"]>()
  for (let at = 0; at < nodeIds.length; at += PAGES_PER_READ) {
    const rows = await inTransaction(db, "sources: pages", (sql) => sql<(CitedRow & { page_id: string })[]>`
      select c.node_id as page_id, c.target_node_id as node_id, c.target_key as key, c.target_file_id as file_id, c.target_url as url, c.label,
             to_char(c.dated_on, 'YYYY-MM-DD') as date, n.path, n.title, f.name as file_name, coalesce(c.target_node_id, f.node_id) as holder
        from platform.citations c
        left join platform.nodes n on n.id = c.target_node_id
        left join platform.files f on f.id = c.target_file_id
       where c.org_id = ${identity.org.id} and c.node_id = any(${nodeIds.slice(at, at + PAGES_PER_READ)}::uuid[]) and c.state = 'published'
       order by c.node_id, c.position`)
    for (const row of rows) cited.set(row.page_id, [...(cited.get(row.page_id) ?? []), citedOf(row)])
  }
  const holders = [...cited.values()].flatMap((sources) => sources.flatMap(({ holder }) => (holder === null ? [] : [holder])))
  const levels = await nodeLevels(db, identity, [...new Set(holders)])
  return new Map([...cited].map(([page, sources]) => [page, readableSources({ sources, hidden: 0 }, levels).sources]))
}

/** Une entrée jugée, ou son refus : levé, ou compté par `Judge` et rendu en liste vide. */
type Judge = <T>(judge: () => T) => T[]

/** Ce que les entrées désignent, lu en une transaction, avant les droits. */
async function readFacts(db: PlatformDb, identity: Identity, request: Pick<SourcesRequest, "node" | "state" | "entries">, take: Judge) {
  const org = identity.org.id
  return inTransaction(db, "sources: targets", async (sql) => {
    const addressed = request.entries.some((entry) => entry.target.kind === "url")
    const hosts = addressed ? await orgHosts(sql, org) : new Set<string>()
    const entries = request.entries.flatMap((entry, index) => take(() => withinOrg(entry, index + 1, hosts)))
    const paths = entries.flatMap(({ target }) => (target.kind === "page" ? [target.path] : []))
    const ids = entries.flatMap(({ target }) => (target.kind === "file" ? [target.id] : []))
    const places = await nodesAt(sql, org, [...new Set(paths)])
    const files = ids.length === 0 ? [] : await sql<FileRow[]>`select id, node_id, name, status from platform.files where org_id = ${org} and id = any(${ids}::uuid[])`
    const current = request.state ? await citedByPage(sql, request.node, { state: request.state, links: false }) : { sources: [], hidden: 0 }
    return { entries, places, files: new Map(files.map((file) => [file.id, file])), current }
  })
}

type Facts = Awaited<ReturnType<typeof readFacts>>

/** La cible d'une entrée, son nom du jour et si elle peut être citée (un fichier pas encore prêt, non) ; `null` quand rien n'est à cette place. */
function targetOf(entry: SourceEntry, facts: Facts): { columns: Columns; holder: string | null; target: SourceTarget; name: string; ready: boolean } | null {
  const { target } = entry
  const none = { node_id: null, key: null, file_id: null, url: null }
  if (target.kind === "url") return { columns: { ...none, url: target.url }, holder: null, target, name: target.url, ready: true }
  if (target.kind === "file") {
    const file = facts.files.get(target.id)
    if (!file?.node_id) return null
    return { columns: { ...none, file_id: file.id }, holder: file.node_id, target, name: file.name, ready: file.status === "ready" }
  }
  const node: TargetNode | undefined = facts.places.get(target.path)?.node
  return node ? { columns: { ...none, node_id: node.id, key: target.key }, holder: node.id, target: { ...target, path: node.path }, name: node.title, ready: true } : null
}

type Named = Cited & { rank: number; remove: boolean }

/** Le jugement d'une entrée, dans l'ordre écrit ; une entrée refusée lève. */
function judging(facts: Facts, node: NodeRow, reads: (source: Pick<Cited, "columns" | "holder">) => boolean, cited: ReadonlySet<string>): (entry: SourceEntry, index: number) => Named {
  const seen = new Set<string>()
  return (entry, index) => {
    const rank = index + 1
    const found = targetOf(entry, facts)
    if (!found || !reads(found)) throw notAvailable(rank)
    const { columns, holder, target, name } = found
    const key = keyOf(columns)
    const removes = entry.remove && cited.has(key)
    if (!found.ready && !removes) throw notAvailable(rank)
    if (columns.node_id === node.id) throw refused(`Source ${rank} is the page itself.`)
    if (seen.has(key)) throw refused(`Source ${rank} is named twice.`)
    seen.add(key)
    if (entry.remove && !removes) throw notCited(rank)
    // Un libellé égal au nom du jour n'est pas gardé : une ligne recopiée ne fige pas un titre. Ce qui ne s'y voit pas en part.
    const shown = withoutInvisible(entry.label ?? "").text.trim()
    const label = shown === "" || shown === withoutInvisible(name).text.trim() ? null : shown
    if (label !== null && !entry.remove && chars(label) > LABEL_MAX) throw refused(`Source ${rank} has a label of more than ${LABEL_MAX} characters.`)
    return { columns, holder, rank, remove: entry.remove, source: { target, label, date: entry.date } }
  }
}

/** Les clés `#…` sans bloc publié, comme pour un lien ; puis les cibles que des lecteurs de la page ne lisent pas. */
async function warningsOf(db: PlatformDb, identity: Identity, node: NodeRow, set: readonly Named[]): Promise<string[]> {
  const keyed = set.flatMap(({ columns, rank, source }) => (columns.node_id !== null && columns.key !== null && source.target.kind === "page" ? [{ id: columns.node_id, key: columns.key, path: source.target.path, rank }] : []))
  const blocks = await publishedRefs(db, identity, [...new Set(keyed.map(({ id }) => id))])
  const missing = keyed.filter(({ id, key }) => !("block" in resolveBlockRef(blocks.get(id) ?? [], key)))
  const holders = [...new Set(set.flatMap(({ holder }) => (holder === null ? [] : [holder])))]
  const readers = holders.length === 0 ? new Map<string, Set<string>>() : await nodesReaders(db, identity, [node.id, ...holders])
  const readByAll = (holder: string) => [...(readers.get(node.id) ?? [])].every((person) => readers.get(holder)?.has(person))
  const ranks = set.filter(({ holder }) => holder !== null && !readByAll(holder)).map(({ rank }) => rank)
  const subject = ranks.length === 1 ? "it" : "them"
  return [
    ...(ranks.length > 0 ? [`${plural(ranks.length, "source")} ${ranks.join(", ")}: not everyone who reads this page can read ${subject}; they will see that a source exists, not which one`] : []),
    ...missing.map(({ rank, path, key }) => `source ${rank}: ${path} has no block « ${key} »`),
  ]
}

/** `left` : le mode tolérant d'un import, et le nombre d'entrées déjà laissées à la lecture ; absent, chaque refus arrête l'écriture. */
type SourcesRequest = { node: NodeRow; state: "published" | "draft" | null; entries: readonly SourceEntry[]; left?: number }

/**
 * Les entrées de `sources:` prêtes à écrire, ou le refus de la première qui ne peut l'être, avant toute écriture ; en mode
 * tolérant, une entrée refusée est laissée et comptée. `state` : l'état dont part l'écriture, `null` pour une page neuve. Les droits se jugent ici d'abord, sur toutes les pages en un lot
 * (`nodeLevels`), puis par la base (`saveSources`).
 */
export async function prepareSources(db: PlatformDb, identity: Identity, request: SourcesRequest): Promise<PreparedSources> {
  const { node } = request
  const tolerant = request.left !== undefined
  let left = request.left ?? 0
  const take: Judge = (judge) => {
    try {
      return [judge()]
    } catch (error) {
      if (!tolerant || !isPlatformError(error)) throw error
      left++
      return []
    }
  }
  const facts = await readFacts(db, identity, request, take)
  const holders = [...[...facts.places.values()].map((place) => place.node.id), ...[...facts.files.values()].map((file) => file.node_id), ...facts.current.sources.map((row) => row.holder)]
  const levels = await nodeLevels(db, identity, [...new Set(holders.filter((id) => id !== null))])
  const reads = (source: Pick<Cited, "columns" | "holder">) => readsSource(levels, source)
  const { sources: current, hidden } = readableSources(facts.current, levels)
  const cited = new Set(current.map((row) => keyOf(row.columns)))
  const judge = judging(facts, node, reads, cited)
  const named = new Map(facts.entries.flatMap((entry, index) => take(() => judge(entry, index))).map((entry) => [keyOf(entry.columns), entry]))
  const isNew = (entry: Named) => !cited.has(keyOf(entry.columns))
  const remove = [...named.values()].filter((entry) => entry.remove)
  const asked = [...named.values()].filter((entry) => !entry.remove)
  const room = Math.max(0, SOURCES_MAX - (current.length + hidden - remove.length))
  const over = asked.filter(isNew).slice(room)
  if (over.length > 0 && !tolerant) throw tooMany(SOURCES_MAX + over.length, hidden)
  left += over.length
  const set = asked.filter((entry) => !over.includes(entry))
  const added = set.filter(isNew).length

  const before: Record<"updated" | "removed" | "kept", string[]> = { updated: [], removed: [], kept: [] }
  for (const { columns, label, source } of current) {
    const entry = named.get(keyOf(columns))
    const changed = entry && (entry.source.label !== label || entry.source.date !== source.date)
    before[entry?.remove ? "removed" : changed ? "updated" : "kept"].push(renderSource(source))
  }
  return {
    set: set.map(({ columns, source }) => given({ ...columns, label: source.label, dated_on: source.date })),
    remove: remove.map(({ columns }) => given(columns)),
    ranks: [...set, ...remove].map(({ rank }) => rank),
    change: { added, ...before, notAccessible: hidden, left, warnings: await warningsOf(db, identity, node, set) },
  }
}

/**
 * Un refus de `set_citations` dans les phrases du service, au rang que l'auteur a écrit ; toute autre erreur telle quelle,
 * que `saveDraft` traduit. `23503` : une cible purgée pendant l'écriture, que le détail de l'erreur nomme.
 */
function databaseRefusal(error: { code?: string; message?: string; detail?: string }, sources: PreparedSources): unknown {
  if (error.code === "23503") {
    const targets = sources.set.map((entry) => entry.node_id ?? entry.file_id)
    const at = targets.findIndex((id) => id !== undefined && error.detail?.includes(id))
    return notAvailable(sources.ranks[at === -1 ? targets.findIndex((id) => id !== undefined) : at] ?? 1)
  }
  if (error.code !== "22023") return error
  const message = error.message ?? ""
  const count = /would have (\d+), (\d+) of them/.exec(message)
  if (count) return tooMany(Number(count[1]), Number(count[2]))
  const rank = sources.ranks[Number(/^source (\d+) is /.exec(message)?.[1]) - 1]
  if (rank === undefined) return error
  return message.endsWith("is not cited by this page") ? notCited(rank) : notAvailable(rank)
}

/** Pose et retire les sources dans le brouillon ouvert, dans la transaction de l'écriture ; rend le tampon que la publication compare. */
export async function saveSources(sql: Tx, node: { id: string }, sources: PreparedSources): Promise<string> {
  // Le tampon en texte : une `Date` perdrait ses microsecondes.
  const [row] = await sql<{ stamp: string }[]>`
    select to_json(platform.set_citations(${node.id}, ${sql.json(sources.set)}, ${sql.json(sources.remove)})) #>> '{}' as stamp`.catch((error: { code?: string }) => {
    throw databaseRefusal(error, sources)
  })
  if (!row) throw new PlatformError("internal", "Internal error.")
  return row.stamp
}

/** « sources: 1 added, 1 updated (was …), 1 removed (…), kept: …, 1 not accessible to you » : le fragment de la réponse de `write`. */
export function sourcesFragment({ added, updated, removed, kept, notAccessible, left }: SourcesChange): string {
  const parts = [
    ...(added > 0 ? [`${added} added`] : []),
    ...(updated.length > 0 ? [`${updated.length} updated (was ${updated.join(" · ")})`] : []),
    ...(removed.length > 0 ? [`${removed.length} removed (${removed.join(" · ")})`] : []),
    ...(kept.length > 0 ? [`kept: ${kept.join(" · ")}`] : []),
    ...(notAccessible > 0 ? [`${notAccessible} not accessible to you`] : []),
    ...(left > 0 ? [`${left} left out`] : []),
  ]
  return `sources: ${parts.join(", ")}`
}
