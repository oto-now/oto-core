// L'accord au texte de l'hôte pour un compte déjà branché, sans rien reconnecter (`connecteurs-et-comptes.md` § Texte à
// accepter, `POST hosted-link/terms`). Le compte sert avant comme après : l'accord ne lui ouvre ni ne lui ferme rien. Sans
// ce service, il ne pourrait se donner qu'en repassant chez le tiers.
import { hostedTermsAgreementSchema } from "../../schemas/connectors"
import { declaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { agreementOf, carriedAgreement, requireTerms, type KeptAgreement } from "./hosted-terms"
import { servingAccounts } from "./hosted-terms-pending"

/**
 * Écrit l'accord de la personne connectée pour ses comptes branchés de ce connecteur, dans cette organisation : la même
 * écriture au journal qu'un branchement (`agreementOf`), aucun appel au tiers. Aucun compte ne se nomme dans la saisie :
 * on n'accepte que pour soi, un administrateur et l'équipe plateforme compris. Déjà accepté à cette version : rien ne
 * s'écrit, et un second compte prend l'accord que porte le premier. Refus : saisie invalide ou connecteur sans texte
 * (`invalid_arguments`), version périmée ou case manquante (`forbidden`, `terms_required`, avec l'adresse de la page), aucun
 * compte branché à soi (`forbidden`, `no_connected_account`), texte changé sans version neuve (`not_enabled`, `terms_changed`).
 */
export async function acceptHostedTerms(db: PlatformDb, identity: Identity, input: unknown, options: { origin: string }): Promise<{ version: string }> {
  const parsed = hostedTermsAgreementSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector: name, terms: given } = parsed.data
  const declared = declaredConnector(name)?.accesses[0]
  const terms = declared?.hostedTerms
  if (!declared || !terms) throw new PlatformError("invalid_arguments", `Connector ${name} has no text to accept.`)
  const connector = { ...declared, hostedTerms: terms }
  const acceptance = await requireTerms({ db, identity, origin: options.origin }, connector, given)
  const held = await inTransaction(
    db,
    "acceptHostedTerms: accounts",
    async (sql) => {
      // Les comptes verrouillés avant d'être relus : deux envois en même temps n'écrivent qu'une ligne.
      await sql`
        select 1 from platform.accounts
         where org_id = ${identity.org.id} and connector = ${name} and owner_kind = 'user' and owner_user_id = ${identity.user.id}
         order by id for update`
      const accounts = await servingAccounts(sql, identity, name, terms.version)
      const lapsed = accounts.filter((account) => account.lapsed).map((account) => account.id)
      if (lapsed.length === 0) return accounts.length > 0
      const kept: KeptAgreement | null = await carriedAgreement(sql, identity, name, terms.version)
      const agreement = await agreementOf(sql, identity, connector, kept ? { kept } : acceptance)
      await sql`
        update platform.accounts
           set terms_version = ${terms.version}, terms_accepted_at = coalesce(${kept?.acceptedAt ?? null}::timestamptz, now()),
               terms_agreements = array_append(array_remove(terms_agreements, ${agreement}::uuid), ${agreement}::uuid)
         where id = any (${lapsed}::uuid[])`
      return true
    },
    "server",
  )
  if (!held) {
    throw new PlatformError("forbidden", `You have no connected ${declared.definition.label} account in ${identity.org.name}. Only the person who holds a connected account accepts its text.`, {
      reason: "no_connected_account",
    })
  }
  return { version: terms.version }
}
