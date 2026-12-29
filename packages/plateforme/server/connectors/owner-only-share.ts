// Un compte personnel hébergé ne se partage que par sa personne (`droits-d-acces.md` § Partage d'un compte de connecteur) :
// c'est son compte chez le tiers. Une autre à qui une règle en donne la gestion n'en pose ni n'en change aucune ; elle peut en
// retirer. Lu par `readAccount` (`rules.ts`), par où passe toute règle d'un compte, quelle qu'en soit la porte.
import { declaredConnector } from "../catalog/connector-source"
import { PlatformError } from "../errors"

/** Vrai pour un connecteur de l'instance dont chaque compte est celui d'une personne chez le tiers (`accountIdentity`). */
export function sharedByOwnerOnly(connector: string): boolean {
  return declaredConnector(connector)?.definition.accountIdentity !== undefined
}

/** Le refus d'une règle, quel que soit son niveau : `forbidden`, `details.reason` `owner_only_share`. */
export function ownerOnlyShareRefusal(account: { label: string; connector: string }): PlatformError {
  const tool = declaredConnector(account.connector)?.definition.label ?? account.connector
  return new PlatformError("forbidden", `Only the person of account « ${account.label} » can share it: it is their own account at ${tool}.`, { reason: "owner_only_share" })
}
