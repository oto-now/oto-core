// Le compte personnel d'un membre parti (décidé par Alexis le 15/12/2026 ; `droits-d-acces.md` § Partage d'un compte de
// connecteur, Départ) : son administrateur le voit avec ses partages (`listDepartedAccounts`), le supprime
// (`deleteAccount`) ou en retire un partage (`removeAccountRule`, `rules.ts`), sans jamais s'en servir : son niveau sur
// ce compte reste celui d'`accountLevelOf`. Le droit se décide ici, avant la requête (`mayCleanDepartedAccount`) ; la
// base le relit sous verrou à la suppression (`platform.delete_departed_account`), seule suppression d'un compte sous
// une session. Tant qu'il n'est pas supprimé, le compte revient à la personne si elle revient.
import type { DepartedAccountsView, DepartedAccountView } from "../../schemas"
import { ACCOUNT_LEVELS, accountLevel, mayCleanDepartedAccount } from "../access"
import type { PlatformDb } from "../db"
import { changedMeanwhile, inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { parseId, requireAdmin } from "../members"
import { namedAccountRules, type NamedAccountRules } from "../account-rule-names"
import type { InOperation } from "../rules"
import { accountOwner, accountRows, type AccountRow } from "./account-rows"
import { accessOf, accountStatus } from "./accounts"
import { canRevoke, consentAccountOf, eraseConsentAccount, refuseHeldGrant } from "./disconnect"
import { closedToStaff, isClosedToCaller } from "./staff-closed"

const isDeparted = (identity: Identity, row: AccountRow) => mayCleanDepartedAccount(identity, { id: row.id, connector: row.connector, owner: accountOwner(row), ownerLeft: row.owner_left })

/** Les partages d'un compte tels que les sert la liste : les équipes, les personnes, puis toute l'organisation. */
function sharesOf(identity: Identity, named: NamedAccountRules | undefined): DepartedAccountView["shares"] {
  const rules = (named?.rules ?? []).map((rule) => ({ ruleId: rule.id, subject: { kind: rule.subject.kind, name: rule.subject.name }, level: rule.level }))
  const general = named?.general ? [{ ruleId: named.general.id, subject: { kind: "org" as const, name: identity.org.name }, level: named.general.level }] : []
  return [...rules, ...general]
}

/**
 * Les comptes personnels des membres partis de l'organisation (`GET admin/accounts/departed`, `admin_connector
 * departed_accounts`), désactivés compris, triés par libellé, chacun avec ses partages : à l'administrateur seul
 * (`forbidden` sinon). Ni secret, ni réglages, ni le nom de l'ancien propriétaire, que l'annuaire ne garde plus.
 * `withheld`, à un membre de l'équipe plateforme : il en existe d'un connecteur qui lui est fermé (`staff-closed.ts`), sans
 * dire lequel, à qui, ni combien.
 */
export async function departedAccountsView(db: PlatformDb, identity: Identity): Promise<DepartedAccountsView> {
  requireAdmin(identity, "see the accounts of former members")
  return inTransaction(db, "listDepartedAccounts", async (sql) => {
    const left = (await accountRows(sql, identity.org.id)).filter((row) => row.owner_left)
    const rows = left.filter((row) => isDeparted(identity, row))
    const named = await namedAccountRules({ db, sql }, identity, rows.map((row) => row.id))
    const accounts = rows
      .map((row): DepartedAccountView => ({
        id: row.id,
        label: row.label,
        connector: row.connector,
        ...accessOf(row),
        status: accountStatus(row.status),
        ownerLeft: true,
        shares: sharesOf(identity, named.get(row.id)),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "fr"))
    return { accounts, ...(rows.length < left.length ? { withheld: true as const } : {}) }
  })
}

/** Les comptes de `departedAccountsView`, seuls. */
export const listDepartedAccounts = async (db: PlatformDb, identity: Identity): Promise<DepartedAccountView[]> => (await departedAccountsView(db, identity)).accounts

/**
 * Le compte à supprimer, s'il est le compte personnel d'un membre parti et que l'appelant administre l'organisation.
 * Sinon, le refus que rend aujourd'hui un geste sur un compte : inconnu ou invisible (niveau 0), `not_found`, comme le
 * compte d'un membre présent ; d'un connecteur fermé à l'équipe plateforme, `forbidden`, comme tout geste sur un tel compte ;
 * d'un membre parti, à un autre qu'un administrateur, `forbidden` ; tout autre compte visible,
 * `forbidden` : aucun autre compte ne se supprime sous une session.
 */
async function departedAccount({ db, sql }: InOperation, identity: Identity, id: string): Promise<AccountRow> {
  const unknownAccount = () => new PlatformError("not_found", `Unknown account ${id}.`)
  const [row] = await accountRows(sql, identity.org.id, { id })
  if (!row) throw unknownAccount()
  if (isDeparted(identity, row)) return row
  if ((await accountLevel(db, identity, row.id)) === ACCOUNT_LEVELS.none) throw isClosedToCaller(identity, row.connector) ? closedToStaff(identity, row.connector) : unknownAccount()
  if (row.owner_left) requireAdmin(identity, "delete the account of a former member")
  throw new PlatformError("forbidden", `Account « ${row.label} » cannot be deleted: only the personal account of a former member is, by an administrator. Disable it instead.`)
}

/** Pourquoi la base n'a rien supprimé : le compte a changé entre la décision et son verrou. */
async function notDeleted(sql: InOperation["sql"], identity: Identity, before: AccountRow): Promise<PlatformError> {
  const [row] = await accountRows(sql, identity.org.id, { id: before.id })
  if (!row) return new PlatformError("not_found", `Unknown account ${before.id}.`)
  if (!row.owner_left) return new PlatformError("forbidden", `The owner of « ${row.label} » is a member again: only they manage it.`)
  return changedMeanwhile("deleteAccount", before.id, `Account « ${before.label} » changed meanwhile. Reload it and retry.`)
}

/**
 * Supprime le compte personnel d'un membre parti (`DELETE admin/accounts/<id>`, `admin_connector delete_account`), avec
 * son secret, ses règles et son journal des partages (cascade) : à l'administrateur de l'organisation, décidé avant la
 * requête (`departedAccount`), puis relu sous verrou par `platform.delete_departed_account`. Le propriétaire revenu
 * entre-temps : `forbidden`. L'autorisation d'un consentement est révoquée chez le tiers avec le dernier compte qui y tient
 * (`eraseConsentAccount`), sans que la réponse en dise rien ; tenue ici sans pouvoir être révoquée : `not_enabled`. Rend le
 * compte supprimé.
 */
export async function deleteAccount(db: PlatformDb, identity: Identity, accountId: unknown): Promise<{ id: string; label: string }> {
  const id = parseId(accountId, "account")
  const row = await inTransaction(db, "deleteAccount: account", (sql) => departedAccount({ db, sql }, identity, id))
  const remove = async (sql: InOperation["sql"]) => {
    const [{ deleted }] = await sql<{ deleted: boolean }[]>`select platform.delete_departed_account(${id}) as deleted`
    if (!deleted) throw await notDeleted(sql, identity, row)
  }
  const account = row.mode === "reel" ? await consentAccountOf(db, identity, row) : null
  if (account && canRevoke(account)) {
    const lost = () => changedMeanwhile("deleteAccount", id, `Account « ${row.label} » changed meanwhile. Reload it and retry.`)
    await eraseConsentAccount(db, identity, { id, account, service: "deleteAccount", lost, remove })
  } else {
    const erase = async (sql: InOperation["sql"]) => {
      await refuseHeldGrant(sql, id, account?.said.provider ?? row.connector)
      await remove(sql)
    }
    await inTransaction(db, "deleteAccount", erase, "server")
  }
  return { id: row.id, label: row.label }
}
