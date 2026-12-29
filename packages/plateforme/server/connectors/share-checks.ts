// Ce que `setAccountRule` (`rules.ts`) contrôle avant d'ouvrir davantage un compte personnel : le rappel de l'hôte
// (`sharing-notice.ts`). Module à part, pour garder `rules.ts` à sa taille.
import type { AccountLevelName, AccountRuleSubject } from "../../schemas"
import { ACCOUNT_LEVELS } from "../access"
import { sharingNoticeOf } from "../catalog/connector-source"
import { memberDirectoryIn } from "../directory"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { sharingNoticeRefusal, type NoticeSubject } from "./sharing-notice"

/** Le bénéficiaire d'une règle, nommé pour le rappel. */
async function noticeSubject(sql: Tx, identity: Identity, subject: AccountRuleSubject): Promise<NoticeSubject> {
  if (subject.kind === "org") return { kind: "org" }
  if (subject.kind === "team") {
    const [team] = await sql<{ name: string }[]>`select name from platform.teams where id = ${subject.id} and org_id = ${identity.org.id}`
    return { kind: "team", name: team?.name ?? subject.id }
  }
  const person = (await memberDirectoryIn(sql, identity.org.id)).find((member) => member.userId === subject.id)
  return { kind: "user", name: person?.name ?? subject.id }
}

/** Le rappel de l'hôte avant une règle qui ouvre un compte personnel, ou l'ouvre davantage : un refus à confirmer. Baisser un niveau n'en demande pas. */
export async function askBeforeSharing(sql: Tx, identity: Identity, account: { id: string; connector: string }, { subject, level }: { subject: AccountRuleSubject; level: AccountLevelName }): Promise<void> {
  const notice = sharingNoticeOf(account.connector)
  if (!notice) return
  const [rule] = await sql<{ level: AccountLevelName }[]>`
    select level from platform.access_rules
     where account_id = ${account.id}
       and ${subject.kind === "org" ? sql`subject_org` : subject.kind === "team" ? sql`subject_team_id = ${subject.id}` : sql`subject_user_id = ${subject.id}`}`
  if (ACCOUNT_LEVELS[level] > ACCOUNT_LEVELS[rule?.level ?? "none"]) throw sharingNoticeRefusal(notice, await noticeSubject(sql, identity, subject))
}
