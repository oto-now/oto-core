// À qui se prête un compte connecté par l'application OAuth de l'organisation
// (`application-oauth-d-une-organisation.md` § Conception) : à son titulaire et aux personnes dont l'adresse vérifiée est
// dans les domaines de l'ouverture. Ce module juge le prêt à une personne (`requireLoanDomain`) ; l'usage se juge à chaque
// appel, sur l'adresse de la session (`liveCredential`), et couvre un prêt à une équipe ou à toute l'organisation. Sans ce
// module, un prêt que chaque usage refusera s'enregistrerait sans rien dire. Aucune adresse dans un refus.
import { PlatformError } from "../errors"
import type { Tx } from "../sql"

/** Le refus de l'usage d'un compte à qui est hors des domaines de l'ouverture. */
export const outsideDomains = (label: string): PlatformError =>
  new PlatformError("forbidden", `Account « ${label} » serves only people whose verified email address is in the domains of this organisation: yours is not, or is not known. Nothing was sent.`, { reason: "outside_domains" })

/**
 * Refuse le prêt d'un compte connecté par l'application de l'organisation à une personne hors des domaines de l'ouverture
 * (`forbidden`, `outside_domains`), dans la transaction de la règle. Son adresse est celle que sa dernière connexion a
 * vérifiée (`members.email`) ; absente : hors domaine. Un compte connecté par l'application de l'hôte garde les règles
 * ordinaires.
 */
export async function requireLoanDomain(sql: Tx, orgId: string, account: { id: string; label: string }, userId: string): Promise<void> {
  const [row] = await sql<{ admitted: boolean }[]>`
    select a.application_id is null or platform.email_in_domains(m.email, o.domains) as admitted
      from platform.accounts a
      left join platform.connector_openings o on o.org_id = a.org_id and o.connector = a.connector
      left join platform.members m on m.org_id = a.org_id and m.user_id = ${userId}
     where a.id = ${account.id} and a.org_id = ${orgId}`
  if (row?.admitted === true) return
  throw new PlatformError("forbidden", `Account « ${account.label} » can be shared only with people whose verified email address is in the domains of this organisation: this person's is not, or is not known.`, {
    reason: "outside_domains",
  })
}
