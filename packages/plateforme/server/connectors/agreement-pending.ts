// Les comptes branchés d'une personne qui attendent son accord au texte courant de l'hôte (`connecteurs-et-comptes.md`
// § Texte à accepter) : ils servent, et l'écran le lui rappelle. Lu par l'écran Connecteurs et par la page de connexion.
// Module à part, sans service importé, pour qu'`accounts.ts` le lise sans cycle.
import type { DeclaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import { askOf, type AgreementAsk } from "./agreement"

/**
 * Vrai quand un compte rattaché garde des partages que sa personne n'a pas confirmés en acceptant le texte : posés avant cet
 * accord (`shares_unconfirmed_at`) et toujours là. Un partage posé depuis a eu sa propre confirmation. À lire sur `a`, un
 * compte, sous le rôle du serveur.
 */
export const sharesUnconfirmed = (sql: Tx) => sql`(a.shares_unconfirmed_at is not null and exists (
  select 1 from platform.access_rules r where r.account_id = a.id and r.level <> 'none' and r.created_at <= a.shares_unconfirmed_at))`

/** Le texte d'un connecteur ; `hosted` : ses comptes sont rattachés chez un tiers. */
export type AskedText = { ask: AgreementAsk; hosted: boolean }

/** Le texte que demandent ces connecteurs, chacun une fois ; rien pour qui n'en demande pas. */
export function askedOf(connectors: Iterable<DeclaredConnector | null>): AskedText[] {
  return [...new Set(connectors)].flatMap((declared) => {
    const ask = askOf(declared)
    return declared && ask ? [{ ask, hosted: declared.definition.accountIdentity !== undefined }] : []
  })
}

/** Ces textes tels que la base les cherche. */
const rowsOf = (asked: readonly AskedText[]) => asked.map(({ ask: { name, agreement }, hosted }) => ({ name, host_version: agreement.hostVersion, wording: agreement.wording, template: agreement.template, hosted }))

/** Ceux de ces connecteurs dont la personne n'a pas accepté le texte courant, dans cette organisation, par le nom de leurs comptes. Sans texte, aucune lecture. */
export async function agreementsDue(db: PlatformDb, identity: Identity, connectors: Iterable<DeclaredConnector>): Promise<Set<string>> {
  const asked = askedOf(connectors)
  if (asked.length === 0) return new Set()
  const rows = await inTransaction(db, "agreementsDue: own_terms_agreement", (sql) => sql<{ name: string }[]>`
    select x.name from jsonb_to_recordset(${sql.json(rowsOf(asked))}) as x(name text, host_version text, wording text, template jsonb)
     where not exists (select 1 from platform.own_terms_agreement(${identity.org.id}::uuid, x.name, x.host_version, x.wording, x.template))`, "server")
  return new Set(rows.map((row) => row.name))
}

/** Un compte de la personne qui attend son accord. */
export type PendingAccount = { id: string; connector: string; status: string }

/**
 * Les comptes personnels branchés de la personne, dans cette organisation, dont l'accord au texte courant manque. Un compte
 * dont la personne a déjà accepté ce texte pour un autre du même connecteur n'attend rien ; un compte rattaché attend encore,
 * parce que ses partages en dépendent, comme il attend qu'elle confirme ceux d'avant son accord. Jamais ceux d'une autre
 * personne. Sans texte, aucune lecture.
 */
export async function pendingTerms(db: PlatformDb, identity: Identity, asked: readonly AskedText[]): Promise<PendingAccount[]> {
  if (asked.length === 0) return []
  return inTransaction(db, "pendingTerms: accounts", (sql) => sql<PendingAccount[]>`
    select a.id, a.connector, a.status
      from platform.accounts a
      join jsonb_to_recordset(${sql.json(rowsOf(asked))}) as x(name text, host_version text, wording text, template jsonb, hosted boolean) on x.name = a.connector
     where a.org_id = ${identity.org.id} and a.owner_kind = 'user' and a.owner_user_id = ${identity.user.id} and platform.account_connected(a.id)
       and (${sharesUnconfirmed(sql)}
            or ((cardinality(a.terms_agreements) = 0 or not platform.terms_text_matches(a.connector, a.terms_version, x.host_version, x.wording, x.template))
                and (x.hosted or not exists (select 1 from platform.own_terms_agreement(a.org_id, a.connector, x.host_version, x.wording, x.template)))))
     order by a.id`, "server")
}
