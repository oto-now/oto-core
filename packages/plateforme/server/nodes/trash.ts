// La corbeille (E05-S10, AC-b11 ; HN-E05S10e-2 à 4) : « Supprimer » met un nœud et son sous-arbre à la
// corbeille (`nodes.deleted_at`, une date pour tous) ; la corbeille liste ce que la personne peut gérer et
// le restaure à sa place (sous son parent, sinon sous son plus proche ancêtre vivant) ; ce qui y dort
// depuis plus de 30 jours est purgé par le service quand la corbeille se lit ou qu'un contenu y entre
// (aucune tâche planifiée : portable). Un nœud à la corbeille vaut 0 partout où un service décide
// (`access-facts.ts`) : absent de l'arbre, des lectures, de `find`, de `context`, des outils MCP, des liens
// résolus. Décidé par le service avant toute écriture : la gestion du nœud (actions `trash`, `restore`),
// l'écriture sur l'ancêtre qui le reçoit. Sans lui, un contenu ne se supprime pas depuis l'écran.
// E11-S02 (lot e) : `node.trash`, la même corbeille derrière `call`, en deux temps ; son récapitulatif rejoue
// la décision (`trashPlan`) sans rien écrire.
import { nodePathBodySchema, type TrashImpact, type TrashItem } from "../../schemas"
import { nodePathArgsSchema } from "../../schemas/node-gestures"
import { ACCESS_LEVELS, ancestorPaths, describeOwner, nodeDecisions, nodeLevel, nodeLevels, requireNodeLevel, reservedTo } from "../access"
import { defineFunction, type FunctionContext, type FunctionSummary } from "../catalog/define"
import type { PlatformDb } from "../db"
import { boundedList, changedMeanwhile, inTransaction, invalidInput, PlatformError } from "../errors"
import { purgePendingFiles, removeObjects } from "../files/service"
import { fileStore } from "../files/store"
import type { Identity } from "../identity"
import type { Mutation } from "../members"
import { purgeExpiredExports } from "../transfer/files"
import { findTarget, NODE_SQL_COLUMNS, nodeAddress, type NodeRow, type NodeTarget } from "./lookup"
import { structureOf } from "./move"
import { freePath, lastSegment } from "./segments"
import { tellPageOwners, type TrashMailOptions } from "./trash-mail"
import { sharedWith, sharedWithLine } from "./trash-impact"
import { inOwnPrivateSpace, memberNames, ownerOf, refuseOthersPrivateMove, teamOf } from "./view"

/** Jours passés à la corbeille avant la purge (AC-b11). */
export const TRASH_DAYS = 30

const DAY_MS = 86_400_000

/** Éléments de la corbeille lus au plus (la borne d'une lecture de la face SQL). */
const TRASH_ROWS = 1_000

/**
 * Purge de la corbeille de l'organisation (AC-b11, HN-E05S10e-2) : les nœuds entrés il y a plus de 30
 * jours dont tout le sous-arbre y est aussi depuis plus de 30 jours, en une suppression (la clé du parent
 * est contrôlée à la fin de l'instruction ; blocs, versions, liens, alias, règles et liens publics partent
 * en cascade). Une rétention de l'organisation, pas un geste de la personne : tout membre la lance, et elle
 * vise aussi les pages qu'il ne lit pas, dont la base lui cache les fichiers (`20261021140000`) ; d'où la
 * fonction `security definer` `purge_trash`, bornée à l'organisation de l'appelant et au délai, fixé en
 * base (30 jours, `TRASH_DAYS`). Rend le nombre de nœuds purgés.
 * E10-S02 (AC-e2, ADR-016 § 6) : dans la même instruction, les lignes `files` des nœuds purgés, et eux seuls,
 * sont supprimées et leurs identifiants rendus (la cascade de `files.node_id` les perdrait) ; leurs objets
 * partent après le commit, un échec du bucket nommé au log serveur (`removeObjects`).
 */
