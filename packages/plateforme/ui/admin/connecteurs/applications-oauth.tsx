// Les applications OAuth à saisir à l'écran Connecteurs, même sans aucun compte encore : celle de l'organisation chez
// chaque tiers, puis celle de chaque connecteur privé où chacun connecte son compte. Un membre n'en reçoit aucune. Sans ce
// module, l'écran monterait chaque sorte à part.
import type { ConnectorAccountForm, OrgConnectorApplication, OrgOauthApplication } from "../../../schemas"
import { ApplicationDeLOrganisation } from "./application-de-l-organisation"
import { ApplicationDuConnecteur } from "./application-du-connecteur"
import { libelleDuConnecteur } from "./lignes-des-connecteurs"

type ApplicationsProps = { organisation?: OrgOauthApplication[]; privees?: OrgConnectorApplication[]; formulaires?: ConnectorAccountForm[] }

export function Applications({ organisation = [], privees = [], formulaires = [] }: ApplicationsProps) {
  return (
    <>
      {organisation.map((application) => (
        <ApplicationDeLOrganisation key={application.provider} application={application} outils={application.connectors.map((connecteur) => libelleDuConnecteur(connecteur, formulaires))} />
      ))}
      {privees.map((application) => (
        <ApplicationDuConnecteur key={application.connector} application={application} />
      ))}
    </>
  )
}
