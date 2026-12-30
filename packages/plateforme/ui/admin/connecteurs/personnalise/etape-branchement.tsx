"use client"

// Dernière étape de « Connecteur personnalisé » : la version servie, et ce qu'il reste à faire pour s'en servir. Le
// branchement lui-même est celui de tout connecteur : la clé se saisit dans la fiche de l'outil, l'application OAuth dans
// son îlot de l'écran (`application-du-connecteur.tsx`) ; cette étape y mène. Sans elle, la personne ne saurait ni où
// partira la clé, ni quelle adresse de retour déclarer chez l'outil.
import type { PrivateConnectorWritten } from "../../../../schemas"
import { ValeurCopiable } from "../../../connexion/valeur-copiable"
import { Alert, Button } from "../../../ds/react/primitives"
import { PiedDeLaFiche } from "../pied-de-la-fiche"
import { MODES } from "./phrases"
import { Destinations } from "./recapitulatif"
import { TitreDeLEtape } from "./titre-de-l-etape"

export type Ecrit = Exclude<PrivateConnectorWritten, { kind: "refused" }>

/** Où l'écran mène ensuite : la fiche de l'outil, l'îlot de son application OAuth, ou nulle part depuis cette fenêtre. */
export type Branchement = { vers: "fiche" | "application"; aller: () => void } | null

/** Ce que dit un enregistrement ou un retour : la version servie, comment on s'y connecte, où part la clé. */
export function SuiteDeLEnregistrement({ ecrit }: { ecrit: Ecrit }) {
  const { kind, connector, mode, hosts, redirectUri } = ecrit
  return (
    <div className="flex flex-col gap-4 text-sm">
      <Alert tone="ok" title={kind === "unchanged" ? `Rien n'a changé : la version ${connector.version} est déjà servie.` : `Version ${connector.version} enregistrée et servie.`} />
      <dl className="flex flex-col gap-3">
        <div>
          <dt className="font-semibold text-ink">Comment on s&apos;y connecte</dt>
          <dd>{MODES[mode]}</dd>
        </div>
        <Destinations hosts={hosts} mode={mode} />
      </dl>
      {redirectUri && (
        <div className="flex flex-col gap-1">
          <p className="oto-caption">{`Adresse de retour à déclarer chez ${connector.label} :`}</p>
          <ValeurCopiable valeur={redirectUri} cible={`l'adresse de retour de ${connector.label}`} />
        </div>
      )}
    </div>
  )
}

export function EtapeBranchement({ ecrit, branchement, fermer }: { ecrit: Ecrit; branchement: Branchement; fermer: () => void }) {
  const { connector, mode } = ecrit
  return (
    <div className="flex flex-col gap-5">
      <TitreDeLEtape etape={4} titre={`${connector.label} : il reste à s'y connecter`} />
      <SuiteDeLEnregistrement ecrit={ecrit} />
      {!branchement && (
        <p className="text-sm text-ink">
          {mode === "consent"
            ? "Un administrateur de l'organisation enregistre d'abord l'application OAuth, sur l'écran Connecteurs. Chacun se connecte ensuite par « Ajouter un connecteur »."
            : "Pour vous y connecter, fermez cette fenêtre et passez par « Ajouter un connecteur »."}
        </p>
      )}
      <PiedDeLaFiche>
        <Button type="button" variant={branchement ? "ghost" : "primary"} onClick={fermer}>
          {branchement ? "Plus tard" : "Fermer"}
        </Button>
        {branchement && (
          <Button type="button" variant="primary" onClick={branchement.aller}>
            {branchement.vers === "application" ? "Enregistrer l'application OAuth" : "Se connecter"}
          </Button>
        )}
      </PiedDeLaFiche>
    </div>
  )
}
