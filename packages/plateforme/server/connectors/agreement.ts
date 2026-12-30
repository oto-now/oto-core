// L'accord au texte de l'hôte avant de brancher un connecteur (`connecteurs-et-comptes.md` § Texte à accepter ; le texte :
// `agreement-text.ts`). Chaque porte qui branche l'exige avant toute écriture et tout appel au tiers : une clé posée, un compte
// créé, un consentement ou un branchement qui part, un compte réactivé. Une personne accepte une fois par organisation et par
// connecteur ; l'accord s'écrit au journal (`platform.terms_agreements`, § Journal des accords) avec le texte exact, dans la
// transaction du geste, et le compte y renvoie. La recherche de cet accord passe par une fonction de la base qui ne rend que
// celui de la personne connectée. Jamais lu à un appel : un compte branché sert.
import type { AgreementAcceptance, AgreementLocale } from "../../schemas/agreement"
import type { DeclaredAccess, DeclaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"
import type { AccountOwner } from "./account-rows"
import type { ConnectorAgreement } from "./agreement-text"
import { connectionUrl, type ConnectSpace } from "./connect-url"

/** La personne connectée, et sa connexion à la base. */
type Caller = { db: PlatformDb; identity: Identity }
/** Un accord déjà gardé de la personne : sa ligne, la version qu'il cite, et sa date telle que la base l'écrit. */
export type KeptAgreement = { id: string; version: string; acceptedAt: string }
/** Ce sous quoi un branchement part : un accord déjà gardé, ou les cases que la personne vient de cocher et la langue du texte affiché. */
export type TermsAcceptance = { kept: KeptAgreement } | { kept?: undefined; checks: string[]; locale: AgreementLocale }

/** Un connecteur, sous le nom où ses accords se rangent (`ConnectorAgreement.connector`), et le texte qu'il demande d'accepter. */
export type AgreementAsk = { name: string; label: string; agreement: ConnectorAgreement }

/** Le texte que demande un connecteur, par n'importe lequel de ses accès ; `null` : aucun. */
export function askOf(connector: Pick<DeclaredConnector, "definition" | "accesses"> | null | undefined): AgreementAsk | null {
  const agreement = connector?.accesses.find((access) => access.agreement !== null)?.agreement
  return connector && agreement ? { name: agreement.connector, label: connector.definition.label, agreement } : null
}

/** Le texte que demande un accès ; `null` : aucun. */
export const accessAsk = ({ definition, agreement }: Pick<DeclaredAccess, "definition" | "agreement">): AgreementAsk | null =>
  agreement && { name: agreement.connector, label: definition.label, agreement }

/** L'adresse publique de l'organisation, d'où se bâtit celle de la page du texte ; une fonction n'est appelée que si un refus la cite. */
export type TermsOrigin = string | (() => Promise<string>)
/** La page de connexion où le texte s'accepte : l'espace du compte, son accès, et le compte lui-même s'il existe. */
export type TermsPage = { origin: TermsOrigin | undefined; space: ConnectSpace; access?: string | null; account?: string }

const pageUrl = async ({ origin, space, access, account }: TermsPage, name: string) =>
  connectionUrl(typeof origin === "function" ? await origin() : origin, name, space, { access, account })

/** L'espace d'un compte tel que l'adresse le dit. */
export async function spaceOf(db: PlatformDb, identity: Identity, owner: Pick<AccountOwner, "kind" | "teamId">): Promise<ConnectSpace> {
  if (owner.kind !== "team") return { kind: owner.kind }
  const [team] = await inTransaction(db, "agreement: teams", (sql) => sql<{ slug: string }[]>`select slug from platform.teams where id = ${owner.teamId} and org_id = ${identity.org.id}`)
  if (team) return { kind: "team", slug: team.slug }
  console.error(`[platform] agreement: team ${owner.teamId} of an account is not in org ${identity.org.id}`)
  throw new PlatformError("internal", "Internal error.")
}

/** Le refus faute d'accord au texte courant, avec l'adresse de la page où le lire, jamais un lien du tiers. */
export async function termsRequired(ask: AgreementAsk, page: TermsPage, gesture = `Connecting a ${ask.label} account`, more = ""): Promise<PlatformError> {
  const url = await pageUrl(page, ask.name)
  return new PlatformError("forbidden", `${gesture} requires reading a text and accepting each of its boxes, in its current version. Nothing was saved. Only the person does it, on this page: ${url}${more}`, {
    reason: "terms_required",
    refusal: "terms_required",
    version: ask.agreement.version,
    url,
  })
}

/** Les paramètres par lesquels la base reconnaît un accord au texte courant, l'adresse des conditions mise à part. */
export const wordingOf = (sql: Tx, { hostVersion, wording, template }: ConnectorAgreement) => sql`${hostVersion}, ${wording}, ${template === null ? null : sql.json(template)}::jsonb`

/** L'accord de la personne connectée au texte courant de ce connecteur, dans cette organisation, sous le rôle du serveur ; sinon `null`. */
export async function keptAgreement(sql: Tx, identity: Identity, { name, agreement }: AgreementAsk): Promise<KeptAgreement | null> {
  const [row] = await sql<KeptAgreement[]>`
    select id, version, accepted_at::text as "acceptedAt" from platform.own_terms_agreement(${identity.org.id}::uuid, ${name}, ${wordingOf(sql, agreement)})`
  return row ?? null
}

/**
 * L'acceptation sous laquelle un branchement part, avant toute écriture et tout appel au tiers : celle que donne la saisie (la
 * version affichée, empreinte comprise, et toutes ses cases), sinon l'accord que la personne a déjà donné. Une version affichée
 * qui n'est plus la courante ne vaut pas la courante : `forbidden`, raison `terms_required`, et le texte se remontre.
 */
export async function requireAgreement({ db, identity }: Caller, ask: AgreementAsk, given: AgreementAcceptance | undefined, page: TermsPage | (() => Promise<TermsPage>)): Promise<TermsAcceptance> {
  const { version, content } = ask.agreement
  if (given && given.version === version && content.checks.every((check) => given.checks.includes(check.id))) return { checks: content.checks.map((check) => check.id), locale: given.locale }
  const kept = given ? null : await inTransaction(db, "requireAgreement: own_terms_agreement", (sql) => keptAgreement(sql, identity, ask), "server")
  if (kept) return { kept }
  throw await termsRequired(ask, typeof page === "function" ? await page() : page)
}

/**
 * L'accord d'un branchement, dans la transaction de son geste : celui que la personne a déjà, ou une ligne neuve au journal
 * pour celui qu'elle vient de donner, avec le texte exact de la version. Cette version rangée sous un autre texte est une
 * panne : l'empreinte ne le permet pas, et la preuve ne dirait plus ce que la personne a lu. Rien n'est alors branché.
 */
export async function agreementIn(sql: Tx, identity: Identity, { name, agreement }: AgreementAsk, acceptance: TermsAcceptance): Promise<KeptAgreement> {
  if (acceptance.kept) return acceptance.kept
  const { version, content, wording } = agreement
  const [{ same }] = await sql<{ same: boolean }[]>`select platform.archive_terms_text(${name}, ${version}, ${sql.json(content)}, ${wording}) as same`
  if (!same) {
    console.error(`[platform] connector ${name}: agreement ${version} is already archived with another text`)
    throw new PlatformError("internal", "Internal error.")
  }
  const [row] = await sql<KeptAgreement[]>`
    select id, now()::text as "acceptedAt", ${version} as version
      from platform.record_terms_agreement(${identity.org.id}::uuid, ${name}, ${version}, ${acceptance.checks}::text[], ${acceptance.locale}, ${identity.user.email}) as id`
  return row
}

/**
 * Range l'accord sur le compte qu'il branche. `replaces` : une clé, un jeton ou un identifiant vient de s'y écrire, et l'accord
 * de qui avait posé le précédent s'en détache et prend sa date. `sharesConfirmed` : la personne confirme les partages déjà
 * posés d'un compte rattaché. Rien ne se range faute d'accord à soi : une panne, annulée avec le geste.
 */
export async function attachAgreement(sql: Tx, accountId: string, agreementId: string, { replaces, sharesConfirmed = false }: { replaces: boolean; sharesConfirmed?: boolean }): Promise<void> {
  const [{ attached }] = await sql<{ attached: boolean }[]>`select platform.attach_terms_agreement(${accountId}::uuid, ${agreementId}::uuid, ${replaces}, ${sharesConfirmed}) as attached`
  if (attached) return
  console.error(`[platform] agreement ${agreementId} is not attached to account ${accountId}`)
  throw new PlatformError("internal", "Internal error.")
}

/** Vrai quand le compte ne porte aucun accord au texte courant. Sous le rôle du serveur, seul à lire les accords d'un compte. */
export async function lapsedIn(sql: Tx, accountId: string, { name, agreement }: AgreementAsk): Promise<boolean> {
  const [row] = await sql<{ lapsed: boolean }[]>`
    select cardinality(terms_agreements) = 0 or not platform.terms_text_matches(${name}, terms_version, ${wordingOf(sql, agreement)}) as lapsed
      from platform.accounts where id = ${accountId}::uuid`
  return row?.lapsed ?? true
}

/** Vrai quand un compte branché ne porte aucun accord au texte courant : celui que sa personne vient de donner s'y range. */
export async function awaitsAgreement(sql: Tx, accountId: string, ask: AgreementAsk): Promise<boolean> {
  const [{ connected }] = await sql<{ connected: boolean }[]>`select platform.account_connected(${accountId}::uuid) as connected`
  return connected && (await lapsedIn(sql, accountId, ask))
}

/** Un compte existant qu'un geste rebranche, et la personne qui le tient ; `keyed` : sa page le nomme et prend sa clé, sinon elle mène au parcours du tiers. */
type AskedAccount = { id: string; label: string; access: string | null; owner: AccountOwner; keyed: boolean }

/**
 * L'accord exigé pour poser une clé sur un compte existant, ou pour le réactiver : celui de la personne qui fait le geste. Le
 * compte personnel d'une autre, qu'un administrateur gère, exige l'accord de sa personne, déjà porté par le compte : nul
 * n'accepte pour elle, et rien ne s'y range (`null`) ; sinon `forbidden`, raison `owner_terms_required`.
 */
export async function requireAccountAgreement({ db, identity, origin }: Caller & { origin: TermsOrigin | undefined }, ask: AgreementAsk, account: AskedAccount, given: AgreementAcceptance | undefined): Promise<TermsAcceptance | null> {
  if (account.owner.kind === "user" && account.owner.userId !== identity.user.id) {
    if (!(await inTransaction(db, "requireAccountAgreement: accounts", (sql) => lapsedIn(sql, account.id, ask), "server"))) return null
    throw new PlatformError(
      "forbidden",
      `Account « ${account.label} » belongs to another person, who must first read and accept the current text of ${ask.label} themselves, from their Connectors screen. Nothing was saved, and nobody accepts it for them.`,
      { reason: "owner_terms_required", refusal: "owner_terms_required" },
    )
  }
  return requireAgreement({ db, identity }, ask, given, async () => ({ origin, space: await spaceOf(db, identity, account.owner), access: account.access, ...(account.keyed ? { account: account.id } : {}) }))
}
