// Blocs « Contexte » de `context` (E03-S08, AC1, AC9, AC12, AC13 ; P39, ADR-011 § 1, § 5, § 6) : les
// nœuds `context` de Tout le monde, de Perso, puis des équipes par nom (E05-S13), chacun
// servi par ses blocs publiés — le rendu de `read` (`renderBlocks` de M05), un niveau de titre plus
// bas, un bloc `reference` par sa ligne résolue (E03-S07) —, puis ses sous-pages et tableaux en lignes
// d'index, jamais leur corps (ses liens titrés dans le texte depuis le 2026-12-14). Le service filtre (H123) : Contextes et enfants
// par leurs niveaux calculés en un lot, cibles des liens par `resolveTargets` ; une lecture par étape
// pour tous les Contextes, jamais une par Contexte. Sans lui, le contenu de l'organisation, de Perso et
// des équipes n'est plus servi (le guide ne l'est plus, P39).
//
// Repris d'oto-frontend (`src/components/contexte/contenus-lies.tsx` l. 17-56) : ce qui est rangé dans
// la page d'abord, puis ce qu'elle cite ailleurs, et « cité n'est pas injecté » (une ligne : chemin,
// titre, résumé). Retiré : l'écran, le mode d'injection par contenu (les sous-pages aussi en lignes).
//
// E05-S12 (D109, D110 b) : une partie par Contexte attendu, toujours servie — son en-tête, sa ligne de faits
// (organisation, personne, équipe) et les connecteurs, puis le corps du Contexte quand il y en a un ;
// procédures comprises dans ses enfants listés. Repris de la maquette (l. 108-135) : les faits des blocs
// personne, organisation et équipe ; retirés : leurs en-têtes et la phrase « sans équipe ».
//
// 2026-10-20 : une personne de plus de trois équipes reçoit en entier les trois Contextes d'équipe les plus proches de
// sa demande (`fullTeamContexts`, mots en commun comme `wordsInCommon` du routage) ; les autres gardent leur tête et
// une ligne, leur résumé et comment les lire. Sans elle, dix Contextes d'équipe servis entiers, par nom, remplissaient le
// budget et les derniers étaient coupés quelle que soit la demande.
//
// 2026-12-14 (décidé par JB, après mesure sur une organisation réelle) : plus de liste « Linked pages: » ; un lien nu du
// texte (`[[chemin]]`) est servi avec le titre de sa cible (`titledLinks`), une seule source, le texte. Le choix des
// trois équipes lit le titre du Contexte, son texte et les titres de ses enfants (`subject`), jamais ses pages liées ;
// sans demande aussi, trois Contextes d'équipe au plus sont servis en entier. Sans elle, les pages liées pesaient 29 %
// du contexte sans demande, et le choix des équipes servies en entier lisait des listes qui n'étaient pas les siennes.
import { CONTEXT_INDEX, NODE_PATH_PATTERN, orderBlocks, renderBlocks } from "../../../schemas"
import { closesFence, linksIn, openingFence, type Fence } from "../../../schemas/link-syntax"
import { ACCESS_LEVELS, nodeLevels, type AccessLevel } from "../../access"
import type { PlatformDb } from "../../db"
import { inTransaction } from "../../errors"
import type { Identity } from "../../identity"
import { clip } from "../../journal"
import type { DocBlock } from "../../nodes/document"
import { resolveTargets, targetKey, type TargetResolution } from "../../nodes/link-resolution"
import { contextReference, extractReferences, referenceLines, resolvedReferences, type ReferenceBlock } from "../../nodes/references"
import { BLOCK_SQL_COLUMNS, docBlock } from "../../nodes/store"
import { wordsInCommon } from "../../routing"
import { teamContextPath } from "../../team-folder"
import { readRest, type ContextBlock } from "../engine"

/** Lignes de la liste des enfants d'un Contexte (AC12) ; au-delà, son pointeur le dit (E11-S03, AC-b2). */
const CONTEXT_LIST_MAX = 20

