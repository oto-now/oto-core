"use client"

// Le texte à accepter avant de brancher un compte rattaché (`connecteurs-et-comptes.md` § Texte à accepter), sur la page de
// connexion : le titre et le texte de l'hôte, ses cases, jamais cochées d'avance, et le bouton qui part chez le tiers, au
// libellé de l'hôte s'il en donne un, fermé tant qu'une case manque. Le service exige l'accord de toute façon ; sans cet écran, personne ne pourrait le donner.
import { useState } from "react"
import type { HostedTermsView } from "../../schemas"
import { ConnexionParConsentement } from "../admin/connecteurs/connexion-par-consentement"
import { Checkbox, CheckboxGroup } from "../ds/react/checkbox"
import { CONNEXION_D_UN_CONNECTEUR as MOTS } from "./libelles"

type AccordDuTexteProps = { texte: HostedTermsView; connecteur: string; libelle: string; retour: string }

export function AccordDuTexte({ texte, connecteur, libelle, retour }: AccordDuTexteProps) {
  const [cochees, setCochees] = useState<readonly string[]>([])
  const complet = texte.checks.every((une) => cochees.includes(une.id))
  const cocher = (id: string, oui: boolean) => setCochees((avant) => (oui ? [...avant, id] : avant.filter((une) => une !== id)))
  return (
    <div className="flex flex-col gap-4">
      {texte.title && <h3 className="oto-group-title">{texte.title}</h3>}
      <p className="whitespace-pre-line text-sm text-ink">{texte.text}</p>
      <CheckboxGroup legend={MOTS.accord} hint={MOTS.aCocher}>
        {texte.checks.map((une) => (
          <Checkbox key={une.id} label={une.label} checked={cochees.includes(une.id)} onChange={(evenement) => cocher(une.id, evenement.currentTarget.checked)} />
        ))}
      </CheckboxGroup>
      <div>
        <ConnexionParConsentement ressource="hosted-link" connecteur={connecteur} libelle={texte.button ?? libelle} retour={retour} accord={{ version: texte.version, checks: [...cochees] }} bloque={!complet} />
      </div>
    </div>
  )
}
