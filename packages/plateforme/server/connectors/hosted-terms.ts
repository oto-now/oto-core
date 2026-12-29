// L'accord au texte de l'hôte avant de brancher un compte rattaché (`connecteurs-et-comptes.md` § Texte à accepter ; sa
// déclaration : `hosted-terms-declaration.ts`). Le départ (`startHostedLink`), seul endroit où naît un lien du tiers,
// exige l'acceptation de la version courante, toutes cases cochées. L'accord donné s'écrit au journal des accords
// (`platform.terms_agreements`, § Journal des accords), avec le texte exact de sa version, dans la transaction de la
// demande ; la demande, puis le compte, y renvoient. Un compte déjà branché sous une autre version continue de servir :
// l'accord se redemande à la reconnexion et à la réactivation. Module à part, pour garder `hosted-link.ts` à sa taille.
import type { HostedTermsAcceptance, HostedTermsLocale, HostedTermsView } from "../../schemas/connectors"
import type { DeclaredAccess } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { preferredLanguage } from "../language"
import type { Tx } from "../sql"
import { connectionUrl } from "./connect-link"
import { pendingTerms } from "./hosted-terms-pending"
import { termsContent, type HostedTerms, type HostedTermsText } from "./hosted-terms-declaration"

/** Un accord déjà gardé, que porte un compte de la personne : sa ligne, et sa date telle que la base l'écrit. */
export type KeptAgreement = { id: string; acceptedAt: string }
/** Ce sous quoi un branchement part : un accord déjà gardé (`kept`), ou les cases que la personne vient de cocher et la langue du texte affiché. */
export type TermsAcceptance = { kept: KeptAgreement; checks?: undefined } | { kept?: undefined; checks: string[]; locale: HostedTermsLocale }

/** Un connecteur et le texte qu'il exige. */
type WithTerms = DeclaredAccess & { hostedTerms: HostedTerms }

/** L'accord à cette version que porte déjà un compte de la personne, dans cette organisation, sous le rôle du serveur ; sinon `null`. */
export async function carriedAgreement(sql: Tx, identity: Identity, connector: string, version: string): Promise<KeptAgreement | null> {
  const [row] = await sql<KeptAgreement[]>`
    select terms_agreements[cardinality(terms_agreements)] as id, terms_accepted_at::text as "acceptedAt" from platform.accounts
     where org_id = ${identity.org.id} and connector = ${connector} and owner_kind = 'user' and owner_user_id = ${identity.user.id}
       and terms_version = ${version} and cardinality(terms_agreements) > 0
     order by terms_accepted_at desc limit 1`
  return row ?? null
}

const carried = (db: PlatformDb, identity: Identity, connector: string, version: string) =>
  inTransaction(db, "hostedTerms: accounts", (sql) => carriedAgreement(sql, identity, connector, version), "server")

/**
 * Le texte que la page de connexion montre à la personne, dans sa langue (`preferredLanguage` : le français, sinon
 * l'anglais) ; `null` : rien à accepter, faute de texte ou parce que son compte porte déjà la version courante. `connected` :
 * un compte à elle sert déjà sans cet accord ; elle l'accepte sans reconnecter (`acceptHostedTerms`). Un compte à
 * reconnecter (`error`) passe, lui, par le départ, qui prend l'accord avec lui.
 */
export async function termsToAccept(db: PlatformDb, identity: Identity, declared: DeclaredAccess): Promise<{ terms: HostedTermsView; connected: boolean } | null> {
  const terms = declared.hostedTerms
  if (!terms) return null
  const { name } = declared.definition
  const connected = (await pendingTerms(db, identity, [name])).some((account) => account.status === "active")
  if (!connected && (await carried(db, identity, name, terms.version))) return null
  const locale: HostedTermsLocale = preferredLanguage(identity) === "fr" ? "fr" : "en"
  const said = (text: HostedTermsText) => text[locale]
  const view = {
    version: terms.version,
    locale,
    ...(terms.title ? { title: said(terms.title) } : {}),
    text: said(terms.text),
    checks: terms.checks.map(({ id, label }) => ({ id, label: said(label) })),
    ...(terms.button ? { button: said(terms.button) } : {}),
  }
  return { terms: view, connected }
}

