// Ce que `write` écrit dans `nodes` et ce qu'il répond (E03-S03, AC19, AC25, AC27 à AC29, AC37) : la
// création d'un nœud, la provenance d'un bloc écrit selon la porte, le texte et les données de la
// réponse (références des blocs neufs connues après leur écriture). Fichier à part de `write.ts` pour la
// borne de 300 lignes (`coding-standards.md § Complexité`).
import type { WriteNodeBody } from "../../schemas"
import type { AccessLevel, Owner } from "../access"
import type { PlatformDb } from "../db"
import { boundedList, fromDatabaseError, isUniqueViolation, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { ToolOutput } from "../tool-output"
import { displayRefs } from "./document"
import { TOUCHED_BLOCKS_MAX } from "./limits"
import { NODE_COLUMNS, notAvailable, type NodeRow } from "./lookup"
import { plural, type OpState, type Touched, type WorkBlock } from "./op-kit"
import type { PublishResult } from "./publish"
import { sourcesFragment, type SourcesChange } from "./sources"
import type { SpaceLine } from "./write-space"

/**
 * La porte d'une écriture (AC28) : le MCP, avec le code `ctx` de la conversation, ou l'écran (API). `file` : un `.md`
 * déposé par lien (E10-S02 lot f, AC-f7, AC-f8), écrit sous la provenance de l'assistant et le `ctx` de son ticket ; posé
 * par le seul service du dépôt (`server/uploads-write.ts`), jamais par une porte.
 */
/**
 * Le corps d'une écriture une fois sa cible résolue en chemin : un nœud désigné par son identifiant (`id`) s'écrit à son
 * chemin courant (`writeNode`) ; la suite de l'écriture ne connaît que le chemin.
 */
export type WriteAtPath = Omit<WriteNodeBody, "id" | "path"> & { path: string }

/**
 * `places` : la porte d'un assistant quand l'hôte déclare des personnes, pour `find` de `replace_text` (`OpState`).
 * `confirmable` : la porte porte `confirm` (`write`, `node.write_many`) ; une création qu'un dossier partagé du Privé de
 * l'auteur exposerait y attend `confirm: true` (`requireExposureConfirmed`, décidé par Alexis le 18/12/2026).
 */
export type WriteOrigin = { kind: "agent"; ctx: string | null; file?: { replace: boolean }; places?: OpState["places"]; confirmable?: true } | { kind: "human" }

/**
 * Un brouillon écrit : ses blocs (ids posés), son tampon, ce que chaque opération a touché, l'en-tête
 * écrit ; `headerChange`, ce que l'écriture change à l'en-tête d'un tableau (E07-S04, AC3).
 */
export type Saved = {
  blocks: WorkBlock[]
  stamp: string | null
  touched: Touched[]
  header: { title?: string; summary?: string; kind?: string } | null
  headerChange?: string
  /** Les constructions gardées en texte par le mode tolérant (E10-S01, AC-a2) ; 0 en mode strict. */
  keptAsText?: number
  /** Ce que l'écriture change aux sources de la page ; absent quand elle n'en nomme aucune. */
  sources?: SourcesChange
}

/**
 * La provenance d'un bloc écrit (N20) : `{origin: "agent", by, ctx, at}` par le MCP (même forme que la
 * provenance d'une cellule écrite par `table.write`, E07-S02), `{origin: "human", by, at}` par l'API.
 */
export function provenanceOf(identity: Identity, origin: WriteOrigin): Record<string, unknown> {
  const at = new Date().toISOString()
  return origin.kind === "agent" ? { origin: "agent", by: identity.user.id, ctx: origin.ctx, at } : { origin: "human", by: identity.user.id, at }
}

/**
 * Les colonnes de `NODE_COLUMNS` pour la face SQL (E01-S10), identifiants de `sql(…)` pris dans cette
 * liste fermée ; `NODE_COLUMNS` (`lookup.ts`, lot b1) reste la liste PostgREST qu'on lit encore ailleurs.
 */
const NODE_SQL_COLUMNS = NODE_COLUMNS.split(", ")

/**
 * Le nœud neuf (AC19) : brouillon à la révision 0, son espace écrit (`owner`, le Privé de son auteur ; `null` : la base
 * recopie celui du parent, migration 20261210074618), `sections` et `draft` jamais écrits. Violation d'unicité (course, nœud que la RLS de niveau cache
 * encore, ou ancien chemin d'un autre nœud depuis M02) → le refus « not available » (N31) ; `23503` →
 * le parent a disparu. La ligne rendue est celle que rendait PostgREST (`to_json` : dates en texte, à la
 * microseconde), les colonnes de `NODE_COLUMNS`.
 */
export async function insertNode(
  db: PlatformDb,
  identity: Identity,
  spec: { path: string; parent: NodeRow; kind: string; title: string; summary: string; owner: Owner | null },
): Promise<NodeRow> {
  const owner = spec.owner ? { owner_kind: spec.owner.kind, owner_team_id: spec.owner.teamId, owner_user_id: spec.owner.userId } : {}
  const node = {
    org_id: identity.org.id,
    parent_id: spec.parent.id,
    path: spec.path,
    kind: spec.kind,
    title: spec.title,
    summary: spec.summary,
    created_by: identity.user.id,
    updated_by: identity.user.id,
    ...owner,
  }
  const [inserted] = await db
    .tx((sql) => sql<{ node: NodeRow }[]>`
      insert into platform.nodes ${sql(node)}
      returning (select to_json(r) from (select ${sql(NODE_SQL_COLUMNS)}) r) as node`)
    .catch((error: { code?: string }) => {
      if (isUniqueViolation(error)) throw notAvailable(spec.path)
      if (error.code === "23503") throw new PlatformError("not_found", `Cannot create ${spec.path}: its parent ${spec.parent.path} does not exist.`)
      throw fromDatabaseError(error, "nodes: insert")
    })
  if (!inserted) throw new PlatformError("internal", "Internal error.")
  return inserted.node
}

function headerFragments(header: Saved["header"]): string[] {
  if (!header) return []
  return [
    ...(header.title === undefined ? [] : [`title « ${header.title} »`]),
    ...(header.summary === undefined ? [] : [`summary « ${header.summary} »`]),
    ...(header.kind === undefined ? [] : [`kind « ${header.kind} »`]),
  ]
}

type ResultInput = {
  identity: Identity
  edit: { node: NodeRow; level: AccessLevel; created: boolean }
  saved: Saved | null
  published: PublishResult | null
  teamId: string | null
  /** L'espace d'une création, la ligne qui le dit et ce qui l'ouvre au-delà (`write-space.ts`). */
  space?: SpaceLine
}

/**
 * Ce qu'un Contexte publié change pour les conversations qui l'ont reçu (E11-S03, AC-a7) ; `own` : le `ctx` de l'appel
 * a suivi la publication (E11-S18, AC-14) ; les autres le reçoivent, avec un nouveau code, en tête de leur appel suivant.
 */
export function contextChangedLine(prefix: string, path: string, own: boolean): string {
  return own
    ? `Context ${path} changed: every other conversation it was served to gets it, with a new ctx, on its next call; this one keeps its ctx.`
    : `Context ${path} changed: every conversation it was served to gets it, with a new ctx, on its next call, this one included if it was.`
}

/**
 * La ligne d'une publication (E11-S18, AC-4) : la révision publiée, ses comptes, puis ce que l'écriture a fait (`done`),
 * et la révision de la prochaine écriture ; un tableau dit ce que sa publication a changé à son en-tête.
 */
function publishedLines(input: ResultInput, published: PublishResult, done: readonly string[]): string[] {
  const { node } = input.edit
  const counts = `${published.sections} ${plural(published.sections, "section")}, ${published.blocks} ${plural(published.blocks, "block")}`
  // Un tableau dit ce que sa publication a changé à son en-tête (E07-S04, AC1, AC8). La révision de la
  // prochaine écriture suit : `write` publiant par défaut, l'assistant la reprend (E11-S02, HN-E11S02-27).
  const parts = [...done, ...(node.kind === "table" && published.table?.summary ? [published.table.summary] : [])]
  const what = parts.length > 0 ? `: ${parts.join(", ")}` : ""
  const next = `Next write: base_revision ${published.revision}.`
  return [
    node.kind === "table"
      ? `Published ${node.path} revision ${published.revision}${what}. ${next}`
      : `Published ${node.path} revision ${published.revision} (${counts})${what}. ${next}`,
    // Seules les conversations qui ont reçu ce Contexte périment (E11-S03, AC-a7), son auteur excepté (E11-S18, AC-14).
    ...(published.rulesChanged ? [contextChangedLine(input.identity.org.prefix, node.path, false)] : []),
    ...warningLines(published.warnings),
  ]
}

/** Ce que l'écriture ou sa publication signale (E03-S07 AC2, AC12) : 20 lignes au plus, puis leur nombre restant. */
function warningLines(warnings: readonly string[]): string[] {
  return warnings.length > 0 ? ["Warnings:", boundedList(warnings.map((warning) => `- ${warning}`), "\n")] : []
}

/** Les avertissements servis en champs, bornés comme le texte (`boundedList`, 20) : au-delà, leur nombre en plus. */
const WARNINGS_MAX = 20

/**
 * Les avertissements d'une publication en champs : rien sans eux ; les 20 premiers, et `warnings_total` au-delà, pour
 * qu'une page qui cite des centaines de pages absentes ne fasse pas omettre toutes les données de `write`.
 */
function servedWarnings(warnings: readonly string[]): { warnings?: string[]; warnings_total?: number } {
  if (warnings.length === 0) return {}
  const warningsTotal = warnings.length > WARNINGS_MAX ? { warnings_total: warnings.length } : {}
  return { warnings: warnings.slice(0, WARNINGS_MAX), ...warningsTotal }
}

/**
 * La réponse de `write` (AC19, AC25, AC27, AC29) : ce que le brouillon a reçu, puis la publication ou
 * comment publier (dès le niveau écriture, E11-S02) ; en champs, les blocs écrits de chaque opération (`id`, référence, révision ; 20 au plus)
 * et le tampon du brouillon (AC37).
 */
export function savedResult(input: ResultInput): ToolOutput {
  const { identity, edit, saved } = input
  // Les avertissements des sources passent avant ceux de la publication, que leur borne coupe.
  const cited = saved?.sources?.warnings ?? []
  const published = input.published && { ...input.published, warnings: [...cited, ...input.published.warnings] }
  const { node } = edit
  const prefix = identity.org.prefix
  const refs = displayRefs(saved?.blocks ?? [])
  const byUid = new Map((saved?.blocks ?? []).map((block) => [block.uid, block]))
  const refOf = (uid: number) => {
    const block = byUid.get(uid)
    return block ? (refs.get(block) ?? "new") : "?"
  }
  const lines: string[] = []
  // Un tableau publié dans l'appel : la ligne de publication dit ce que l'en-tête change (E07-S04, AC1), à la place
  // de ce que le brouillon en a reçu.
  const tablePublished = published !== null && node.kind === "table"
  const change = saved?.headerChange && !tablePublished ? [saved.headerChange] : []
  const fragments = saved ? [...saved.touched.map((touched) => touched.describe(refOf)), ...headerFragments(saved.header), ...change, ...(saved.sources ? [sourcesFragment(saved.sources)] : [])] : []
  // Une écriture publiée se dit en une ligne, sans brouillon (E11-S18, AC-4) ; `publish: false` garde les deux.
  if (published) lines.push(...publishedLines(input, published, fragments))
  else {
    if (saved) {
      const what = fragments.length > 0 ? fragments.join(", ") : "no content yet"
      lines.push(edit.created ? `Draft of ${node.path} created (revision 0): ${what}.` : `Draft of ${node.path} saved on revision ${node.revision}: ${what}.`)
    }
    lines.push(`Publish it with ${prefix}_write {"path": "${node.path}", "base_revision": ${node.revision}, "publish": true}.`, ...warningLines(cited))
  }
  const touched = (saved?.touched ?? []).map((one) => ({
    op: one.op,
    text: one.describe(refOf),
    blocks: one.uids
      .flatMap((uid) => {
        const block = byUid.get(uid)
        return block?.id ? [{ id: block.id, ref: refs.get(block) ?? block.id, revision: block.revision }] : []
      })
      .slice(0, TOUCHED_BLOCKS_MAX),
  }))
  // L'identifiant stable du nœud écrit (`id`), créé ou modifié : `read`, `write` et `node.move` le prennent à la place du chemin.
  const data = published
    ? {
        id: node.id,
        path: node.path,
        revision: published.revision,
        status: "published",
        has_draft: false,
        touched,
        blocks_total: published.blocks,
        draft_stamp: null,
        rules_changed: published.rulesChanged,
        // Les avertissements d'un en-tête de tableau publié, en champs (E07-S04, AC6) ; ailleurs, ceux de la publication
        // (liens, conseils d'une procédure), quand il y en a : l'écran les montre après un passage en procédure.
        ...(published.table ? { warnings: published.table.warnings } : servedWarnings(published.warnings)),
      }
    : { id: node.id, path: node.path, revision: node.revision, status: node.status, has_draft: true, touched, blocks_total: saved?.blocks.length ?? 0, draft_stamp: saved?.stamp ?? null, ...servedWarnings(cited) }
  // Le compte du mode tolérant (E10-S01, AC-a2), pour l'écran seul : en mode strict, les champs de `write` ne changent pas.
  const kept = saved?.keptAsText ? { kept_as_text: saved.keptAsText } : {}
  const edited = saved?.sources
  const sources = edited ? { sources: { added: edited.added, updated: edited.updated.length, removed: edited.removed.length, kept: edited.kept.length, not_accessible: edited.notAccessible }, ...(edited.left > 0 ? { sources_left: edited.left } : {}) } : {}
  // L'espace d'une création, dit en dernière ligne et en champ (décidé avec JB le 02/11) ; `exposed`, à qui un partage
  // hérité l'ouvre au-delà (décidé par Alexis le 14/12/2026), seulement quand il y en a un.
  if (input.space) lines.push(input.space.text)
  const space = input.space ? { space: input.space.space, ...(input.space.exposed.length > 0 ? { exposed: input.space.exposed } : {}) } : {}
  return { text: lines.join("\n"), data: { ...data, ...kept, ...sources, ...space }, nextActions: [`${prefix}_read`], target: node.path, teamId: input.teamId }
}
