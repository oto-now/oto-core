// Passer dans l'espace de la destination (décidé par JB le 17/12/2026, qui revient sur « un déplacement ne change pas
// l'espace » du 03/11 et sur « aucun geste de membre » du 14/12) : un contenu déplacé sous le dossier d'une équipe ou de
// Tout le monde peut prendre l'espace de son nouveau parent, sur demande explicite (`space: "destination"` de
// `nodes/move` et de `node.move`), avec les mêmes règles qu'un transfert (`transferOwner`) : écrire dans l'espace qui le
// reçoit (`refuseDestination`) et gérer chacun de ses descendants du même espace, qui le suivent (`sameSpaceHeirs`, règle
// `heirsIn`) ; le nœud du Privé d'une autre personne n'en change pas (`refuseOthersPrivateSpace`, comme le transfert ;
// `nodes_gesture_guard` depuis `20261218100938`) ; les contenus d'autres espaces rangés dessous gardent le leur. La gestion du nœud et l'écriture sous le
// nouveau parent restent celles du déplacement. Lu par le déplacement (`move.ts`) et par son aperçu (`move-impact.ts`).
// Sans lui, une page rangée par sa propriétaire dans le dossier de son équipe y restait invisible de l'équipe, et aucun
// geste de membre ne l'y faisait passer.
//
// Les règles d'un changement d'espace vivent ici, partagées avec le transfert (`admin/nodes.ts`, qui les importe) :
// `move.ts` est lu par le catalogue (`node.move`), qui n'évalue aucun module de `admin/` (`import-cycles.test.ts`).
import { ACCESS_LEVELS, describeOwner, nodeLevels, reservedTo, type Owner } from "../access"
import type { ResolvedRef } from "../admin/context"
import type { PlatformDb } from "../db"
import { memberDirectory } from "../directory"
import { inTransaction, isPlatformError, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { teamFolderPath } from "../team-folder"
import { findNode, parentPath, ROOT_PATH, type NodeRow } from "./lookup"
import { ownerOf, refuseOthersPrivateSpace } from "./view"

/**
 * Les descendants qui partagent l'espace du nœud (H52) : de parent en enfants, tant qu'ils portent le même
 * propriétaire que lui ; un descendant d'un autre espace (rendu personnel, transféré) et ce qu'il range gardent le leur.
 */
export async function heirsIn(sql: Tx, org: string, node: NodeRow): Promise<string[]> {
  const owner = [node.owner_kind, node.owner_team_id ?? null, node.owner_user_id ?? null]
  const rows = await sql<{ id: string }[]>`
    with recursive heirs as (
      select n.id from platform.nodes n
       where n.org_id = ${org} and n.parent_id = ${node.id}
         and (n.owner_kind, n.owner_team_id, n.owner_user_id) is not distinct from (${owner[0]}::text, ${owner[1]}::uuid, ${owner[2]}::uuid)
      union
      select n.id from platform.nodes n join heirs h on n.parent_id = h.id
       where n.org_id = ${org}
         and (n.owner_kind, n.owner_team_id, n.owner_user_id) is not distinct from (${owner[0]}::text, ${owner[1]}::uuid, ${owner[2]}::uuid)
    )
    select id from heirs order by id`
  return rows.map((row) => row.id)
}

function heirsOf(db: PlatformDb, identity: Identity, node: NodeRow): Promise<string[]> {
  return inTransaction(db, "transfer: descendants", (sql) => heirsIn(sql, identity.org.id, node))
}

/**
 * Les héritiers que l'appelant lit (niveau ≥ 1), et ceux qu'il ne gère pas (niveau < 3), en un lot
 * (`security-patterns.md § Droits dans le service`) : le transfert les écrit tous, et `nodes_gesture_guard` exige la
 * gestion de chacun ; le service refuse donc avant l'aperçu, plutôt que la base après.
 */
async function heirLevels(db: PlatformDb, identity: Identity, ids: string[]): Promise<{ readable: number; unmanaged: number }> {
  const levels = await nodeLevels(db, identity, ids)
  const of = (id: string) => levels.get(id) ?? ACCESS_LEVELS.none
  return { readable: ids.filter((id) => of(id) >= ACCESS_LEVELS.read).length, unmanaged: ids.filter((id) => of(id) < ACCESS_LEVELS.manage).length }
}

/**
 * Les descendants du même espace que le nœud, qui le suivent quand il change d'espace, avec ceux que l'appelant lit et
 * ceux qu'il ne gère pas (`heirLevels`). Lu par le transfert et par le déplacement qui passe dans l'espace de sa
 * destination (décidé par JB le 17/12/2026), qui suivent la même règle `heirsIn`.
 */
export async function sameSpaceHeirs(db: PlatformDb, identity: Identity, node: NodeRow): Promise<{ heirs: string[]; readable: number; unmanaged: number }> {
  const heirs = await heirsOf(db, identity, node)
  return { heirs, ...(await heirLevels(db, identity, heirs)) }
}

/** Des héritiers que l'appelant ne gère pas : le transfert les laisserait dans un autre espace que le nœud. */
export function unmanagedRefusal(path: string, unmanaged: number): PlatformError {
  const pages = unmanaged === 1 ? "1 content" : `${unmanaged} contents`
  return new PlatformError(
    "forbidden",
    `${path} holds ${pages} of the same space that you do not manage: the transfer would move them too. Ask an administrator of the organisation.`,
  )
}

/**
 * L'espace qui reçoit un nœud, tel que `refuseDestination` le juge : une référence résolue (`ResolvedRef`), ou l'espace
 * qu'un déplacement lit sur sa destination (l'équipe et la personne par ce qu'en dit le refus).
 */
export type SpaceTarget = { kind: "org" } | { kind: "inherit" } | { kind: "team"; team: Pick<ResolvedTeam, "id" | "name"> } | { kind: "user"; person: { userId: string; name: string } }

type ResolvedTeam = Extract<ResolvedRef, { kind: "team" }>["team"]

/**
 * L'espace qui reçoit le nœud (règle de JB du 27/11, qui remplace la fiche D18 B) : y écrire, comme pour y créer un
 * contenu, administrateur compris. Son propre Privé : toujours ; le Privé d'une autre personne : jamais, décidé sans
 * requête ; Tout le monde : l'écriture sur la racine ; une équipe : l'écriture sur son dossier ; `inherit` : l'écriture
 * sur le parent, dont le nœud tiendra son propriétaire. `nodes_gesture_guard` (`20261202185231`) juge la même règle.
 */
export async function refuseDestination(db: PlatformDb, identity: Identity, node: NodeRow, target: { resolved: SpaceTarget; parent: string }): Promise<void> {
  const { resolved } = target
  if (resolved.kind === "user") {
    if (resolved.person.userId === identity.user.id) return
    throw new PlatformError(
      "forbidden",
      `${node.path} cannot go to the private space of ${resolved.person.name}: only they put content there. Give it to yourself, or to a team or the organisation you write in.`,
    )
  }
  const place = resolved.kind === "org" ? "the organisation (Tout le monde)" : resolved.kind === "team" ? `team ${resolved.team.name}` : `${target.parent} (its parent)`
  const path =
    resolved.kind === "org" ? ROOT_PATH : resolved.kind === "team" ? await inTransaction(db, "space pass: team folder", (sql) => teamFolderPath(sql, identity.org.id, resolved.team.id)) : target.parent
  const found = path === null ? null : await findNode(db, identity, path)
  // Le dossier d'une équipe porte l'équipe pour propriétaire (`teams_tree_sync`) ; sans lui, rien où écrire.
  const there = resolved.kind === "team" && found?.node.owner_team_id !== resolved.team.id ? null : found
  if (there && there.level >= ACCESS_LEVELS.write) return
  const owner: Owner | null = resolved.kind === "team" ? { kind: "team", teamId: resolved.team.id, userId: null } : there ? await ownerOf(db, there.node.id) : null
  const who = owner ? await describeOwner(db, identity, owner) : "its managers"
  throw new PlatformError("forbidden", `${node.path} cannot go to ${place}: you do not write there. ${reservedTo("write", `in ${place}`, who)}`)
}

/** Ce qu'un passage écrit : le propriétaire de la destination, et les descendants du même espace qui le suivent. */
export type SpacePassPlan = { owner: Owner; heirs: string[]; readable: number }

/**
 * Un passage jugé : son plan, et son refus quand il en a un (`owner` : un nœud du Privé d'une autre personne ;
 * `destination` : l'espace ; `heirs` : un descendant non géré).
 */
export type SpacePassVerdict = SpacePassPlan & { blocked: { reason: "owner" | "destination" | "heirs"; error: PlatformError } | null }

/** Le propriétaire écrit sur un nœud ; `null` sans propriétaire (un nœud en porte toujours un depuis 20261210074618). */
export function ownerOfRow(node: Pick<NodeRow, "owner_kind" | "owner_team_id" | "owner_user_id">): Owner | null {
  const kind = node.owner_kind
  if (kind !== "org" && kind !== "team" && kind !== "user") return null
  return { kind, teamId: node.owner_team_id ?? null, userId: node.owner_user_id ?? null }
}

export function sameOwner(a: Owner | null, b: Owner | null): boolean {
  return a !== null && b !== null && a.kind === b.kind && a.teamId === b.teamId && a.userId === b.userId
}

/** L'espace d'un propriétaire tel que `refuseDestination` le juge : l'équipe par son dossier et son nom, la personne par son nom. */
async function targetOf(db: PlatformDb, identity: Identity, owner: Owner): Promise<SpaceTarget> {
  if (owner.kind === "org") return { kind: "org" }
  if (owner.kind === "team") {
    const [team] = await inTransaction(db, "space pass: team", (sql) => sql<{ id: string; name: string }[]>`
      select id, name from platform.teams where org_id = ${identity.org.id} and id = ${owner.teamId}`)
    // Une équipe propriétaire existe toujours (`nodes.owner_team_id`, clé différée sans action) : sans elle, rien où écrire.
    if (!team) throw new PlatformError("internal", "Internal error.")
    return { kind: "team", team }
  }
  const person = (await memberDirectory(db, identity.org.id)).find((entry) => entry.userId === owner.userId)
  return { kind: "user", person: { userId: owner.userId ?? "", name: person?.name ?? "a former member" } }
}

/** Le refus d'un contrôle, rendu plutôt que levé ; une autre erreur lève. */
function refusalOf(check: Promise<void>): Promise<PlatformError | null> {
  return check.then(
    () => null,
    (error: unknown) => {
      if (isPlatformError(error)) return error
      throw error
    },
  )
}

/**
 * Le passage du nœud dans l'espace de `parent`, jugé sans rien écrire ; `null` quand il y est déjà (rien à passer). Les
 * refus, dans l'ordre du transfert (`decide`, `admin/nodes.ts`) : le nœud du Privé d'une autre personne, l'espace qui le
 * reçoit, puis les descendants du même espace qu'on ne gère pas.
 */
export async function spacePassVerdict(db: PlatformDb, identity: Identity, node: NodeRow, parent: NodeRow): Promise<SpacePassVerdict | null> {
  const owner = ownerOfRow(parent)
  if (!owner || sameOwner(ownerOfRow(node), owner)) return null
  const othersPrivate = await refusalOf(refuseOthersPrivateSpace(db, identity, node))
  if (othersPrivate) return { owner, heirs: [], readable: 0, blocked: { reason: "owner", error: othersPrivate } }
  const target = await targetOf(db, identity, owner)
  const refused = await refusalOf(refuseDestination(db, identity, node, { resolved: target, parent: parentPath(node.path) ?? ROOT_PATH }))
  if (refused) return { owner, heirs: [], readable: 0, blocked: { reason: "destination", error: refused } }
  const { heirs, readable, unmanaged } = await sameSpaceHeirs(db, identity, node)
  const blocked = unmanaged > 0 ? { reason: "heirs" as const, error: unmanagedRefusal(node.path, unmanaged) } : null
  return { owner, heirs, readable, blocked }
}

/** Le passage décidé : son plan, `null` quand le nœud est déjà dans l'espace de `parent` ; un refus lève, avant toute écriture. */
export async function decideSpacePass(db: PlatformDb, identity: Identity, node: NodeRow, parent: NodeRow): Promise<SpacePassPlan | null> {
  const verdict = await spacePassVerdict(db, identity, node, parent)
  if (!verdict) return null
  if (verdict.blocked) throw verdict.blocked.error
  return { owner: verdict.owner, heirs: verdict.heirs, readable: verdict.readable }
}
