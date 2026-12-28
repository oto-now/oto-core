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

/** Le refus servi pour tout compte du client d'un connecteur fermé. */
export function closedToStaff(identity: Identity, connector: string): PlatformError {
  return new PlatformError(
    "forbidden",
    `The ${connector} accounts of ${identity.org.name} are closed to the platform team, whatever the access or the sharing: they cannot be used, listed or managed. Ask a member of ${identity.org.name} to do it from their own session. An account of your own stays yours to connect, from the application, and to use.`,
    { reason: "closed_to_platform_team" },
  )
}
