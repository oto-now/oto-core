// Les invités d'une équipe (décidé par JB le 2026-12-15, `droits-d-acces.md` § Les invités d'une équipe) : les sujets
// des règles de lecture ou plus posées sur le dossier de l'équipe (`teams.root_node_id`) qui n'en sont pas
// membres : une personne, une autre équipe, ou toute l'organisation. Une règle `none` n'est pas un invité ; une règle
// nominative qui vise un membre reste une exception de membre (droits par personne) ; une règle plus bas reste un partage
// de page (`team-shares.ts`). Calcul à la lecture, sans table ; servi aux seuls membres de l'équipe et aux
// administrateurs. Une seule source pour le panneau de l'équipe, ses partages, « Partager » d'une page, `node.share`,
// `node.access` et `admin_team` : sans lui, une personne qui lit toute l'équipe par un partage sur son dossier ne se
// voyait que parmi les partages de pages.
import { ACCESS_LEVEL_NAMES, type AccessLevelName, type TeamGuest } from "../schemas"
import { ACCESS_LEVELS, isOrgAdmin, plainCaller, ruleSetFacts, type AccessLevel, type Caller } from "./access"
import type { PlatformDb } from "./db"
import { memberDirectoryIn, teamRoster } from "./directory"
import { inTransaction } from "./errors"
import type { Identity } from "./identity"
import type { Tx } from "./sql"

/** Une règle de lecture ou plus posée sur le dossier d'une équipe ; `team_id` : cette équipe. */
export type FolderRule = {
  id: string
  team_id: string
  subject_team_id: string | null
  subject_user_id: string | null
  subject_org: boolean
  level: TeamGuest["level"]
}

const ORDER: Record<TeamGuest["kind"], number> = { person: 0, team: 1, organisation: 2 }

/** Les règles de lecture ou plus des dossiers vivants de ces équipes, en une lecture. */
export function readFolderRules(sql: Tx, orgId: string, teamIds: readonly string[]): Promise<FolderRule[]> {
  if (teamIds.length === 0) return Promise.resolve([])
  return sql<FolderRule[]>`
    select r.id, t.id as team_id, r.subject_team_id, r.subject_user_id, r.subject_org, r.level
      from platform.access_rules r
      join platform.nodes n on n.id = r.node_id
      join platform.teams t on t.root_node_id = n.id
     where r.org_id = ${orgId} and n.org_id = ${orgId} and n.deleted_at is null
       and t.id = any(${[...teamIds]}::uuid[]) and r.level in ('read', 'write', 'manage')`
}

/** La règle nominative d'une personne sur le dossier d'une équipe, et ce dossier. */
export type FolderRuleOf = { folder: { id: string; path: string }; rule: { id: string; level: AccessLevelName } } | null

/**
 * La règle nominative de la personne sur le dossier de l'équipe (`teams.root_node_id`), et ce dossier ; `null` sans
 * dossier vivant ou sans règle qui la nomme. `opening` : les seules règles de lecture ou plus, celles qui font d'une
 * personne hors de l'équipe un invité. Lu par `removeTeamMember` et `admitTeamGuest`.
 */
export async function folderRuleOf(sql: Tx, of: { orgId: string; teamId: string; userId: string; opening?: boolean }): Promise<FolderRuleOf> {
  const opening = of.opening ?? false
  const [row] = await sql<{ node_id: string; path: string; rule_id: string; level: AccessLevelName }[]>`
    select n.id as node_id, n.path, r.id as rule_id, r.level
      from platform.teams t
      join platform.nodes n on n.id = t.root_node_id
      join platform.access_rules r on r.node_id = n.id
     where t.org_id = ${of.orgId} and t.id = ${of.teamId} and n.deleted_at is null and r.subject_user_id = ${of.userId}
       and (not ${opening}::boolean or r.level in ('read', 'write', 'manage'))`
  return row ? { folder: { id: row.node_id, path: row.path }, rule: { id: row.rule_id, level: row.level } } : null
}

