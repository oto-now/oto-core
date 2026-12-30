"use client"

// Les conditions du service qu'on ajoute, demandées quand l'application fait accepter un texte avant de brancher un compte
// (deuxième étape de « Connecteur personnalisé ») : leur adresse, que ce texte cite, ou pourquoi il n'y en a pas. Sans ce
// champ, chacun accepterait un usage soumis à des conditions que personne ne lui montre.
import type { PrivateConnectorDraft } from "../../../../schemas"
import { Field, Input } from "../../../ds/react/forms"
import { Select } from "../../../ds/react/select"

type Conditions = PrivateConnectorDraft["terms"]

const PAGE = "page"
const CHOIX = [
  { value: PAGE, label: "Une page les donne" },
  { value: "no_terms", label: "L'outil n'en publie pas" },
  { value: "not_found", label: "Je ne les trouve pas" },
  { value: "open_data", label: "Ce sont des données ouvertes" },
] as const

type ConditionsDuServiceProps = { conditions: Conditions; changer: (conditions: Conditions) => void; erreur: string | undefined }

export function ConditionsDuService({ conditions, changer, erreur }: ConditionsDuServiceProps) {
  const sansPage = conditions && "none" in conditions ? conditions.none : null
  const choisir = (valeur: string) => {
    const choix = CHOIX.find(({ value }) => value === valeur)?.value ?? PAGE
    changer(choix === PAGE ? { url: "" } : { none: choix })
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Conditions d'utilisation" hint="Chacun accepte un texte avant de brancher son compte." error={sansPage === null ? undefined : erreur}>
        <Select options={CHOIX.map((choix) => ({ ...choix }))} value={sansPage ?? PAGE} onChange={(evenement) => choisir(evenement.target.value)} />
      </Field>
      {sansPage === null && (
        <Field label="Adresse des conditions" hint="Le texte que chacun accepte y mène par un lien." error={erreur}>
          <Input type="url" autoComplete="off" spellCheck={false} value={conditions && "url" in conditions ? conditions.url : ""} onChange={(evenement) => changer({ url: evenement.target.value.trim() })} />
        </Field>
      )}
    </div>
  )
}
