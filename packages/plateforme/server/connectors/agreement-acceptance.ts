// L'accord au texte de l'hôte sans rien brancher (`connecteurs-et-comptes.md` § Texte à accepter, `POST hosted-link/terms`) :
// pour un compte déjà branché, qui sert avant comme après, ou pour un compte désactivé avant de le réactiver. Sans ce service,
// l'accord ne pourrait se donner qu'en ressaisissant une clé ou en repassant chez le tiers.
import type { AgreementAcceptance } from "../../schemas/agreement"
import { acceptAgreementSchema } from "../../schemas/connectors"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { connectorScopeFor } from "../private-connectors/served"
import { accountOwner } from "./account-rows"
import { managedAccount } from "./accounts"
import { agreementIn, askOf, attachAgreement, keptAgreement, lapsedIn, requireAccountAgreement, requireAgreement, type AgreementAsk, type TermsAcceptance } from "./agreement"
import { sharesUnconfirmed } from "./agreement-pending"

type Where = { db: PlatformDb; identity: Identity; origin: string }

/** L'acceptation donnée pour un compte nommé, que la personne gère et qui n'est pas à une autre. */
async function namedAcceptance({ db, identity, origin }: Where, ask: AgreementAsk, id: string, given: AgreementAcceptance): Promise<TermsAcceptance> {
  const row = await managedAccount(db, identity, id, { service: "acceptAgreement", gesture: "Accepting the text of" })
  if (row.connector !== ask.name) throw new PlatformError("invalid_arguments", `Account « ${row.label} » is not a ${ask.label} account.`)
  const acceptance = await requireAccountAgreement({ db, identity, origin }, ask, { ...row, owner: accountOwner(row), keyed: true }, given)
  if (acceptance) return acceptance
  throw new PlatformError("forbidden", `Account « ${row.label} » belongs to another person, who alone accepts its text.`, { reason: "owner_terms_required", refusal: "owner_terms_required" })
}

/**
 * Écrit l'accord de la personne connectée, sans appel au tiers, et le range sur les comptes branchés qui l'attendent : le
 * compte nommé (`account_id`), ou tous les siens de ce connecteur dans cette organisation. Un compte désactivé, ou sans clé,
 * n'en porte pas : l'accord se retrouve à son branchement. Déjà accepté : aucune ligne neuve. `confirm_shares` : elle confirme
 * les partages déjà posés de ses comptes rattachés ; sans lui, ils ne gardent que ce que `sharesKeep` permet. Refus : saisie
 * invalide ou connecteur sans texte (`invalid_arguments`), version périmée ou case manquante (`terms_required`), compte d'une
 * autre personne (`owner_terms_required`), aucun compte à soi (`no_connected_account`).
 */
export async function acceptAgreement(db: PlatformDb, identity: Identity, input: unknown, options: { origin: string }): Promise<{ version: string }> {
  const parsed = acceptAgreementSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector: name, terms: given, account_id: named, confirm_shares: sharesConfirmed = false } = parsed.data
  const ask = askOf((await connectorScopeFor(db, identity, name)).declared(name))
  if (!ask) throw new PlatformError("invalid_arguments", `Connector ${name} has no text to accept.`)
  const acceptance = named
    ? await namedAcceptance({ db, identity, origin: options.origin }, ask, named, given)
    : await requireAgreement({ db, identity }, ask, given, { origin: options.origin, space: { kind: "user" } })
  const version = await inTransaction(db, "acceptAgreement: accounts", async (sql) => {
    const mine = named ? sql`a.id = ${named}::uuid` : sql`a.owner_kind = 'user' and a.owner_user_id = ${identity.user.id}`
    // Les comptes verrouillés avant d'être jugés : deux envois en même temps n'écrivent qu'une ligne.
    await sql`select 1 from platform.accounts a where a.org_id = ${identity.org.id} and a.connector = ${name} and ${mine} order by a.id for update`
    const accounts = await sql<{ id: string; connected: boolean; unconfirmed: boolean }[]>`
      select a.id, platform.account_connected(a.id) as connected, ${sharesUnconfirmed(sql)} as unconfirmed from platform.accounts a
       where a.org_id = ${identity.org.id} and a.connector = ${name} and ${mine} order by a.id`
    if (accounts.length === 0) return null
    const agreement = (await keptAgreement(sql, identity, ask)) ?? (await agreementIn(sql, identity, ask, acceptance))
    for (const { id, connected, unconfirmed } of accounts) {
      if (connected && ((await lapsedIn(sql, id, ask)) || (sharesConfirmed && unconfirmed))) await attachAgreement(sql, id, agreement.id, { replaces: false, sharesConfirmed })
    }
    return agreement.version
  }, "server")
  if (version === null) {
    throw new PlatformError("forbidden", `You have no ${ask.label} account in ${identity.org.name}. Only the person who holds an account accepts its text.`, { reason: "no_connected_account" })
  }
  return { version }
}
