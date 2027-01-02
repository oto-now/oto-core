"use client"

// « Connecter mon compte » d'un connecteur à consentement (`oauth2_user`, connecteurs et comptes § Consentement d'une
// personne) ou à compte rattaché (`accountIdentity`, § Compte de l'hôte et compte rattaché) : le bouton par défaut de
// l'écran Connecteurs, posé sur la même porte que l'écran d'un hôte (`POST /api/platform/connector-consent`,
// `startConnectorConsent` ; `POST /api/platform/hosted-link`, `startHostedLink`) ; il envoie le navigateur à l'adresse
// que rend la porte, chez le tiers, qui le ramène ici par l'adresse de retour du paquet. L'interface d'un hôte reste la
// sienne : ce bouton n'est que le défaut du paquet.
import { useState } from "react"
import { ArrowSquareOut } from "@phosphor-icons/react/dist/csr/ArrowSquareOut"
import { appelerPlateforme, type ErreurPlateforme } from "../../api/client"
import type { AgreementAcceptance } from "../../../schemas"
import { messageDErreur, type MessagesDuGeste } from "../../api/messages"
import { Icon } from "../../ds/react/icon"
import { Alert, Button } from "../../ds/react/primitives"
import { APPLICATION_EN_ATTENTE, applicationARenseigner, CONNEXION_NON_CONFIGUREE, ECHEC_DU_TIERS, pageDuTexte, refusDuConnecteur, SANS_SIEGE, SERVICE_NON_OUVERT, siegeAPrendre, siegeRequis } from "./refus-des-connecteurs"

/**
 * Ce que le départ dit de ses refus nommés (`startConnectorConsent`, `startHostedLink`) : l'hôte qui ne donne pas sa clé
 * à cette organisation (`host_closed`), la personne sans siège d'un service à sièges (`seat_required`), un connecteur privé
 * dont l'application OAuth manque ou est à ressaisir (`application_missing`, `application_stale`), l'application sans la
 * configuration du service (`not_enabled`), le tiers qui a refusé ou n'a pas répondu (`upstream_error`, rien n'est
 * enregistré).
 */
const PROPRES_DU_DEPART: MessagesDuGeste = {
  host_closed: SERVICE_NON_OUVERT,
  seat_required: SANS_SIEGE,
  ...APPLICATION_EN_ATTENTE,
  not_enabled: CONNEXION_NON_CONFIGUREE,
  upstream_error: ECHEC_DU_TIERS,
}

/**
 * La phrase d'un refus du départ : l'outil bloqué par un administrateur se dit comme ailleurs dans l'écran Connecteurs ;
 * le siège manquant et l'application OAuth absente nomment les administrateurs du refus.
 */
function refusDuDepart(erreur: ErreurPlateforme, siegesIci: string | undefined): string {
  if (erreur.code === "not_enabled" && erreur.raison === "closed") return refusDuConnecteur(erreur)
  if (erreur.code === "forbidden" && erreur.raison === "seat_required") return siegesIci ? siegeAPrendre(siegesIci) : siegeRequis(erreur.details)
  return applicationARenseigner(erreur) ?? messageDErreur(erreur, PROPRES_DU_DEPART)
}

type ConnexionProps = {
  /** La porte du parcours : le consentement (`oauth2_user`) ou le branchement hébergé (`accountIdentity`). */
  ressource: "connector-consent" | "hosted-link"
  /** Le nom du connecteur. */
  connecteur: string
  /** L'accès à consentement d'un connecteur à plusieurs accès ; absent pour un connecteur à un seul. */
  acces?: string
  /** Le niveau d'accès à demander (`ChoixDuNiveau`), ou celui que garde le compte à reconnecter ; absent : le complet. */
  niveau?: string
  /** Le libellé du bouton : « Connecter mon compte Microsoft 365 », « Reconnecter ». */
  libelle: string
  /** Le nom accessible du bouton, quand le libellé ne nomme pas le compte. */
  nomAccessible?: string
  /** L'écran où revenir après le parcours (chemin de l'adresse) ; l'écran Connecteurs par défaut. */
  retour?: string
  /** Avant de partir chez le tiers : l'accord du premier partage, et le partage gardé pour le retour ; `false` : on reste. */
  avantDePartir?: () => Promise<boolean>
  /** Le départ a échoué : ce que `avantDePartir` a gardé s'oublie. */
  apresUnEchec?: () => void
  /** Le bouton principal d'une fiche d'ajout ; secondaire ailleurs (une ligne, le détail). */
  variante?: "primary" | "secondary"
  /**
   * Dans le pied de la fiche d'ajout : sous `sm`, le bouton prend toute la largeur et son libellé passe à la ligne (« Connecter
   * mon compte Google Search Console » ne tient pas à 375 px) ; l'icône dit qu'on part chez le tiers.
   */
  dansLePied?: boolean
  /** L'accord au texte de l'hôte, donné sur la page de connexion (`AccordDuTexte`) : envoyé avec le départ. */
  accord?: AgreementAcceptance
  /** Le bouton attend : l'accord n'est pas complet. */
  bloque?: boolean
  /** Le nom de l'outil quand ses sièges sont sur la même fiche, pour qui les attribue. */
  siegesIci?: string
}

export function ConnexionParConsentement({ ressource, connecteur, acces, niveau, libelle, nomAccessible, retour, avantDePartir, apresUnEchec, variante = "secondary", dansLePied = false, accord, bloque = false, siegesIci }: ConnexionProps) {
  const [enCours, setEnCours] = useState(false)
  const [erreur, setErreur] = useState("")

  async function connecter() {
    if (avantDePartir && !(await avantDePartir())) return
    setErreur("")
    setEnCours(true)
    const corps = { connector: connecteur, ...(acces !== undefined ? { access: acces } : {}), ...(niveau !== undefined ? { level: niveau } : {}), ...(retour ? { return_to: retour } : {}), ...(accord ? { terms: accord } : {}) }
    const reponse = await appelerPlateforme<{ url: string }>({ methode: "POST", ressource, corps })
    if (reponse.erreur) {
      apresUnEchec?.()
      // Un texte à accepter d'abord : on va à sa page, d'où l'on part chez le tiers. Le bouton reste pris jusque-là.
      const page = pageDuTexte(reponse.erreur)
      if (page) return window.location.assign(page)
      setErreur(refusDuDepart(reponse.erreur, siegesIci))
      setEnCours(false)
      return
    }
    window.location.assign(reponse.data.url)
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant={variante}
        disabled={enCours || bloque}
        aria-busy={enCours}
        aria-label={nomAccessible}
        onClick={() => void connecter()}
        className={dansLePied ? "max-sm:w-full" : undefined}
        iconEnd={dansLePied ? <Icon as={ArrowSquareOut} size="xs" /> : undefined}
      >
        {/* Sur deux lignes au plus dans la hauteur du bouton : `.oto-btn` ne passe pas à la ligne, son libellé si. */}
        {dansLePied ? <span className="block whitespace-normal text-center leading-tight">{enCours ? "Redirection…" : libelle}</span> : enCours ? "Redirection…" : libelle}
      </Button>
      {erreur && <Alert tone="fail" title={erreur} />}
    </div>
  )
}
