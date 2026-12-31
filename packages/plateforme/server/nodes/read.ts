// `read` (E03-S03, AC4 à AC18) et le nœud complet des écrans (`loadNode`, AC35) : les blocs rendus en
// markdown par M05, en-tête, plan, section, écart depuis une révision, brouillon, références courtes,
// contrat d'une fonction, curseur au-delà de 45 000 caractères. Le niveau vient de `findNode`
// (`access.ts`) ; le brouillon ne se lit qu'à partir du niveau 2, décidé avant sa lecture (H123, N35).
// Les fils de commentaires ouverts du nœud suivent le corps d'une lecture entière (`comments/served.ts`).
// Sans lui, rien ne se lit.
import { type CommentThreadView, type NodeView, type OriginView, type ReadNodeInput } from "../../schemas"
import { ACCESS_LEVELS, describeOwner, type AccessLevel } from "../access"
import { getContract, renderContract } from "../catalog/contracts"
import { orgAssistantFunctions, readFunctionCatalog } from "../catalog/org-catalog"
import { catalogNames, describeFunction, findFunction, isActive, looksLikeFunction } from "../catalog/registry"
import type { HostViewer } from "../host-api/visibility"
import { recordAssistantReads } from "../comments/assistant-reads"
import { blockRefs, bodyWithComments, commentsLine, threadsEndingIn, waitingCount } from "../comments/served"
import { openThreads } from "../comments/threads"
import { loadOpenConnectors } from "../connectors/activations"
import type { Json } from "../database"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import { FUNCTIONS_PATH } from "../find"
import { helpGuide, HELP_PATH } from "../help"
import type { Identity } from "../identity"
import { readJournal } from "../journal-model"
import { JOURNAL_PATH } from "../../schemas/journal"
import { countRows } from "../tables/rows"
import { tableReadBody } from "../tables/schema"
import type { ToolOutput } from "../tool-output"
import { blockViews } from "./document"
import { sharedWith, type SharedWith } from "./exposure"
import { OUTLINE_DATA_MAX, REFERENCES_DATA_MAX, REVISIONS_LISTED } from "./limits"
import { linkHeader } from "./link-lines"
import { checkNodePath, findTarget, movedNotice, nodeTarget, unknownScreenPath, type FoundNode, type NodeRow, type NodeTarget } from "./lookup"
import { serveBody, type Served } from "./read-body"
import { checkFileModes, fileRouteOf, readFileAlone, readNodeFile } from "./read-file"
import { originData, originLine, ownerAndOrigin } from "./origins"
import { headerLines, outlineOf, pendingOf, type Version } from "./read-format"
import { checkCursor, pageOf } from "./read-pages"
import { withPageView } from "./read-view"
import { withCurrentLinks } from "./current-links"
import { readReference, referenceLines, resolveReferences, type ResolvedReference } from "./references"
import { draftSavedAt, loadBlocks, loadDraft, snapshotBlocks, type DraftRow } from "./store"
import { familyOf, kindOf, memberNames, ownerOf, ownerTexts, ownerView, statusOf, teamOf, type Family } from "./view"

/**
 * Le contrat d'une fonction active : ses connecteurs actifs relus à l'appel (AC16, E04-S01 N9). Un nom
 * absent du catalogue est d'abord cherché parmi les contrats non appelables (`write.procedure`, E03-S06).
 */
async function readFunction(db: PlatformDb, identity: Identity, name: string): Promise<ToolOutput> {
  const prefix = identity.org.prefix
  const fn = findFunction(await orgAssistantFunctions(db, identity, [name]), name)
  const contract = fn ? null : getContract(name)
  if (contract) return { ...renderContract(contract, prefix), nextActions: [`${prefix}_write`], target: contract.name }
  if (!fn || !isActive(fn, await loadOpenConnectors(db, identity.org.id))) {
    throw new PlatformError("not_found", `Unknown function ${name}. Use ${prefix}_find with type function.`)
  }
  const { text, data } = describeFunction(fn, prefix)
  return { text, data, nextActions: [`${prefix}_call`], target: fn.name }
}

function checkRequest(input: ReadNodeInput): void {
  const modes = [input.section !== undefined, input.outline === true, input.since_revision !== undefined].filter(Boolean)
  // `file` (E10-S02, AC-d2) : le texte d'un fichier seul, ou l'une de ses parties par `section` ; sans plan, écart ni brouillon.
  checkFileModes(input)
  if (modes.length > 1) throw new PlatformError("invalid_arguments", "Give only one of section, outline or since_revision.")
}

