"use client"

// L'application OAuth d'un connecteur privé dont chacun connecte son compte (écran Connecteurs, `connecteurs-prives.md`
// § Consentement d'une personne) : un îlot par connecteur, pour qui administre l'organisation. Il dit l'adresse de retour
// à déclarer chez le tiers, où partira le secret et ce que reçoivent les autres adresses, puis prend l'identifiant et le
// secret, toujours ensemble (`POST admin/connector-applications/<clé>`), ou retire l'application (`DELETE`).
// `setConnectorApplication` et `removeConnectorApplication` décident le droit. L'envoi porte la liaison affichée
// (`bound_to`) : si une version change une adresse entre-temps, le service refuse, la page se relit et la saisie se vide,
// pour que l'administrateur n'engage que la destination qu'il a lue. L'application gardée d'un connecteur repassé à la clé
// (`unused`) ne se montre que pour être retirée. Le secret ne se relit jamais. Sans ce module,
// personne ne pourrait enregistrer l'application, donc connecter son compte.
import { useRef, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { connectorApplicationSchema, type ConnectorApplicationInput, type OrgConnectorApplication } from "../../../schemas"
import { appelerPlateforme } from "../../api/client"
import { messageDErreur } from "../../api/messages"
import { ActionPlateforme } from "../../components/action-plateforme"
import { replierLeFocusSur } from "../../components/focus"
import { ValeurCopiable } from "../../connexion/valeur-copiable"
import { Field, Input } from "../../ds/react/forms"
import { Alert, Button } from "../../ds/react/primitives"
import { dateLisible } from "../../format/dates"
import { useRafraichir } from "../../hote/rafraichir"
import { Ilot } from "../ilot"
import { EtapesDeLApplication } from "./etapes-de-l-application"
import { REFUS_DE_L_APPLICATION, REFUS_DU_RETRAIT_DE_L_APPLICATION, titreDeLApplication } from "./refus-des-connecteurs"

type Etat = OrgConnectorApplication["state"]
type Saisie = Pick<ConnectorApplicationInput, "client_id" | "client_secret">

/** La règle de l'API pour les deux champs saisis ; la clé du connecteur et la liaison ne se saisissent pas. */
const saisieSchema = connectorApplicationSchema.omit({ connector: true, bound_to: true })

const MOT_DE_L_ETAT: Readonly<Record<Etat, string>> = { missing: "À enregistrer", stale: "À ressaisir", ready: "Enregistrée", unused: "Inutilisée" }

/** L'erreur d'un champ, par le code de la règle qui le refuse. */
const ERREURS_DU_CHAMP: Readonly<Record<string, string>> = {
  too_small: "Ce champ est vide.",
  too_big: "Cette valeur est trop longue.",
}
const VALEUR_MAL_COLLEE = "Ni espace ni retour à la ligne dans cette valeur."

const erreurDuChamp = (erreur: { type: string } | undefined) => erreur && (ERREURS_DU_CHAMP[erreur.type] ?? VALEUR_MAL_COLLEE)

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

type SaisieDeLApplicationProps = {
  application: OrgConnectorApplication
  /** L'application est enregistrée. */
  enregistree: () => void
  /** Une version a changé une adresse depuis l'affichage : rien n'est enregistré. */
  adressesChangees: () => void
  /** « Annuler » d'un remplacement ; absent quand l'application manque ou est à ressaisir. */
  annuler?: () => void
}

/** L'identifiant et le secret, sous les adresses où ils partent. L'identifiant connu est proposé, le secret jamais. */
function SaisieDeLApplication({ application, enregistree, adressesChangees, annuler }: SaisieDeLApplicationProps) {
  const form = useForm<Saisie>({ resolver: zodResolver(saisieSchema), mode: "onBlur", defaultValues: { client_id: application.clientId ?? "", client_secret: "" } })
  const { errors, isSubmitting } = form.formState

  async function enregistrer(saisie: Saisie) {
    const reponse = await appelerPlateforme({
      methode: "POST",
      ressource: `admin/connector-applications/${encodeURIComponent(application.connector)}`,
      corps: { ...saisie, bound_to: application.boundTo } satisfies ConnectorApplicationInput,
    })
    if (!reponse.erreur) {
      form.reset()
      enregistree()
      return
    }
    if (reponse.erreur.raison === "definition_changed") {
      form.reset()
      adressesChangees()
      return
    }
    form.setError("root", { type: "server", message: messageDErreur(reponse.erreur, REFUS_DE_L_APPLICATION) })
  }

  return (
    <form noValidate aria-label={titreDeLApplication(application.label)} onSubmit={(evenement) => void form.handleSubmit(enregistrer)(evenement)} className="flex flex-col gap-3">
      <Destinations application={application} />
      <Field label="Identifiant de l'application (client_id)" error={erreurDuChamp(errors.client_id)}>
        <Input type="text" autoComplete="off" spellCheck={false} {...form.register("client_id")} />
      </Field>
      <Field label="Secret de l'application (client_secret)" hint="Il part chiffré, et ne se réaffiche jamais." error={erreurDuChamp(errors.client_secret)}>
        <Input type="password" autoComplete="off" spellCheck={false} {...form.register("client_secret")} />
      </Field>
      {errors.root?.message && <Alert tone="fail" title={errors.root.message} />}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={isSubmitting} aria-busy={isSubmitting}>
          {isSubmitting ? "Enregistrement…" : "Enregistrer"}
        </Button>
        {annuler && (
          <Button type="button" variant="ghost" onClick={annuler}>
            Annuler
          </Button>
        )}
      </div>
    </form>
  )
}

/** Ce que l'administrateur lit d'abord : quoi faire, ce qui a changé, ou ce qui est enregistré. */
function Presentation({ application }: { application: OrgConnectorApplication }) {
  const { label, state, clientId } = application
  if (state === "missing") {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-ink">{`Personne ne peut encore connecter son compte ${label} : il manque son application OAuth. Trois gestes, dans l'ordre :`}</p>
        <EtapesDeLApplication outil={label} adresse={application.redirectUri} ou="ici" />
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

/** L'adresse de retour à déclarer chez le tiers, à copier ; sans adresse publique réglée, aucune n'est inventée. */
function AdresseDeRetour({ outil, adresse }: { outil: string; adresse: string | null }) {
  if (adresse === null) {
    return <Alert tone="review" title={`L'adresse publique de cette organisation n'est pas réglée : l'adresse de retour à déclarer chez ${outil} n'est pas connue. Demandez à qui gère l'application.`} />
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="oto-caption">{`Adresse de retour à déclarer chez ${outil} :`}</p>
      <ValeurCopiable valeur={adresse} cible={`l'adresse de retour de ${outil}`} />
    </div>
  )
}

export function ApplicationDuConnecteur({ application }: { application: OrgConnectorApplication }) {
  const { connector, label, state } = application
  const rafraichir = useRafraichir()
  const [remplace, setRemplace] = useState(false)
  const [annonce, setAnnonce] = useState("")
  const [changees, setChangees] = useState(false)
  const racine = useRef<HTMLDivElement>(null)
  const bouton = useRef<HTMLButtonElement>(null)
  const ancre = `application-${connector}`
  const posee = state === "ready"
  const inutile = state === "unused"
  // L'annonce d'un enregistrement ne survit pas au retrait de l'application, ni à une adresse qui l'a périmée.
  const [etatVu, setEtatVu] = useState(state)
  if (etatVu !== state) {
    setEtatVu(state)
    if (!posee) setAnnonce("")
  }

  function enregistree() {
    setChangees(false)
    setRemplace(false)
    setAnnonce("Application enregistrée.")
    // La saisie part, avec le focus qu'elle portait : il va au titre de l'îlot, qui reste.
    replierLeFocusSur(ancre, racine.current)
    rafraichir()
  }

  function adressesChangees() {
    setAnnonce("")
    setChangees(true)
    rafraichir()
  }

  return (
    <Ilot id={ancre} titre={titreDeLApplication(label)} compte={MOT_DE_L_ETAT[state]}>
      <div ref={racine} className="flex flex-col gap-4">
        {changees ? (
          <Alert tone="fail" title={`Les adresses de ${label} ont changé entre-temps : rien n'a été enregistré.`}>
            Vérifiez où part le secret, puis saisissez-le de nouveau.
          </Alert>
        ) : (
          <Presentation application={application} />
        )}
        {/* L'application manquante la dit dans sa première étape. */}
        {!inutile && (state !== "missing" || changees) && <AdresseDeRetour outil={label} adresse={application.redirectUri} />}
        {(posee || inutile) && (
          <div className="flex flex-wrap items-start gap-2">
            {posee && (
              <Button ref={bouton} type="button" variant="secondary" aria-expanded={remplace} aria-label={`Remplacer l'application de ${label}`} onClick={() => setRemplace(!remplace)}>
                Remplacer
              </Button>
            )}
            <ActionPlateforme
              libelle="Retirer"
              nomAccessible={`Retirer l'application de ${label}`}
              requete={{ methode: "DELETE", ressource: `admin/connector-applications/${encodeURIComponent(connector)}` }}
              confirmation={{
                question: inutile
                  ? `Retirer l'application de ${label} ? Rien ne change pour les clés en service ; il faudra l'enregistrer de nouveau si chacun doit un jour y connecter son compte.`
                  : `Retirer l'application de ${label} ? Plus personne ne pourra s'y connecter, et les comptes déjà connectés cesseront de servir.`,
                libelleConfirmer: "Retirer l'application",
              }}
              ancre={ancre}
              messages={REFUS_DU_RETRAIT_DE_L_APPLICATION}
            />
          </div>
        )}
        {!inutile && (!posee || remplace) && (
          // Une instance par liaison : un secret tapé sous une adresse ne part jamais sous une autre.
          <SaisieDeLApplication
            key={application.boundTo}
            application={application}
            enregistree={enregistree}
            adressesChangees={adressesChangees}
            annuler={
              posee
                ? () => {
                    setRemplace(false)
                    bouton.current?.focus()
                  }
                : undefined
            }
          />
        )}
        {/* Montée d'emblée, vide : une région montée avec son message n'est pas annoncée. */}
        <p role="status" className="oto-caption">
          {annonce}
        </p>
      </div>
    </Ilot>
  )
}
