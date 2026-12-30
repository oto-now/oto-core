// Ce que la page de connexion montre du texte de l'hôte (`connecteurs-et-comptes.md` § Texte à accepter) : ses mots dans la
// langue de la personne, l'adresse des conditions et son domaine, et, pour un compte rattaché déjà partagé, à qui. Lecture
// seule ; rien quand la personne a déjà accepté ce texte.
import type { AgreementShare, AgreementView, ConnectionTerms } from "../../schemas/agreement"
import type { DeclaredAccess } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { memberDirectory } from "../directory"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import { preferredLanguage } from "../language"
import { accountOwner, type AccountRow } from "./account-rows"
import { accessAsk, keptAgreement, requireAccountAgreement, type AgreementAsk, type TermsOrigin } from "./agreement"
import { pendingTerms } from "./agreement-pending"
import type { AgreementWords } from "./agreement-declaration"
import { termsDomain } from "./connector-terms"

/** Le texte dans la langue de la personne : le français, sinon l'anglais. */
function agreementView(identity: Identity, { agreement }: AgreementAsk): AgreementView {
  const { version, content } = agreement
  const locale = preferredLanguage(identity) === "fr" ? "fr" : "en"
  const said = (words: AgreementWords) => words[locale]
  const domain = termsDomain(content.terms)
  return {
    version,
    locale,
    title: said(content.title),
    text: said(content.text),
    checks: content.checks.map(({ id, label }) => ({ id, label: said(label) })),
    button: said(content.button),
    ...(content.terms !== null && domain !== null ? { terms: { url: content.terms, domain } } : {}),
    ...(content.details ? { details: content.details } : {}),
  }
}

/** Les partages en place des comptes de la personne pour ce connecteur : à qui, et à quel niveau. */
async function sharesOf(db: PlatformDb, identity: Identity, connector: string): Promise<AgreementShare[]> {
  const rows = await inTransaction(db, "agreementView: access_rules", (sql) => sql<{ account: string; level: AgreementShare["level"]; subject: AgreementShare["subject"]; team: string | null; user: string | null }[]>`
    select a.label as account, r.level, case when r.subject_team_id is not null then 'team' when r.subject_user_id is not null then 'user' else 'org' end as subject, t.name as team, r.subject_user_id as user
      from platform.access_rules r
      join platform.accounts a on a.id = r.account_id
      left join platform.teams t on t.id = r.subject_team_id
     where a.org_id = ${identity.org.id} and a.connector = ${connector} and a.owner_kind = 'user' and a.owner_user_id = ${identity.user.id} and r.level <> 'none'
     order by a.label, t.name, r.created_at, r.id`)
  if (rows.length === 0) return []
  const names = new Map((await memberDirectory(db, identity.org.id)).map((member) => [member.userId, member.name]))
  return rows.map(({ account, level, subject, team, user }) => ({ account, subject, name: team ?? (user === null ? null : (names.get(user) ?? null)), level }))
}

/**
 * Ce que la personne accepte avant de brancher par cet accès : le texte ; `connected`, si un de ses comptes sert déjà sans cet
 * accord et qu'elle peut le donner sans rien rebrancher ; les partages à confirmer d'un compte rattaché. Vide : rien à
 * accepter, faute de texte ou parce qu'elle l'a déjà fait.
 */
export async function termsToAccept(db: PlatformDb, identity: Identity, access: DeclaredAccess): Promise<ConnectionTerms> {
  const ask = accessAsk(access)
  if (!ask) return {}
  // Un compte à reconnecter chez le tiers (`error`) passe par le départ, qui prend l'accord avec lui.
  const elsewhere = access.auth.kind === "user_consent" || access.definition.accountIdentity !== undefined
  const connected = (await pendingTerms(db, identity, [{ ask, hosted: access.definition.accountIdentity !== undefined }])).some((account) => !elsewhere || account.status === "active")
  if (!connected && (await kept(db, identity, ask))) return {}
  const shares = connected && access.definition.accountIdentity ? await sharesOf(db, identity, ask.name) : []
  return { terms: agreementView(identity, ask), ...(connected ? { connected: true as const } : {}), ...(shares.length > 0 ? { shares } : {}) }
}

const kept = (db: PlatformDb, identity: Identity, ask: AgreementAsk) => inTransaction(db, "agreementView: own_terms_agreement", (sql) => keptAgreement(sql, identity, ask), "server")

/**
 * Ce que la personne accepte avant de poser la clé d'un compte existant ; `connected` : ce compte a déjà une clé, et l'accord
 * peut se donner sans la ressaisir. Le compte personnel d'une autre, sans l'accord de celle-ci : le même refus qu'à la saisie.
 */
export async function accountTermsToAccept({ db, identity, origin }: { db: PlatformDb; identity: Identity; origin: TermsOrigin }, access: DeclaredAccess, row: AccountRow): Promise<ConnectionTerms> {
  const ask = accessAsk(access)
  if (!ask) return {}
  const owner = accountOwner(row)
  if (owner.kind === "user" && owner.userId !== identity.user.id) {
    await requireAccountAgreement({ db, identity, origin }, ask, { ...row, owner, keyed: true }, undefined)
    return {}
  }
  if (await kept(db, identity, ask)) return {}
  return { terms: agreementView(identity, ask), ...(row.secret_fields.length > 0 ? { connected: true as const } : {}) }
}