/** Un tableau n'a pas de sections (texte de l'AC18 d'E07-S01, posé ici). */
function checkTable(input: ReadNodeInput, node: NodeRow, prefix: string): void {
  const modes = input.section !== undefined || input.outline === true || input.since_revision !== undefined || input.cursor !== undefined
  if (node.kind !== "table" || !modes) return
  throw new PlatformError(
    "invalid_arguments",
    `A table has no sections: read its rows with ${prefix}_call {"function": "table.rows", "arguments": {"table": "${node.path}"}}.`,
  )
}

/** Un état publié d'une révision, lu dans `node_versions` (clé `(node_id, revision)`) ; `null` si elle n'y est pas (AC11). */
async function versionOf(db: PlatformDb, node: NodeRow, revision: number): Promise<Version | null> {
  const [data] = await inTransaction(db, "node_versions: read", (sql) => sql<{ title: string; summary: string; kind: string; blocks: Json }[]>`
    select title, summary, kind, blocks from platform.node_versions where node_id = ${node.id} and revision = ${revision}`)
  if (!data) return null
  return { blocks: snapshotBlocks(data.blocks), title: data.title, summary: data.summary, kind: data.kind }
}

/** Les révisions connues d'un nœud, les 20 dernières, dans l'ordre (refus de l'AC11). */
async function knownRevisions(db: PlatformDb, nodeId: string): Promise<number[]> {
  const rows = await inTransaction(db, "node_versions: revisions", (sql) => sql<{ revision: number }[]>`
    select revision from platform.node_versions where node_id = ${nodeId} order by revision desc limit ${REVISIONS_LISTED}`)
  return rows.map((row) => row.revision).reverse()
}

/** La révision de départ d'un écart : l'état publié de `since`, `null` pour 0, ou le refus de l'AC11. */
async function sinceVersion(db: PlatformDb, node: NodeRow, since: number): Promise<Version | null> {
  if (since === 0) return null
  const version = since > node.revision ? null : await versionOf(db, node, since)
  if (version) return version
  const known = await knownRevisions(db, node.id)
  throw new PlatformError("not_found", `Unknown revision ${since} of ${node.path}. Revisions: ${known.length > 0 ? known.join(", ") : "none"}.`)
}

type Context = {
  node: NodeRow
  level: AccessLevel
  /** `shared` : avec qui un contenu du Privé de l'appelant est partagé (`sharedWith`) ; `null` ailleurs. */
  owner: { line: string; publisher: string | null; teamId: string | null; shared: SharedWith | null }
  parent: { path: string; title: string } | null
  children: Pick<Family, "children" | "total">
  draft: (DraftRow & { savedAt: string }) | null
  /** Liens sortants et entrants de l'en-tête (E03-S07 AC4), sources et pages qui la citent ; ancien chemin par lequel le nœud a été lu (AC7). */
  links: Awaited<ReturnType<typeof linkHeader>>
  movedFrom: string | null
  /** Les fils de commentaires ouverts du nœud, tels que l'appelant les lit. */
  threads: CommentThreadView[]
  /** Ses dates et ses noms d'origine, pour un contenu repris d'une autre plateforme. */
  origin: OriginView | null
}

async function contextOf(db: PlatformDb, identity: Identity, found: FoundNode, state: "published" | "draft"): Promise<Context> {
  const { node, level } = found
  const writer = level >= ACCESS_LEVELS.write
  // Le brouillon ne se lit qu'à partir du niveau 2, décidé ici avant toute lecture (N35, H123).
  const pending = writer ? loadDraft(db, node.id) : Promise.resolve(null)
  const [{ owner, origin }, { parent, ...children }, draft, links, threads] = await Promise.all([
    ownerAndOrigin(db, node.id),
    familyOf(db, identity, node),
    pending,
    // Sans brouillon ouvert, ses sources sont celles de la page publiée.
    state === "draft" ? pending.then((row) => linkHeader(db, identity, node, row ? "draft" : "published")) : linkHeader(db, identity, node, state),
    openThreads(db, identity, { id: node.id, path: node.path, kind: node.kind, level }),
  ])
  // Qui écrit la page se nomme aussi à qui ne fait que la lire, quand un fil y attend un assistant (`commentsText`).
  const writes = level === ACCESS_LEVELS.write || (!writer && waitingCount(threads) > 0)
  const [texts, shared] = await Promise.all([ownerTexts(db, identity, owner, writes), sharedWith(db, identity, { id: node.id, owner })])
  const savedAt = draft ? await draftSavedAt(db, node.id, draft.stamp) : null
  return {
    node,
    level,
    owner: { ...texts, teamId: teamOf(owner), shared },
    parent,
    children,
    draft: draft && savedAt ? { ...draft, savedAt } : null,
    links,
    movedFrom: found.movedFrom,
    threads,
    origin,
  }
}