/**
 * Les lignes de faits des parties (E05-S12, AC-1, AC-2) : celle de l'organisation, celle de la personne, une
 * par équipe dans l'ordre d'`identity.teams`, et les lignes des connecteurs (en-tête compris, vide sans
 * connecteur actif) : celles de chaque équipe qui a un compte (`teamConnectors`, dans l'ordre des équipes)
 * et celles de Tout le monde (`connectors`, E05-S13, fiche D128).
 */
export type PartFacts = {
  everyone: string
  private: string
  teams: readonly string[]
  teamConnectors: readonly (readonly string[])[]
  connectors: readonly string[]
}

/**
 * Une partie attendue pour la personne : son nom au rapport, le chemin de son Contexte (`null` : jamais
 * cherché, un Privé sans `handle`), son en-tête et ses lignes de faits.
 */
type ContextPath = { name: string; path: string | null; header: string; facts: (facts: PartFacts) => readonly string[] }

/**
 * Le corps rendu d'un Contexte servi : ses blocs, puis la liste de ses enfants ; `listsCut` : liste arrêtée à 20 lignes ;
 * `summary` : le résumé du nœud, sinon la première phrase de son texte, la ligne d'un Contexte servi en résumé ;
 * `subject` : ce que lit le choix des équipes servies en entier (`closeness`) : le titre du Contexte, son texte tel
 * qu'écrit (sans les titres ajoutés à ses liens) et les titres de ses enfants ; absent, rien n'est en commun.
 */
export type ContextBody = { text: string; listsCut: boolean; summary?: string; subject?: string }

/** Contextes d'équipe servis en entier au plus (décidé par JB le 20/10/2026 ; sans demande aussi depuis le 14/12/2026) ; Tout le monde et Privé s'y ajoutent toujours. */
export const FULL_TEAM_CONTEXTS = 3

/** La ligne d'un Contexte d'équipe servi en résumé pour une demande, avant le pointeur vers `read`. */
const CONDENSED = "Summarised here: other team contexts are closer to this request. Read it in full with"

/** La même ligne sans demande (2026-12-14) : les équipes servies en entier sont celles que la personne mène. */
const CONDENSED_WITHOUT_REQUEST = "Summarised here: only three team contexts are served in full without a request. Read it in full with"

/** La barre oblique inverse : dans une ligne de tableau, le libellé d'un lien se sépare par `\|` (`parseLink`). */
const BACKSLASH = String.fromCharCode(92)

/** Un résumé servi au plus de cette longueur, « … » compris (`servedSentence` ; 200 jusqu'à l'AC9 bis). */
const SUMMARY_MAX = 160

/** Une ligne d'index d'un Contexte : sous-page, tableau, procédure ou page liée (« cité n'est pas injecté »). */
type IndexNode = { path: string; title: string; summary: string }

type ContextNode = { id: string; path: string; title: string; summary: string | null }
type ChildRow = IndexNode & { id: string; parent_id: string | null }
type LinkRow = { source_node_id: string; target_path: string }
/** Un bloc publié d'un Contexte : les colonnes de `docBlock`, plus le nœud (les blocs de tous les Contextes se lisent ensemble). */
type ContextBlockRow = Parameters<typeof docBlock>[0] & { node_id: string }

/** Ce qui est lu pour tous les Contextes à la fois, puis rendu Contexte par Contexte. */
type ContextReads = {
  documents: Map<string, DocBlock[]>
  references: Map<string, ReferenceBlock[]>
  children: ChildRow[]
  links: LinkRow[]
  byTarget: Map<string, TargetResolution>
  published: Set<string>
  prefix: string
}

/** Un chemin hors du format H51 n'est jamais cherché. */
function searchable(path: string): string | null {
  return NODE_PATH_PATTERN.test(path) ? path : null
}

/**
 * Les parties de la personne, dans l'ordre de P39 (N10, HN-E05S12-2) : Tout le monde, Privé, puis chaque
 * équipe de l'identité, par nom (E05-S13, fiche D128) ; les chemins mêmes que reconnaît
 * `platform.is_context_path` (E01-S04). Les connecteurs d'une équipe qui a un compte suivent ses faits ; ceux
 * dont aucune équipe de la personne n'a de compte suivent les faits de l'organisation (D128). Un Privé sans
 * `handle` est servi sans chemin (AC-3).
 */
