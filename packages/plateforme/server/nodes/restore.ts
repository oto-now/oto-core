// « Revenir à cette version » (tiroir « Historique des versions ») : l'instantané d'une révision réécrit comme une
// révision de plus, par le brouillon et `publish_node`, jamais en réécrivant l'historique. Les blocs encore là gardent
// leur identifiant ; ceux créés depuis partent ; ceux retirés depuis reviennent comme des blocs neufs (la base ne
// laisse pas l'API poser `blocks.id`, `migrations/README.md`, Blocs). L'écriture est exigée avant toute requête
// d'écriture ; un tableau, dont les lignes n'ont pas d'historique, est refusé. Fichier à part de `history.ts`, qui ne
// fait que lire. Sans lui, revenir en arrière demanderait de recopier l'ancienne version à la main.
// Portée « Ce bloc » (`block`, décision de JB du 03/12/2026) : seul ce bloc reprend son texte de la version, le reste de
// la page ne change pas ; retiré depuis, il revient après le bloc qui le précédait dans la version, ou en fin de page si
// celui-ci n'existe plus (décision de JB). Sans elle, revenir sur un bloc effaçait ce qui avait changé ailleurs.
import { restoreRevisionSchema, type RestoreRevisionResult } from "../../schemas/node-history"
import { ACCESS_LEVELS, requireNodeLevel } from "../access"
import type { PlatformDb } from "../db"
import { invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { sameContent, samePublishedContent } from "./diff"
import { placeBlocks, type DocBlock } from "./document"
import { loadSnapshots, readableNode, restoredPlace, type Snapshot } from "./history"
import type { NodeRow } from "./lookup"
import { publishNode } from "./publish"
import { loadBlocks, loadDraft, openDraft, publishedMeanwhile, saveDraft } from "./store"
import { ownerOf, teamOf } from "./view"
import { writeAtomically } from "./write-atomic"
import { provenanceOf } from "./write-result"

type Header = { title?: string; summary?: string; kind?: string }

/** L'en-tête en attente qui ramène celui de la version : les seuls champs qui diffèrent. */
function restoredHeader(node: NodeRow, version: { title: string; summary: string; kind: string }): Header | null {
  const header = {
    ...(version.title === node.title ? {} : { title: version.title }),
    ...(version.summary === node.summary ? {} : { summary: version.summary }),
    ...(version.kind === node.kind ? {} : { kind: version.kind }),
  }
  return Object.keys(header).length > 0 ? header : null
}

/** Les refus d'avant toute écriture : un tableau, une révision lue périmée, la version courante. */
function checkRestore(node: NodeRow, input: { revision: number; base_revision: number }): void {
  if (node.kind === "table") {
    throw new PlatformError("invalid_arguments", `${node.path} is a table: its rows have no versions yet, and a table is not restored from its history.`)
  }
  if (input.base_revision !== node.revision) {
    throw new PlatformError("stale_revision", `stale revision: ${node.path} is at revision ${node.revision}, not ${input.base_revision}. Nothing was restored. Read its history again, then retry.`, { revision: node.revision })
  }
  if (input.revision >= node.revision) throw new PlatformError("invalid_arguments", `Revision ${input.revision} is the current version of ${node.path}: choose an earlier one.`)
}

/**
 * Le brouillon voulu pour remettre le seul bloc `blockId` à son contenu de `version` (type, texte, données, clé), le
 * reste de `current` tel quel. Retiré depuis, il revient comme un bloc neuf, à la place que dit `restoredPlace`. Il ne
 * reprend pas son identifiant : l'API ne pose jamais `blocks.id` (privilèges de colonnes, `migrations/README.md`, Blocs) ;
 * ni sa clé quand un autre bloc de la page la porte aujourd'hui : il garde alors sa clé actuelle si elle est libre, et
 * revient sans clé sinon, sans quoi l'unicité des clés d'une page (`uq_blocks_node_id_state_key`) refuserait tout le
 * retour. `null` : la version n'a pas ce bloc.
 * Fonction pure.
 */
export function blockRestored(current: readonly DocBlock[], version: readonly DocBlock[], blockId: string): DocBlock[] | null {
  const at = version.findIndex((block) => block.id === blockId)
  if (at === -1) return null
  const { type, text, data } = version[at]
  const free = (candidate: string | null) => candidate !== null && !current.some((block) => block.id !== blockId && block.key === candidate)
  const own = current.find((block) => block.id === blockId)
  // La clé de la version si elle est libre ; sinon, encore dans la page, sa clé actuelle si elle l'est (hypothèse du pilote).
  const key = version[at].key === null || free(version[at].key) ? version[at].key : own && free(own.key) ? own.key : null
  if (own) return current.map((block) => (block.id === blockId ? { ...block, type, text, data, key } : block))
  const { rank } = restoredPlace(current, version, at)
  const recreated: DocBlock = { ...version[at], key, id: null, position: null }
  return placeBlocks([...current.slice(0, rank), recreated, ...current.slice(rank)])
}

/**
 * Le bloc supprimé depuis que le retour recréerait est déjà dans la page, sous un autre identifiant : un bloc de même
 * contenu est à la place où il reviendrait (un premier retour, depuis un autre onglet ou par l'API). Même contenu : même
 * type, même texte et mêmes données (`sameContent`), un titre d'un autre niveau n'est donc pas le même. Un bloc au texte vide, ou sans texte ni
 * données (séparateur), ne se reconnaît pas ainsi et n'est pas gardé (décision de JB du 06/12/2026).
 * Fonction pure.
 */
export function alreadyInPage(current: readonly DocBlock[], version: readonly DocBlock[], blockId: string): boolean {
  if (current.some((block) => block.id === blockId)) return false
  const at = version.findIndex((block) => block.id === blockId)
  if (at === -1) return false
  const wanted = version[at]
  if (wanted.text === null ? Object.keys(wanted.data).length === 0 : wanted.text.trim() === "") return false
  // La place que `blockRestored` prendrait : le bloc au rang d'insertion, celui qui suit le précédent de la version (ou le
  // premier de la page) ; en fin de page, le rang est la longueur de la page, et le bloc qu'un premier retour y a posé est
  // le dernier.
  const place = restoredPlace(current, version, at)
  const there = current[place.at === "end" ? place.rank - 1 : place.rank]
  if (there === undefined) return false
  return sameContent(there, wanted)
}

/**
 * Le brouillon voulu pour le seul bloc `blockId` : refusé quand la version ne l'a pas, qu'il a déjà son contenu, ou que,
 * supprimé depuis, il est déjà revenu dans la page (`already_in_page` : le recréer en ferait un second exemplaire).
 */
function restoredBlock(node: NodeRow, current: readonly DocBlock[], version: Snapshot, blockId: string): DocBlock[] {
  const next = blockRestored(current, version.blocks, blockId)
  if (!next) throw new PlatformError("invalid_arguments", `Block ${blockId} is not in revision ${version.revision} of ${node.path}: choose a version that has it.`)
  if (alreadyInPage(current, version.blocks, blockId)) {
    throw new PlatformError("conflict", `Block ${blockId} was deleted from ${node.path}, and a block with its content of revision ${version.revision} is already in the page: nothing to restore.`, {
      reason: "already_in_page",
    })
  }
  if (samePublishedContent(current, next)) {
    throw new PlatformError("invalid_arguments", `Block ${blockId} of ${node.path} already has its content of revision ${version.revision}: nothing to restore.`)
  }
  return next
}

/** Le brouillon voulu pour toute la page : celui de la version, en-tête compris ; refusé quand rien ne change. */
function restoredPage(node: NodeRow, current: readonly DocBlock[], version: Snapshot): { next: DocBlock[]; header: Header | null } {
  const header = restoredHeader(node, version)
  if (!header && samePublishedContent(current, version.blocks)) {
    throw new PlatformError("invalid_arguments", `${node.path} already has the content of revision ${version.revision}: nothing to restore.`)
  }
  return { next: version.blocks, header }
}

/** Le brouillon voulu écrit puis publié sur la révision lue, entier ou rien ; rend le chemin et la révision publiée. */
async function publishRestored(db: PlatformDb, identity: Identity, node: NodeRow, restore: { revision: number; current: readonly DocBlock[]; next: readonly DocBlock[]; header: Header | null }) {
  const { revision, current, next, header } = restore
  return writeAtomically(db, identity, { path: node.path }, async () => {
    // L'ouverture du brouillon part dans la transaction de l'écriture, sous son verrou : un brouillon qu'elle trouve déjà
    // ouvert, même écrit pendant l'appel, serait écrasé, et refuse le retour ; le tampon garde l'en-tête en attente.
    const open = async (): Promise<string | null> => {
      const opened = await openDraft(db, node)
      if (!opened.created) {
        // Sa raison propre : l'écran ne dit « modifications non publiées » que pour ce refus, jamais pour un autre conflit.
        throw new PlatformError("conflict", `${node.path} has unpublished changes: publish or discard them, then restore revision ${revision}.`, { reason: "draft_open" })
      }
      if (opened.baseRevision !== node.revision) throw publishedMeanwhile(node.path, opened.baseRevision)
      return header ? ((await loadDraft(db, node.id))?.stamp ?? null) : null
    }
    const saved = await saveDraft(db, {
      open,
      node,
      orgId: identity.org.id,
      userId: identity.user.id,
      current,
      next,
      header,
      stamp: null,
      provenance: provenanceOf(identity, { kind: "human" }),
      prefix: identity.org.prefix,
    })
    const published = await publishNode(db, identity, node, { baseRevision: node.revision, draftStamp: saved.stamp ?? undefined })
    return { path: published.renamed?.to ?? node.path, revision: published.revision, restored: revision }
  })
}

/**
 * `POST nodes/restore` : la révision `revision` d'une page, d'une procédure ou d'un Contexte publiée de nouveau, sur la
 * révision lue (`base_revision`), entière ou rien (`writeAtomically`) ; avec `block`, ce seul bloc, le reste inchangé
 * (recréé s'il a été retiré depuis : l'écran le sait par `block_deleted`, lu sur la même révision). Refusé sans le droit
 * d'écrire (le refus dit à qui demander), sur un tableau, sur un brouillon ouvert (il serait écrasé, `draft_open`), quand
 * la version a déjà le contenu courant, pour un bloc absent de la version, et pour un bloc supprimé déjà revenu
 * (`already_in_page`).
 */
export async function restoreRevision(db: PlatformDb, identity: Identity, input: unknown): Promise<{ data: RestoreRevisionResult; target: string; teamId: string | null }> {
  const parsed = restoreRevisionSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { revision, block } = parsed.data
  const found = await readableNode(db, identity, parsed.data.path)
  const { node } = found
  if (found.level < ACCESS_LEVELS.write) await requireNodeLevel(db, identity, { id: node.id, path: node.path }, "write")
  checkRestore(node, parsed.data)
  const version = (await loadSnapshots(db, node.id, [revision])).get(revision)
  if (!version) throw new PlatformError("not_found", `Unknown revision ${revision} of ${node.path}.`)
  const current = await loadBlocks(db, node.id, "published")
  const { next, header } = block === undefined ? restoredPage(node, current, version) : { next: restoredBlock(node, current, version, block), header: null }
  const data = await publishRestored(db, identity, node, { revision, current, next, header })
  return { data, target: data.path, teamId: teamOf(await ownerOf(db, node.id)) }
}
