"use client"

// Dernière étape de « Connecteur personnalisé » : la version servie, et ce qu'il reste à faire pour s'en servir. Le
// branchement lui-même est celui de tout connecteur : la clé se saisit dans la fiche de l'outil, l'application OAuth dans
// son îlot de l'écran (`application-du-connecteur.tsx`) ; cette étape y mène. Sans elle, la personne ne saurait ni où
// partira la clé, ni quelle adresse de retour déclarer chez l'outil.
import type { PrivateConnectorChanges, PrivateConnectorWritten } from "../../../../schemas"
import { Alert, Button } from "../../../ds/react/primitives"
import { EtapesDeLApplication } from "../etapes-de-l-application"
import { PiedDeLaFiche } from "../pied-de-la-fiche"
import { MODES } from "./phrases"
import { Destinations } from "./recapitulatif"
import { TitreDeLEtape } from "./titre-de-l-etape"

export type Ecrit = Exclude<PrivateConnectorWritten, { kind: "refused" }>

/** Où l'écran mène ensuite : la fiche de l'outil, l'îlot de son application OAuth, ou nulle part depuis cette fenêtre. */
export type Branchement = { vers: "fiche" | "application"; aller: () => void } | null

/** L'état de l'application OAuth sous la version servie, lu au contrôle ; nul sans consentement. */
type EtatDeLApplication = PrivateConnectorChanges["application"]

type SuiteProps = {
  ecrit: Ecrit
  application: EtatDeLApplication
  /** Un bouton de la fenêtre mène à l'application. */
  mene?: boolean
}

/** Ce que dit un enregistrement ou un retour : la version servie, comment on s'y connecte, où part la clé, et l'application OAuth qui reste à enregistrer. */
export function SuiteDeLEnregistrement({ ecrit, application, mene = false }: SuiteProps) {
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
      {mode === "consent" && application === "ready" && <p className="text-ink">Son application OAuth est déjà enregistrée : elle continue de servir.</p>}
      {mode === "consent" && application !== "ready" && <EtapesDeLApplication outil={connector.label} adresse={redirectUri} ou={mene ? "bouton" : "ecran"} />}
    </div>
  )
}

type EtapeBranchementProps = { ecrit: Ecrit; application: EtatDeLApplication; branchement: Branchement; fermer: () => void }

export function EtapeBranchement({ ecrit, application, branchement, fermer }: EtapeBranchementProps) {
  const { connector, mode } = ecrit
  const applicationAFaire = mode === "consent" && application !== "ready"
  return (
    <div className="flex flex-col gap-5">
      <TitreDeLEtape etape={4} titre={applicationAFaire ? `${connector.label} : il reste son application OAuth` : `${connector.label} : il reste à s'y connecter`} />
      <SuiteDeLEnregistrement ecrit={ecrit} application={application} mene={branchement?.vers === "application"} />
      {!branchement && !applicationAFaire && <p className="text-sm text-ink">Pour vous y connecter, fermez cette fenêtre et passez par « Ajouter un connecteur ».</p>}
      <PiedDeLaFiche>
        <Button type="button" variant={branchement ? "ghost" : "primary"} onClick={fermer}>
          {branchement ? "Plus tard" : "Fermer"}
        </Button>
        {branchement && (
          <Button type="button" variant="primary" onClick={branchement.aller}>
            {branchement.vers === "application" ? "Passer à l'application OAuth" : "Se connecter"}
          </Button>
        )}
      </PiedDeLaFiche>
    </div>
  )
}