/** Le refus faute d'accord à la version courante, avec l'adresse de la page où lire le texte, jamais un lien du tiers. */
export function termsRequired(origin: string | undefined, { name, label }: { name: string; label: string }, { version }: HostedTerms): PlatformError {
  const url = connectionUrl(origin, name, { kind: "user" })
  return new PlatformError("forbidden", `Connecting a ${label} account requires reading a text and accepting each of its boxes, in its current version (${version}). Only the person does it, on this page: ${url}`, {
    reason: "terms_required",
    refusal: "terms_required",
    version,
    url,
  })
}

/**
 * L'acceptation sous laquelle un branchement part, avant toute demande posée et tout appel au tiers : celle que donne la
 * saisie (la version courante et toutes ses cases), sinon celle que porte déjà le compte de la personne pour cette même
 * version. Sinon `forbidden`, raison `terms_required` (`termsRequired`).
 */
export async function requireTerms(
  where: { db: PlatformDb; identity: Identity; origin: string },
  declared: WithTerms,
  given: HostedTermsAcceptance | undefined,
): Promise<TermsAcceptance> {
  const { definition, hostedTerms: terms } = declared
  if (given && given.version === terms.version && terms.checks.every((check) => given.checks.includes(check.id))) return { checks: terms.checks.map((check) => check.id), locale: given.locale }
  const kept = given ? null : await carried(where.db, where.identity, definition.name, terms.version)
  if (kept) return { kept }
  throw termsRequired(where.origin, definition, terms)
}

/**
 * La ligne du journal des accords d'un branchement, dans la transaction de sa demande : une neuve pour un accord que la
 * personne vient de donner, celle qu'elle a déjà sinon. Le texte exact de la version y est rangé la première fois ; une
 * version déjà rangée sous un autre texte refuse le branchement (`not_enabled`, `terms_changed`) : la preuve gardée ne
 * dirait plus ce que la personne a lu. L'hôte donne alors une version neuve à son texte.
 */
export async function agreementOf(sql: Tx, identity: Identity, declared: WithTerms, acceptance: TermsAcceptance): Promise<string> {
  const { definition, hostedTerms: terms } = declared
  const [{ same }] = await sql<{ same: boolean }[]>`select platform.archive_terms_text(${definition.name}, ${terms.version}, ${sql.json(termsContent(terms))}) as same`
  if (!same) {
    console.error(`[platform] connector ${definition.name}: hostedTerms ${terms.version} is already archived with another text; give the changed text a new version`)
    throw new PlatformError(
      "not_enabled",
      `The text to accept before connecting a ${definition.label} account changed without a new version (${terms.version}). Nothing was saved. Ask whoever runs this application to give it a new version.`,
      { reason: "terms_changed" },
    )
  }
  if (acceptance.kept) return acceptance.kept.id
  const [{ id }] = await sql<{ id: string }[]>`
    select platform.record_terms_agreement(${identity.org.id}::uuid, ${definition.name}, ${terms.version}, ${acceptance.checks}::text[], ${acceptance.locale}, ${identity.user.email}) as id`
  return id
}

/** Garde avec le compte lié l'accord de sa demande, le dernier de sa liste, dans la transaction de la liaison. */
export async function keepTerms(sql: Tx, requestId: string, accountId: string): Promise<void> {
  await sql`
    update platform.accounts a
       set terms_version = r.terms_version, terms_accepted_at = r.terms_accepted_at,
           terms_agreements = array_append(array_remove(a.terms_agreements, r.terms_agreement_id), r.terms_agreement_id)
      from platform.hosted_link_requests r
     where r.id = ${requestId}::uuid and a.id = ${accountId}::uuid`
}

/**
 * Vrai pour un compte relié chez le tiers dont l'accord gardé n'est pas à la version courante, ou qui n'en garde aucun (branché
 * avant qu'un texte existe, ou accord effacé à son terme). Un compte jamais relié n'est pas concerné. Lu dans la
 * transaction de la réactivation, sous le rôle du serveur.
 */
export async function termsLapsed(sql: Tx, accountId: string, terms: HostedTerms): Promise<boolean> {
  const [row] = await sql<{ lapsed: boolean }[]>`
    select platform.account_linked_id(id) is not null and (terms_version is distinct from ${terms.version} or cardinality(terms_agreements) = 0) as lapsed
      from platform.accounts where id = ${accountId}::uuid`
  return row?.lapsed ?? false
}