/**
 * `read` (AC4 à AC18) : un nom de fonction sert son contrat ; `journal` sert le journal des appels
 * (E05-S05) ; `functions`, toutes les fonctions actives (E11-S19) ; `help`, le guide de la plateforme (1.4.3) ; un chemin sert l'en-tête du nœud et ses blocs rendus selon le mode demandé, coupés en
 * parties au-delà de 45 000 caractères. Un nœud invisible répond comme un chemin inconnu (H68).
 * `origin` (E10-S02, AC-d1) : l'origine de la requête MCP, qui rend absolue l'adresse d'un fichier joint ;
 * `file` (AC-d2) : le texte d'un fichier joint au nœud. `views` : les widgets sont allumés, une page servie
 * entière porte ses blocs et la vue `page` (`withPageView`). `pseudonymized` : la porte pseudonymise ce qui part, aucun
 * octet d'un fichier n'est servi (`read-file-media.ts`).
 */
export async function readNode(db: PlatformDb, identity: Identity, input: ReadNodeInput, options: { origin?: string; views?: boolean; viewer?: Omit<HostViewer, "origin">; pseudonymized?: boolean } = {}): Promise<ToolOutput> {
  const prefix = identity.org.prefix
  // Un fichier lu : sa ressource porte son adresse stable ; sous la pseudonymisation, aucun de ses octets ne part.
  const serving = { route: fileRouteOf(options.origin), pseudonymized: options.pseudonymized === true }
  // Un chemin et un identifiant ensemble sont refusés par le service aussi, quelle que soit la porte.
  const target = nodeTarget(input)
  // `file` seul : un fichier désigné par son identifiant, joint (lu sur son nœud) ou en transit.
  if (target === null) return readFileAlone(db, identity, input, { readAt: (path) => readNode(db, identity, { ...input, path }, options), serving })
  if ("path" in target) {
    const { path } = target
    if (looksLikeFunction(path)) return readFunction(db, identity, path)
    if (path === JOURNAL_PATH) return readJournal(db, identity, input)
    if (path === FUNCTIONS_PATH) return readFunctionCatalog(db, identity, { ...options.viewer, origin: options.origin }, input.section)
    // Le guide de la plateforme, servi par le paquet : son plan, ou la section demandée.
    if (path === HELP_PATH) return helpGuide(input.section, prefix)
    checkNodePath(path)
  }
  checkRequest(input)
  const found = await findTarget(db, identity, target)
  if (input.file !== undefined) {
    // Un curseur périmé est refusé avant la lecture de l'objet (AC14).
    checkCursor(input, found.node)
    return readNodeFile(db, identity, { input, file: input.file, node: found.node, prefix }, serving)
  }
  checkTable(input, found.node, prefix)
  checkCursor(input, found.node)
  if (input.draft && found.level < ACCESS_LEVELS.write) {
    const owner = await ownerOf(db, found.node.id)
    const who = owner ? await describeOwner(db, identity, owner) : "its writers"
    throw new PlatformError("forbidden", `Drafts of ${found.node.path} are shown to its writers: ${who}. Read the published revision without draft.`)
  }
  const draftMode = input.draft === true
  const context = await contextOf(db, identity, found, draftMode ? "draft" : "published")
  // Les fils ouverts suivent le corps d'une lecture entière ou d'un plan servi d'office ; avec une section, un plan demandé
  // ou un écart, la ligne d'en-tête seule.
  const whole = input.section === undefined && input.outline !== true && input.since_revision === undefined
  const comments = commentsLine(context.threads, { served: whole, prefix, path: context.node.path })
  const headerWith = (cited: string[]) => [...headerLines({
    node: context.node,
    level: context.level,
    prefix,
    owner: context.owner.line,
    shared: context.owner.shared?.line ?? null,
    publisher: context.owner.publisher,
    parent: context.parent,
    children: context.children.children,
    childrenTotal: context.children.total,
    draft: pendingOf(context.draft),
    draftMode: draftMode && context.draft !== null,
    moved: found.movedFrom && found.movedAt ? movedNotice(found.movedFrom, found.node, found.movedAt) : null,
    origin: context.origin === null ? null : originLine(context.origin),
    links: [...context.links.lines, ...cited],
  }), ...(comments === null ? [] : [comments])].join("\n")
  const body = await servedOf(db, identity, { input, context, prefix, draftMode, fileRoute: fileRouteOf(options.origin) })
  const served = whole ? withComments(body, context, prefix) : body
  const data = dataOf(context, served, input)
  const { cited } = context.links
  const nextActions = context.level >= ACCESS_LEVELS.write ? [`${prefix}_write`] : []
  const { output, rest } = pageOf({ input, node: context.node, prefix, header: headerWith(cited), ...(cited.length === 0 ? {} : { cited: { lines: cited, headerWith } }), served, data, nextActions, teamId: context.owner.teamId })
  // Les fils que cette partie porte jusqu'au bout sont lus par l'assistant de l'appelant, la personne les gardant non lus.
  if (whole) await recordAssistantReads(db, identity, threadsEndingIn({ text: output.text, rest }, context.threads, { prefix, path: context.node.path }))
  // Un tableau sert sa description, sans bloc : `served.blocks` est vide, aucune vue.
  return options.views ? withPageView(output, served, input) : output
}

