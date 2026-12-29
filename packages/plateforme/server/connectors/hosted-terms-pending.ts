// Les comptes branchés d'une personne sans accord à la version courante du texte de l'hôte (`connecteurs-et-comptes.md`
// § Texte à accepter) : ils servent, et l'écran le rappelle. Lu par l'écran Connecteurs, la page de connexion et
// l'acceptation (`hosted-terms-acceptance.ts`) : une seule règle, celle que compte aussi `oto-platform agreements count`.
// Module à part, sans service importé, pour qu'`accounts.ts` le lise sans cycle.
import { declaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"

/** Un compte en service de la personne (branché chez le tiers, pas désactivé), et si son accord manque ou n'est plus courant. */
export type ServingAccount = { id: string; status: string; lapsed: boolean }

/** Les comptes en service de la personne pour ce connecteur, dans cette organisation, sous le rôle du serveur ; jamais ceux d'une autre. */
export const servingAccounts = (sql: Tx, identity: Identity, connector: string, version: string) =>
  sql<ServingAccount[]>`
    select id, status, (terms_version is distinct from ${version} or cardinality(terms_agreements) = 0) as lapsed from platform.accounts
     where org_id = ${identity.org.id} and connector = ${connector} and owner_kind = 'user' and owner_user_id = ${identity.user.id}
       and status <> 'disabled' and platform.account_linked_id(id) is not null
     order by id`

/** Ceux de ces connecteurs dont l'accord est à donner. Sans texte déclaré, aucune lecture. */
export async function pendingTerms(db: PlatformDb, identity: Identity, connectors: Iterable<string>): Promise<ServingAccount[]> {
  const asked = [...new Set(connectors)].flatMap((name) => {
    const version = declaredConnector(name)?.accesses[0].hostedTerms?.version
    return version === undefined ? [] : [{ name, version }]
  })
  if (asked.length === 0) return []
  return inTransaction(
    db,
    "pendingTerms: accounts",
    async (sql) => {
      const found: ServingAccount[] = []
      for (const { name, version } of asked) found.push(...(await servingAccounts(sql, identity, name, version)).filter((account) => account.lapsed))
      return found
    },
    "server",
  )
}
