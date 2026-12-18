// Les règles des comptes, leurs sujets nommés (partage des comptes) : ce que lisent `listAccountRules` (`rules.ts`) et
// `listDepartedAccounts` (`connectors/departed-accounts.ts`), et le nom d'un niveau de compte lu en base. Aucune
// décision : chaque appelant a décidé avant, dans la transaction de son opération.
import { ACCOUNT_LEVEL_NAMES, type AccountLevelName } from "../schemas"
import { memberDirectory } from "./directory"
import type { Identity } from "./identity"
import type { AccountRulesView, AccountRuleView, InOperation } from "./rules"

type AccountRuleRow = { id: string; account_id: string; subject_team_id: string | null; subject_user_id: string | null; subject_org: boolean; level: string }

type TeamName = { id: string; name: string }

/** Le niveau d'une règle de compte lu en base, nommé comme `ACCOUNT_LEVEL_NAMES` ; toute autre valeur : `none`. */
export function accountLevelName(value: string): AccountLevelName {
  return ACCOUNT_LEVEL_NAMES.find((name) => name === value) ?? "none"
}


/** Les règles d'un compte, leurs sujets nommés : les équipes, puis les personnes, par nom ; celle de toute l'organisation à part. */
export type NamedAccountRules = Pick<AccountRulesView, "rules" | "general">

/**
 * Les règles de chacun des comptes, leurs sujets nommés (`NamedAccountRules`) ; un compte sans règle manque à la carte.
 * Les règles, puis les noms de leurs équipes, se lisent l'une après l'autre dans la transaction de l'opération ; l'annuaire
 * nomme les personnes. Aucune décision : l'appelant a décidé avant.
 */
export async function namedAccountRules({ db, sql }: InOperation, identity: Identity, accountIds: readonly string[]): Promise<Map<string, NamedAccountRules>> {
  const named = new Map<string, NamedAccountRules>()
  if (accountIds.length === 0) return named
  // Rangées par id, comme les pages qu'en lisait PostgREST : un même nom garde son ordre.
  const rows = await sql<AccountRuleRow[]>`
    select id, account_id, subject_team_id, subject_user_id, subject_org, level from platform.access_rules
     where org_id = ${identity.org.id} and account_id = any(${accountIds}::uuid[]) order by id`
  const teamIds = [...new Set(rows.flatMap((row) => (row.subject_team_id ? [row.subject_team_id] : [])))]
  const readTeams = async (): Promise<TeamName[]> =>
    teamIds.length === 0 ? [] : sql<TeamName[]>`select id, name from platform.teams where org_id = ${identity.org.id} and id = any(${teamIds})`
  const [teams, directory] = await Promise.all([readTeams(), memberDirectory(db, identity.org.id)])
  const teamName = new Map(teams.map((team) => [team.id, team.name]))
  const personName = new Map(directory.map((person) => [person.userId, person.name]))
  for (const accountId of new Set(rows.map((row) => row.account_id))) {
    const own = rows.filter((row) => row.account_id === accountId)
    const rules = own
      .filter((rule) => !rule.subject_org)
      .map((rule): AccountRuleView => {
        const subject = rule.subject_team_id
          ? { kind: "team" as const, id: rule.subject_team_id, name: teamName.get(rule.subject_team_id) ?? rule.subject_team_id }
          : { kind: "user" as const, id: rule.subject_user_id ?? "", name: personName.get(rule.subject_user_id ?? "") ?? rule.subject_user_id ?? "" }
        return { id: rule.id, subject, level: accountLevelName(rule.level) }
      })
    rules.sort((a, b) => Number(a.subject.kind === "user") - Number(b.subject.kind === "user") || a.subject.name.localeCompare(b.subject.name, "fr"))
    const general = own.find((rule) => rule.subject_org)
    named.set(accountId, { rules, general: general ? { id: general.id, level: accountLevelName(general.level) } : null })
  }
  return named
}
