// L'accord au texte de l'hôte avant de brancher un compte rattaché (`connecteurs-et-comptes.md` § Texte à accepter ; sa
// déclaration : `hosted-terms-declaration.ts`). Le départ (`startHostedLink`), seul endroit où naît un lien du tiers,
// exige l'acceptation de la version courante, toutes cases cochées ; la version et sa date se gardent avec la demande,
// puis avec le compte, les demandes étant effacées. Un compte déjà branché sous une autre version continue de servir :
// l'accord se redemande à la reconnexion. Module à part, pour garder `hosted-link.ts` à sa taille.
import type { HostedTermsView } from "../../schemas/connectors"
import type { DeclaredAccess } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { preferredLanguage } from "../language"
import type { Tx } from "../sql"
import { connectionUrl } from "./connect-link"

/** Une acceptation gardée : sa version, et sa date telle que la base l'écrit (`null` : maintenant, à l'écriture). */
export type TermsAcceptance = { version: string; acceptedAt: string | null }

/** L'acceptation de la version courante que porte déjà le compte de la personne, dans cette organisation ; sinon `null`. */
async function carried(db: PlatformDb, identity: Identity, connector: string, version: string): Promise<TermsAcceptance | null> {
  const [row] = await inTransaction(db, "hostedTerms: accounts", (sql) => sql<{ accepted_at: string }[]>`
    select terms_accepted_at::text as accepted_at from platform.accounts
     where org_id = ${identity.org.id} and connector = ${connector} and owner_kind = 'user' and owner_user_id = ${identity.user.id} and terms_version = ${version}
     order by terms_accepted_at desc limit 1`)
  return row ? { version, acceptedAt: row.accepted_at } : null
}

/**
 * Le texte que la page de connexion montre à la personne, dans sa langue (`preferredLanguage` : le français, sinon
 * l'anglais) ; `null` : rien à accepter, faute de texte ou parce que son compte porte déjà la version courante.
 */
export async function termsToAccept(db: PlatformDb, identity: Identity, declared: DeclaredAccess): Promise<HostedTermsView | null> {
  const terms = declared.hostedTerms
  if (!terms || (await carried(db, identity, declared.definition.name, terms.version))) return null
  const language = preferredLanguage(identity) === "fr" ? "fr" : "en"
  return { version: terms.version, text: terms.text[language], checks: terms.checks.map(({ id, label }) => ({ id, label: label[language] })) }
}

/**
 * L'acceptation sous laquelle un branchement part, avant toute demande posée et tout appel au tiers : celle que donne la
 * saisie (la version courante et toutes ses cases), sinon celle que porte déjà le compte de la personne pour cette même
 * version, sa date gardée ; `null` pour un connecteur sans texte. Sinon `forbidden`, raison `terms_required`, avec
 * l'adresse de la page où lire le texte (`details.url`), jamais un lien du tiers. Un accord donné à un connecteur sans
 * texte est refusé (`invalid_arguments`) : la page qui l'envoie n'est plus à jour.
 */
export async function requireTerms(
  where: { db: PlatformDb; identity: Identity; origin: string },
  declared: DeclaredAccess,
  given: { version: string; checks: string[] } | undefined,
): Promise<TermsAcceptance | null> {
  const { name, label } = declared.definition
  const terms = declared.hostedTerms
  if (!terms) {
    if (given) throw new PlatformError("invalid_arguments", `${label} has no text to accept. Reload the page and connect the account again.`)
    return null
  }
  if (given && given.version === terms.version && terms.checks.every((check) => given.checks.includes(check.id))) return { version: terms.version, acceptedAt: null }
  const kept = given ? null : await carried(where.db, where.identity, name, terms.version)
  if (kept) return kept
  const url = connectionUrl(where.origin, name, { kind: "user" })
  throw new PlatformError("forbidden", `Connecting a ${label} account requires reading a text and accepting each of its boxes, in its current version (${terms.version}). Only the person does it, on this page: ${url}`, {
    reason: "terms_required",
    refusal: "terms_required",
    version: terms.version,
    url,
  })
}

/**
 * Garde avec le compte lié l'acceptation de sa demande, dans la transaction de la liaison. Une demande sans acceptation
 * (un connecteur sans texte) laisse celle que le compte porte.
 */
export async function keepTerms(sql: Tx, requestId: string, accountId: string): Promise<void> {
  await sql`
    update platform.accounts a set terms_version = r.terms_version, terms_accepted_at = r.terms_accepted_at
      from platform.hosted_link_requests r
     where r.id = ${requestId}::uuid and r.terms_version is not null and a.id = ${accountId}::uuid`
}