function contextPaths(identity: Identity): ContextPath[] {
  const handle = identity.member.profile.handle
  const personal = handle ? `private/${handle}/contexte` : null
  return [
    { name: "contexte", path: "contexte", header: "everyone", facts: (facts) => [facts.everyone, ...facts.connectors] },
    { name: personal ?? "private", path: personal && searchable(personal), header: "you only", facts: (facts) => [facts.private] },
    ...identity.teams.map((team, index): ContextPath => ({
      name: teamContextPath(team),
      path: searchable(teamContextPath(team)),
      header: `team ${team.name}`,
      facts: (facts) => [facts.teams[index], ...(facts.teamConnectors[index] ?? [])],
    })),
  ]
}

/**
 * Les chemins des Contextes attendus pour la personne, dans l'ordre des parties (E11-S03, AC-a1) : ceux que
 * `context` cherche, donc ceux que garde son code `ctx` (`server/ctx.ts`). Un Privé sans `handle` n'en a pas.
 */
export function expectedContextPaths(identity: Identity): string[] {
  return contextPaths(identity).flatMap((entry) => (entry.path ? [entry.path] : []))
}

function headerOf(entry: ContextPath): string {
  return `## Context: ${entry.header}${entry.path ? ` (${entry.path})` : ""}`
}

/** L'ordre des chemins des lignes d'index ; aussi des procédures utiles et des documents récents à égalité. */
export function byPath(a: { path: string }, b: { path: string }): number {
  if (a.path === b.path) return 0
  return a.path < b.path ? -1 : 1
}

