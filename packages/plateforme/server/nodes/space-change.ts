// « Changer d'espace » (décidé par JB le 17/12/2026) : le geste d'un membre, sur l'écran d'un contenu, qui le met dans
// Tout le monde, une équipe ou son propre Privé, avec ses descendants du même espace, aux règles du transfert de
// l'administration (`describeTransfer`, `transferOwner` : gérer le nœud et chacun de ces descendants, écrire dans
// l'espace qui le reçoit ; une transaction). L'aperçu dit qui le verra une fois passé, l'appelant non compté
// (`moveLevels` sur le même parent, au propriétaire d'arrivée). Sans lui, une page Privée rangée dans le dossier de son
// équipe y restait invisible de l'équipe : `transferOwner` n'était servi qu'au MCP de l'équipe plateforme.
import { nodeSpaceSchema, type NodeSpaceInput, type SpaceChangeImpact } from "../../schemas"
import { ACCESS_LEVELS, moveLevels, type Owner } from "../access"
import { findTeam } from "../admin/context"
import { describeTransfer, transferOwner } from "../admin/nodes"
import type { PlatformDb } from "../db"
import { invalidInput } from "../errors"
import type { Identity } from "../identity"
import { findNode, unknownNode } from "./lookup"

/** Un changement d'espace fait : le chemin, les nœuds écrits (lui et ses descendants du même espace), l'équipe du journal. */
export type SpaceChange = { path: string; changed: number; teamId: string | null }

function parse(input: unknown): NodeSpaceInput {
  const parsed = nodeSpaceSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  return parsed.data
}

/** L'espace demandé en référence de propriétaire (`ownerRefSchema`) : son propre Privé par son email, comme l'administration le nomme. */
function ownerRef(identity: Identity, space: string): string {
  if (space === "everyone") return "org"
  if (space === "private") return `user:${identity.user.email}`
  return space
}

/** Le propriétaire d'arrivée, pour recalculer les niveaux ; l'équipe par son dossier (`findTeam`, son refus s'il n'existe pas). */
async function ownerOfSpace(db: PlatformDb, identity: Identity, space: string): Promise<Owner> {
  if (space === "everyone") return { kind: "org", teamId: null, userId: null }
  if (space === "private") return { kind: "user", teamId: null, userId: identity.user.id }
  return { kind: "team", teamId: (await findTeam(db, identity, space.slice("team:".length))).id, userId: null }
}

/** L'aperçu (`GET nodes/space`) : les refus du transfert d'abord, sans rien écrire ; puis qui le verra et qui suit. */
export async function spaceChangeImpact(db: PlatformDb, identity: Identity, input: unknown): Promise<SpaceChangeImpact> {
  const { path, space } = parse(input)
  const plan = await describeTransfer(db, identity, { path, owner: ownerRef(identity, space) })
  const found = await findNode(db, identity, plan.path)
  if (!found?.node.parent_id) throw unknownNode(path, identity.org.prefix)
  const owner = await ownerOfSpace(db, identity, space)
  const levels = await moveLevels(db, identity, { nodeId: found.node.id, parentId: found.node.parent_id, newPath: found.node.path, owner })
  if (!levels) throw unknownNode(path, identity.org.prefix)
  const sees = (map: ReadonlyMap<string, number>, userId: string) => (map.get(userId) ?? ACCESS_LEVELS.none) > ACCESS_LEVELS.none
  const viewers = levels.callers.filter((caller) => caller.userId !== identity.user.id && sees(levels.after, caller.userId))
  const gained = viewers.filter((caller) => !sees(levels.before, caller.userId)).length
  return { path: plan.path, unchanged: plan.unchanged, viewers: viewers.length, gained, heirs: plan.inheritors }
}

/** Le changement (`POST nodes/space`) : le transfert, ses refus décidés avant toute écriture ; le même espace n'écrit rien. */
export async function changeSpace(db: PlatformDb, identity: Identity, input: unknown): Promise<SpaceChange> {
  const { path, space } = parse(input)
  const done = await transferOwner(db, identity, { path, owner: ownerRef(identity, space) })
  if (done.unchanged) return { path: done.path, changed: 0, teamId: null }
  return { path: done.path, changed: done.changed, teamId: (await ownerOfSpace(db, identity, space)).teamId }
}
