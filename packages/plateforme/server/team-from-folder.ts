// Un dossier de Tout le monde devient une équipe sur place, à tout niveau (#445, décidé par JB les 23 et 26/12/2026) :
// son adresse et celles de ses contenus ne changent pas ; lui et ses descendants du même espace passent à l'équipe
// (`heirsIn`, la règle d'un transfert), un contenu Privé ou d'une autre équipe garde le sien. L'administrateur seul ; en
// deux temps : l'aperçu (`folderTeamImpact`) dit qui gagne ou perd l'accès, puis le geste (`teamFromFolder`). La lecture
// de toute l'organisation est gardée par défaut, par une règle du dossier. Sert la fonction `team.from_folder` et l'écran.
// Le service décide chaque refus ; la base écrit seule `teams.root_node_id` et rejoue les refus sous le verrou de l'arbre
// (`platform.team_from_folder`). Sans ce module, faire d'un dossier une équipe demande d'en créer une à la racine et d'y
// déplacer chaque page.
import { teamFromFolderSchema, type AccessChange, type TeamFromFolderArgs, type TeamFromFolderImpact } from "../schemas"
import { ACCESS_LEVELS, type AccessLevel } from "./access"
import { folderTeamLevels, type FolderTeamLevels } from "./access-folder-team"
import type { PlatformDb } from "./db"
import { memberDirectory } from "./directory"
import { changedMeanwhile, fromDatabaseError, inTransaction, invalidInput, PlatformError, uniqueConstraint } from "./errors"
import type { Identity } from "./identity"
import { limitedTx } from "./limits"
import { requireAdmin, type Mutation } from "./members"
import { findNode, ROOT_PATH, unknownNode, type NodeRow } from "./nodes/lookup"
import { heirsIn } from "./nodes/space-pass"
import { teamContextPath } from "./team-folder"
import { requireTeamFromFolderOpen } from "./team-from-folder-setting"
import { checkName, setSoleLead, unreservedSlug } from "./teams"

/** Personnes nommées au plus par liste de l'aperçu ; le total dit le reste. */
const LISTED = 20

type Decided = { args: TeamFromFolderArgs; node: NodeRow; name: string; slug: string; heirs: string[]; below: string[]; kept: number; people: FolderTeamLevels["people"]; stillOpen: number }

/** Une équipe née d'un dossier : `contents`, les contenus passés à l'équipe, le dossier compris. */
export type FolderTeam = { id: string; slug: string; name: string; folder: string; contents: number }

function refused(message: string, reason: string): PlatformError {
  return new PlatformError("invalid_arguments", message, { reason })
}

/** Ce que porte la nature du nœud : seule une page range une équipe, et la structure de l'arbre reste en place. */
function refuseKind(node: NodeRow): void {
  const cannot = (why: string, reason: string) => refused(`${node.path} cannot become a team: ${why}`, reason)
  if (node.path === ROOT_PATH || !node.parent_id) throw cannot("it is the root of the tree.", "root")
  if (node.path === "private" || node.path.startsWith("private/")) throw cannot("it is in the personal spaces; move it into Tout le monde first.", "private")
  if (node.kind === "context") throw cannot("it is a Contexte.", "context")
  if (node.kind !== "page") throw cannot(`it is a ${node.kind}; a team is made from a folder, which is a page.`, "kind")
}

/**
 * Ce que dit la base du nœud : l'équipe qui le possède ou dont il est le dossier, le Contexte qui prendrait la place d'une
 * page (corbeille et anciens chemins compris, comme `checkTeamPath`), un lien public, le sien ou celui d'un dossier du dessus avec ses sous-contenus (`refuseUnshareable` le refuserait).
 */
