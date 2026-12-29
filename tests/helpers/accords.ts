// Le journal des accords (`platform.terms_agreements`, connecteurs et comptes § Journal des accords) dans une suite : un
// accord posé sur un compte écrit par le test, et le retrait des accords d'un connecteur de test, que ni la suppression de
// ses comptes ni celle de ses organisations n'emporte.
import type { HostedTerms } from "../../packages/plateforme/server/connectors/hosted-terms-declaration"
import { HOSTED_TERMS } from "../factories/described-connector"
import type { TestSql } from "./sql"

/** Pose sur un compte relié l'accord de sa personne au texte de test, comme le ferait le branchement. */
export async function giveAgreement(admin: TestSql, accountId: string, terms: HostedTerms = HOSTED_TERMS): Promise<string> {
  await admin`
    insert into platform.terms_texts (connector, version, content)
    select connector, ${terms.version}, ${admin.json({ text: terms.text, checks: terms.checks.map(({ id, label }) => ({ id, label })) })} from platform.accounts where id = ${accountId}
    on conflict do nothing`
  const [{ id }] = await admin<{ id: string }[]>`
    insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale)
    select owner_user_id, 'test@example.invalid', org_id, connector, ${terms.version}, ${terms.checks.map((check) => check.id)}::text[], 'fr' from platform.accounts where id = ${accountId}
    returning id`
  await admin`update platform.accounts set terms_version = ${terms.version}, terms_accepted_at = now(), terms_agreements = array[${id}]::uuid[] where id = ${accountId}`
  return id
}

/** Retire les accords et les textes d'un connecteur de test. */
export async function forgetAgreements(admin: TestSql, connector: string): Promise<void> {
  await admin`delete from platform.terms_agreements where connector = ${connector}`
  await admin`delete from platform.account_share_proofs where connector = ${connector}`
  await admin`delete from platform.terms_texts where connector = ${connector}`
}

/** Efface les accords donnés dans ces organisations, et leurs textes : aucune cascade ne les emporte. */
export async function forgetAgreementsOf(admin: TestSql, orgIds: string[]): Promise<void> {
  const gone = await admin<{ connector: string; version: string }[]>`delete from platform.terms_agreements where org_id = any (${orgIds}::uuid[]) returning connector, version`
  await admin`delete from platform.account_share_proofs where org_id = any (${orgIds}::uuid[])`
  for (const { connector, version } of gone) {
    await admin`
      delete from platform.terms_texts t where t.connector = ${connector} and t.version = ${version}
         and not exists (select 1 from platform.terms_agreements g where g.connector = t.connector and g.version = t.version)`
  }
}
