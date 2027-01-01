"use client"

// Le mur de logos de l'état vide de l'écran Connecteurs, à côté d'« Ajouter un connecteur » : chaque logo ouvre la fiche
// de son outil. Module à part : la fenêtre d'ajout dépassait sa taille.
import { LogoDOrganisation } from "../../marque/logo-d-organisation"
import { Button } from "../../ds/react/primitives"
import type { OutilAAjouter } from "./catalogue-des-connecteurs"

/** Les logos du mur de l'état vide : au-delà, « Voir les N outils ». */
const LOGOS_DU_MUR = 8

/** Les logos de l'état vide : un par outil ouvert, les premiers du catalogue ; chacun ouvre la fiche de son outil. */
export function Mur({ outils, ouvrir }: { outils: OutilAAjouter[]; ouvrir: (cle: string | null) => void }) {
  const uns = outils.filter((outil) => outil.bloquePar === null)
  if (uns.length === 0) return null
  const tous = outils.length
  return (
    <div className="oto-card flex flex-col items-center gap-3">
      <ul aria-label="Quelques outils" className="grid w-full grid-cols-3 gap-2 sm:grid-cols-4">
        {uns.slice(0, LOGOS_DU_MUR).map((outil) => (
          <li key={outil.connecteur}>
            {/* `.oto-card[data-interactive]` pose `display: block` : la colonne en flex vit dans un enfant. */}
            <button type="button" data-interactive="" className="oto-card text-xs font-medium text-ink focus-visible:ring-2 focus-visible:ring-ink" onClick={() => ouvrir(outil.connecteur)}>
              <span className="flex flex-col items-center gap-2">
                <LogoDOrganisation nom={outil.libelle} logo={outil.logo} taille={40} tuile />
                <span className="w-full truncate text-center">{outil.libelle}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="link" size="sm" onClick={() => ouvrir(null)}>
        {tous > 1 ? `Voir les ${tous} outils` : "Voir l'outil"}
      </Button>
    </div>
  )
}
