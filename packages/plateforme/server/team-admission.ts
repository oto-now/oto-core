// Rendre membre un invité d'une équipe (décidé par JB le 2026-12-15, `droits-d-acces.md` § Les invités d'une équipe) :
// la personne qui lit toute l'équipe par une règle sur son dossier entre au rôle membre, avec les droits de composer
// l'équipe, et sa règle reste seulement si elle change quelque chose. À part de `teams.ts`, qui compose déjà l'équipe
// (ajouter, retirer) : les invités ont leur source dans `team-guests.ts`. Lu par `POST teams/<id>/guests/<userId>`.
import { ACCESS_LEVEL_NAMES, type AccessLevelName } from "../schemas"
import { ACCESS_LEVELS, nodeLevel, teamMemberLevels } from "./access"
import type { PlatformDb } from "./db"
import { inTeam, type DirectoryEntry } from "./directory"
import { fromDatabaseError, isUniqueViolation } from "./errors"
import type { Identity } from "./identity"
import { parseId, type Mutation } from "./members"
import { folderRuleOf } from "./team-guests"
import { memberOf, readTeam, requireComposer } from "./teams"

/**
 * Rend membre de l'équipe une personne de l'organisation, au rôle membre, d'ordinaire un invité qui lit toute l'équipe par
 * une règle nominative sur son dossier (décidé par JB le 2026-12-15) : mêmes droits que composer l'équipe
 * (`requireComposer`). Sa règle reste si son niveau diffère de celui d'un membre que rien ne nomme (`teamMemberLevels`) :
 * elle devient son exception de membre ; égale, elle ne changerait rien et part, quand l'appelant gère le dossier (sinon
 * elle reste, sans effet). Déjà membre, rien ne change (`added: false`). Le niveau sur toutes les pages ne change donc
 * pas ; la personne reçoit en plus le Contexte de l'équipe et ses comptes de connecteur.
 */
export async function admitTeamGuest(
  db: PlatformDb,
  identity: Identity,
  teamId: unknown,
  userId: unknown,
): Promise<Mutation<{ teamId: string; userId: string; added: boolean; rule: "kept" | "removed" | null; level: AccessLevelName | null }>> {
  const id = parseId(teamId, "team")
  const memberId = parseId(userId, "member")
  type Done = { person: DirectoryEntry; added: boolean; rule?: "kept" | "removed"; level?: AccessLevelName }
  const done = ({ person, added, rule, level }: Done) => ({ data: { teamId: id, userId: person.userId, added, rule: rule ?? null, level: level ?? null }, target: person.email, teamId: id })
  // La personne que la transaction ajoute : le refus de son insertion la reprend.
  let adding: DirectoryEntry | null = null
  return db
    .tx(async (sql) => {
      const team = await readTeam(sql, identity, id)
      requireComposer(identity, team)
      const person = await memberOf(db, identity, memberId)
      if (await inTeam(db, id, person.userId)) return done({ person, added: false })
      const own = await folderRuleOf(sql, { orgId: identity.org.id, slug: team.slug, userId: person.userId })
      // Le niveau d'un membre que rien ne nomme, décidé avant l'écriture : l'adhésion n'y change rien.
      const plain = own ? await teamMemberLevels(db, identity, own.folder.id, id) : null
      const same = own !== null && plain !== null && ACCESS_LEVEL_NAMES[plain.team.level] === own.rule.level
      const drop = same && (await nodeLevel(db, identity, own.folder.id)) >= ACCESS_LEVELS.manage
      adding = person
      await sql`insert into platform.team_members (team_id, user_id, role) values (${id}, ${person.userId}, 'member')`
      if (!own) return done({ person, added: true })
      if (!drop) return done({ person, added: true, rule: "kept", level: own.rule.level })
      const dropped = await sql`delete from platform.access_rules where id = ${own.rule.id} returning id`
      return done({ person, added: true, rule: dropped.length > 0 ? "removed" : "kept", level: own.rule.level })
    })
    .catch((error: { code?: string }) => {
      // Ajoutée entre la lecture et l'écriture par un autre geste : le même résultat qu'une personne déjà membre.
      if (isUniqueViolation(error) && adding) return done({ person: adding, added: false })
      throw fromDatabaseError(error, "admitTeamGuest: team_members insert")
    })
}
