// Le texte de l'hôte et le partage d'un compte hébergé (`connecteurs-et-comptes.md` § Texte à accepter, « Compte partagé ») :
// sans l'accord de sa personne à la version courante, un compte ne s'ouvre à personne de plus, ni davantage ; les partages en
// place continuent, et qui emprunte le compte garde les fonctions sensibles que l'hôte nomme (`sharesKeep`). La réponse d'un
// appel rappelle le texte à la personne du compte, jamais à qui l'emprunte. Lu par `setAccountRule` et par `runCall`.
import { declaredConnector } from "../catalog/connector-source"
import type { CatalogFunction } from "../catalog/define"
import type { CallAccount } from "../calls"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { connectionUrl } from "./connect-link"
import { termsLapsed } from "./hosted-terms"
import type { HostedTerms } from "./hosted-terms-declaration"

/** Le connecteur et le texte que ses comptes demandent ; `null` : aucun texte. */
function askedBy(connector: string): { name: string; label: string; terms: HostedTerms } | null {
  const declared = declaredConnector(connector)
  const terms = declared?.accesses[0].hostedTerms
  return declared && terms ? { name: connector, label: declared.definition.label, terms } : null
}

const lapsed = (db: PlatformDb, accountId: string, terms: HostedTerms) => inTransaction(db, "sharedTerms: accounts", (sql) => termsLapsed(sql, accountId, terms), "server")

/** L'adresse publique où la personne lit le texte ; une fonction n'est appelée que si le refus la cite. */
export type TermsOrigin = string | (() => Promise<string>)

/**
 * De quoi refuser d'ouvrir davantage un compte de l'appelant dont l'accord au texte courant manque (`forbidden`, raison
 * `terms_required`, avec l'adresse de la page, cherchée seulement alors), à lever par `setAccountRule` ; `null` : rien à accepter, ou un compte qui
 * n'est pas à lui. Lu avant la transaction de la règle, sous le rôle du serveur, seul à lire les accords d'un compte.
 */
export async function termsBeforeSharing(db: PlatformDb, identity: Identity, accountId: string, origin: TermsOrigin | undefined): Promise<(() => Promise<PlatformError>) | null> {
  const [own] = await inTransaction(db, "termsBeforeSharing: accounts", (sql) => sql<{ connector: string }[]>`
    select connector from platform.accounts
     where id = ${accountId} and org_id = ${identity.org.id} and owner_kind = 'user' and owner_user_id = ${identity.user.id}`)
  const asked = own ? askedBy(own.connector) : null
  if (!asked || !(await lapsed(db, accountId, asked.terms))) return null
  const { name, label, terms } = asked
  return async () => {
    const url = connectionUrl(typeof origin === "function" ? await origin() : origin, name, { kind: "user" })
    return new PlatformError(
      "forbidden",
      `Sharing your ${label} account, or opening it further, requires reading a text and accepting each of its boxes, in its current version (${terms.version}), on this page: ${url} Nothing was shared. The account stays connected, and a share can still be lowered or removed.`,
      { reason: "terms_required", refusal: "terms_required", version: terms.version, url },
    )
  }
}

/** Vrai quand un compte de l'appelant pour ce connecteur est partagé : la page du texte le lui dit, son accord confirme ces partages. */
export async function sharesOwn(db: PlatformDb, identity: Identity, connector: string): Promise<boolean> {
  const [{ shared }] = await inTransaction(db, "sharesOwn: access_rules", (sql) => sql<{ shared: boolean }[]>`
    select exists (select 1 from platform.access_rules r join platform.accounts a on a.id = r.account_id
                    where a.org_id = ${identity.org.id} and a.connector = ${connector} and a.owner_kind = 'user' and a.owner_user_id = ${identity.user.id}
                      and r.level <> 'none') as shared`)
  return shared
}

/**
 * Ce que le texte de l'hôte change à un appel, avant son récapitulatif : la ligne qui le rappelle à la personne du compte,
 * sans rien bloquer ; pour qui l'emprunte, le refus d'une fonction sensible que `sharesKeep` ne nomme pas (`forbidden`,
 * raison `owner_terms_required`). `null` : rien à dire.
 */
export async function termsOfCall(where: { db: PlatformDb; origin: string }, fn: Pick<CatalogFunction, "name" | "class" | "connector">, account: CallAccount | undefined): Promise<string | null> {
  if (account?.owner.kind !== "user") return null
  const asked = askedBy(fn.connector)
  if (!asked) return null
  const { name, label, terms } = asked
  const { yours, name: owner } = account.owner
  const closed = fn.class === "sensitive" && terms.sharesKeep !== undefined && !terms.sharesKeep.includes(fn.name.split(".").at(-1) ?? "")
  if ((!yours && !closed) || !(await lapsed(where.db, account.id, terms))) return null
  if (yours) return `The person of account « ${account.label} » has a text to read and accept: ${connectionUrl(where.origin, name, { kind: "user" })} Show them this link. The account keeps working, and there is nothing to reconnect.`
  throw new PlatformError(
    "forbidden",
    `Nothing was run. ${fn.name} runs on the ${label} account ${owner} shared with you only once ${owner} accepts the current text of this connector. Tell the user to ask ${owner}, who finds it on their Connectors screen.`,
    { reason: "owner_terms_required" },
  )
}
