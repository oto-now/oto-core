// L'espace d'un nœud créé par `write` (`droits-d-acces.md` § Propriétaires, déplacements, personnel ; décidé avec JB le
// 03/11) : Privé d'une personne, une équipe ou Tout le monde, écrit sur le nœud à sa création (migration
// 20261210074618), et la ligne de la réponse qui le dit. Une écriture qui ne nomme aucun espace partagé tombe dans le
// Privé de son auteur : le code le garantit, pas une consigne à l'assistant. Une création d'assistant qu'un dossier
// partagé de son Privé exposerait attend son accord (`confirm: true`, décidé par Alexis le 18/12/2026). Sans ce module, un
// chemin écrit hors d'un dossier d'équipe ou du Privé publiait la page à toute l'organisation.
import { nodeExposure, type NodeExposure, type Owner } from "../access"
import type { PlatformDb } from "../db"
import { PlatformError } from "../errors"
import type { Identity } from "../identity"
import { exposedOf, exposedText, type Exposed } from "./exposure"
import type { NodeRow } from "./lookup"
import { ownerTexts } from "./view"
import type { WriteOrigin } from "./write-result"

/** Ce que l'écriture demande : `everyone` (Tout le monde), `private` (le Privé de l'auteur), ou rien. */
export type SpaceAsked = "everyone" | "private" | undefined

/** Le propriétaire écrit sur une ligne de `nodes` ; `null` s'il n'en porte pas (impossible depuis 20261210074618). */
export function rowOwner(row: Pick<NodeRow, "owner_kind" | "owner_team_id" | "owner_user_id">): Owner | null {
  const { owner_kind: kind } = row
  if (kind !== "org" && kind !== "team" && kind !== "user") return null
  return { kind, teamId: row.owner_team_id ?? null, userId: row.owner_user_id ?? null }
}

/**
 * `space` ne range qu'une création : sur un nœud existant d'un autre espace, il serait ignoré sans le dire. Un
 * déplacement ne change pas l'espace ; un partage, si (décidé avec JB le 03/11).
 */
export function checkSpace(identity: Identity, node: NodeRow, space: SpaceAsked): void {
  if (space === undefined) return
  const owner = rowOwner(node)
  const same = space === "everyone" ? owner?.kind === "org" : owner?.kind === "user" && owner.userId === identity.user.id
  if (same) return
  throw new PlatformError(
    "invalid_arguments",
    `${node.path} already exists, in another space: space only places a new content. To change who sees it, ${identity.org.prefix}_call node.share.`,
  )
}

/**
 * Le propriétaire d'un nœud créé sous `parent` : `null` pour l'espace du parent (la base le recopie), sinon le Privé de
 * l'auteur. Nomment un espace : `space`, un parent dans une équipe ou dans un Privé (le chemin y écrit), et le geste de
 * l'écran, qui crée sous la section où la personne a cliqué. Sinon, sous Tout le monde, c'est le Privé de l'auteur.
 */
export function ownerAtCreation(identity: Identity, input: { parent: NodeRow; space: SpaceAsked; origin: WriteOrigin }): Owner | null {
  const { parent, space, origin } = input
  const inParent = rowOwner(parent)
  const own: Owner = { kind: "user", teamId: null, userId: identity.user.id }
  if (space === "everyone") {
    if (inParent?.kind !== "org") {
      throw new PlatformError(
        "invalid_arguments",
        `space everyone creates in the shared space, and ${parent.path} is not in it: create the content under a folder of the shared space, or share it afterwards with ${identity.org.prefix}_call node.share.`,
      )
    }
    return null
  }
  const named = space === undefined && (inParent?.kind !== "org" || origin.kind === "human")
  if (named) return null
  if (inParent?.kind === "user" && inParent.userId === identity.user.id) return null
  if (!identity.member.profile.handle) {
    throw new PlatformError(
      "invalid_arguments",
      `You have no private space in ${identity.org.name}, where a content written without a space goes: pass space "everyone", or write under a team folder.`,
    )
  }
  return own
}

/** « shared through private/marc/projets: team Ventes (read) », sur l'exposition d'un nœud et ses champs. */
function sharedThrough(exposure: NodeExposure | null, exposed: readonly Exposed[]): string {
  return `shared through ${exposure?.through.join(", ") ?? ""}: ${exposedText(exposed)}`
}

