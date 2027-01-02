// L'application OAuth par laquelle se renouvelle le consentement d'un compte, quand c'est l'organisation qui la tient
// (`application-oauth-d-une-organisation.md` § Conception) : celle d'un connecteur privé, ou la sienne chez le tiers d'un
// connecteur partagé. Relue sous le verrou des échanges avant chaque envoi. Sans ce module, `account-secret.ts` ouvrirait
// un compte connecté par l'une avec le secret de l'autre.
import { applicationFamily, type DeclaredAccess } from "../catalog/connector-source"
import type { PlatformError } from "../errors"
import { applicationIn, type ApplicationState } from "../private-connectors/application"
import type { Tx } from "../sql"
import type { ConsentApplication } from "./auth"
import type { ConnectWhere } from "./connect-link"
import { applicationUnavailable } from "./consent-accounts"
import { accountApplication, type OtherOrganization } from "./org-application"

/**
 * L'application OAuth que tient l'organisation, celle d'un connecteur privé ou la sienne chez le tiers d'un connecteur
 * partagé : sa lecture dans une transaction du rôle du serveur, et le refus quand elle manque, est à ressaisir, ou tient
 * une autre organisation du tiers que le compte (celui-ci est alors à reconnecter).
 * `privateOrigin`, `privateOrgId` : la liaison d'un connecteur privé et son organisation, nuls pour un connecteur partagé.
 */
export type HeldApplication = {
  read: (sql: Tx) => Promise<ConsentApplication | Exclude<ApplicationState, "ready"> | OtherOrganization>
  unavailable: (state: unknown) => Promise<PlatformError>
  privateOrigin: string | null
  privateOrgId: string | null
}

/** L'application que tient l'organisation pour ce compte ; aucune (`undefined`) : il se renouvelle par celle de l'hôte. */
export function heldApplicationOf(where: ConnectWhere, account: { id: string; label: string; application: string | null; refuse: (said: string) => Promise<PlatformError> }, served: { connector: string; origin: string | null }, declared: DeclaredAccess): HeldApplication | undefined {
  const { connector, origin } = served
  const orgId = where.identity.org.id
  const { label } = declared.definition
  const unavailable = async (state: unknown) =>
    state === ("other_organization" satisfies OtherOrganization)
      ? account.refuse(`Account « ${account.label} » is not of the ${label} organization this organisation is connected to now: nothing was sent.`)
      : applicationUnavailable(where, connector, label)
  if (origin !== null) return { read: (sql) => applicationIn(sql, orgId, { key: connector, origin }), unavailable, privateOrigin: origin, privateOrgId: orgId }
  // Relue à chaque échange même pour un compte de l'application de l'hôte : une reconnexion peut l'avoir fait passer à l'autre.
  if (account.application === null && applicationFamily(connector) === null) return undefined
  return { read: (sql) => accountApplication(sql, account.id, declared.application), unavailable, privateOrigin: null, privateOrgId: null }
}
