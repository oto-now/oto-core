"use client"

// Une fonction proposée, à cocher et à relire : son nom, ce qu'elle fait, ce qu'elle demande, si elle lit ou écrit, et ses
// problèmes ; dépliée, ce que fait d'office une carte à corriger,
// son nom, sa description, sa classe et son exemple se modifient. Mémorisée : une frappe dans une carte n'en redessine pas
// cent. Le texte vient du document importé, rendu en texte, jamais en lien. Sans elle, la personne accepterait des
// descriptions que l'assistant lira sans les avoir vues.
import { memo, useId, useState, type Dispatch } from "react"
import { Checkbox } from "../../../ds/react/checkbox"
import { Field, Input } from "../../../ds/react/forms"
import { Alert, Badge } from "../../../ds/react/primitives"
import { Select } from "../../../ds/react/select"
import { Tag } from "../../../ds/react/tag"
import { Textarea } from "../../../ds/react/textarea"
import type { FonctionDuBrouillon, GesteDuBrouillon } from "./brouillon"
import { ListeDesParametres } from "./liste-des-parametres"
import { CLASSES, libelleDeLaClasse } from "./phrases"
import { erreurDe, Problemes } from "./problemes"

const ETATS: Readonly<Record<FonctionDuBrouillon["proposee"]["state"], string | null>> = {
  new: null,
  served: null,
  changed: "Changée par le document",
  absent: "Pas retrouvée dans le document",
}

/** « GET », « /orders/{id} » : l'opération telle que le document l'écrit. */
function operationDe(definition: Record<string, unknown>): { methode: string; chemin: string } {
  const appel = definition.call
  if (typeof appel !== "object" || appel === null || !("method" in appel) || !("path" in appel)) return { methode: "", chemin: "" }
  return { methode: String(appel.method).toUpperCase(), chemin: String(appel.path) }
}

/** Une suppression garde sa classe ; une modification ne se dit jamais « Lit », ce que le service refuserait. */
function ClasseDeLaFonction({ fonction, changer }: { fonction: FonctionDuBrouillon; changer: (evenement: { target: { value: string } }) => void }) {
  const { classe, problemes, proposee } = fonction
  const { methode } = operationDe(proposee.definition)
  if (methode === "DELETE") {
    return (
      <div className="flex flex-col gap-1 text-sm text-ink">
        <span className="font-semibold">Ce qu&apos;elle fait</span>
        <span>{libelleDeLaClasse("sensitive")}</span>
        <span className="oto-caption">Elle supprime dans l&apos;outil : l&apos;assistant demande toujours l&apos;accord avant.</span>
      </div>
    )
  }
  const options = methode === "PUT" || methode === "PATCH" ? CLASSES.filter(({ value }) => value !== "read" || classe === "read") : CLASSES
  return (
    <Field label="Ce qu'elle fait" hint="« Après accord » : l'assistant demande l'accord avant." error={erreurDe(problemes, /^class$/)}>
      <Select options={options} value={classe} onChange={changer} />
    </Field>
  )
}

type CarteDeFonctionProps = { fonction: FonctionDuBrouillon; agir: Dispatch<GesteDuBrouillon> }

function Edition({ fonction, agir }: CarteDeFonctionProps) {
  const { rang, nom, description, exemple, problemes, proposee } = fonction
  const changer = (champ: "nom" | "description" | "classe" | "exemple") => (evenement: { target: { value: string } }) => agir({ geste: "fonction", rang, champ, valeur: evenement.target.value })
  return (
    <div className="flex flex-col gap-4 pt-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nom" error={erreurDe(problemes, /^name$/)}>
          <Input autoComplete="off" spellCheck={false} value={nom} onChange={changer("nom")} />
        </Field>
        <ClasseDeLaFonction fonction={fonction} changer={changer("classe")} />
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
  const { methode, chemin } = operationDe(proposee.definition)
  // Un problème ouvre la carte ; le corriger ne la referme pas sous la frappe.
  const [ouverte, setOuverte] = useState(problemes.length > 0)
  const [vus, setVus] = useState(problemes)
  if (vus !== problemes) {
    setVus(problemes)
    if (problemes.length > 0) setOuverte(true)
  }
  return (
    // `relative` : la case, posée en absolu, défile avec sa carte ; sans lui, la cocher ferait défiler la fenêtre entière.
    <li className="oto-card relative flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <Checkbox
          checked={cochee}
          aria-describedby={decrit}
          onChange={(evenement) => agir({ geste: "cocher", rangs: [rang], cochee: evenement.target.checked })}
          label={<span className="break-all font-mono font-semibold text-ink">{nom}</span>}
          description={<span className="break-all font-mono">{`${methode} ${chemin}`}</span>}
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
      {methode === "POST" && classe === "read" && (
        <Alert tone="review" title="Vérifiez qu'elle ne fait que lire.">
          Le document l&apos;envoie en POST, comme une écriture. Classée « Lit », l&apos;assistant s&apos;en sert sans rien demander.
        </Alert>
      )}
      <ListeDesParametres nom={nom} entree={proposee.definition.input} servie={proposee.servedInput} />
      <Problemes problemes={problemes} titre={cochee ? "À corriger avant d'enregistrer" : "À corriger si vous la cochez"} />
      <details open={ouverte} onToggle={(evenement) => setOuverte(evenement.currentTarget.open)}>
        <summary aria-label={`Relire et modifier ${nom}`} className="oto-caption focus-visible:ring-2 focus-visible:ring-ink">
          Relire et modifier
        </summary>
        <Edition fonction={fonction} agir={agir} />
      </details>
    </li>
  )
})