function readable(levels: ReadonlyMap<string, AccessLevel>, id: string): boolean {
  // Un filtre de liste compare `nodeLevels` à 1 seulement (`security-patterns.md § Droits dans le service`).
  return (levels.get(id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read
}

/**
 * Le corps d'un Contexte (AC1, AC12) : son rendu, puis, après une ligne vide, ses sous-pages, tableaux et
 * procédures (« Pages, tables and procedures here: », D110 b), 20 lignes au plus, une liste vide sans titre. Ses
 * pages liées ne sont plus listées (2026-12-14) : leurs titres sont dans le texte (`titledLinks`).
 */
export function contextBody(input: { markdown: string; children: readonly IndexNode[] }): ContextBody {
  const { item, separator } = CONTEXT_INDEX
  const line = (node: IndexNode) => `${item}${node.path}${separator}${node.title}${separator}${servedSentence(node.summary)}`
  const children = input.children.slice(0, CONTEXT_LIST_MAX)
  const list = children.length > 0 ? [CONTEXT_INDEX.children, ...children.map(line)].join("\n") : ""
  return {
    text: [input.markdown, list].filter((part) => part !== "").join("\n\n"),
    listsCut: children.length < input.children.length,
  }
}

/** Un titre en libellé de lien : sans ce qui fermerait le lien ou couperait sa ligne (`]`, `|`, barre oblique inverse, sauts de ligne). */
function linkLabel(title: string | undefined): string {
  return (title ?? "").split(BACKSLASH).join(" ").replace(/[\]|]/g, " ").replace(/\s+/g, " ").trim()
}

/** Une ligne hors clôture de code : chaque lien nu vers une page (`[[chemin]]`, ni clé ni `|`) prend le titre de sa cible. */
function titledLine(line: string, titleOf: (path: string) => string | undefined): string {
  const bar = line.trimStart().startsWith("|") ? `${BACKSLASH}|` : "|"
  let served = ""
  let at = 0
  for (const found of linksIn(line)) {
    if (!found.link || found.link.key !== null || found.raw.includes("|")) continue
    const label = linkLabel(titleOf(found.link.path))
    if (label === "") continue
    served += `${line.slice(at, found.end - 2)}${bar}${label}]]`
    at = found.end
  }
  return served + line.slice(at)
}

/**
 * Le texte servi d'un Contexte, ses liens nus titrés (2026-12-14, décidé par JB) : `[[chemin]]` devient
 * `[[chemin|<titre de la cible>]]` quand `titleOf` connaît la cible (trouvée, publiée, lisible par la personne) ; un lien
 * qui a un libellé, une clé (`#`), une cible inconnue, et tout ce qui est dans du code (en ligne ou en clôture) restent tels
 * quels. Sans lui, l'assistant ne voit d'une page liée que son chemin, la liste « Linked pages: » étant retirée.
 */
export function titledLinks(markdown: string, titleOf: (path: string) => string | undefined): string {
  let fence: Fence | null = null
  return markdown
    .split("\n")
    .map((line) => {
      if (fence !== null) {
        if (closesFence(line, fence)) fence = null
        return line
      }
      fence = openingFence(line, 3)
      return fence === null ? titledLine(line, titleOf) : line
    })
    .join("\n")
}

/**
 * La partie d'un Contexte (E05-S12, AC-1 à AC-4) : sa tête — en-tête, ligne de faits, connecteurs —, puis le
 * corps de son Contexte (`body`), ou la ligne qui dit qu'il n'a pas été lu (`notLoaded`), ou rien (absent,
 * jamais publié, illisible, vide). Le corps est servi entier : seul le plafond de `renderContext` le coupe
 * (E11-S03, AC-b1, AC-b4). Ses listes arrêtées à 20 lignes (N20), il finit par le pointeur qui le dit (AC-b2)
 * et la partie compte `cut`. `path` au rapport seulement quand le corps est servi (AC-4).
 */
function partBlock(entry: ContextPath, factLines: readonly string[], prefix: string, content: { body?: ContextBody; notLoaded?: boolean; condensed?: string }): ContextBlock {
  const head = [headerOf(entry), ...factLines].join("\n")
  const part = { name: entry.name, head: head.length }
  const { body } = content
  if (content.notLoaded && entry.path) return { ...part, text: `${head}\n${CONTEXT_INDEX.notLoaded}${prefix}_read {"path": "${entry.path}"}.` }
  if (!body || body.text === "" || !entry.path) return { ...part, text: head }
  if (content.condensed) return { ...part, text: `${head}\n${[body.summary, content.condensed, `${prefix}_read {"path": "${entry.path}"}.`].filter(Boolean).join(" ")}` }
  if (!body.listsCut) return { ...part, text: `${head}\n${body.text}`, path: entry.path }
  const pointer = `${CONTEXT_INDEX.listsStopped}${CONTEXT_LIST_MAX} entries are listed. ${readRest(prefix, entry.path)}`
  return { ...part, text: `${head}\n${body.text}\n${pointer}`, path: entry.path, cut: true }
}

/**
 * Les mots de la demande dans le nom d'une équipe et le sujet de son Contexte (`subject` : son titre, son texte, les titres
 * de ses enfants ; ni ses pages liées, ni les résumés, depuis le 2026-12-14).
 */
function closeness(phrase: string | undefined, name: string, body: ContextBody | undefined): number {
  return phrase === undefined ? 0 : wordsInCommon(phrase, { title: name, summary: body?.subject ?? "" }).length
}

/**
 * Les chemins des Contextes d'équipe servis en entier : tous jusqu'à trois équipes ; au-delà, les trois les plus proches
 * de la demande (mots en commun), puis ceux qui ont un corps, puis les équipes que la personne mène, puis l'ordre des
 * parties (par nom). Sans demande (2026-12-14, décidé par JB), le même plafond et le même ordre, tous les scores nuls :
 * les équipes qui ont un Contexte publié, celles que la personne mène d'abord, puis l'ordre des parties (une équipe menée
 * sans Contexte publié ne prend pas une place servie en entier).
 */
export function fullTeamContexts(identity: Identity, bodies: ReadonlyMap<string, ContextBody>, phrase?: string): Set<string> {
  const teams = identity.teams.map((team, rank) => {
    const path = teamContextPath(team)
    const body = bodies.get(path)
    return { path, rank, lead: team.role === "lead", hasBody: Boolean(body?.text), score: closeness(phrase, team.name, body) }
  })
  if (teams.length <= FULL_TEAM_CONTEXTS) return new Set(teams.map((team) => team.path))
  const ranked = [...teams].sort((a, b) => b.score - a.score || Number(b.hasBody) - Number(a.hasBody) || Number(b.lead) - Number(a.lead) || a.rank - b.rank)
  return new Set(ranked.slice(0, FULL_TEAM_CONTEXTS).map((team) => team.path))
}

/**
 * Les trois Contextes d'équipe les plus lourds (texte servi en entier, le plus long d'abord, puis l'ordre des parties) :
 * le vrai pire cas d'une demande, que mesure la jauge du budget (2026-12-14). Tous jusqu'à trois équipes.
 */
export function heaviestTeamContexts(identity: Identity, bodies: ReadonlyMap<string, ContextBody>): Set<string> {
  const teams = identity.teams.map((team, rank) => {
    const path = teamContextPath(team)
    return { path, rank, chars: bodies.get(path)?.text.length ?? 0 }
  })
  const ranked = [...teams].sort((a, b) => b.chars - a.chars || a.rank - b.rank)
  return new Set(ranked.slice(0, FULL_TEAM_CONTEXTS).map((team) => team.path))
}

/**
 * Les parties de la personne (E05-S12, AC-1 à AC-4), dans l'ordre de `contextPaths`, chacune servie même
 * quand son Contexte manque : `bodies` = les corps lus par `contextBodies`, par chemin ; `null` quand leur
 * lecture a échoué (AC13) : chaque Contexte cherché dit alors de le lire par `read`. Au-delà de trois équipes, celles
 * que `fullTeamContexts` ne retient pas pour `phrase` gardent leur tête et une ligne (2026-10-20 ; sans demande aussi
 * depuis le 2026-12-14).
 */
export function contextParts(identity: Identity, facts: PartFacts, bodies: ReadonlyMap<string, ContextBody> | null, phrase?: string): ContextBlock[] {
  const full = bodies === null ? null : fullTeamContexts(identity, bodies, phrase)
  return partsServing(identity, facts, bodies, { full, condensed: phrase === undefined ? CONDENSED_WITHOUT_REQUEST : CONDENSED })
}

/**
 * Les parties du vrai pire cas d'une demande (2026-12-14, la jauge du budget) : les trois Contextes d'équipe les plus lourds
 * en entier (`heaviestTeamContexts`), les autres en résumé, comme pour une demande.
 */
export function worstCaseParts(identity: Identity, facts: PartFacts, bodies: ReadonlyMap<string, ContextBody>): ContextBlock[] {
  return partsServing(identity, facts, bodies, { full: heaviestTeamContexts(identity, bodies), condensed: CONDENSED })
}

/** Les parties, les Contextes d'équipe hors de `full` servis en résumé, finis par la ligne `condensed`. */
function partsServing(
  identity: Identity,
  facts: PartFacts,
  bodies: ReadonlyMap<string, ContextBody> | null,
  choice: { full: ReadonlySet<string> | null; condensed: string },
): ContextBlock[] {
  const teamPaths = new Set(identity.teams.map(teamContextPath))
  const { full: served, condensed: line } = choice
  return contextPaths(identity).map((entry) => {
    if (bodies === null) return partBlock(entry, entry.facts(facts), identity.org.prefix, { notLoaded: true })
    const condensed = entry.path !== null && teamPaths.has(entry.path) && !served?.has(entry.path)
    return partBlock(entry, entry.facts(facts), identity.org.prefix, { body: entry.path ? bodies.get(entry.path) : undefined, condensed: condensed ? line : undefined })
  })
}

/** La ligne d'un Contexte changé qui n'a plus de corps servi : retiré, dépublié, vidé ou devenu illisible (E11-S19). */
export const CONTEXT_GONE = "Nothing is served here any more: this context was removed, emptied or unpublished."

/**
 * Les parties des Contextes changés depuis un code `ctx` (E11-S19, AC-b1, AC-c2, HN-E11S19-3), dans l'ordre des
 * parties : l'en-tête et le corps servis maintenant, comme `contextParts`, sans les lignes de faits, qui ne périment
 * pas le code ; un Contexte sans corps a son en-tête et `CONTEXT_GONE`. `changed` : des chemins attendus.
 */
export function changedContextParts(identity: Identity, bodies: ReadonlyMap<string, ContextBody>, changed: readonly string[]): ContextBlock[] {
  return contextPaths(identity).flatMap((entry) => {
    if (!entry.path || !changed.includes(entry.path)) return []
    const body = bodies.get(entry.path)
    if (!body || body.text === "") return [{ name: entry.name, text: `${headerOf(entry)}\n${CONTEXT_GONE}` }]
    return [partBlock(entry, [], identity.org.prefix, { body })]
  })
}

/**
 * Les nœuds Contexte attendus, de genre `context` et publiés (révision ≥ 1 : le brouillon d'un Contexte
 * n'est jamais servi), que la personne lit : niveaux calculés en un lot, après la transaction, niveau 0
 * retiré (H123).
 */
async function readableContexts(db: PlatformDb, identity: Identity, expected: readonly string[]): Promise<ContextNode[]> {
  const nodes = await inTransaction(
    db,
    "context: contexts",
    (sql) => sql<ContextNode[]>`
      select id, path, title, summary from platform.nodes
       where org_id = ${identity.org.id} and kind = 'context' and status = 'published' and revision >= 1
         and path = any(${expected})`,
  )
  const levels = await nodeLevels(db, identity, nodes.map((node) => node.id))
  return nodes.filter((node) => readable(levels, node.id))
}

/**
 * Ce que portent les Contextes lisibles, en une transaction, une lecture pour tous : leurs blocs publiés,
 * leurs enfants publiés (pages, tableaux et procédures, D110 b) et leurs liens sortants.
 */
async function contextRows(db: PlatformDb, identity: Identity, ids: readonly string[]): Promise<[ContextBlockRow[], ChildRow[], LinkRow[]]> {
  const org = identity.org.id
  return inTransaction(db, "context: context blocks, children and links", (sql) =>
    Promise.all([
      sql<ContextBlockRow[]>`
        select node_id, ${sql(BLOCK_SQL_COLUMNS)} from platform.blocks
         where org_id = ${org} and state = 'published' and node_id = any(${ids})`,
      sql<ChildRow[]>`
        select id, parent_id, path, title, summary from platform.nodes
         where org_id = ${org} and status = 'published' and kind in ('page', 'table', 'procedure') and parent_id = any(${ids})`,
      sql<LinkRow[]>`
        select source_node_id, target_path from platform.links
         where org_id = ${org} and source_node_id = any(${ids})`,
    ]),
  )
}

/** Les enfants des Contextes que la personne lit (second lot de niveaux, avant la borne de 20). */
async function readableChildren(db: PlatformDb, identity: Identity, rows: readonly ChildRow[]): Promise<ChildRow[]> {
  const levels = await nodeLevels(db, identity, rows.map((row) => row.id))
  return rows.filter((row) => readable(levels, row.id))
}

/**
 * Les cibles des liens et des blocs `reference`, relues pour la personne en un appel à `resolveTargets`
 * (E03-S07 : le nœud au chemin, sinon celui dont c'est un ancien chemin ; niveau 0 = sans cible), et
 * celles des nœuds trouvés qui sont publiés (N9), en une lecture, aucune sans nœud trouvé.
 */
async function resolvedTargets(db: PlatformDb, identity: Identity, paths: readonly string[]): Promise<Pick<ContextReads, "byTarget" | "published">> {
  const resolved = await resolveTargets(db, identity, [...new Set(paths)].map((path) => ({ path, key: null })))
  const found = [...new Set(resolved.flatMap((target) => (target.node ? [target.node.id] : [])))]
  const published =
    found.length === 0
      ? []
      : await inTransaction(
          db,
          "context: linked pages",
          (sql) => sql<{ id: string }[]>`
            select id from platform.nodes where org_id = ${identity.org.id} and status = 'published' and id = any(${found})`,
        )
  return { byTarget: new Map(resolved.map((target) => [targetKey(target), target])), published: new Set(published.map((row) => row.id)) }
}

/** Le titre d'une cible de lien d'un Contexte : trouvée, publiée et lisible (`resolvedTargets`), sinon rien. */
function linkTitle(reads: ContextReads, path: string): string | undefined {
  const target = reads.byTarget.get(targetKey({ path, key: null }))?.node
  return target && reads.published.has(target.id) ? target.title : undefined
}

function renderContextNode(node: ContextNode, reads: ContextReads): ContextBody {
  const lines = referenceLines(resolvedReferences(reads.references.get(node.id) ?? [], reads.byTarget, reads.prefix))
  const markdown = renderBlocks(reads.documents.get(node.id) ?? [], { headingBase: 3, reference: contextReference(lines) })
  const children = reads.children.filter((child) => child.parent_id === node.id).sort(byPath)
  const body = contextBody({ markdown: titledLinks(markdown, (path) => linkTitle(reads, path)), children })
  const subject = [node.title, markdown, ...children.map((child) => child.title)].join("\n")
  return { ...body, summary: (node.summary ?? "").trim() || firstSentence(markdown), subject }
}

/** La première phrase du texte d'un Contexte : la première ligne de prose (ni titre, ni liste, ni tableau, ni citation), coupée comme un résumé servi. */
function firstSentence(markdown: string): string {
  return servedSentence(markdown.split("\n").map((text) => text.trim()).find((text) => text !== "" && !/^[#>|`*-]|^\d+\./.test(text)) ?? "")
}

/**
 * Un résumé tel que `context` le sert (AC9 bis) : sa première phrase, `SUMMARY_MAX` caractères au plus, « … » compris,
 * coupée à un mot ; `read` sert le résumé entier. Lu par les lignes des procédures proches (`code.ts`), des contenus
 * proches (`related.ts`) et des enfants d'un Contexte : une seule coupe pour tous.
 */
export function servedSentence(text: string): string {
  const line = text.trim()
  const end = line.search(/[.!?](\s|$)/)
  const sentence = end >= 0 ? line.slice(0, end + 1) : line
  if (sentence.length <= SUMMARY_MAX) return sentence
  const cut = clip(sentence, SUMMARY_MAX - 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))}…`
}

/**
 * Les corps des Contextes de la personne (AC1, AC12), par chemin : les nœuds et leurs niveaux, puis en une
 * transaction leurs blocs publiés, leurs enfants et leurs liens sortants, puis les niveaux des enfants, puis
 * les cibles des liens et des blocs `reference` ; une lecture par étape pour tous les Contextes. Un Contexte
 * absent, jamais publié ou illisible n'a pas de corps. Une panne lève : `contextParts` reçoit alors `null`
 * (AC13). `paths` (E11-S19) : les seuls Contextes changés, lus pour un refus `ctx_stale` ou un `context` léger.
 */
export async function contextBodies(db: PlatformDb, identity: Identity, paths: readonly string[] = expectedContextPaths(identity)): Promise<Map<string, ContextBody>> {
  const nodes = await readableContexts(db, identity, paths)
  if (nodes.length === 0) return new Map()
  const ids = nodes.map((node) => node.id)
  const [blockRows, childRows, links] = await contextRows(db, identity, ids)
  const children = await readableChildren(db, identity, childRows)
  const documents = new Map(ids.map((id) => [id, orderBlocks(blockRows.filter((row) => row.node_id === id).map(docBlock))]))
  const references = new Map(ids.map((id) => [id, extractReferences(documents.get(id) ?? [])]))
  const cited = [...references.values()].flat().map((reference) => reference.path)
  const targets = await resolvedTargets(db, identity, [...links.map((link) => link.target_path), ...cited])
  const reads: ContextReads = { documents, references, children, links, ...targets, prefix: identity.org.prefix }
  return new Map(nodes.map((node) => [node.path, renderContextNode(node, reads)]))
}