export async function purgeTrash(db: PlatformDb, identity: Identity): Promise<number> {
  // E10-S02 (AC-a6) : les envois de fichiers abandonnés partent au passage de la corbeille, objets compris.
  await purgePendingFiles(db, identity)
  // Les exports d'arborescence dont l'URL a expiré partent aussi au passage de la corbeille (le paquet n'a pas de tâche planifiée).
  await purgeExpiredExports(fileStore(), identity.org.id)
  const [purged] = await inTransaction(db, "trash: purge", (sql) => sql<{ nodes: number; files: string[] }[]>`
    select nodes, files::text[] as files from platform.purge_trash(${identity.org.id})`)
  await removeObjects(identity.org.id, purged.files)
  return purged.nodes
}

/** Ce que l'arbre garde en place ne part pas à la corbeille (AC9 d'E03-S07, P39), dit à la façon du refus. */
async function refuseStructure(db: PlatformDb, identity: Identity, node: NodeRow): Promise<void> {
  const structure = await structureOf(db, identity, node)
  if (!structure) return
  const reasons: Record<typeof structure.kind, string> = {
    root: "it is the root of the tree.",
    private: "it holds the personal spaces.",
    space: "it is a personal space; delete the pages inside it instead.",
    context: "a Contexte stays at the head of its team; delete the pages inside it instead.",
    team: "it is the folder of a team; delete the team, or the pages inside it.",
    holder: "the folder of a team is under it; delete that team first, or the other pages inside it.",
  }
  throw new PlatformError("invalid_arguments", `${node.path} cannot be deleted: ${reasons[structure.kind]}`)
}

type Descendant = { id: string; path: string; owner_kind: string | null }

/** Les descendants vivants d'un nœud (par le préfixe de son chemin), une lecture, triés par chemin. */
async function liveDescendants(db: PlatformDb, identity: Identity, node: NodeRow): Promise<Descendant[]> {
  return inTransaction(db, "trash: descendants", (sql) => sql<Descendant[]>`
    select id, path, owner_kind from platform.nodes where org_id = ${identity.org.id} and deleted_at is null and starts_with(path, ${`${node.path}/`})
     order by path`)
}

/**
 * Ce que la corbeille a décidé, sans rien écrire : le nœud, ses descendants vivants que la personne voit, et ceux qui
 * partent avec lui sans qu'elle les voie (`carried`) : des contenus Privés d'autres personnes rangés hors de leur Privé.
 */
type TrashPlan = { node: NodeRow; descendants: { id: string; path: string }[]; carried: string[] }

/**
 * La décision de la corbeille (AC-b11), sans écrire : le nœud lu par `findTarget` ; ce que l'arbre garde en
 * place refusé ; la gestion exigée. Un contenu que la personne ne voit pas sous le nœud refuse la corbeille (sa purge
 * l'effacerait sans que son propriétaire le sache, HN-E05S10e-3), sauf un contenu Privé d'une autre personne rangé hors
 * de son Privé (décidé par JB le 19/12/2026, le lieu décide) : il part avec le dossier, et sa personne le retrouve dans
 * sa propre corbeille (`listTrash`), d'où elle le restaure. Le refus reste pour tout autre contenu caché : un contenu
 * d'équipe fermé par une règle `none`, le contenu d'une autre équipe rangé dessous, un contenu Privé rangé dans le Privé
 * de sa personne. Lue par `trashNode` et par le récapitulatif de `node.trash` (E11-S02, AC-e1).
 */