async function refuseState(db: PlatformDb, identity: Identity, node: NodeRow): Promise<void> {
  const cannot = (why: string, reason: string) => refused(`${node.path} cannot become a team: ${why}`, reason)
  const context = teamContextPath({ folder: node.path })
  const [state] = await inTransaction(db, "team from folder: state", (sql) => sql<{ owner_team: string | null; folder_of: string | null; context: "live" | "trash" | "alias" | null; shared: string | null }[]>`
    select (select t.name from platform.teams t where t.id = ${node.owner_team_id ?? null}::uuid) as owner_team,
           (select t.name from platform.teams t where t.root_node_id = ${node.id}) as folder_of,
           coalesce((select case when n.deleted_at is null then 'live' else 'trash' end from platform.nodes n
                      where n.org_id = ${identity.org.id} and n.path = ${context}),
                    (select 'alias' from platform.node_aliases a where a.org_id = ${identity.org.id} and a.old_path = ${context})) as context,
           (select a.path from platform.node_shares s join platform.nodes a on a.id = s.node_id
             where s.org_id = ${identity.org.id} and s.revoked_at is null and a.org_id = ${identity.org.id}
               and (a.id = ${node.id} or (s.include_children and starts_with(${node.path}, a.path || '/')))
             order by a.path desc limit 1) as shared`)
  if (!state) throw new PlatformError("internal", "Internal error.")
  if (state.folder_of) throw cannot(`it is already the folder of team ${state.folder_of}.`, "team_folder")
  if (node.owner_kind === "team") throw cannot(`it already belongs to team ${state.owner_team ?? "another team"}.`, "other_space")
  if (node.owner_kind !== "org") throw cannot("it is a private page; pass it into Tout le monde first (node.move with space).", "other_space")
  if (state.context === "live") throw cannot(`the team needs ${context} for its Contexte, and a page is already there. Erase that page for good (a renamed or moved page keeps its former path); duplicate it first to keep its content.`, "context_taken")
  if (state.context === "trash") throw cannot(`the team needs ${context} for its Contexte, and a page in the trash holds that path. Erase that page for good (a renamed or moved page keeps its former path); duplicate it first to keep its content.`, "context_taken")
  if (state.context === "alias") throw cannot(`the team needs ${context} for its Contexte, and it is the former path of another page. Erase that page for good (a renamed or moved page keeps its former path); duplicate it first to keep its content.`, "context_taken")
  if (state.shared === node.path) throw cannot("it is shared on the web, which the folder of a team never is. Turn its public link off first.", "public_link")
  if (state.shared) throw cannot(`${state.shared} is shared on the web with the pages under it. Turn that public link off, or stop including the pages under it, first.`, "public_link_above")
}

/**
 * Les refus, avant toute écriture : l'administrateur, le dossier (inconnu ou à la corbeille : `not_found`), sa nature, son
 * état, puis le nom de l'équipe, celui du dossier par défaut (réservé, pris, comme une équipe neuve) ; ce qui le suit, et
 * ce que chacun y lira. La lecture gardée ne s'étend jamais au contenu d'une autre équipe rangé dessous, que sa règle
 * ouvrirait à qui ne le lit pas : refusé.
 */
async function decide(db: PlatformDb, identity: Identity, input: unknown): Promise<Decided> {
  const parsed = teamFromFolderSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  requireAdmin(identity, "turn a folder into a team")
  requireTeamFromFolderOpen()
  const args = parsed.data
  const found = await findNode(db, identity, args.folder)
  if (!found) throw unknownNode(args.folder, identity.org.prefix)
  const { node } = found
  refuseKind(node)
  await refuseState(db, identity, node)
  const name = args.name ?? node.title.trim()
  if (name.length > 60) throw refused(`The title of ${node.path} is longer than the 60 characters of a team name: pass name.`, "name_too_long")
  const slug = unreservedSlug(name)
  const { heirs, below, total } = await inTransaction(db, "team from folder: contents", async (sql) => {
    await checkName(sql, identity, name)
    const under = await sql<{ id: string; live: boolean }[]>`
      select id, deleted_at is null as live from platform.nodes where org_id = ${identity.org.id} and starts_with(path, ${`${node.path}/`})`
    return { heirs: await heirsIn(sql, identity.org.id, node), below: under.filter((row) => row.live).map((row) => row.id), total: under.length }
  })
  const leadId = identity.viaGrant ? null : identity.user.id
  const { people, opened, stillOpen } = await folderTeamLevels(db, identity, { folderId: node.id, heirs, below, orgReads: args.organisation_reads, leadId })
  if (opened.length > 0) {
    const contents = opened.length === 1 ? "1 content" : `${opened.length} contents`
    throw refused(
      `${node.path} holds ${contents} of another team that the whole organisation would start reading: move them out first, or pass organisation_reads: false.`,
      "opens_other_space",
    )
  }
  return { args, node, name, slug, heirs, below, kept: total - heirs.length, people, stillOpen: stillOpen.length }
}

