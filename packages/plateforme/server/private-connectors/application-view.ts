// Ce que l'écran Connecteurs montre à un administrateur de l'application OAuth de chaque connecteur privé `oauth2_user`
// de son organisation : son état, son client, sa date, où son secret part, ce que reçoivent les autres adresses, et
// l'adresse de retour à déclarer chez le tiers. Vide pour tout autre membre, qui n'en lit que l'état
// (`ConnectorAccountForm.application`). À part d'`application.ts`, que lit l'ouverture d'un compte : l'adresse de retour
// vient du consentement (`consent-return.ts`), que cette ouverture n'a pas à charger.
// Jamais le secret.
import type { OrgConnectorApplication } from "../../schemas/connectors"
import { isOrgAdmin } from "../access"
import { consentReturnOrigin, hostPrivateApplication } from "../catalog/connector-source"
import { connectorConsentRedirectUri } from "../connectors/consent-return"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { boundAddresses, isConsentBinding } from "./binding"
import { servedPrivateConnectors, type ServedPrivateConnector } from "./served"

type ApplicationRow = { name: string; client_id: string; secret_origin: string; updated_at: string }

/** L'application gardée d'un connecteur repassé à la clé : rien n'en part plus, elle ne peut qu'être retirée. */
const unusedView = ({ key, origin: boundTo, connector }: ServedPrivateConnector, row: ApplicationRow): OrgConnectorApplication => ({
  connector: key,
  label: connector.definition.label,
  state: "unused",
  clientId: row.client_id,
  updatedAt: row.updated_at,
  sentTo: null,
  otherAddresses: [],
  boundTo,
  redirectUri: null,
})

/** L'application d'un connecteur, telle que l'écran la montre ; `origin` : celle de l'adresse de l'organisation, ou `null`. */
function viewOf({ key, origin: boundTo, connector }: ServedPrivateConnector, row: ApplicationRow | undefined, origin: string | null): OrgConnectorApplication {
  const addresses = boundAddresses(boundTo).map((address) => ({ role: address.role, host: new URL(address.origin).host }))
  const token = addresses.find((address) => address.role === "token")
  if (!token) {
    console.error(`[platform] orgConnectorApplications: private connector ${key} is served without a token address`)
    throw new PlatformError("internal", "Internal error.")
  }
  return {
    connector: key,
    label: connector.definition.label,
    state: row === undefined ? "missing" : row.secret_origin === boundTo ? "ready" : "stale",
    clientId: row?.client_id ?? null,
    updatedAt: row?.updated_at ?? null,
    sentTo: token.host,
    otherAddresses: addresses.flatMap(({ role, host }) => (role === null || role === "token" ? [] : [{ role, host }])),
    boundTo,
    // Avec un retour commun, l'adresse ne dépend pas de celle de l'organisation ; sans lui ni elle, aucune n'est inventée.
    redirectUri: origin === null && consentReturnOrigin() === null ? null : connectorConsentRedirectUri(origin ?? "", key),
  }
}

/**
 * Les applications OAuth des connecteurs privés `oauth2_user` servis à l'organisation, une par connecteur, posée ou non,
 * et celle qu'un connecteur repassé à la clé garde encore (`unused`), pour un administrateur ; une liste vide pour tout autre membre. `origin` : l'origine de l'adresse d'où l'écran est lu,
 * dont dépend l'adresse de retour sans retour commun (`redirectUri` nul sans elle). Celle que l'hôte fournit n'y est pas :
 * il n'y a rien à saisir ni à retirer.
 */
export async function orgConnectorApplications(db: PlatformDb, identity: Identity, options: { origin: string | null }): Promise<OrgConnectorApplication[]> {
  if (!isOrgAdmin(identity)) return []
  const served = await servedPrivateConnectors(db, identity)
  if (served.length === 0) return []
  // Le client se lit sous le rôle du serveur, une fois l'administrateur reconnu : aucune session de personne ne le lit.
  const rows = await inTransaction(db, "orgConnectorApplications", (sql) => sql<ApplicationRow[]>`
    select c.name, a.client_id, a.secret_origin, to_json(a.updated_at) #>> '{}' as updated_at
      from platform.private_connector_applications a join platform.private_connectors c on c.id = a.private_connector_id
     where c.org_id = ${identity.org.id} and c.name = any(${served.map((item) => item.key)}::text[])`, "server")
  return served.flatMap((item) => {
    if (hostPrivateApplication(item)) return []
    const row = rows.find((candidate) => candidate.name === item.key)
    if (isConsentBinding(item.origin)) return [viewOf(item, row, options.origin)]
    return row ? [unusedView(item, row)] : []
  })
}
