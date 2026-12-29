// Une équipe vue du « ⋯ » de sa section du rail : ses personnes, celles de l'organisation qu'on peut y ajouter, et ce
// que la personne peut y faire — composer (l'administrateur, ou un responsable de l'équipe, H72), supprimer
// (l'administrateur). Les mêmes données que l'écran Équipes (`listTeams`, `listMembers`), lues en une transaction ; la
// même lecture, ouverte à tout membre de l'organisation, aux emails près : un email ne part qu'à qui a à joindre la
// personne (`emailFor`), et les personnes à ajouter qu'à qui compose l'équipe. Les gestes passent par les routes `teams`
// existantes, qui redécident chaque droit. Sans lui, le rail n'ouvrait « Les personnes de … » qu'en quittant la page.
// 2026-12-15 : ses invités (`team-guests.ts`), ceux qui lisent toute l'équipe par un partage sans en être membres.
import type { TeamPanel, TeamView } from "../schemas/teams"
import { emailFor, isOrgAdmin, leadsTeam } from "./access"
import type { PlatformDb } from "./db"
import { leadNames, memberDirectory, teamRoster, type DirectoryEntry, type Membership, type RosterTeam } from "./directory"
import { inTransaction, PlatformError } from "./errors"
import type { Identity } from "./identity"
import { guestsOf, readFolderRules, seesGuests } from "./team-guests"

/** Les équipes lues, par nom, avec leurs responsables et leurs personnes : `listTeams` (`teams.ts`), et le panneau d'une équipe du rail. */
export function teamViews(identity: Identity, roster: { teams: RosterTeam[]; memberships: Membership[] }, directory: readonly DirectoryEntry[]): TeamView[] {
  const people = new Map(directory.map((person) => [person.userId, person]))
  return roster.teams.map((team) => ({
    id: team.id,
    slug: team.slug,
    name: team.name,
    folder: team.folder,
    leadName:
      leadNames(
        roster.memberships.filter((link) => link.teamId === team.id && link.role === "lead").map((link) => link.userId),
        (userId) => people.get(userId)?.name,
      ).join(", ") || null,
    members: roster.memberships
      .flatMap((link) => {
        const person = link.teamId === team.id ? people.get(link.userId) : undefined
        return person ? [{ userId: link.userId, name: person.name, email: emailFor(identity, person, [team.id]), role: link.role }] : []
      })
      .sort((a, b) => Number(b.role === "lead") - Number(a.role === "lead") || a.name.localeCompare(b.name, "fr")),
  }))
}

/**
 * Le panneau d'une équipe ; ses invités (`team-guests.ts`) pour ses membres et les administrateurs seuls, lus dans la
 * même transaction que la composition, que leur calcul départage.
 */
export async function teamPanel(db: PlatformDb, identity: Identity, slug: string): Promise<TeamPanel> {
  const [roster, directory, rules] = await inTransaction(db, "teamPanel", async (sql) => {
    const [read, people] = await Promise.all([teamRoster(db, identity.org.id), memberDirectory(db, identity.org.id)])
    const ids = read.teams.filter((one) => one.slug === slug).map((one) => one.id)
    return [read, people, await readFolderRules(sql, identity.org.id, ids)] as const
  })
  const team = teamViews(identity, roster, directory).find((one) => one.slug === slug)
  if (!team) throw new PlatformError("not_found", `No team ${slug} in ${identity.org.name}.`)
  const admin = isOrgAdmin(identity)
  const compose = admin || leadsTeam(identity, team.id)
  const names = {
    teams: new Map(roster.teams.map((one) => [one.id, one.name])),
    people: new Map(directory.map((person) => [person.userId, person.name])),
    organisation: { id: identity.org.id, name: identity.org.name },
  }
  const guests = seesGuests(identity, team.id) ? guestsOf(rules, team, new Set(team.members.map((member) => member.userId)), names) : []
  return { team, people: compose ? directory.map((person) => ({ id: person.userId, name: person.name })) : [], compose, admin, guests }
}