async function trashPlan(db: PlatformDb, identity: Identity, target: NodeTarget): Promise<TrashPlan> {
  const found = await findTarget(db, identity, target)
  const { node } = found
  await refuseStructure(db, identity, node)
  if (found.level < ACCESS_LEVELS.manage) await requireNodeLevel(db, identity, { id: node.id, path: node.path }, "trash")
  const all = await liveDescendants(db, identity, node)
  const levels = await nodeLevels(db, identity, all.map((row) => row.id))
  const hidden = all.filter((row) => (levels.get(row.id) ?? ACCESS_LEVELS.none) === ACCESS_LEVELS.none)
  const inOwnSpace = await inOwnPrivateSpace(db, hidden.filter((row) => row.owner_kind === "user").map((row) => row.id))
  const carried = hidden.filter((row) => row.owner_kind === "user" && !inOwnSpace.has(row.id)).map((row) => row.id)
  const blocking = hidden.length - carried.length
  if (blocking > 0) {
    throw new PlatformError(
      "forbidden",
      `${node.path} holds ${blocking} ${blocking === 1 ? "page" : "pages"} you cannot see: their owners must move them out before it is deleted.`,
    )
  }
  const seen = new Set(carried)
  return { node, descendants: all.filter((row) => !seen.has(row.id)).map(({ id, path }) => ({ id, path })), carried }
}

/**
 * Met un nœud et son sous-arbre à la corbeille (AC-b11) : la décision (`trashPlan`), puis purge d'abord
 * l'ancien et, sous le verrou de l'arbre, une écriture de `deleted_at`, gardée par le chemin lu et par
 * les descendants jugés : un nœud déplacé, ou un contenu rangé dessous entre-temps, rend `conflict`. Rend
 * le nombre de nœuds partis, lui compris. Une fois la corbeille écrite, les personnes dont une page Privée est partie
 * avec le dossier d'une autre reçoivent un email (`tellPageOwners`), dont l'échec ne change rien au geste.
 */
export async function trashNode(db: PlatformDb, identity: Identity, input: unknown, mail: TrashMailOptions = {}): Promise<Mutation<{ path: string; count: number }>> {
  const parsed = nodePathBodySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const plan = await trashPlan(db, identity, { path: parsed.data.path })
  const { node } = plan
  const descendants = [...plan.descendants.map((row) => row.id), ...plan.carried]
  const teamId = teamOf(await ownerOf(db, node.id))
  await purgeTrash(db, identity)
  const changed = () => changedMeanwhile("trashNode", node.id, `${node.path} changed meanwhile: reload it and try again.`)
  const trashed = await inTransaction(db, "trash: put", async (sql) => {
    // Le verrou de l'arbre (7301, que prennent une création et un déplacement sous un jeton), puis les
    // descendants relus : un contenu rangé dessous depuis la décision n'a pas été jugé, il ne part pas.
    await sql`select pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(${identity.org.id}::text))`
    const [unjudged] = await sql<{ id: string }[]>`
      select id from platform.nodes
       where org_id = ${identity.org.id} and deleted_at is null and starts_with(path, ${`${node.path}/`})
         and not (id = any(${descendants}::uuid[]))
       limit 1`
    if (unjudged) throw changed()
    // Le nœud mis à la corbeille garde qui l'y a mis (`updated_by`) : ce que dit la corbeille d'un contenu Privé parti
    // avec lui. Ses descendants gardent le leur.
    return sql<TrashedRow[]>`
      update platform.nodes set deleted_at = now(), updated_by = case when id = ${node.id} then ${identity.user.id}::uuid else updated_by end
       where org_id = ${identity.org.id} and deleted_at is null
         and ((id = ${node.id} and path = ${node.path}) or starts_with(path, ${`${node.path}/`}))
      returning id, parent_id, path, title, kind, to_json(deleted_at) #>> '{}' as deleted_at, owner_kind, owner_team_id, owner_user_id, updated_by`
  })
  const top = trashed.find((row) => row.id === node.id)
  if (!top) throw changed()
  // Vues ou non par qui supprime : les pages que la corbeille range chez une autre personne, et elles seules.
  const pages = trashItems(trashed).flatMap(({ trashedWith, owner_user_id, title }) => (trashedWith && owner_user_id && owner_user_id !== identity.user.id ? [{ ownerId: owner_user_id, title }] : []))
  await tellPageOwners(db, identity, { folder: { id: node.id, path: node.path, title: node.title }, purgeAt: purgeDate(top), pages }, mail)
  // Les contenus Privés d'autres personnes partis avec lui ne se comptent pas : la personne ne les voit pas.
  const seen = new Set(plan.carried)
  return { data: { path: node.path, count: trashed.filter((row) => !seen.has(row.id)).length }, target: node.path, teamId }
}