/** Les noms qui servent à dire un invité : les équipes et les personnes par identifiant, l'organisation. */
export type GuestNames = { teams: ReadonlyMap<string, string>; people: ReadonlyMap<string, string>; organisation: { id: string; name: string } }

/**
 * Les invités d'une équipe, calcul pur : parmi les règles de son dossier (`rules`, déjà bornées à la lecture et plus),
 * une personne qui n'est pas dans `members`, une autre équipe, toute l'organisation. Les personnes, puis les équipes, par
 * nom, puis l'organisation.
 */
export function guestsOf(rules: readonly FolderRule[], team: { id: string }, members: ReadonlySet<string>, names: GuestNames): TeamGuest[] {
  const guests = rules
    .filter((rule) => rule.team_id === team.id)
    .flatMap((rule): TeamGuest[] => {
      const { id: ruleId, level } = rule
      if (rule.subject_org) return [{ kind: "organisation", id: names.organisation.id, name: names.organisation.name, level, ruleId }]
      if (rule.subject_team_id !== null && rule.subject_team_id !== team.id) {
        return [{ kind: "team", id: rule.subject_team_id, name: names.teams.get(rule.subject_team_id) ?? rule.subject_team_id, level, ruleId }]
      }
      if (rule.subject_user_id !== null && !members.has(rule.subject_user_id)) {
        return [{ kind: "person", id: rule.subject_user_id, name: names.people.get(rule.subject_user_id) ?? rule.subject_user_id, level, ruleId }]
      }
      return []
    })
  return guests.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.name.localeCompare(b.name, "fr"))
}

/**
 * Le niveau réel de chaque invité sur un nœud, par `<kind>:<id>` : une personne sur ses faits, une équipe pour un de ses
 * membres que rien d'autre ne nomme, toute l'organisation pour un membre qu'aucune règle ne nomme (`plainCaller`), une
 * règle plus proche comprise ; les faits lus une fois par `ruleSetFacts`. 0 pour une personne qui n'est plus membre.
 */
async function guestLevels(db: PlatformDb, identity: Identity, nodeId: string, guests: readonly TeamGuest[]): Promise<Map<string, AccessLevel>> {
  const facts = await ruleSetFacts(db, identity, [nodeId], { members: guests.some((guest) => guest.kind === "person") })
  const callerOf = (guest: TeamGuest): Caller | undefined =>
    guest.kind === "person" ? facts.callers.find((caller) => caller.userId === guest.id) : plainCaller(identity, guest.kind === "team" ? guest.id : null)
  const levelOf = (caller: Caller | undefined) => (caller ? (facts.compare(caller, new Map()).get(nodeId)?.before ?? ACCESS_LEVELS.none) : ACCESS_LEVELS.none)
  return new Map(guests.map((guest) => [`${guest.kind}:${guest.id}`, levelOf(callerOf(guest))]))
}

/** Les invités d'une équipe ne se servent qu'à ses membres et aux administrateurs (la réserve de `teamShares`). */
export function seesGuests(identity: Identity, teamId: string): boolean {
  return isOrgAdmin(identity) || identity.teams.some((team) => team.id === teamId)
}

/** Une équipe et le chemin de son dossier. */
type TeamRow = { id: string; slug: string; name: string; folder: string }

/**
 * L'équipe dont le dossier porte le chemin `path` (le plus proche), ses invités et le niveau réel de chacun sur le
 * nœud `nodeId` (`here`) ; `null` hors du dossier d'une équipe, ou pour qui n'est ni membre de cette équipe ni
 * administrateur (décidé avant toute lecture de ses règles). Lu dans la transaction de l'appelant s'il en a une, les niveaux par
 * `guestLevels`, sur les faits d'`access.ts`, qui reprend la transaction par `db`.
 */
