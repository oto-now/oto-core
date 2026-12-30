"use client"

// Une fonction proposée, à cocher et à relire : son nom, ce qu'elle fait, si elle lit ou écrit, et ses problèmes ; dépliée,
// son nom, sa description, sa classe et son exemple se modifient. Mémorisée : une frappe dans une carte n'en redessine pas
// cent. Le texte vient du document importé, rendu en texte, jamais en lien. Sans elle, la personne accepterait des
// descriptions que l'assistant lira sans les avoir vues.
import { memo, useId, type Dispatch } from "react"
import { Checkbox } from "../../../ds/react/checkbox"
import { Field, Input } from "../../../ds/react/forms"
import { Badge } from "../../../ds/react/primitives"
import { Select } from "../../../ds/react/select"
import { Tag } from "../../../ds/react/tag"
import { Textarea } from "../../../ds/react/textarea"
import type { FonctionDuBrouillon, GesteDuBrouillon } from "./brouillon"
import { CLASSES, libelleDeLaClasse } from "./phrases"
import { erreurDe, Problemes } from "./problemes"

const ETATS: Readonly<Record<FonctionDuBrouillon["proposee"]["state"], string | null>> = {
  new: null,
  served: null,
  changed: "Changée par le document",
  absent: "Pas retrouvée dans le document",
}

/** « GET /orders/{id} » : l'opération telle que le document l'écrit. */
function operationDe(definition: Record<string, unknown>): string {
  const appel = definition.call
  if (typeof appel !== "object" || appel === null || !("method" in appel) || !("path" in appel)) return ""
  return `${String(appel.method)} ${String(appel.path)}`
}

type CarteDeFonctionProps = { fonction: FonctionDuBrouillon; agir: Dispatch<GesteDuBrouillon> }

function Edition({ fonction, agir }: CarteDeFonctionProps) {
  const { rang, nom, description, classe, exemple, problemes, proposee } = fonction
  const changer = (champ: "nom" | "description" | "classe" | "exemple") => (evenement: { target: { value: string } }) => agir({ geste: "fonction", rang, champ, valeur: evenement.target.value })
  return (
    <div className="flex flex-col gap-4 pt-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nom" error={erreurDe(problemes, /^name$/)}>
          <Input autoComplete="off" spellCheck={false} value={nom} onChange={changer("nom")} />
        </Field>
        <Field label="Ce qu'elle fait" hint="« Avec votre accord » : l'assistant vous demande avant.">
          <Select options={CLASSES} value={classe} onChange={changer("classe")} />
        </Field>
      </div>
      <Field label="Description, lue par l'assistant" error={erreurDe(problemes, /^description$/)}>
        <Textarea rows={3} value={description} onChange={changer("description")} />
      </Field>
      <Field label="Exemple d'appel (JSON)" hint={proposee.exampleComposed ? "Composé d'après la description : relisez-le." : "Sans donnée réelle."} error={erreurDe(problemes, /^examples/)}>
        <Textarea rows={4} spellCheck={false} className="font-mono" value={exemple} onChange={changer("exemple")} />
      </Field>
    </div>
  )
}

export const CarteDeFonction = memo(function CarteDeFonction({ fonction, agir }: CarteDeFonctionProps) {
  const { rang, cochee, nom, description, classe, problemes, proposee } = fonction
  const decrit = useId()
  const etat = ETATS[proposee.state]
  return (
    // `relative` : la case, posée en absolu, défile avec sa carte ; sans lui, la cocher ferait défiler la fenêtre entière.
    <li className="oto-card relative flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <Checkbox
          checked={cochee}
          aria-describedby={decrit}
          onChange={(evenement) => agir({ geste: "cocher", rangs: [rang], cochee: evenement.target.checked })}
          label={<span className="break-all font-mono font-semibold text-ink">{nom}</span>}
          description={<span className="break-all font-mono">{operationDe(proposee.definition)}</span>}
          className="min-w-0 grow basis-48"
        />
        <span className="flex flex-none flex-wrap gap-2">
          {etat && <Tag>{etat}</Tag>}
          <Badge tone={classe === "read" ? "idle" : "review"}>{libelleDeLaClasse(classe)}</Badge>
        </span>
      </div>
      <p id={decrit} className="line-clamp-3 break-words text-sm text-ink">
        {description}
      </p>
      <Problemes problemes={problemes} titre={cochee ? "À corriger avant d'enregistrer" : "À corriger si vous la cochez"} />
      <details>
        <summary aria-label={`Relire et modifier ${nom}`} className="oto-caption focus-visible:ring-2 focus-visible:ring-ink">
          Relire et modifier
        </summary>
        <Edition fonction={fonction} agir={agir} />
      </details>
    </li>
  )
})
