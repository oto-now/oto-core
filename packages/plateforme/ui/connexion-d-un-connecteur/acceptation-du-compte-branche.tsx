"use client"

// « Accepter » pour un compte déjà branché (`POST hosted-link/terms`, `acceptHostedTerms`) : l'accord part, le compte sert
// toujours, et personne ne repasse chez le tiers. L'accord enregistré se dit sur place.
import { useState } from "react"
import type { HostedTermsAcceptance } from "../../schemas"
import { TEXTE_CHANGE } from "../admin/connecteurs/refus-des-connecteurs"
import { appelerPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { Alert, Button } from "../ds/react/primitives"
import { CONNEXION_D_UN_CONNECTEUR as MOTS } from "./libelles"

type AcceptationProps = { connecteur: string; accord: HostedTermsAcceptance; bloque: boolean; accepte: () => void }

export function AcceptationDuCompteBranche({ connecteur, accord, bloque, accepte }: AcceptationProps) {
  const [enCours, setEnCours] = useState(false)
  const [erreur, setErreur] = useState("")

  async function accepter() {
    setErreur("")
    setEnCours(true)
    const reponse = await appelerPlateforme<unknown>({ methode: "POST", ressource: "hosted-link/terms", corps: { connector: connecteur, terms: accord } })
    setEnCours(false)
    if (reponse.erreur) return setErreur(messageDErreur(reponse.erreur, { terms_required: MOTS.texteRemplace, terms_changed: TEXTE_CHANGE, no_connected_account: MOTS.plusDeCompte }))
    accepte()
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="secondary" disabled={enCours || bloque} aria-busy={enCours} onClick={() => void accepter()}>
        {MOTS.accepter}
      </Button>
      {erreur && <Alert tone="fail" title={erreur} />}
    </div>
  )
}
