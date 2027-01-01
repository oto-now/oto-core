"use client"

// L'application OAuth de l'organisation chez un tiers (écran Connecteurs, `application-oauth-d-une-organisation.md`) : un
// îlot par tiers, pour qui administre l'organisation. Il dit les connecteurs qui s'y connectent par elle, les hôtes où part
// le secret, l'adresse de retour à déclarer, puis prend l'identifiant et le secret, avec l'adresse de connexion chez un
// tiers où chaque organisation a la sienne (`POST admin/oauth-applications/<tiers>`), ou retire l'application (`DELETE`).
// `setOrgOauthApplication` et `removeOrgOauthApplication` décident le droit et refusent tant que des comptes en dépendent.
// Le secret ne se relit jamais. La forme de l'îlot et de la saisie est celle d'`ilot-d-application.tsx`. Sans ce module,
// l'application ne se saisirait que par les services, hors de tout écran.
import * as z from "zod/v4"
import { orgOauthApplicationSchema, type OrgOauthApplication, type OrgOauthApplicationInput } from "../../../schemas"
import { appelerPlateforme } from "../../api/client"
import { Alert } from "../../ds/react/primitives"
import { dateLisible } from "../../format/dates"
import { EtapesDeLApplication, type OuSaisir } from "./etapes-de-l-application"
import { IlotDApplication, type ContenuDApplication, type SaisieDApplication } from "./ilot-d-application"
import { MOT_DE_L_ETAT, REFUS_DU_RETRAIT_DE_L_APPLICATION_D_ORGANISATION, refusDeLApplicationDOrganisation, titreDeLApplication } from "./refus-des-connecteurs"

/** La règle de l'API pour les champs saisis ; le tiers et la liaison ne se saisissent pas. */
const sansAdresse = orgOauthApplicationSchema.pick({ client_id: true, client_secret: true })
/** L'adresse se colle : ses blancs de bord partent avant l'envoi. */
const avecAdresse = sansAdresse.extend({ address: z.string().trim().min(1).max(2_000) })

/** Une barre oblique finale, qu'un navigateur ajoute à l'adresse copiée, ne fait pas partie de l'hôte. */
const hoteSeul = (adresse: string) => adresse.replace(/\/+$/, "")

/** Où part le secret ; chez un tiers à adresse propre, à l'hôte de l'adresse saisie avec lui. */
function Destinations({ application }: { application: OrgOauthApplication }) {
  const { sentTo, login, state } = application
  const hotes = sentTo.join(", ")
  if (login === null) {
    return (
      <p className="text-sm break-words text-ink">
        Le secret sera envoyé à <strong>{hotes}</strong>, et nulle part ailleurs.
      </p>
    )
  }
  return (
    <p className="text-sm break-words text-ink">
      Le secret ne sera envoyé qu&apos;à l&apos;hôte de l&apos;adresse de connexion saisie ci-dessous, et nulle part ailleurs.
      {state === "stale" && hotes && (
        <>
          {" "}
          Aujourd&apos;hui : <strong>{hotes}</strong>.
        </>
      )}
    </p>
  )
}

/** Ce que l'administrateur lit d'abord : les outils concernés, puis quoi faire, ce qui a changé, ou ce qui est enregistré. */
function Presentation({ application, outils, ou }: { application: OrgOauthApplication; outils: string[]; ou: OuSaisir }) {
  const { label, state, clientId, login, sentTo } = application
  const concernes = outils.length > 0 ? `Connecteurs concernés : ${outils.join(", ")}.` : "Aucun connecteur n'est ouvert par cette application pour l'instant."
  const date = dateLisible(application.updatedAt)
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink">{concernes}</p>
      {state === "missing" && (
        <>
          <p className="text-sm text-ink">{`Personne ne peut encore y connecter son compte : il manque l'application OAuth de votre organisation chez ${label}. Trois gestes, dans l'ordre :`}</p>
          <EtapesDeLApplication outil={label} adresse={application.redirectUri} ou={ou} avec={login ? "l'adresse de connexion de votre organisation" : undefined} />
        </>
      )}
      {state === "stale" && (
        <Alert tone="review" title={`Une adresse de ${label} a changé depuis l'enregistrement.`}>
          L&apos;application n&apos;est plus envoyée, et personne ne peut se connecter : vérifiez où part le secret, puis saisissez de nouveau l&apos;identifiant et le secret.
        </Alert>
      )}
      {state === "ready" && (
        <>
          <p className="text-sm break-words text-ink">{`Application enregistrée${date ? ` le ${date}` : ""}. Identifiant : ${clientId ?? "inconnu"}. Le secret ne se relit pas.`}</p>
          {login?.address && <p className="text-sm break-words text-ink">{`${login.label} : ${login.address}, une seule pour toute l'organisation.`}</p>}
          <p className="text-sm break-words text-ink">
            Le secret part à <strong>{sentTo.join(", ")}</strong>, et nulle part ailleurs.
          </p>
          <p className="oto-caption">
            {`Changer ${login ? "l'adresse de connexion ou " : ""}l'identifiant demande de ressaisir le secret, et se refuse tant que des comptes dépendent de cette application.`}
          </p>
        </>
      )}
    </div>
  )
}

const ressourceDe = (provider: string) => `admin/oauth-applications/${encodeURIComponent(provider)}`

/** La présentation et la saisie de cette application, pour son îlot (`ou` : « ici ») ou la fiche d'ajout (« fiche »). */
export function contenuDeLApplicationDOrganisation(application: OrgOauthApplication, outils: string[], ou: OuSaisir): ContenuDApplication {
  const { provider, label, state, clientId, boundTo, login } = application
  const ressource = ressourceDe(provider)
  const envoyer = ({ client_id, client_secret, address }: SaisieDApplication) => {
    const corps = { client_id, client_secret, bound_to: boundTo, ...(login && address !== undefined ? { address: hoteSeul(address) } : {}) }
    return appelerPlateforme({ methode: "POST", ressource, corps: corps satisfies Omit<OrgOauthApplicationInput, "provider"> })
  }
  return {
    outil: label,
    etat: state,
    presentation: <Presentation application={application} outils={outils} ou={ou} />,
    adresseDeRetour: application.redirectUri,
    saisie: {
      cle: boundTo,
      nom: titreDeLApplication(label),
      schema: login ? avecAdresse : sansAdresse,
      defaut: { client_id: clientId ?? "", client_secret: "", ...(login ? { address: login.address ?? "" } : {}) },
      champAdresse: login ? { libelle: login.label, aide: "Une seule pour toute l'organisation : sa production ou un environnement de test, pas les deux." } : undefined,
      destinations: state === "ready" && login === null ? null : <Destinations application={application} />,
      envoyer,
      refus: refusDeLApplicationDOrganisation,
    },
  }
}

export function ApplicationDeLOrganisation({ application, outils }: { application: OrgOauthApplication; outils: string[] }) {
  const { provider, label, state, clientId } = application
  return (
    <IlotDApplication
      ancre={`application-org-${provider}`}
      titre={titreDeLApplication(label)}
      {...contenuDeLApplicationDOrganisation(application, outils, "ici")}
      mot={MOT_DE_L_ETAT[state]}
      retrait={
        // Une application gardée se retire, même périmée : son secret resterait sinon en base.
        clientId === null
          ? null
          : { ressource: ressourceDe(provider), question: `Retirer l'application de ${label} ? Son secret est effacé, et plus personne ne pourra se connecter par elle.`, messages: REFUS_DU_RETRAIT_DE_L_APPLICATION_D_ORGANISATION }
      }
    />
  )
}