type TrashedRow = {
  id: string
  parent_id: string | null
  path: string
  title: string
  kind: string
  deleted_at: string
  owner_kind: string | null
  owner_team_id: string | null
  owner_user_id: string | null
  updated_by: string | null
}

/**
 * Parti avec son dossier, mais à une autre personne : un contenu Privé dont le parent est entré à la corbeille au même
 * moment et n'est pas à la même personne (le haut de son espace est lui-même : rangé hors de son Privé). Il fait son
 * propre élément, que sa personne gère (décidé par JB le 19/12/2026).
 */
function carriedWith(row: TrashedRow, parent: TrashedRow | undefined): boolean {
  if (!parent || parent.deleted_at !== row.deleted_at || row.owner_kind !== "user") return false
  return parent.owner_kind !== row.owner_kind || parent.owner_user_id !== row.owner_user_id || parent.owner_team_id !== row.owner_team_id
}

/** Quand un nœud à la corbeille est purgé : `TRASH_DAYS` jours après son entrée. */
function purgeDate(row: TrashedRow): string {
  return new Date(new Date(row.deleted_at).getTime() + TRASH_DAYS * DAY_MS).toISOString()
}

type TrashedItem = TrashedRow & { count: number; trashedWith: TrashedRow | null }

/**
 * Les éléments de la corbeille (un nœud mis à la corbeille avec son sous-arbre) : un nœud à la corbeille
 * dont le parent ne l'est pas, ou pas depuis la même date, et un contenu Privé parti avec le dossier d'une autre
 * personne (`carriedWith`) ; `count` compte les nœuds partis avec lui, hors de ces derniers et de ce qu'ils rangent ;
 * `trashedWith`, pour ceux-là, le nœud mis à la corbeille (le plus haut parti au même moment).
 */
function trashItems(rows: readonly TrashedRow[]): TrashedItem[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const parentOf = (row: TrashedRow) => (row.parent_id === null ? undefined : byId.get(row.parent_id))
  const isItem = (row: TrashedRow) => {
    const parent = parentOf(row)
    return !parent || parent.deleted_at !== row.deleted_at || carriedWith(row, parent)
  }
  // L'élément d'un nœud : lui-même s'il en est un, sinon celui de son parent.
  const itemOf = (row: TrashedRow): TrashedRow => (isItem(row) ? row : itemOf(parentOf(row) ?? row))
  const topOf = (row: TrashedRow): TrashedRow => {
    const parent = parentOf(row)
    return parent && parent.deleted_at === row.deleted_at ? topOf(parent) : row
  }
  return rows.filter(isItem).map((root) => ({
    ...root,
    count: rows.filter((row) => itemOf(row).id === root.id).length,
    trashedWith: carriedWith(root, parentOf(root)) ? topOf(root) : null,
  }))
}

/**
 * La corbeille de l'organisation (AC-b11) : purge d'abord ce qui y dort depuis plus de 30 jours, puis
 * les éléments que la personne peut gérer (niveau 3, décidé sur le nœud à la corbeille), le plus récent
 * d'abord, avec leur date de purge. Un contenu Privé parti avec le dossier d'une autre personne y figure pour sa
 * personne, avec ce dossier et qui l'a mis à la corbeille (`trashedWith`), et où « Restaurer » le ramène tant que ce
 * dossier y est : la racine de son Privé (`restoresTo`, décidé par JB le 19/12/2026).
 */