/** Où écrire à la place, dans son Privé : `private/<handle>/`. */
function elsewhereIn(identity: Identity): string {
  return `private/${identity.member.profile.handle ?? "<handle>"}/`
}

/**
 * Le premier temps d'une création qui exposerait un contenu de son Privé (décidé par Alexis le 18/12/2026 : un geste en
 * deux temps) : sous un dossier de son propre Privé qu'un partage ouvre à d'autres, une écriture d'assistant sans
 * `confirm: true` ne crée rien et rend qui verrait la page, pour que l'assistant demande l'accord de la personne. Le nœud
 * prendrait le propriétaire du parent (`owner` nul) et ses règles, rien de plus : son exposition est celle du parent
 * (`nodeExposure`, mêmes règles comptées sous le même plancher). Seules les portes qui portent `confirm` le demandent
 * (`confirmable` : `write`, `node.write_many`) ; une création dans une équipe, dans Tout le monde ou dans un Privé non
 * partagé, et toute modification, restent en un temps.
 */
export async function requireExposureConfirmed(
  db: PlatformDb,
  identity: Identity,
  creation: { path: string; parent: NodeRow; owner: Owner | null; origin: WriteOrigin; confirmed: boolean },
): Promise<void> {
  const { parent, origin } = creation
  if (origin.kind !== "agent" || origin.confirmable !== true || creation.confirmed || creation.owner !== null) return
  const inParent = rowOwner(parent)
  if (inParent?.kind !== "user" || inParent.userId !== identity.user.id) return
  const exposure = await nodeExposure(db, identity, parent.id)
  const exposed = exposure ? await exposedOf(db, identity, exposure) : []
  if (exposed.length === 0) return
  throw new PlatformError(
    "needs_confirmation",
    `${creation.path} would go in your private space, but it is ${sharedThrough(exposure, exposed)} would see it. Nothing was written. Show this to the user and ask for explicit approval, then call again with confirm: true, or write it elsewhere in ${elsewhereIn(identity)}.`,
  )
}

/** La ligne d'une création et ses champs : l'espace, et ce qui l'ouvre au-delà (`exposed`, vide sans partage). */
export type SpaceLine = { text: string; space: "everyone" | "team" | "private"; exposed: Exposed[] }

/**
 * La ligne de la réponse d'une création (décidé avec JB le 02/11 : la portée dite après coup) : l'espace où le nœud est
 * tombé et qui le lit ; `defaulted`, quand l'écriture n'a nommé aucun espace et que le Privé l'a pris. Un nœud créé sous
 * un dossier partagé hérite du partage (décidé par Alexis le 14/12/2026) : la ligne nomme alors à qui il est exposé. Dans
 * son Privé, l'assistant l'a dit avant et a reçu l'accord (`requireExposureConfirmed`, 18/12/2026) ; ailleurs, et par une
 * porte sans `confirm`, il valide, revient vers la personne ou écrit ailleurs. Sans partage, la ligne ne change pas.
 */
export async function spaceLine(db: PlatformDb, identity: Identity, created: { nodeId: string; owner: Owner | null }, defaulted: boolean): Promise<SpaceLine> {
  const { owner } = created
  const [{ line }, exposure] = await Promise.all([ownerTexts(db, identity, owner, false), nodeExposure(db, identity, created.nodeId)])
  const exposed = exposure ? await exposedOf(db, identity, exposure) : []
  const also = exposed.length > 0 ? ` Also ${sharedThrough(exposure, exposed)} see it too.` : ""
  if (owner?.kind === "org") return { text: `Space: everyone (${line}): every member can read it.${also}`, space: "everyone", exposed }
  if (owner?.kind === "team") return { text: `Space: ${line}: its members see it.${also}`, space: "team", exposed }
  if (owner?.userId !== identity.user.id) {
    return { text: `Space: private space of ${line.replace(/ \(personal\)$/, "")}: only its owner and those they share it with see it.${also}`, space: "private", exposed }
  }
  if (exposed.length > 0) {
    const text = `Space: your private space, but it is ${sharedThrough(exposure, exposed)} also see it. If that is not intended, ask the user or write it elsewhere in ${elsewhereIn(identity)}.`
    return { text, space: "private", exposed }
  }
  const hint = defaulted ? ` No space was named: to create a content for everyone, write it with space "everyone".` : ""
  return { text: `Space: your private space: only you see it.${hint}`, space: "private", exposed }
}
