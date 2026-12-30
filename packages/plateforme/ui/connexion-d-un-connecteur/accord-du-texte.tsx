"use client"

// Le texte de l'hôte à accepter avant de brancher un compte (`connecteurs-et-comptes.md` § Texte à accepter), le même
// composant pour une clé, un consentement et un compte rattaché : le titre et le texte, ce que l'hôte précise pour ce
// connecteur, ses cases, jamais cochées d'avance, puis le geste (`suite`), à qui l'accord est remis : un bouton fermé tant
// qu'une case manque, ou la saisie de la clé, montrée une fois tout coché. Le service exige l'accord de toute façon ; sans cet
// écran, personne ne pourrait le donner. Pour un compte déjà branché (`connected`), « Accepter » n'enregistre que l'accord ;
// s'il est partagé, ses partages se lisent à part, avec leur propre case, facultative.
import { useState, type ReactNode } from "react"
import type { AgreementAcceptance, AgreementShare, AgreementView, ConnectionTerms } from "../../schemas"
import { NIVEAUX_DU_COMPTE } from "../admin/connecteurs/libelles-des-partages"
import { Checkbox, CheckboxGroup } from "../ds/react/checkbox"
import { Alert } from "../ds/react/primitives"
import { AcceptationDuCompteBranche } from "./acceptation-du-compte-branche"
import { CONNEXION_D_UN_CONNECTEUR as MOTS } from "./libelles"
import { PrecisionsDuTexte } from "./precisions-du-texte"
import { TexteEtConditions } from "./texte-et-conditions"

/** Le geste qui suit le texte : l'accord à envoyer avec lui, et s'il manque encore une case ; `bouton`, le libellé de l'hôte. */
export type Suite = (accord: AgreementAcceptance | undefined, reste: { bloque: boolean; bouton?: string }) => ReactNode

type AccordDuTexteProps = ConnectionTerms & {
  connecteur: string
  outil: string
  /** Le compte nommé par l'adresse : « Accepter » ne vaut que pour lui ; absent, pour tous ceux de la personne. */
  compte?: string
  suite: Suite
  /** Une saisie ne se montre qu'une fois tout coché : rien ne part chez le tiers avant l'accord, pas même un essai. */
  suiteApresLAccord?: boolean
  /** Le compte branché, « Accepter » suffit : la suite ne s'offre qu'ensuite. `false` : elle s'offre à côté. */
  rienDAutre?: boolean
}

const nomDuPartage = ({ subject, name }: AgreementShare) =>
  subject === "org" ? MOTS.touteLOrganisation : subject === "team" ? MOTS.equipe(name ?? "?") : (name ?? MOTS.plusMembre)

/** Les partages en place, et la case qui les confirme : l'accord part sans elle. */
function PartagesAConfirmer({ partages, confirmes, confirmer }: { partages: AgreementShare[]; confirmes: boolean; confirmer: (oui: boolean) => void }) {
  return (
    <CheckboxGroup legend={MOTS.partages} hint={MOTS.partagesNonConfirmes}>
      <ul className="flex flex-col gap-1 text-sm text-ink" aria-label={MOTS.partages}>
        {partages.map((un, rang) => (
          <li key={rang}>{MOTS.partage(un.account, nomDuPartage(un), NIVEAUX_DU_COMPTE[un.level])}</li>
        ))}
      </ul>
      <Checkbox label={MOTS.confirmerLesPartages} checked={confirmes} onChange={(evenement) => confirmer(evenement.currentTarget.checked)} />
    </CheckboxGroup>
  )
}

function Cases({ texte, cochees, cocher }: { texte: AgreementView; cochees: readonly string[]; cocher: (id: string, oui: boolean) => void }) {
  return (
    <CheckboxGroup legend={MOTS.accord} hint={MOTS.aCocher}>
      {texte.checks.map((une) => (
        <Checkbox key={une.id} label={une.label} checked={cochees.includes(une.id)} onChange={(evenement) => cocher(une.id, evenement.currentTarget.checked)} />
      ))}
    </CheckboxGroup>
  )
}

export function AccordDuTexte({ terms: texte, connected, shares = [], connecteur, outil, compte, suite, suiteApresLAccord = false, rienDAutre = false }: AccordDuTexteProps) {
  const [cochees, setCochees] = useState<readonly string[]>([])
  const [partagesConfirmes, setPartagesConfirmes] = useState(false)
  const [accepte, setAccepte] = useState(false)
  if (!texte) return suite(undefined, { bloque: false })
  if (accepte) {
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="ok" title={MOTS.accordEnregistre}>
          {MOTS.rienAReconnecter(outil)}
        </Alert>
        {!rienDAutre && suite(undefined, { bloque: false })}
      </div>
    )
  }
  const complet = texte.checks.every((une) => cochees.includes(une.id))
  const cocher = (id: string, oui: boolean) => setCochees((avant) => (oui ? [...avant, id] : avant.filter((une) => une !== id)))
  const accord = { version: texte.version, locale: texte.locale, checks: [...cochees] }
  return (
    <div className="flex flex-col gap-4">
      {connected && <p className="text-sm text-ink">{MOTS.dejaBranche(outil)}</p>}
      <h3 lang={texte.locale} className="oto-group-title">{texte.title}</h3>
      <p lang={texte.locale} className="whitespace-pre-line text-sm text-ink"><TexteEtConditions texte={texte.text} conditions={texte.terms} /></p>
      <PrecisionsDuTexte precisions={texte.details} />
      <Cases texte={texte} cochees={cochees} cocher={cocher} />
      {shares.length > 0 && <PartagesAConfirmer partages={shares} confirmes={partagesConfirmes} confirmer={setPartagesConfirmes} />}
      {connected && <AcceptationDuCompteBranche envoi={{ connector: connecteur, terms: accord, ...(compte ? { account_id: compte } : {}), ...(partagesConfirmes ? { confirm_shares: true } : {}) }} bloque={!complet} accepte={() => setAccepte(true)} />}
      {!(connected && rienDAutre) && (complet || !suiteApresLAccord) && suite(accord, { bloque: !complet, bouton: texte.button })}
    </div>
  )
}
