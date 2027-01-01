"use client"

// L'application OAuth d'un connecteur privé dont chacun connecte son compte (écran Connecteurs, `connecteurs-prives.md`
// § Consentement d'une personne) : un îlot par connecteur, pour qui administre l'organisation. Il dit l'adresse de retour
// à déclarer chez le tiers, où partira le secret et ce que reçoivent les autres adresses, puis prend l'identifiant et le
// secret, toujours ensemble (`POST admin/connector-applications/<clé>`), ou retire l'application (`DELETE`).
// `setConnectorApplication` et `removeConnectorApplication` décident le droit. L'envoi porte la liaison affichée
// (`bound_to`) : si une version change une adresse entre-temps, le service refuse, la page se relit et la saisie se vide,
// pour que l'administrateur n'engage que la destination qu'il a lue. L'application gardée d'un connecteur repassé à la clé
// (`unused`) ne se montre que pour être retirée. Le secret ne se relit jamais. Sans ce module,
// personne ne pourrait enregistrer l'application, donc connecter son compte. La forme de l'îlot et de la saisie est
// celle d'`ilot-d-application.tsx`.
import { connectorApplicationSchema, type ConnectorApplicationInput, type OrgConnectorApplication } from "../../../schemas"
import { appelerPlateforme } from "../../api/client"
import { messageDErreur } from "../../api/messages"
import { Alert } from "../../ds/react/primitives"
import { dateLisible } from "../../format/dates"
import { EtapesDeLApplication, type OuSaisir } from "./etapes-de-l-application"
import { IlotDApplication, type ContenuDApplication, type SaisieDApplication } from "./ilot-d-application"
import { MOT_DE_L_ETAT, REFUS_DE_L_APPLICATION, REFUS_DU_RETRAIT_DE_L_APPLICATION, titreDeLApplication } from "./refus-des-connecteurs"

/** La règle de l'API pour les deux champs saisis ; la clé du connecteur et la liaison ne se saisissent pas. */
const saisieSchema = connectorApplicationSchema.omit({ connector: true, bound_to: true })

/** Ce que reçoit une adresse du connecteur autre que celle du secret. */
const CE_QUE_RECOIT: Readonly<Record<OrgConnectorApplication["otherAddresses"][number]["role"], string>> = {
  authorize: "la page où chacun donne son accord ; elle reçoit l'identifiant de l'application.",
  api: "reçoit le jeton d'accès de chaque personne connectée.",
  identity: "reçoit aussi ce jeton, pour lire le nom du compte connecté.",
}

/** Où part le secret, et ce que reçoivent les autres adresses : ce que l'envoi engage. */
function Destinations({ application }: { application: OrgConnectorApplication }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-ink">
        Le secret sera envoyé à <strong>{application.sentTo}</strong>, et nulle part ailleurs.
      </p>
      <ul aria-label={`Les autres adresses de ${application.label}`} className="oto-caption flex flex-col gap-1">
        {application.otherAddresses.map(({ role, host }) => (
          <li key={role}>{`${host} : ${CE_QUE_RECOIT[role]}`}</li>
        ))}
      </ul>
    </div>
  )
}

/** Ce que l'administrateur lit d'abord : quoi faire, ce qui a changé, ou ce qui est enregistré. */
function Presentation({ application, ou }: { application: OrgConnectorApplication; ou: OuSaisir }) {
  const { label, state, clientId } = application
  if (state === "missing") {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-ink">{`Personne ne peut encore connecter son compte ${label} : il manque son application OAuth. Trois gestes, dans l'ordre :`}</p>
        <EtapesDeLApplication outil={label} adresse={application.redirectUri} ou={ou} />
      </div>
    )
  }
  if (state === "stale") {
    return (
      <Alert tone="review" title={`Une adresse de ${label} a changé depuis l'enregistrement.`}>
        L&apos;application n&apos;est plus envoyée, et personne ne peut se connecter : vérifiez les adresses ci-dessous, puis saisissez de nouveau son identifiant et son secret.
      </Alert>
    )
  }
  const date = dateLisible(application.updatedAt)
  if (state === "unused") {
    return (
      <p className="text-sm text-ink">
        {`${label} se connecte maintenant par une clé : cette application${date ? `, enregistrée le ${date},` : ""} ne sert plus. Son secret reste gardé, chiffré, jusqu'à ce que vous la retiriez. Identifiant : ${clientId ?? "inconnu"}.`}
      </p>
    )
  }
  return <p className="text-sm text-ink">{`Application enregistrée${date ? ` le ${date}` : ""}. Identifiant : ${clientId ?? "inconnu"}. Le secret ne se relit pas.`}</p>
}

const ressourceDe = (connector: string) => `admin/connector-applications/${encodeURIComponent(connector)}`

/** La présentation et la saisie de cette application, pour son îlot (`ou` : « ici ») ou la fiche d'ajout (« fiche »). */
export function contenuDeLApplicationDuConnecteur(application: OrgConnectorApplication, ou: OuSaisir): ContenuDApplication {
  const { connector, label, state, clientId, boundTo } = application
  const ressource = ressourceDe(connector)
  return {
    outil: label,
    etat: state,
    presentation: <Presentation application={application} ou={ou} />,
    adresseDeRetour: application.redirectUri,
    saisie: {
      cle: boundTo,
      nom: titreDeLApplication(label),
      schema: saisieSchema,
      defaut: { client_id: clientId ?? "", client_secret: "" },
      destinations: <Destinations application={application} />,
      envoyer: (saisie: SaisieDApplication) => appelerPlateforme({ methode: "POST", ressource, corps: { client_id: saisie.client_id, client_secret: saisie.client_secret, bound_to: boundTo } satisfies ConnectorApplicationInput }),
      refus: (erreur) => ({ message: messageDErreur(erreur, REFUS_DE_L_APPLICATION) }),
    },
  }
}

export function ApplicationDuConnecteur({ application }: { application: OrgConnectorApplication }) {
  const { connector, label, state } = application
  const inutile = state === "unused"
  const ressource = ressourceDe(connector)
  return (
    <IlotDApplication
      ancre={`application-${connector}`}
      titre={titreDeLApplication(label)}
      {...contenuDeLApplicationDuConnecteur(application, "ici")}
      mot={MOT_DE_L_ETAT[state]}
      retrait={
        state === "ready" || inutile
          ? {
              ressource,
              question: inutile
                ? `Retirer l'application de ${label} ? Rien ne change pour les clés en service ; il faudra l'enregistrer de nouveau si chacun doit un jour y connecter son compte.`
                : `Retirer l'application de ${label} ? Plus personne ne pourra s'y connecter, et les comptes déjà connectés cesseront de servir.`,
              messages: REFUS_DU_RETRAIT_DE_L_APPLICATION,
            }
          : null
      }
    />
  )
}