/** L'aperçu : les refus du geste d'abord, puis qui gagne, perd ou change d'accès au dossier et à ses contenus. */
export async function folderTeamImpact(db: PlatformDb, identity: Identity, input: unknown): Promise<TeamFromFolderImpact> {
  const { args, node, name, slug, heirs, kept, people, stillOpen } = await decide(db, identity, input)
  const directory = await memberDirectory(db, identity.org.id)
  const names = new Map(directory.map((person) => [person.userId, person.name]))
  const none: { before: AccessLevel; after: AccessLevel } = { before: ACCESS_LEVELS.none, after: ACCESS_LEVELS.none }
  const moves = people
    .map(({ userId, levels }) => {
      const pairs = [...levels.values()]
      const change: AccessChange = { userId, name: names.get(userId) ?? userId, ...(levels.get(node.id) ?? none) }
      const lost = pairs.some((pair) => pair.before > ACCESS_LEVELS.none && pair.after === ACCESS_LEVELS.none)
      const gained = pairs.some((pair) => pair.before === ACCESS_LEVELS.none && pair.after > ACCESS_LEVELS.none)
      return { change, lost, gained, changed: !lost && !gained && pairs.some((pair) => pair.before !== pair.after) }
    })
    .sort((a, b) => a.change.name.localeCompare(b.change.name, "fr"))
  const list = (kind: "lost" | "gained" | "changed") => moves.filter((move) => move[kind]).map((move) => move.change)
  const [gained, lost, changed] = [list("gained"), list("lost"), list("changed")]
  return {
    folder: { path: node.path, title: node.title },
    team: { name, slug },
    contents: heirs.length,
    kept,
    organisationReads: args.organisation_reads,
    stillOpen: args.organisation_reads ? 0 : stillOpen,
    lead: identity.viaGrant ? null : (names.get(identity.user.id) ?? null),
    gained: gained.slice(0, LISTED),
    lost: lost.slice(0, LISTED),
    changed: changed.slice(0, LISTED),
    totals: { gained: gained.length, lost: lost.length, changed: changed.length },
  }
}

/**
 * Le geste, en une transaction : l'équipe sur le dossier, ses contenus, la lecture de l'organisation et son Contexte
 * (`platform.team_from_folder`), puis l'appelant responsable, comme une équipe neuve (`createTeam`). Au plafond de
 * `teams_max`, refus en tête. Un état changé depuis la décision rend `conflict`.
 */
export async function teamFromFolder(db: PlatformDb, identity: Identity, input: unknown): Promise<Mutation<FolderTeam>> {
  const { args, node, name, slug, below } = await decide(db, identity, input)
  const data = await limitedTx(db, identity, "teams_max", async (sql) => {
    const [made] = await sql<{ team_id: string; contents: number }[]>`
      select team_id, contents from platform.team_from_folder(${identity.org.id}, ${node.id}, ${slug}, ${name}, ${args.organisation_reads}, ${below}::uuid[])`
    if (!made) throw new PlatformError("internal", "Internal error.")
    if (!identity.viaGrant) await setSoleLead(sql, made.team_id, identity.user.id)
    return { id: made.team_id, slug, name, folder: node.path, contents: made.contents }
  }).catch((error: { code?: string }) => {
    if (uniqueConstraint(error) === "teams_org_id_slug_key") {
      throw new PlatformError("conflict", `A team of ${identity.org.name} is already named ${name}.`, { reason: "name_taken" })
    }
    // Le dossier déplacé, supprimé, passé ailleurs ou partagé entre-temps, un contenu rangé dessous, ou une page créée à l'adresse du Contexte.
    if (error.code === "22023" || error.code === "P0002" || uniqueConstraint(error) === "nodes_org_id_path_key") {
      throw changedMeanwhile("teamFromFolder", node.id, `${node.path} changed meanwhile: read it again, then retry.`)
    }
    throw fromDatabaseError(error, "teamFromFolder")
  })
  return { data, target: node.path, teamId: data.id }
}