type Body = Served & { references: ResolvedReference[] }

/**
 * Le corps servi : les blocs de l'état demandé, rendus selon le mode (`read-body.ts`) ; chaque bloc
 * `reference` rendu par sa clôture suivie de sa ligne résolue pour le lecteur, en commentaire (E03-S07
 * AC11), écart depuis une révision compris ; pour un tableau, sa description (`tableReadBody`, E07-S01
 * AC18), aucun bloc.
 */
async function servedOf(db: PlatformDb, identity: Identity, request: { input: ReadNodeInput; context: Context; prefix: string; draftMode: boolean; fileRoute: string }): Promise<Body> {
  const { input, context, draftMode } = request
  const { node } = context
  if (draftMode && !context.draft) return { body: `No pending draft on ${node.path}.`, footer: [], blocks: [], references: [] }
  if (node.kind === "table") {
    // Le brouillon d'un tableau : son en-tête en attente, lu au niveau 2 seulement (E07-S04, AC12).
    const draft = draftMode ? context.draft : null
    return { body: await tableReadBody(db, node, { prefix: request.prefix, functions: catalogNames(), draft }), footer: [], blocks: [], references: [] }
  }
  const state = draftMode ? "draft" : "published"
  // Un lien vers un nœud déplacé se lit à son chemin courant (`withCurrentLinks`) : le texte stocké ne change pas.
  const blocks = await withCurrentLinks(db, identity, await loadBlocks(db, node.id, state))
  const since = input.since_revision === undefined ? null : await sinceVersion(db, node, input.since_revision)
  // Les blocs supprimés d'un écart ont leur ligne aussi ; un bloc gardé prend celle de son état courant.
  const current = new Set(blocks.flatMap((block) => (block.id === null ? [] : [block.id])))
  const deleted = (since?.blocks ?? []).filter((block) => block.id !== null && !current.has(block.id))
  // Les cibles déjà relues pour l'en-tête (liens sortants) ne le sont pas une seconde fois (E03-S07 N24).
  const resolved = await resolveReferences(db, identity, [...blocks, ...deleted], context.links.targets)
  const reference = readReference(referenceLines(resolved))
  const references = resolved.filter((one) => current.has(one.blockId))
  return { ...serveBody({ ...request, blocks, since, draft: context.draft, reference }), references }
}

/**
 * Le corps suivi des fils de commentaires ouverts du nœud, chacun sur son bloc par la référence courte que sert
 * `refs: true` ; sans fil ouvert, le corps tel quel. Les fils font partie du texte coupé en parties (`paginate`).
 */
function withComments(served: Body, context: Context, prefix: string): Body {
  // Qui ne fait que lire la page apprend qui l'écrit (la partie « à qui » d'un refus d'écriture).
  const writers = context.level >= ACCESS_LEVELS.write ? null : (context.owner.publisher ?? "its writers")
  return { ...served, body: bodyWithComments(served.body, context.threads, { path: context.node.path, prefix, refOf: blockRefs(served.blocks), writers }) }
}

/**
 * Les données en champs de `read`. Le plan (`outline`) n'y est pas quand une section est demandée ou que le texte le
 * porte déjà (E11-S19, AC-e1, AC-e2, HN-E11S19-9 ; `mcp-patterns.md § 4`) : `sections_total` reste.
 */
