"use client"

// La forme commune des deux applications OAuth qu'un administrateur saisit à l'écran Connecteurs, celle d'un connecteur
// privé (`application-du-connecteur.tsx`) et celle de l'organisation chez un tiers (`application-de-l-organisation.tsx`) :
// l'îlot, son état en un mot, l'adresse de retour à copier, remplacer ou retirer, l'annonce, et la saisie de
// l'identifiant et du secret, toujours ensemble. Une adresse changée entre-temps (`definition_changed`) vide la saisie et
// relit la page. Le secret ne se relit ni ne se réaffiche jamais. Sans ce module, chacun tiendrait sa propre saisie d'un
// secret. La fiche d'ajout monte la même saisie (`application-dans-la-fiche.tsx`).
import { useId, useRef, useState, type ReactNode } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import * as z from "zod/v4"
import type { ErreurPlateforme } from "../../api/client"
import { ActionPlateforme } from "../../components/action-plateforme"
import type { MessagesDuGeste } from "../../api/messages"
import { replierLeFocusSur } from "../../components/focus"
import { useFocusRendu } from "../../components/focus-rendu"
import { ValeurCopiable } from "../../connexion/valeur-copiable"
import { Field, Input } from "../../ds/react/forms"
import { Alert, Button } from "../../ds/react/primitives"
import { Select } from "../../ds/react/select"
import { useRafraichir } from "../../hote/rafraichir"
import { Ilot } from "../ilot"
import { PiedDeLaFiche } from "./pied-de-la-fiche"

export type SaisieDApplication = { client_id: string; client_secret: string; address?: string }

/** L'erreur d'un champ, par le code de la règle qui le refuse. */
const ERREURS_DU_CHAMP: Readonly<Record<string, string>> = {
  too_small: "Ce champ est vide.",
  too_big: "Cette valeur est trop longue.",
}
const VALEUR_MAL_COLLEE = "Ni espace ni retour à la ligne dans cette valeur."

/** Un refus du serveur sur l'adresse se dit sous son champ, avec sa propre phrase. */
const erreurDuChamp = (erreur: { type?: unknown; message?: string } | undefined) =>
  erreur && (erreur.type === "server" ? erreur.message : (ERREURS_DU_CHAMP[String(erreur.type)] ?? VALEUR_MAL_COLLEE))

export type RefusDeLaSaisie = { champ?: "address"; message: string }

export type FormulaireDApplicationProps = {
  /** Le nom accessible du formulaire. */
  nom: string
  /** La règle de l'API pour les champs saisis. */
  schema: z.ZodType<SaisieDApplication, SaisieDApplication>
  /** L'identifiant et l'adresse connus sont proposés, le secret jamais. */
  defaut: SaisieDApplication
  /** L'adresse de connexion à saisir avec l'identifiant et le secret, chez un tiers où chaque organisation a la sienne ; `choix` : ses régions, entre lesquelles choisir. */
  champAdresse?: { libelle: string; aide: string; choix?: string[] }
  /** Où part le secret : ce que l'envoi engage. */
  destinations: ReactNode
  envoyer: (saisie: SaisieDApplication) => Promise<{ erreur?: ErreurPlateforme }>
  refus: (erreur: ErreurPlateforme) => RefusDeLaSaisie
}

export type Issues = {
  /** L'application est enregistrée. */
  enregistree: () => void
  /** Une version a changé une adresse depuis l'affichage : rien n'est enregistré. */
  adressesChangees: () => void
  /** « Annuler » d'un remplacement, ou retour au catalogue depuis la fiche d'ajout ; absent sur l'îlot quand l'application manque ou est à ressaisir. */
  annuler?: () => void
  /** Dans la fiche d'ajout : les gestes vont dans le pied de la fenêtre. */
  dansLaFiche?: boolean
}

export function FormulaireDApplication({ nom, schema, defaut, champAdresse, destinations, envoyer, refus, enregistree, adressesChangees, annuler, dansLaFiche = false }: FormulaireDApplicationProps & Issues) {
  const form = useForm<SaisieDApplication>({ resolver: zodResolver(schema), mode: "onBlur", defaultValues: defaut })
  const { errors, isSubmitting } = form.formState
  const retenirLeFocus = useFocusRendu(isSubmitting)
  const id = useId()
  async function enregistrer(saisie: SaisieDApplication) {
    const reponse = await envoyer(saisie)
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
    const { champ, message } = refus(reponse.erreur)
    form.setError(champ ?? "root", { type: "server", message })
  }

  const enregistrement = (
    <Button type="submit" form={id} variant="primary" disabled={isSubmitting} aria-busy={isSubmitting}>
      {isSubmitting ? "Enregistrement…" : "Enregistrer"}
    </Button>
  )
  const annulation = annuler && (
    <Button type="button" variant="ghost" onClick={annuler}>
      Annuler
    </Button>
  )

  return (
    <form
      id={id}
      noValidate
      aria-label={nom}
      onSubmit={(evenement) => {
        if (dansLaFiche) retenirLeFocus()
        void form.handleSubmit(enregistrer)(evenement)
      }}
      className="flex flex-col gap-3"
    >
      {destinations}
      {champAdresse && (
        <Field label={champAdresse.libelle} hint={champAdresse.aide} error={erreurDuChamp(errors.address)}>
          {champAdresse.choix ? (
            <Select options={champAdresse.choix.map((region) => ({ value: region, label: region }))} {...form.register("address")} />
          ) : (
            <Input type="url" inputMode="url" autoComplete="off" spellCheck={false} {...form.register("address")} />
          )}
        </Field>
      )}
      <Field label="Identifiant de l'application (client_id)" error={erreurDuChamp(errors.client_id)}>
        <Input type="text" autoComplete="off" spellCheck={false} {...form.register("client_id")} />
      </Field>
      <Field label="Secret de l'application (client_secret)" hint="Il part chiffré, et ne se réaffiche jamais." error={erreurDuChamp(errors.client_secret)}>
        <Input type="password" autoComplete="off" spellCheck={false} {...form.register("client_secret")} />
      </Field>
      {errors.root?.message && <Alert tone="fail" title={errors.root.message} />}
      {dansLaFiche ? (
        <PiedDeLaFiche>
          {annulation}
          {enregistrement}
        </PiedDeLaFiche>
      ) : (
        <div className="flex items-center gap-3">
          {enregistrement}
          {annulation}
        </div>
      )}
    </form>
  )
}