export function nodeTeamGuests(db: PlatformDb, identity: Identity, node: { id: string; path: string }): Promise<{ team: TeamRow; guests: (TeamGuest & { here: AccessLevelName })[] } | null> {
  return inTransaction(db, "nodeTeamGuests", (sql) => teamGuestsAt({ db, sql }, identity, node))
}

async function teamGuestsAt({ db, sql }: { db: PlatformDb; sql: Tx }, identity: Identity, node: { id: string; path: string }): Promise<{ team: TeamRow; guests: (TeamGuest & { here: AccessLevelName })[] } | null> {
  const [team] = await sql<TeamRow[]>`
    select t.id, t.slug, t.name, f.path as folder from platform.teams t join platform.nodes f on f.id = t.root_node_id
     where t.org_id = ${identity.org.id} and (f.path = ${node.path} or starts_with(${node.path}, f.path || '/'))
     order by char_length(f.path) desc limit 1`
  if (!team || !seesGuests(identity, team.id)) return null
  const [rules, links, teams, directory] = await Promise.all([
    readFolderRules(sql, identity.org.id, [team.id]),
    sql<{ user_id: string }[]>`select user_id from platform.team_members where team_id = ${team.id}`,
    sql<{ id: string; name: string }[]>`select id, name from platform.teams where org_id = ${identity.org.id}`,
    memberDirectoryIn(sql, identity.org.id),
  ])
  const guests = guestsOf(rules, team, new Set(links.map((link) => link.user_id)), {
    teams: new Map(teams.map((one) => [one.id, one.name])),
    people: new Map(directory.map((person) => [person.userId, person.name])),
    organisation: { id: identity.org.id, name: identity.org.name },
  })
  if (guests.length === 0) return { team, guests: [] }
  const levels = await guestLevels(db, identity, node.id, guests)
  const here = (guest: TeamGuest): AccessLevel => levels.get(`${guest.kind}:${guest.id}`) ?? ACCESS_LEVELS.none
  return { team, guests: guests.map((guest) => ({ ...guest, here: ACCESS_LEVEL_NAMES[here(guest)] })) }
}

/**
 * Les invités de chaque équipe de l'organisation que l'appelant peut voir (ses équipes, toutes pour un administrateur),
 * par identifiant d'équipe : `admin_team list`. Une transaction, trois lectures, quel que soit le nombre d'équipes.
 */
export async function listTeamGuests(db: PlatformDb, identity: Identity): Promise<Map<string, TeamGuest[]>> {
  const [roster, directory, rules] = await inTransaction(db, "listTeamGuests", async (sql) => {
    const [read, people] = await Promise.all([teamRoster(db, identity.org.id), memberDirectoryIn(sql, identity.org.id)])
    const seen = read.teams.filter((team) => seesGuests(identity, team.id))
    return [read, people, await readFolderRules(sql, identity.org.id, seen.map((team) => team.id))] as const
  })
  const names: GuestNames = {
    teams: new Map(roster.teams.map((team) => [team.id, team.name])),
    people: new Map(directory.map((person) => [person.userId, person.name])),
    organisation: { id: identity.org.id, name: identity.org.name },
  }
  const membersOf = (teamId: string) => new Set(roster.memberships.filter((link) => link.teamId === teamId).map((link) => link.userId))
  return new Map(roster.teams.filter((team) => seesGuests(identity, team.id)).map((team) => [team.id, guestsOf(rules, team, membersOf(team.id), names)]))
}

/** Le verbe d'un niveau d'invité, dans les textes servis : lire, lire et modifier, gérer. */
export function guestVerb(level: TeamGuest["level"]): string {
  return level === "read" ? "read" : level === "write" ? "read and edit" : "manage"
}

/** Un invité dans un texte servi : « Léa (read) », « team Support (read) », « the whole organisation (read) ». */
export function guestText(guest: Pick<TeamGuest, "kind" | "name" | "level">): string {
  const who = guest.kind === "organisation" ? "the whole organisation" : guest.kind === "team" ? `team ${guest.name}` : guest.name
  return `${who} (${guest.level})`
}