function dataOf(context: Context, served: Body, input: ReadNodeInput): Record<string, unknown> {
  const { node } = context
  const refs = served.refs ?? null
  const outline = outlineOf(served.blocks, refs)
  const outlineData = input.section !== undefined || served.outlined
    ? {}
    : { outline: outline.slice(0, OUTLINE_DATA_MAX).map((entry) => ({ title: entry.title, level: entry.level, chars: entry.chars, ...(refs ? { ref: entry.ref } : {}) })) }
  const references = served.references.slice(0, REFERENCES_DATA_MAX).map((one) => ({
    kind: one.kind,
    path: one.path,
    ...(one.title === undefined ? {} : { title: one.title }),
    status: one.status,
    ...(one.movedTo === undefined ? {} : { moved_to: one.movedTo }),
  }))
  return {
    ...(context.movedFrom === null ? {} : { moved_from: context.movedFrom }),
    id: node.id,
    path: node.path,
    title: node.title,
    summary: node.summary,
    kind: node.kind,
    status: node.status,
    revision: node.revision,
    updated_at: node.updated_at,
    ...(context.origin === null ? {} : { origin: originData(context.origin) }),
    owner: context.owner.line,
    ...(context.owner.shared === null ? {} : { shared_with: context.owner.shared.exposed }),
    level: context.level,
    parent: context.parent,
    children: context.children.children.map((child) => ({ path: child.path, title: child.title, kind: child.kind })),
    children_total: context.children.total,
    ...outlineData,
    sections_total: outline.length,
    blocks_total: served.blocks.length,
    has_draft: context.draft !== null,
    ...context.links.data,
    references,
    ...(context.threads.length === 0 ? {} : { comments: { open: context.threads.length, for_assistant: waitingCount(context.threads) } }),
  }
}

/**
 * Le nœud complet pour l'écran (AC35) : tous les blocs publiés, sans plan servi ni plafond ; le
 * brouillon complet à partir du niveau 2 seulement, jamais lu en dessous ; mêmes refus que `read`.
 * Un tableau n'a pas de bloc de document : ses lignes sont comptées (E07-S03, AC1), jamais lues.
 * Par son chemin ou par son identifiant stable (`findTarget`) : un identifiant inconnu ou illisible est refusé comme un
 * chemin inconnu (H68). Chaque enfant porte son identifiant.
 */
export async function loadNode(db: PlatformDb, identity: Identity, request: NodeTarget): Promise<NodeView> {
  return inTransaction(db, "nodes: load", () => loadNodeIn(db, identity, request))
}

async function loadNodeIn(db: PlatformDb, identity: Identity, request: NodeTarget): Promise<NodeView> {
  const found = await findTarget(db, identity, request, unknownScreenPath)
  const { node, level } = found
  const writer = level >= ACCESS_LEVELS.write
  const table = node.kind === "table"
  const [{ owner, origin }, names, { parent, ...children }, published, draft, rowsTotal] = await Promise.all([
    ownerAndOrigin(db, node.id),
    memberNames(db, identity.org.id),
    familyOf(db, identity, node),
    table ? Promise.resolve([]) : loadBlocks(db, node.id, "published"),
    writer ? loadDraft(db, node.id) : Promise.resolve(null),
    table ? countRows(db, node.id) : Promise.resolve(undefined),
  ])
  const draftBlocks = draft && !table ? await loadBlocks(db, node.id, "draft") : []
  const savedAt = draft ? await draftSavedAt(db, node.id, draft.stamp) : null
  return {
    id: node.id,
    path: node.path,
    title: node.title,
    summary: node.summary,
    kind: kindOf(node.kind),
    status: statusOf(node.status),
    revision: node.revision,
    updatedAt: node.updated_at,
    updatedByName: node.updated_by ? (names.get(node.updated_by) ?? null) : null,
    owner: await ownerView(db, identity, owner, names),
    // `findTarget` ne rend jamais le niveau 0 : un nœud servi est lu, écrit ou géré.
    level: level as NodeView["level"],
    parent,
    children: children.children.map(({ id, path, title, summary, kind, status }) => ({ id, path, title, summary, kind, status })),
    childrenTotal: children.total,
    blocks: blockViews(published),
    outline: outlineOf(published, null).map((entry) => ({ blockId: entry.blockId ?? "", title: entry.title, level: entry.level, chars: entry.chars })),
    draft:
      draft && savedAt
        ? {
            baseRevision: draft.baseRevision,
            savedAt,
            draftStamp: draft.stamp,
            blocks: blockViews(draftBlocks),
            title: draft.title,
            summary: draft.summary,
            kind: draft.kind === "page" || draft.kind === "procedure" ? draft.kind : null,
            meta: draft.meta,
          }
        : null,
    meta: node.meta !== null && typeof node.meta === "object" && !Array.isArray(node.meta) ? { ...node.meta } : {},
    ...(rowsTotal === undefined ? {} : { rowsTotal }),
    ...(origin === null ? {} : { origin }),
  }
}
