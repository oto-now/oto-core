// Ce que `setAccountRule` (`rules.ts`) contrôle avant d'ouvrir davantage un compte personnel : l'accord de sa personne au
// texte de l'hôte (`agreement-sharing.ts`), puis le rappel de l'hôte (`sharing-notice.ts`). Baisser un niveau ne demande rien.
import type { AccountLevelName, AccountRuleSubject } from "../../schemas"
import { ACCOUNT_LEVELS } from "../access"
import { sharingNoticeOf } from "../catalog/connector-source"
import { memberDirectoryIn } from "../directory"
import type { PlatformError } from "../errors"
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

/** Une règle à poser sur un compte ; `terms` : le refus faute d'accord au texte (`termsBeforeSharing`) ; `confirmed` : le rappel est confirmé. */
export type ShareAsked = { subject: AccountRuleSubject; level: AccountLevelName; terms: (() => Promise<PlatformError>) | null; confirmed: boolean }

/** Une règle nouvelle, ou d'un niveau plus haut, sur un compte personnel : l'accord d'abord, que rien ne remplace, puis le rappel. */
export async function checkOpening(sql: Tx, identity: Identity, account: { id: string; connector: string }, { subject, level, terms, confirmed }: ShareAsked): Promise<void> {
  const notice = confirmed ? null : sharingNoticeOf(account.connector)
  if (!terms && !notice) return
  const [rule] = await sql<{ level: AccountLevelName }[]>`
    select level from platform.access_rules
     where account_id = ${account.id}
       and ${subject.kind === "org" ? sql`subject_org` : subject.kind === "team" ? sql`subject_team_id = ${subject.id}` : sql`subject_user_id = ${subject.id}`}`
  if (ACCOUNT_LEVELS[level] <= ACCOUNT_LEVELS[rule?.level ?? "none"]) return
  if (terms) throw await terms()
  if (notice) throw sharingNoticeRefusal(notice, await noticeSubject(sql, identity, subject))
}
