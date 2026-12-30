"use client"

// Troisième étape de « Connecteur personnalisé » : le contrôle est passé, ce qui changerait se lit, et « Enregistrer »
// l'écrit. L'enregistrement renvoie tout le brouillon : le service le rejuge en entier. Sans cette étape, une fonction
// retirée ou une clé envoyée ailleurs se découvrirait après coup.
import type { ReactNode } from "react"
import type { PrivateConnectorChanges } from "../../../../schemas"
import { Button } from "../../../ds/react/primitives"
import { PiedDeLaFiche } from "../pied-de-la-fiche"
import { Recapitulatif } from "./recapitulatif"
import { TitreDeLEtape } from "./titre-de-l-etape"

type EtapeControleProps = { libelle: string; changes: PrivateConnectorChanges; retour: () => void; enregistrer: () => void; enCours: boolean; erreur: ReactNode }

export function EtapeControle({ libelle, changes, retour, enregistrer, enCours, erreur }: EtapeControleProps) {
  return (
    <div className="flex flex-col gap-5">
      <TitreDeLEtape etape={3} titre={`${libelle} : tout est en ordre`} />
      <p className="text-sm text-ink">Rien n&apos;est encore enregistré. Voici ce qui sera servi.</p>
      <Recapitulatif changes={changes} />
      {erreur}
      <PiedDeLaFiche>
        <Button type="button" variant="ghost" disabled={enCours} onClick={retour}>
          Retour
        </Button>
        <Button type="button" variant="primary" loading={enCours} aria-busy={enCours} onClick={enregistrer}>
          {enCours ? "Enregistrement…" : "Enregistrer"}
        </Button>
      </PiedDeLaFiche>
    </div>
  )
}
