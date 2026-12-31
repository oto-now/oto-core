"use client"

// L'accès par domaine email (`open_entry`), sous le tableau de l'onglet « Membres », pour qui administre : une carte de
// réglage, son interrupteur, la phrase de ce qu'il permet, les domaines admis, et « Enregistrer » montré dès qu'une
// valeur diffère de l'état servi. Les précisions (quand l'accès se fait, une personne retirée) en aide discrète.
// Envoyé à `PATCH /api/platform/admin/open-entry` après le schéma partagé avec l'API (`openEntrySchema`) : au moins
// un domaine pour ouvrir. Dans un ERP monté sur le paquet, l'annuaire est celui de l'ERP : sans ce réglage, chaque
// compte devrait être réinvité par email. L'îlot remet ses champs à l'état servi quand une relecture le change.
import { useId, useState, type FormEvent } from "react"
import { OPEN_ENTRY_DOMAINS_MAX, openEntrySchema, type OpenEntry } from "../../schemas"
import { appelerPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { Field, Input } from "../ds/react/forms"
import { Button } from "../ds/react/primitives"
import { Switch } from "../ds/react/switch"
import { useRafraichir } from "../hote/rafraichir"

const TITRE = "Accès par domaine email"
const AIDE = "L'accès se fait à la première connexion de la personne, ou au premier appel de son assistant. Une personne que vous retirez ne revient pas sans une nouvelle invitation."
const DOMAINES_INVALIDES = `Écrivez un à ${OPEN_ENTRY_DOMAINS_MAX} domaines d'email, séparés par une virgule, sans @ (acme.fr, acme.com).`
const DOMAINE_REQUIS = "Nommez au moins un domaine d'email pour ouvrir l'entrée."

/** « acme.fr, acme.com » → ses domaines, sans vide. */
function domainesDe(saisie: string): string[] {
  return saisie.split(/[\s,;]+/).filter(Boolean)
}

/** « @acme.fr », « @acme.fr ou @acme.com » ; sans domaine servi, la phrase les désigne. */
function adresses(domaines: readonly string[]): string {
  if (domaines.length === 0) return "d'un des domaines ci-dessous"
  const noms = domaines.map((domaine) => `@${domaine}`)
  return noms.length === 1 ? noms[0] : `${noms.slice(0, -1).join(", ")} ou ${noms.at(-1)}`
}

/** Les domaines d'une saisie, comparables à ceux servis : la casse et les séparateurs n'en font pas une modification. */
const memesDomaines = (saisie: string, servis: readonly string[]) => domainesDe(saisie).join(",").toLowerCase() === servis.join(",").toLowerCase()

export type EntreeSansInvitationProps = {
  /** Le réglage servi (`readOpenEntry`). */
  reglage: OpenEntry
  nomOrganisation: string
}

export function EntreeSansInvitation({ reglage, nomOrganisation }: EntreeSansInvitationProps) {
  const rafraichir = useRafraichir()
  const titreId = useId()
  const [servi, setServi] = useState(reglage)
  const [ouverte, setOuverte] = useState(reglage.enabled)
  const [saisie, setSaisie] = useState(reglage.email_domains.join(", "))
  const [erreur, setErreur] = useState<{ champ: boolean; message: string } | null>(null)
  const [enregistre, setEnregistre] = useState(false)
  const [envoi, setEnvoi] = useState(false)

  // Une relecture qui change l'état servi y remet les champs (portage-ecrans.md § 2).
  // Par valeurs : `reglage` change d'identité à chaque rendu de l'écran.
  const ouverteServie = reglage.enabled
  const domainesServis = reglage.email_domains.join(",")
  const [vu, setVu] = useState({ ouverteServie, domainesServis })
  if (ouverteServie !== vu.ouverteServie || domainesServis !== vu.domainesServis) {
    setVu({ ouverteServie, domainesServis })
    setServi(reglage)
    setOuverte(ouverteServie)
    setSaisie(reglage.email_domains.join(", "))
    setErreur(null)
  }

  const modifie = ouverte !== servi.enabled || !memesDomaines(saisie, servi.email_domains)

  function changer(action: () => void) {
    action()
    setErreur(null)
    setEnregistre(false)
  }

  async function enregistrer(evenement: FormEvent) {
    evenement.preventDefault()
    if (envoi) return
    const corps = { enabled: ouverte, email_domains: domainesDe(saisie) }
    if (!openEntrySchema.safeParse(corps).success) {
      return setErreur({ champ: true, message: corps.enabled && corps.email_domains.length === 0 ? DOMAINE_REQUIS : DOMAINES_INVALIDES })
    }
    setEnvoi(true)
    const reponse = await appelerPlateforme<{ open_entry: OpenEntry }>({ methode: "PATCH", ressource: "admin/open-entry", corps })
    setEnvoi(false)
    if (reponse.erreur) return setErreur({ champ: false, message: messageDErreur(reponse.erreur) })
    setServi(reponse.data.open_entry)
    setOuverte(reponse.data.open_entry.enabled)
    setSaisie(reponse.data.open_entry.email_domains.join(", "))
    setEnregistre(true)
    rafraichir()
  }

  return (
    <section aria-labelledby={titreId} className="oto-card flex flex-col gap-3">
      <h3 id={titreId} className="oto-section-title">
        {TITRE}
      </h3>
      <form noValidate onSubmit={(evenement) => void enregistrer(evenement)} className="flex flex-col gap-3">
        <Switch
          checked={ouverte}
          onChange={(e) => changer(() => setOuverte(e.target.checked))}
          label={`Rejoindre ${nomOrganisation} sans invitation`}
          description={`Les personnes avec une adresse ${adresses(servi.email_domains)} rejoignent ${nomOrganisation} automatiquement, comme membres sans équipe.`}
        />
        <Field label="Domaines d'email admis" hint="Séparés par une virgule : acme.fr, acme.com." error={erreur?.champ ? erreur.message : undefined}>
          <Input type="text" autoComplete="off" value={saisie} onChange={(e) => changer(() => setSaisie(e.target.value))} />
        </Field>
        {erreur && !erreur.champ && <p role="alert">{erreur.message}</p>}
        <div className="flex items-center gap-3">
          {(modifie || envoi) && (
            <Button type="submit" variant="secondary" size="sm" disabled={envoi} aria-busy={envoi}>
              {envoi ? "Enregistrement…" : "Enregistrer"}
            </Button>
          )}
          {/* Montée vide : l'enregistrement s'y écrit, et s'annonce. */}
          <span role="status" className="text-sm text-mute">
            {enregistre ? "Enregistré." : ""}
          </span>
        </div>
      </form>
      <p className="oto-caption">{AIDE}</p>
    </section>
  )
}
