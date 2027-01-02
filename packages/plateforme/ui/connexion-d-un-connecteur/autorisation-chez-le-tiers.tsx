"use client"

// Le départ chez le tiers, sur la page de connexion : le texte de l'hôte à accepter s'il en reste un (`AccordDuTexte`), puis le
// bouton du consentement ou du branchement, qui part avec l'accord.
import { useState } from "react"
import type { ConnectionStepView } from "../../schemas"
import { ChoixDuNiveau } from "../admin/connecteurs/choix-du-niveau"
import { ConnexionParConsentement } from "../admin/connecteurs/connexion-par-consentement"
import { AccordDuTexte } from "./accord-du-texte"

type AutorisationProps = { etape: Extract<ConnectionStepView, { kind: "authorize" }>; libelle: string; retour: string }

export function AutorisationChezLeTiers({ etape, libelle, retour }: AutorisationProps) {
  const rattache = etape.gesture === "hosted_link"
  const [niveau, setNiveau] = useState(etape.levels?.current ?? "full")
  return (
    <AccordDuTexte
      terms={etape.terms}
      connected={etape.connected}
      shares={etape.shares}
      connecteur={etape.connector}
      outil={etape.label}
      rienDAutre={rattache}
      suite={(accord, { bloque, bouton }) => (
        <div className="flex flex-col gap-4">
          {etape.levels && <ChoixDuNiveau niveaux={etape.levels.offered} choisi={niveau} choisir={setNiveau} outil={etape.label} avant={etape.levels.current} />}
          <ConnexionParConsentement
            ressource={rattache ? "hosted-link" : "connector-consent"}
            connecteur={etape.connector}
            {...(etape.access ? { acces: etape.access } : {})}
            niveau={etape.levels ? niveau : undefined}
            libelle={bouton ?? libelle}
            retour={retour}
            accord={accord}
            bloque={bloque}
          />
        </div>
      )}
    />
  )
}
