// Les comptes du client fermés à l'équipe plateforme (`docs/conception/acces-de-l-equipe-plateforme.md`) : pour un
// connecteur de la liste (`platform.staff_closed_connectors`, Google le premier) ou un connecteur privé du client qui vise
// Google, un membre de l'équipe plateforme n'emploie, ne voit ni ne gère aucun compte de l'organisation, d'une équipe ou
// d'une autre personne, quels que soient son accès, son rôle, la façon dont il est entré et les partages ; seulement le
// sien. Le niveau le décide (`accountLevelOf`, 0) ; ce module dit le refus en clair, là où un compte invisible se lirait
// « inconnu ».
import { PlatformError } from "../errors"
import type { Identity } from "../identity"

/** Le connecteur est-il fermé à l'appelant pour les comptes du client ? */
export const isClosedToCaller = (identity: Identity, connector: string): boolean => identity.closedConnectors?.includes(connector) ?? false

/**
 * Refuse à l'équipe plateforme de retirer, avec la fermeture d'un connecteur, les autorisations des comptes d'un connecteur
 * qui lui est fermé : à leur titulaire, et à l'administrateur de l'organisation pour ceux d'un membre parti.
 */
export function requireRevocable(identity: Identity, connector: string): void {
  if (!isClosedToCaller(identity, connector)) return
  throw new PlatformError(
    "forbidden",
    `The authorizations of the ${connector} accounts of ${identity.org.name} are closed to the platform team: nothing was closed or withdrawn. Close the connector without revoke. Each person can still disconnect their own account, and an administrator of ${identity.org.name} the accounts of former members.`,
    { reason: "closed_to_platform_team" },
  )
}

/** Le refus servi pour tout compte du client d'un connecteur fermé. */
export function closedToStaff(identity: Identity, connector: string): PlatformError {
  return new PlatformError(
    "forbidden",
    `The ${connector} accounts of ${identity.org.name} are closed to the platform team, whatever the access or the sharing: they cannot be used, listed or managed. Ask a member of ${identity.org.name} to do it from their own session. An account of your own stays yours to connect, from the application, and to use.`,
    { reason: "closed_to_platform_team" },
  )
}