export async function listTrash(db: PlatformDb, identity: Identity): Promise<TrashItem[]> {
  await purgeTrash(db, identity)
  const rows = await inTransaction(db, "trash: list", (sql) => sql<TrashedRow[]>`
    select id, parent_id, path, title, kind, to_json(deleted_at) #>> '{}' as deleted_at, owner_kind, owner_team_id, owner_user_id, updated_by
      from platform.nodes where org_id = ${identity.org.id} and deleted_at is not null
     order by deleted_at desc, path limit ${TRASH_ROWS}`)
  const items = trashItems(rows)
  const decisions = await nodeDecisions(db, identity, items.map((item) => item.id), { trashed: true })
  const kept = items.filter((item) => (decisions.get(item.id)?.level ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.manage)
  const names = kept.some((item) => item.trashedWith) ? await memberNames(db, identity.org.id) : new Map<string, string>()
  const ownSpace = privateSpaceOf(identity)
  return kept
    .sort((a, b) => (a.deleted_at < b.deleted_at ? 1 : a.deleted_at > b.deleted_at ? -1 : a.path < b.path ? -1 : 1))
    .map((item) => ({
      path: item.path,
      title: item.title,
      kind: item.kind,
      deletedAt: item.deleted_at,
      count: item.count,
      purgeAt: purgeDate(item),
      ...(item.trashedWith
        ? {
            trashedWith: { folder: item.trashedWith.path, by: names.get(item.trashedWith.updated_by ?? "") ?? null },
            ...(ownSpace && item.owner_user_id === identity.user.id ? { restoresTo: ownSpace } : {}),
          }
        : {}),
    }))
}

/** L'espace personnel de la personne, `private/<handle>` ; `null` sans `handle` (l'équipe plateforme sans fiche). */
function privateSpaceOf(identity: Identity): string | null {
  const handle = identity.member.profile.handle
  return handle ? `private/${handle}` : null
}

/** Un nœud à la corbeille de l'organisation, par son chemin ; `null` sinon. */
async function trashedNode(db: PlatformDb, identity: Identity, path: string): Promise<NodeRow | null> {
  const [row] = await inTransaction(db, "trash: node", (sql) => sql<{ node: NodeRow }[]>`
    select to_json(n) as node from (select ${sql(NODE_SQL_COLUMNS)} from platform.nodes
                                     where org_id = ${identity.org.id} and path = ${path} and deleted_at is not null) n`)
  return row?.node ?? null
}

/** Où revient un nœud restauré : son parent, et son chemin libre ; `toPrivate` quand il revient à la racine de son Privé. */
type RestorePlace = { parentId: string; path: string; toPrivate: boolean }

/**
 * Où revient un nœud restauré (HN-E05S10e-4) : sous son parent s'il est vivant ; sinon sous son plus
 * proche ancêtre vivant (un espace personnel, le dossier d'une équipe ou la racine ne vont jamais à la
 * corbeille), qu'il faut pouvoir écrire, à un chemin libre au même segment. Revenir sous un autre parent déplace le
 * nœud : dans le Privé d'une autre personne, il faut gérer son parent et l'ancêtre qui le reçoit, et ne pas sortir de ce
 * Privé (`refuseOthersPrivateMove`, décidé par JB le 18/12/2026). Un contenu de son propre Privé rangé hors de lui (parti
 * avec le dossier d'une autre personne) revient à la racine de son Privé, sans attendre ce dossier (décidé par JB le
 * 19/12/2026).
 */
async function restorePlace(db: PlatformDb, identity: Identity, node: NodeRow): Promise<RestorePlace | null> {
  const paths = ancestorPaths(node.path)
  type Ancestor = Pick<NodeRow, "id" | "path" | "owner_kind" | "owner_user_id"> & { deleted_at: string | null }
  const ancestors = await inTransaction(db, "trash: ancestors", (sql) => sql<Ancestor[]>`
    select id, path, owner_kind, owner_user_id, deleted_at::text from platform.nodes where org_id = ${identity.org.id} and path = any(${paths})`)
  const parent = ancestors.find((row) => row.id === node.parent_id)
  if (parent && parent.deleted_at === null) return null
  const own = await ownPrivateReturn(db, identity, node)
  if (own) return own
  const live = ancestors.filter((row) => row.deleted_at === null).sort((a, b) => b.path.length - a.path.length)[0]
  if (!live) throw new PlatformError("internal", "Internal error.")
  // Revenir sous un autre parent est un déplacement : le Privé d'une autre personne le juge (#415).
  await refuseOthersPrivateMove(db, identity, node, live)
  if ((await nodeLevel(db, identity, live.id)) < ACCESS_LEVELS.write) {
    const owner = await ownerOf(db, live.id)
    throw new PlatformError("forbidden", reservedTo("write", `under ${live.path}`, owner ? await describeOwner(db, identity, owner) : "its managers"))
  }
  return { parentId: live.id, path: await freePath(db, identity, { parent: live.path, segment: lastSegment(node.path), nodeId: node.id }), toPrivate: false }
}

/**
 * Un contenu de son propre Privé rangé hors de lui, son dossier à la corbeille : sa personne le ramène à la racine de son
 * Privé (`private/<handle>`), à un chemin libre au même segment ; `null` pour tout autre nœud, ou sans espace personnel.
 */
async function ownPrivateReturn(db: PlatformDb, identity: Identity, node: NodeRow): Promise<RestorePlace | null> {
  const space = privateSpaceOf(identity)
  if (!space || node.owner_kind !== "user" || node.owner_user_id !== identity.user.id) return null
  if ((await inOwnPrivateSpace(db, [node.id])).has(node.id)) return null
  const [home] = await inTransaction(db, "trash: private space", (sql) => sql<{ id: string }[]>`
    select id from platform.nodes where org_id = ${identity.org.id} and path = ${space} and deleted_at is null`)
  if (!home) return null
  return { parentId: home.id, path: await freePath(db, identity, { parent: space, segment: lastSegment(node.path), nodeId: node.id }), toPrivate: true }
}

/**
 * Restaure un élément de la corbeille (AC-b11) : le nœud et ce qui est parti avec lui (même date), à sa
 * place, ou sous son plus proche ancêtre vivant (`restorePlace`) ; la gestion du nœud exigée (décidée
 * sur le nœud à la corbeille). Une transaction : la sortie de la corbeille, puis le déplacement s'il
 * faut (la base réécrit les chemins du sous-arbre et inscrit les anciens, E01-S04, E01-S06).
 */
export async function restoreNode(db: PlatformDb, identity: Identity, input: unknown): Promise<Mutation<{ path: string; from: string; count: number; toPrivate?: true }>> {
  const parsed = nodePathBodySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const node = await trashedNode(db, identity, parsed.data.path)
  if (!node) throw new PlatformError("not_found", `Nothing in the trash at ${parsed.data.path}.`)
  await requireNodeLevel(db, identity, { id: node.id, path: node.path }, "restore")
  const place = await restorePlace(db, identity, node)
  const changed = () => changedMeanwhile("restoreNode", node.id, `${node.path} changed meanwhile: reload the trash and try again.`)
  const count = await inTransaction(db, "trash: restore", async (sql) => {
    const restored = await sql<{ id: string }[]>`
      update platform.nodes set deleted_at = null
       where org_id = ${identity.org.id}
         and deleted_at = (select t.deleted_at from platform.nodes t where t.org_id = ${identity.org.id} and t.id = ${node.id} and t.path = ${node.path})
         and (id = ${node.id} or starts_with(path, ${`${node.path}/`}))
      returning id`
    if (!restored.some((row) => row.id === node.id)) throw changed()
    if (place) {
      const moved = await sql`
        update platform.nodes set parent_id = ${place.parentId}, path = ${place.path}, updated_by = ${identity.user.id}
         where org_id = ${identity.org.id} and id = ${node.id} and path = ${node.path}
        returning id`
      if (moved.length === 0) throw changed()
    }
    return restored.length
  })
  const path = place?.path ?? node.path
  // Revenu à la racine de son Privé, son dossier restant à la corbeille : la réponse le dit (`toPrivate`).
  return { data: { path, from: node.path, count, ...(place?.toPrivate ? { toPrivate: true } : {}) }, target: path, teamId: teamOf(await ownerOf(db, node.id)) }
}

/** « A manager can restore it… » : où restaurer, par l'écran Corbeille de l'adresse appelée (AC-e1, AC-e2). */
function restoreHint(context: FunctionContext): string {
  return `A manager can restore it for ${TRASH_DAYS} days from the Trash screen (${context.origin ?? ""}/trash); after that it is erased.`
}

/** « with 3 pages under it » : le compte des descendants. */
function underIt(count: number): string {
  return `with ${count} ${count === 1 ? "page" : "pages"} under it`
}

/**
 * Qui perd l'accès si ce contenu part à la corbeille (`GET trash/impact?path=|id=`, le dialogue de suppression de l'écran) :
 * les contrôles de `trashNode` d'abord (`trashPlan` : la gestion, tout ce qu'il porte visible), sans rien écrire.
 */
export async function trashImpact(db: PlatformDb, identity: Identity, input: unknown): Promise<TrashImpact> {
  const { node, descendants } = await trashPlan(db, identity, nodeAddress(input))
  const ownerTeamId = teamOf(await ownerOf(db, node.id))
  return { path: node.path, shared: await sharedWith(db, identity, { nodeIds: [node.id, ...descendants.map((row) => row.id)], ownerTeamId }) }
}

/**
 * Le récapitulatif d'AC-e1 : les contrôles de `trashNode` (`trashPlan`), sans rien écrire ; 20 chemins au plus ; puis qui
 * perd l'accès, quand le contenu ou un contenu dessous est partagé hors de son équipe.
 */
async function summarizeTrash(context: FunctionContext, args: { path: string }): Promise<FunctionSummary> {
  const { node, descendants, carried } = await trashPlan(context.db, context.identity, { path: args.path })
  const listed = descendants.length > 0 ? [boundedList(descendants.map((row) => `- ${row.path}`), "\n")] : []
  // Les contenus Privés d'autres personnes rangés dessous partent aussi, sans être nommés : leur personne les retrouve.
  const others =
    carried.length > 0
      ? [`${carried.length} ${carried.length === 1 ? "page" : "pages"} of other people's private spaces kept under it go too, to their owners' trash, where they can restore them.`]
      : []
  const under = descendants.length > 0 ? `, ${underIt(descendants.length)}:` : "."
  const ownerTeamId = teamOf(await ownerOf(context.db, node.id))
  const shared = sharedWithLine(await sharedWith(context.db, context.identity, { nodeIds: [node.id, ...descendants.map((row) => row.id)], ownerTeamId }))
  const text = [`About to move ${node.path} (${node.kind} « ${node.title} ») to the trash${under}`, ...listed, ...others, ...(shared ? [shared] : []), restoreHint(context)]
  return { text: text.join("\n"), data: { path: node.path, kind: node.kind, title: node.title, pages_under: descendants.length } }
}

export const nodeTrash = defineFunction({
  name: "node.trash",
  connector: "node",
  class: "sensitive",
  origin: "paquet",
  description:
    "Moves a page, procedure or table to the trash with everything under it, as Delete does on the screen: it disappears at once, and a manager can restore it from the Trash screen for 30 days before it is erased. Use it when the user asks to delete a content. Two steps: a summary of what would go, then confirm set to its confirm_token after the user agreed. Needs the manage level.",
  schema: nodePathArgsSchema,
  examples: [{ path: "ventes/essai" }],
  refusals: [
    "Unknown path: not a node you can read.",
    "The root, a personal space, a Contexte or the folder of a team: they stay in place; delete the pages inside instead.",
    "Deleting is reserved to those who manage the node: the refusal says whom to ask.",
    "Pages under it that you cannot see, other than private pages of other people (those go to their owners' trash): their owners must move them out first.",
    "The node changed meanwhile: read it again, then retry.",
  ],
  summarize: summarizeTrash,
  run: async (context, args) => {
    const { data, teamId } = await trashNode(context.db, context.identity, args, { calledOrigin: context.origin })
    const pages = data.count - 1
    return {
      text: `${data.path} moved to the trash${pages > 0 ? ` ${underIt(pages)}` : ""}. ${restoreHint(context)}`,
      data: { path: data.path, pages_under: pages },
      teamId,
    }
  },
})
