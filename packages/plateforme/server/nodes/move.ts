// Déplacement d'un nœud (E03-S07, AC6, AC9, AC15 ; H51, H58, H71, P12, P13 ; N5 à N7, N11) : chaque
// refus est décidé par le service, dans l'ordre de l'AC9 et avant la mise à jour (H123, `access.ts`) ;
// puis **une** mise à jour du nœud (`parent_id`, `path`) sous la session de la personne (face SQL,
// E01-S10), gardée par sa révision et son `updated_at`. Dans la même transaction, la base réécrit le
// chemin des descendants (`nodes_path_cascade`, E01-S04) et inscrit l'ancien chemin de chacun
// (`nodes_aliases_on_move`, E01-S06) ; le service n'écrit aucun alias. `nodes_guard` et M02 restent des
// secondes barrières, traduites. La réponse ne nomme que les nœuds déplacés que la personne lit (niveaux
// en un lot). Sans lui, un nœud ne change pas de place (H51, H71).
//
// Repris d'Oto (`oto_mcp/db/nodes.py` l. 1058-1093, `move_page`) : le cycle refusé avant d'écrire,
// l'identité du nœud gardée (ce qui pend au nœud le suit) ; le propriétaire explicite qui suit le nœud
// (H71). Retiré : le rang (`after_id`), la remontée récursive (→ préfixe du chemin), le `False` muet
// d'un nœud absent (→ `not_found`).
//
// Passer dans l'espace de la destination (décidé par JB le 17/12/2026) : avec `space: "destination"`, le nœud prend le
// propriétaire de son nouveau parent, ses descendants du même espace avec lui, dans la transaction du déplacement
// (`space-pass.ts`, les règles du transfert) ; `new_path` peut alors être son chemin, pour un passage sur place. Sans
// lui, le nœud garde son espace, et la réponse dit quand un contenu Privé reste privé sous un dossier partagé.
//
// Le Privé d'une autre personne (décidé par JB le 18/12/2026, issue #415, qui remplace la règle provisoire d'Alexis du
// même jour) : un nœud rangé dans le Privé de sa personne n'en sort que par elle, et ne s'y déplace que par qui gère son
// ancien et son nouveau parent ; rangé hors de ce Privé, il se déplace selon les droits du dossier où il est rangé
// (`refuseOthersPrivateMove`, `view.ts`). Changer son adresse sous le même parent (le chemin qui suit un titre) reste au
// niveau du déplacement.
import { moveNodeSchema, type MoveNodeInput } from "../../schemas"
import { ACCESS_LEVELS, describeOwner, moveLevels, nodeLevels, requireNodeLevel, reservedTo, type Owner } from "../access"
import type { PlatformDb } from "../db"
import { changedMeanwhile, fromDatabaseError, inTransaction, invalidInput, isPlatformError, isUniqueViolation, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { formatCount } from "./document"
import { accessShift, accessShiftLines, teamNames, type AccessShift } from "./exposure"
import { LISTED_MAX } from "./limits"
import { closestExisting, findNode, notAvailable, parentPath, refuseUnderRoot, ROOT_PATH, unknownNode, type NodeRow } from "./lookup"
import { freePath, lastSegment } from "./segments"
import { decideSpacePass, heirsIn, ownerOfRow, sameOwner, type SpacePassPlan } from "./space-pass"
import { currentRevision } from "./store"
import { memberNames, ownerOf, refuseOthersPrivateMove, teamOf } from "./view"

/** Un déplacement fait : chaque nœud visible, de son ancien chemin à son nouveau (AC6). */
export type Move = { from: string; to: string }

/** L'espace du nœud après le déplacement : `changed` quand il a pris celui de sa destination, `followed` ses descendants qui l'ont suivi. */
export type MovedSpace = { space: "private" | "team" | "everyone"; changed: boolean; followed: number }

/**
 * Ce que rend `moveNode` : le texte, les déplacements nommés, la cible et l'équipe du journal (H07), l'espace du nœud ;
 * `access`, sur demande (`describeAccess`), qui gagne, perd ou change d'accès au nœud, dit aussi dans le texte.
 */
export type MoveResult = { text: string; moves: Move[]; target: string; teamId: string | null; space: MovedSpace; access?: AccessShift }

/** Ce que le service a décidé : le nœud, sa destination, son nouveau parent, et le passage d'espace demandé (sinon `null`). */
type Plan = { node: NodeRow; parent: NodeRow; newPath: string; pass: SpacePassPlan | null }

/** Un déplacement demandé (gestion) ou le chemin qui suit un titre publié (écriture, E11-S02). */
type MoveAction = "move" | "rename"

const PRIVATE = "private"

function invalid(message: string): PlatformError {
  return new PlatformError("invalid_arguments", message)
}

/** Une destination sous le nœud lui-même (AC9), par son chemin courant ou par un ancien chemin. */
function underItself(node: NodeRow, newPath: string): PlatformError {
  return invalid(`Cannot move ${node.path} under itself: ${newPath} is inside ${node.path}.`)
}

/**
 * L'équipe dont `path` est le dossier (`teams.root_node_id`), à tout niveau ; à défaut, une équipe dont le dossier est
 * rangé dessous ; sinon `null`.
 */
async function teamAtOrUnder(db: PlatformDb, identity: Identity, path: string): Promise<{ name: string; folder: string } | null> {
  const [team] = await inTransaction(
    db,
    "move: team folder",
    (sql) => sql<{ name: string; folder: string }[]>`
      select t.name, f.path as folder from platform.teams t join platform.nodes f on f.id = t.root_node_id
       where t.org_id = ${identity.org.id} and (f.path = ${path} or starts_with(f.path, ${`${path}/`}))
       order by f.path limit 1`,
  )
  return team ?? null
}

/**
 * Ce que l'arbre tient en place (AC9, H50, H61, P39) : la racine, `private`, un espace personnel, un
 * Contexte, le dossier d'une équipe (son nom), à tout niveau, et un dossier qui en range un (`holder`, #445 : le Contexte
 * de l'équipe ne bouge pas) ; `null` pour un nœud qui bouge. Lu aussi par la corbeille, la duplication, l'adresse qui suit
 * le titre et le partage web (E05-S10), qui disent leur refus.
 */
export async function structureOf(
  db: PlatformDb,
  identity: Identity,
  node: Pick<NodeRow, "path" | "kind">,
): Promise<{ kind: "root" | "private" | "space" | "context" } | { kind: "team"; team: string } | { kind: "holder"; team: string; folder: string } | null> {
  if (node.path === ROOT_PATH) return { kind: "root" }
  if (node.path === PRIVATE) return { kind: "private" }
  if (/^private\/[^/]+$/.test(node.path)) return { kind: "space" }
  if (node.kind === "context") return { kind: "context" }
  const team = await teamAtOrUnder(db, identity, node.path)
  if (!team) return null
  return team.folder === node.path ? { kind: "team", team: team.name } : { kind: "holder", team: team.name, folder: team.folder }
}

/** Ce qui ne bouge pas (AC9, H50, H61, P39) : la racine, `private`, un espace personnel, un Contexte et le dossier qui le porte. */
async function refuseStructure(db: PlatformDb, identity: Identity, node: NodeRow): Promise<void> {
  const cannot = (reason: string) => invalid(`${node.path} cannot move: ${reason}`)
  const structure = await structureOf(db, identity, node)
  if (structure?.kind === "root") throw cannot("it is the root of the tree.")
  if (structure?.kind === "private") throw cannot("it holds the personal spaces.")
  if (structure?.kind === "space") throw cannot("it is a personal space; move the pages inside it instead.")
  if (structure?.kind === "context") throw cannot("a Contexte stays at the head of its team; move the pages inside it instead.")
  if (structure?.kind === "team") throw cannot(`it holds the Contexte of team ${structure.team}; move the pages inside it instead.`)
  if (structure?.kind === "holder") throw cannot(`team ${structure.team} lives under it, at ${structure.folder}, and stays in place; move the other pages inside it instead.`)
}

/**
 * La destination (fiche D125, M68) : le chemin demandé s'il est libre, sinon le premier chemin libre de son
 * segment sous le nouveau parent (`freePath` : nœuds et anciens chemins de l'organisation, visibles ou non,
 * corbeille comprise, N6, AC15) ; l'alias du nœud lui-même se reprend. Un nom pris ne refuse jamais le geste.
 */
async function freeDestination(db: PlatformDb, identity: Identity, node: NodeRow, place: { parent: NodeRow; newPath: string }): Promise<string> {
  const path = await freePath(db, identity, { parent: place.parent.path, segment: lastSegment(place.newPath), nodeId: node.id })
  // Le premier chemin libre est le sien (`ventes/b_2` demandé à `ventes/b`, pris) : rien ne bouge.
  if (path === node.path) throw invalid(`${place.newPath} is taken and ${node.path} is already the first free path after it: nothing to move.`)
  return path
}

/**
 * Le parent de destination (AC9), résolu comme tout chemin par `findNode` (N8) : il doit exister et être
 * lu (niveau 0 = absent, H68), ne pas être un ancien chemin (N17 : rien ne se pose dessous, le refus
 * donne le chemin à suivre), ni `private`, et recevoir l'écriture de la personne.
 */
async function destinationParent(db: PlatformDb, identity: Identity, node: NodeRow, newPath: string): Promise<NodeRow> {
  const parentAt = parentPath(newPath) ?? ROOT_PATH
  const parent = await findNode(db, identity, parentAt)
  if (!parent) {
    const closest = (await closestExisting(db, identity, newPath)).path
    throw new PlatformError("not_found", `Cannot move ${node.path} to ${newPath}: ${parentAt} does not exist. Closest existing page: ${closest}.`)
  }
  if (parent.movedFrom) {
    const instead = `${parent.node.path}${newPath.slice(parentAt.length)}`
    // L'ancien chemin du nœud ou de l'un de ses descendants : la destination est sous le nœud lui-même.
    if (instead.startsWith(`${node.path}/`)) throw underItself(node, newPath)
    throw invalid(`Cannot move ${node.path} to ${newPath}: ${parentAt} moved to ${parent.node.path}. Move it to ${instead} instead.`)
  }
  if (parent.node.path === PRIVATE) {
    const segment = node.path.slice(node.path.lastIndexOf("/") + 1)
    const handle = identity.member.profile.handle ?? "<your handle>"
    throw invalid(`private holds one personal space per member: move ${node.path} inside a space, e.g. private/${handle}/${segment}.`)
  }
  if (parent.level < ACCESS_LEVELS.write) {
    const owner = await ownerOf(db, parent.node.id)
    const who = owner ? await describeOwner(db, identity, owner) : "its managers"
    throw new PlatformError("forbidden", reservedTo("write", `under ${parentAt}`, who))
  }
  return parent.node
}

/**
 * Les contrôles de l'AC9 après le format des chemins, dans son ordre, sans rien écrire ; rend ce qui est
 * décidé. `action` : `move` exige la gestion, `rename` (le chemin qui suit un titre publié) l'écriture
 * (E11-S02, HN-E11S02-18).
 */
async function decide(db: PlatformDb, identity: Identity, request: MoveNodeInput, action: MoveAction): Promise<Plan> {
  const found = await findNode(db, identity, request.path)
  if (!found) throw unknownNode(request.path, identity.org.prefix)
  const { node } = found
  // Un passage sur place (`space: "destination"` au chemin du nœud) : l'espace de son parent, sans bouger.
  const inPlace = request.new_path === node.path && request.space === "destination"
  if (request.new_path === node.path && !inPlace) throw invalid(`new_path is already the path of ${node.path}.`)
  await refuseStructure(db, identity, node)
  if (found.level < ACCESS_LEVELS.manage) await requireNodeLevel(db, identity, { id: node.id, path: node.path }, action)
  if (request.new_path.startsWith(`${node.path}/`)) throw underItself(node, request.new_path)
  const parent = await destinationParent(db, identity, node, request.new_path)
  // Le Privé d'une autre personne (décidé par JB le 18/12/2026, #415) : rangé dans ce Privé, un nœud n'en sort que par sa
  // personne, et ne s'y déplace que par qui gère son ancien et son nouveau parent ; rangé hors de lui, le lieu décide.
  if (parent.id !== node.parent_id) await refuseOthersPrivateMove(db, identity, node, parent)
  // La gestion sur le nœud et l'écriture sur la destination suffisent : un déplacement garde l'espace écrit sur le nœud
  // (migration 20261210074618), sauf le passage demandé, jugé comme un transfert (décidé par JB le 17/12/2026).
  const pass = request.space === "destination" ? await decideSpacePass(db, identity, node, parent) : null
  if (inPlace && !pass) throw invalid(`${node.path} is already in the space of ${parent.path}: nothing to change.`)
  const newPath = inPlace ? node.path : await freeDestination(db, identity, node, { parent, newPath: request.new_path })
  return { node, parent, newPath, pass }
}

/**
 * Le nœud et ses descendants que la personne lit (niveau ≥ 1, un lot), lus de parent en enfants, une
 * requête par génération dans une transaction, triés par chemin (AC6).
 */
async function visibleSubtree(db: PlatformDb, identity: Identity, node: NodeRow): Promise<{ id: string; path: string }[]> {
  const rows = [{ id: node.id, path: node.path }]
  const seen = new Set([node.id])
  await inTransaction(db, "move: subtree", async (sql) => {
    for (let frontier = [node.id]; frontier.length > 0; ) {
      const children = await sql<{ id: string; path: string }[]>`
        select id, path from platform.nodes where org_id = ${identity.org.id} and parent_id in ${sql(frontier)}`
      const fresh = children.filter((child) => !seen.has(child.id))
      fresh.forEach((child) => seen.add(child.id))
      rows.push(...fresh)
      frontier = fresh.map((child) => child.id)
    }
  })
  // Un filtre de liste compare `nodeLevels` à 1 seulement (`security-patterns.md § Droits dans le service`).
  const levels = await nodeLevels(db, identity, rows.map((row) => row.id))
  return rows.filter((row) => (levels.get(row.id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read).sort((a, b) => (a.path < b.path ? -1 : 1))
}

/** Les descendants du même espace ont changé entre la décision et l'écriture : rien n'est écrit. */
function passChanged(plan: Plan): PlatformError {
  return changedMeanwhile("move: space pass", plan.node.id, `${plan.node.path} changed meanwhile: retry the move.`)
}

function treeChanging(identity: Identity): PlatformError {
  return new PlatformError("conflict", `The tree of ${identity.org.name} was changing at the same time: retry the move.`)
}

/**
 * Le refus d'une mise à jour que la base refuse (seconde barrière, N15) : le code part d'abord au log
 * serveur, course comprise ; les contrôles rejoués sur l'état d'après donnent le message de l'AC9 qui
 * correspond ; sinon celui du code (`23505` : chemin pris ou ancien chemin d'un autre nœud, M02 ;
 * `42501` : les règles d'accès, sans nommer personne, N25 ; le reste : l'arbre a bougé ou le refuse).
 * Jamais le message de la base.
 */
async function refusal(db: PlatformDb, identity: Identity, request: MoveNodeInput, failure: { plan: Plan; action: MoveAction; error: { code?: string } }): Promise<PlatformError> {
  const { plan } = failure
  const { code } = failure.error
  console.error("[platform] move: refused by the database", code)
  const redecided = await decide(db, identity, request, failure.action).then(
    () => null,
    (error: unknown) => error,
  )
  if (isPlatformError(redecided)) return redecided
  if (redecided !== null) throw redecided
  const cannot = `Cannot move ${plan.node.path} to ${plan.newPath}`
  if (isUniqueViolation({ code })) return notAvailable(plan.newPath)
  if (code === "42501") return new PlatformError("forbidden", `${cannot}: the access rules of ${identity.org.name} refuse it there. Choose another path.`)
  if (code === "23514" || code === "23503") return invalid(`${cannot}: the tree refuses this place. Choose another path.`)
  // L'erreur elle-même : ce qui ne vient pas de la base (configuration) passe tel quel (HN-E01S10-15).
  return fromDatabaseError(failure.error, "move")
}

/**
 * La mise à jour, une seule (N5) : `parent_id` et `path`, gardée par la révision et l'`updated_at`
 * lus (0 ligne : le nœud a changé entre-temps) ; un interblocage de l'arbre (`40P01`, E01-S04 N36) la
 * rejoue une fois. Chaque essai est sa transaction ; la cascade des chemins et les alias sont les
 * déclencheurs de la base, dans la même. L'`updated_at` lu repasse par un texte : une `Date` perdrait
 * ses microsecondes, et la garde le compare à l'égalité.
 */
async function applyMove(db: PlatformDb, identity: Identity, request: MoveNodeInput, decided: { plan: Plan; action: MoveAction }): Promise<void> {
  const { plan } = decided
  // Le passage écrit le propriétaire dans la même instruction : la clause reste, le paramètre `passing` la neutralise.
  const owner: Owner = plan.pass?.owner ?? { kind: "org", teamId: null, userId: null }
  const passing = plan.pass !== null
  for (let attempt = 1; ; attempt++) {
    const { rows, error } = await db
      .tx(async (sql) => {
        const moved = await sql<{ id: string }[]>`
          update platform.nodes set parent_id = ${plan.parent.id}, path = ${plan.newPath}, updated_by = ${identity.user.id},
                 owner_kind = case when ${passing}::boolean then ${owner.kind}::text else owner_kind end,
                 owner_team_id = case when ${passing}::boolean then ${owner.teamId}::uuid else owner_team_id end,
                 owner_user_id = case when ${passing}::boolean then ${owner.userId}::uuid else owner_user_id end
           where org_id = ${identity.org.id} and id = ${plan.node.id} and revision = ${plan.node.revision}
             and updated_at = ${plan.node.updated_at}::text::timestamptz
          returning id`
        if (moved.length === 0 || !plan.pass) return moved
        // Les descendants du même espace, relus dans la transaction : s'ils ne sont plus ceux de la décision, rien n'est
        // écrit (comme le transfert) ; sinon ils reçoivent le propriétaire, sous les mêmes droits (`nodes_gesture_guard`).
        const { heirs } = plan.pass
        const now = await heirsIn(sql, identity.org.id, plan.node)
        if (now.length !== heirs.length || now.some((id, i) => id !== heirs[i])) throw passChanged(plan)
        if (heirs.length > 0) {
          await sql`
            update platform.nodes set owner_kind = ${owner.kind}, owner_team_id = ${owner.teamId}, owner_user_id = ${owner.userId}, updated_by = ${identity.user.id}
             where org_id = ${identity.org.id} and id in ${sql(heirs)}`
        }
        return moved
      })
      .then(
        (updated) => ({ rows: updated, error: null }),
        (failed: { code?: string }) => ({ rows: [], error: failed }),
      )
    if (!error && rows.length > 0) return
    if (isPlatformError(error)) throw error
    if (!error) {
      // Aucune ligne après une décision positive : la course se journalise d'abord, les portes ne le font pas.
      console.error("[platform] move: node changed before its update", plan.node.id)
      // La révision relue, que porte tout `stale_revision` d'un nœud (E03-S03 N76).
      const revision = (await currentRevision(db, plan.node.id)) ?? plan.node.revision
      throw new PlatformError("stale_revision", `${plan.node.path} changed while it was being moved: read it again, then retry.`, { revision })
    }
    if (error.code !== "40P01") throw await refusal(db, identity, request, { ...decided, error })
    if (attempt > 1) throw treeChanging(identity)
  }
}

/** Les chemins courants des nœuds nommés, relus après la mise à jour (la cascade de la base fait foi). */
async function currentPaths(db: PlatformDb, identity: Identity, ids: readonly string[]): Promise<Map<string, string>> {
  const rows = await inTransaction(
    db,
    "move: moved nodes",
    (sql) => sql<{ id: string; path: string }[]>`select id, path from platform.nodes where org_id = ${identity.org.id} and id in ${sql(ids)}`,
  )
  return new Map(rows.map((row) => [row.id, row.path]))
}

/** Le texte de l'AC6 : chaque nœud nommé, puis ce que deviennent les anciens chemins ; 50 lignes au plus. */
function movedText(plan: Plan, moves: readonly Move[]): string {
  if (plan.newPath === plan.node.path) return `${plan.node.path} stays at its path: only its space changes.`
  if (moves.length <= 1) return `Moved ${plan.node.path} to ${plan.newPath}.\nThe old path stays valid: tools called with it are redirected.`
  const listed = moves.slice(0, LISTED_MAX).map((move) => `- ${move.from} → ${move.to}`)
  const more = moves.length - listed.length
  return [
    `Moved ${plan.node.path} to ${plan.newPath} with its descendants:`,
    ...listed,
    ...(more > 0 ? [`- … and ${formatCount(more)} more`] : []),
    "The old paths stay valid: tools called with them are redirected.",
  ].join("\n")
}

const SPACES = { user: "private", team: "team", org: "everyone" } as const

/** Un espace dit à l'assistant : « everyone », « team Ventes », « your private space », « the private space of Léa Roux ». */
async function spaceWords(db: PlatformDb, identity: Identity, owners: readonly Owner[]): Promise<(owner: Owner) => string> {
  const teams = await teamNames(db, identity, owners.flatMap((owner) => (owner.kind === "team" && owner.teamId ? [owner.teamId] : [])))
  const others = owners.some((owner) => owner.kind === "user" && owner.userId !== identity.user.id) ? await memberNames(db, identity.org.id) : new Map<string, string>()
  return (owner) => {
    if (owner.kind === "org") return "everyone"
    if (owner.kind === "team") return `team ${teams.get(owner.teamId ?? "") ?? "of the folder"}`
    if (owner.userId === identity.user.id) return "your private space"
    return `the private space of ${others.get(owner.userId ?? "") ?? "a former member"}`
  }
}

/**
 * La ligne d'espace de la réponse (décidé par JB le 17/12/2026) : le passage fait, avec les descendants qui ont suivi ; ou,
 * quand un contenu Privé reste privé sous le dossier d'une équipe ou de Tout le monde, qui ne le voit pas et comment le
 * passer (`space: "destination"` au chemin d'arrivée). Aucune ligne sinon.
 */
async function spaceLine(db: PlatformDb, identity: Identity, plan: Plan): Promise<string | null> {
  const before = ownerOfRow(plan.node)
  const destination = ownerOfRow(plan.parent)
  if (!before || !destination) return null
  if (plan.pass) {
    const words = await spaceWords(db, identity, [before, plan.pass.owner])
    const followed = plan.pass.heirs.length
    const heirs = followed === 0 ? "" : `, with ${formatCount(followed)} ${followed === 1 ? "content" : "contents"} under it of the same space`
    return `Space: now ${words(plan.pass.owner)} (was ${words(before)})${heirs}.`
  }
  if (before.kind !== "user" || destination.kind === "user" || sameOwner(before, destination)) return null
  const words = await spaceWords(db, identity, [before, destination])
  const call = JSON.stringify({ path: plan.newPath, new_path: plan.newPath, space: "destination" })
  const who = destination.kind === "org" ? "the other members" : `the members of ${words(destination)}`
  return `Space: it stays in ${words(before)}: under ${plan.parent.path}, ${who} do not see it. To put it in ${words(destination)}, ask the user, then call node.move with ${call}.`
}

/**
 * Déplace un nœud et son sous-arbre (AC6, AC9) : `input` validé par `moveNodeSchema` (chemins H51),
 * `path` résolu par `findNode` (alias compris), chaque refus de l'AC9 décidé avant la mise à jour ;
 * rend le texte, les déplacements des nœuds que la personne lit, et la cible du journal (le nouveau
 * chemin). Aucun alias écrit ici : la base les inscrit (P13). `action` : `rename` pour le chemin qui suit
 * un titre publié (`rename.ts`), au niveau écriture (E11-S02). `describeAccess` (`node.move`) : qui gagne, perd ou
 * change d'accès, lu avant la mise à jour sur le calcul de l'aperçu de l'écran (`moveLevels`), une fois, et dit après
 * le texte du déplacement (décidé par Alexis le 14/12/2026 : la réponse dit à l'assistant à qui le contenu est exposé).
 */
export async function moveNode(
  db: PlatformDb,
  identity: Identity,
  input: unknown,
  { action = "move", describeAccess = false }: { action?: MoveAction; describeAccess?: boolean } = {},
): Promise<MoveResult> {
  const parsed = moveNodeSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const request = parsed.data
  refuseUnderRoot(request.new_path)
  const plan = await decide(db, identity, request, action)
  const named = await visibleSubtree(db, identity, plan.node)
  const levels = describeAccess
    ? await moveLevels(db, identity, { nodeId: plan.node.id, parentId: plan.parent.id, newPath: plan.newPath, ...(plan.pass ? { owner: plan.pass.owner } : {}) })
    : null
  if (describeAccess && !levels) throw unknownNode(request.path, identity.org.prefix)
  await applyMove(db, identity, request, { plan, action })
  const paths = await currentPaths(db, identity, named.map((row) => row.id))
  const moves = named.flatMap((row) => {
    const to = paths.get(row.id)
    // Un passage sur place ne déplace rien : aucun chemin n'a changé.
    return to === undefined || to === row.path ? [] : [{ from: row.path, to }]
  })
  const owner = await ownerOf(db, plan.node.id)
  const space: MovedSpace = { space: SPACES[owner?.kind ?? "user"], changed: plan.pass !== null, followed: plan.pass?.heirs.length ?? 0 }
  const line = describeAccess ? await spaceLine(db, identity, plan) : null
  const text = [movedText(plan, moves), ...(line ? [line] : [])].join("\n")
  const result = { text, moves, target: plan.newPath, teamId: teamOf(owner), space }
  if (!levels) return result
  const access = await accessShift(db, identity, levels)
  return { ...result, text: [result.text, ...accessShiftLines(access)].join("\n"), access }
}
