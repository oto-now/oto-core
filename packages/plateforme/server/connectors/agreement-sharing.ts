// Le texte de l'hôte et le partage d'un compte rattaché (`connecteurs-et-comptes.md` § Texte à accepter, « Compte partagé ») :
// sans l'accord de sa personne au texte courant, ou tant qu'elle n'a pas confirmé les partages posés avant lui, un compte ne
// s'ouvre à personne de plus, ni davantage ; les partages en place continuent, et qui emprunte le compte garde les fonctions
// sensibles que l'hôte nomme (`sharesKeep`). La réponse d'un appel rappelle le texte à la personne du compte, jamais à qui
// l'emprunte. Les autres comptes n'ont ni ce rappel ni ces règles. Lu par `setAccountRule` et par `runCall`.
import { declaredConnector } from "../catalog/connector-source"
import type { CatalogFunction } from "../catalog/define"
import type { CallAccount } from "../calls"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { askOf, lapsedIn, termsRequired, type AgreementAsk, type TermsOrigin } from "./agreement"
import { sharesUnconfirmed } from "./agreement-pending"
import { connectionUrl } from "./connect-url"

/** Le texte que demande un connecteur à compte rattaché ; `null` : aucun, ou un connecteur dont les comptes ne le sont pas. */
function hostedAsk(connector: string): AgreementAsk | null {
  const declared = declaredConnector(connector)
  return declared?.definition.accountIdentity ? askOf(declared) : null
}

/** Ce qui manque à un compte branché : l'accord de sa personne au texte courant, ou sa confirmation des partages d'avant. */
const missing = (db: PlatformDb, accountId: string, ask: AgreementAsk) =>
  inTransaction(db, "agreementSharing: accounts", async (sql) => {
    const [row] = await sql<{ linked: boolean; unconfirmed: boolean }[]>`
      select platform.account_linked_id(a.id) is not null as linked, ${sharesUnconfirmed(sql)} as unconfirmed from platform.accounts a where a.id = ${accountId}`
    if (!row?.linked) return { agreement: false, shares: false }
    return { agreement: await lapsedIn(sql, accountId, ask), shares: row.unconfirmed }
  }, "server")

/**
 * De quoi refuser d'ouvrir davantage un compte de l'appelant auquel il manque son accord ou sa confirmation (`forbidden`, raison
 * `terms_required`, avec l'adresse de la page, cherchée seulement alors), à lever par `setAccountRule` ; `null` : rien ne
 * manque, ou un compte qui n'est pas à lui. Lu avant la transaction de la règle, sous le rôle du serveur, seul à lire les
 * accords d'un compte.
 */
export async function termsBeforeSharing(db: PlatformDb, identity: Identity, accountId: string, origin: TermsOrigin | undefined): Promise<(() => Promise<PlatformError>) | null> {
  const [own] = await inTransaction(db, "termsBeforeSharing: accounts", (sql) => sql<{ connector: string }[]>`
    select connector from platform.accounts
     where id = ${accountId} and org_id = ${identity.org.id} and owner_kind = 'user' and owner_user_id = ${identity.user.id}`)
  const ask = own ? hostedAsk(own.connector) : null
  if (!ask) return null
  const lacks = await missing(db, accountId, ask)
  if (!lacks.agreement && !lacks.shares) return null
  return () => termsRequired(ask, { origin, space: { kind: "user" } }, `Sharing your ${ask.label} account, or opening it further,`, " The account stays connected, and a share can still be lowered or removed.")
}

/**
 * Ce que le texte de l'hôte change à un appel, avant son récapitulatif : la ligne qui le rappelle à la personne du compte,
 * sans rien bloquer ; pour qui l'emprunte, le refus d'une fonction sensible que `sharesKeep` ne nomme pas (`forbidden`,
 * raison `owner_terms_required`). `null` : rien à dire.
 */
export async function termsOfCall(where: { db: PlatformDb; origin: string }, fn: Pick<CatalogFunction, "name" | "class" | "connector">, account: CallAccount | undefined): Promise<string | null> {
  if (account?.owner.kind !== "user") return null
  const ask = hostedAsk(fn.connector)
  if (!ask) return null
  const { name, label, agreement } = ask
  const { yours, name: owner } = account.owner
  const closed = fn.class === "sensitive" && agreement.sharesKeep !== null && !agreement.sharesKeep.includes(fn.name.split(".").at(-1) ?? "")
  if (!yours && !closed) return null
  const lacks = await missing(where.db, account.id, ask)
  if (yours) {
    if (!lacks.agreement) return null
    return `The person of account « ${account.label} » has a text to read and accept: ${connectionUrl(where.origin, name, { kind: "user" })} Show them this link. The account keeps working, and there is nothing to reconnect.`
  }
  if (!lacks.agreement && !lacks.shares) return null
  throw new PlatformError(
    "forbidden",
    `Nothing was run. ${fn.name} runs on the ${label} account ${owner} shared with you only once ${owner} accepts the current text of this connector and confirms its shares. Tell the user to ask ${owner}, who finds it on their Connectors screen.`,
    { reason: "owner_terms_required" },
  )
}