/** L'adresse de retour à déclarer chez le tiers, à copier ; sans adresse publique réglée, aucune n'est inventée. */
export function AdresseDeRetour({ outil, adresse }: { outil: string; adresse: string | null }) {
  if (adresse === null) {
    return <Alert tone="review" title={`L'adresse publique de cette organisation n'est pas réglée : l'adresse de retour à déclarer chez ${outil} n'est pas connue. Demandez à qui gère l'application.`} />
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="oto-caption">{`Adresse de retour à déclarer chez ${outil} :`}</p>
      <ValeurCopiable valeur={adresse} cible={`l'adresse de retour de ${outil}`} />
    </div>
  )
}

/** Ce qu'une application dit d'elle et de sa saisie, la même sur l'îlot et dans la fiche d'ajout. */
export type ContenuDApplication = {
  /** Le nom de l'outil ou du tiers. */
  outil: string
  /** L'état de l'application et son mot ; `ready` : elle se remplace derrière un bouton ; `unused` : elle ne se saisit plus. */
  etat: "missing" | "stale" | "ready" | "unused"
  presentation: ReactNode
  adresseDeRetour: string | null
  /** La saisie ; `cle` change avec la destination du secret : un secret tapé sous l'une ne part jamais sous une autre. */
  saisie: FormulaireDApplicationProps & { cle: string }
}

type IlotDApplicationProps = ContenuDApplication & {
  ancre: string
  titre: string
  mot: string
  retrait: { ressource: string; question: string; messages: MessagesDuGeste } | null
}

export function IlotDApplication({ ancre, titre, outil, etat, mot, presentation, adresseDeRetour, retrait, saisie }: IlotDApplicationProps) {
  const rafraichir = useRafraichir()
  const [remplace, setRemplace] = useState(false)
  const [annonce, setAnnonce] = useState("")
  const [changees, setChangees] = useState(false)
  const racine = useRef<HTMLDivElement>(null)
  const bouton = useRef<HTMLButtonElement>(null)
  const posee = etat === "ready"
  const inutile = etat === "unused"
  // L'annonce d'un enregistrement ne survit pas au retrait de l'application, ni à une adresse qui l'a périmée.
  const [etatVu, setEtatVu] = useState(etat)
  if (etatVu !== etat) {
    setEtatVu(etat)
    if (!posee) setAnnonce("")
  }
  const { cle, ...formulaire } = saisie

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
    <Ilot id={ancre} titre={titre} compte={mot}>
      <div ref={racine} className="flex flex-col gap-4">
        {changees ? (
          <Alert tone="fail" title={`Les adresses de ${outil} ont changé entre-temps : rien n'a été enregistré.`}>
            Vérifiez où part le secret, puis saisissez-le de nouveau.
          </Alert>
        ) : (
          presentation
        )}
        {/* L'application manquante la dit dans sa première étape. */}
        {!inutile && (etat !== "missing" || changees) && <AdresseDeRetour outil={outil} adresse={adresseDeRetour} />}
        {(retrait || posee) && (
          <div className="flex flex-wrap items-start gap-2">
            {posee && (
              <Button ref={bouton} type="button" variant="secondary" aria-expanded={remplace} aria-label={`Remplacer l'application de ${outil}`} onClick={() => setRemplace(!remplace)}>
                Remplacer
              </Button>
            )}
            {retrait && (
              <ActionPlateforme
                libelle="Retirer"
                nomAccessible={`Retirer l'application de ${outil}`}
                requete={{ methode: "DELETE", ressource: retrait.ressource }}
                confirmation={{ question: retrait.question, libelleConfirmer: "Retirer l'application" }}
                ancre={ancre}
                messages={retrait.messages}
              />
            )}
          </div>
        )}
        {!inutile && (!posee || remplace) && (
          <FormulaireDApplication
            key={cle}
            {...formulaire}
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
