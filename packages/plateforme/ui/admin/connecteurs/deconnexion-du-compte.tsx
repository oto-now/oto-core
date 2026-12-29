"use client"

// Deux gestes définitifs sur un compte connecté chez le tiers, dans « Arrêter » du détail. « Déconnecter et supprimer »
// (qui gère le compte) : la connexion gardée ici, les partages et le compte partent. « Retirer tous les accès » (le
// titulaire seul) : le tiers n'ouvre plus rien à l'application. L'issue se dit dans la fenêtre qui a posé la question. Celle
// d'une suppression est la même phrase pour tous et dans tous les cas : l'écran ne dit jamais, même au titulaire, qu'un
// autre outil, une autre organisation ou une autre personne se sert du même compte chez le tiers. Un retrait que le tiers
// n'a pas confirmé ne s'annonce jamais comme fait. Distinct de « Désactiver », qui garde la connexion.
import { useId, useRef, useState, type ReactNode } from "react"
import { Info } from "@phosphor-icons/react/dist/csr/Info"
import { Plugs } from "@phosphor-icons/react/dist/csr/Plugs"
import { Trash } from "@phosphor-icons/react/dist/csr/Trash"
import { UsersThree } from "@phosphor-icons/react/dist/csr/UsersThree"
import type { AccountDisconnection, AccountView, AuthorizationWithdrawal } from "../../../schemas"
import { appelerPlateforme } from "../../api/client"
import { messageDErreur } from "../../api/messages"
import { LIEN } from "../../components/classes"
import { replierLeFocusSur } from "../../components/focus"
import { ConfirmDialog } from "../../ds/react/confirm-dialog"
import { Alert, Button } from "../../ds/react/primitives"
import { useHote } from "../../hote/navigation"
import { useRafraichir } from "../../hote/rafraichir"
import { ListeDesEffets, type Effet } from "./blocage-de-l-outil"
import { ANCRE_DE_L_ETAT } from "./etat-du-compte"

const effetsDeLaSuppression = (partage: boolean): Effet[] => [
  { glyphe: Trash, texte: "La connexion gardée ici et ce connecteur sont supprimés. C'est définitif." },
  ...(partage ? [{ glyphe: UsersThree, texte: "Ceux à qui il est partagé ne pourront plus s'en servir." }] : []),
]

const EFFETS_DU_RETRAIT: Effet[] = [
  { glyphe: Plugs, texte: "Le service n'ouvrira plus rien à cette application avec ce compte." },
  { glyphe: Info, calme: true, texte: "Ce connecteur, et tous ceux ouverts avec ce même compte, y compris dans vos autres espaces, resteront dans la liste mais seront à reconnecter." },
]

/** L'adresse où l'accès se retire à la main, écrite en toutes lettres. */
function PourToutRetirer({ adresse }: { adresse: string }) {
  return (
    <span className="[overflow-wrap:anywhere]">
      {"Pour tout retirer : "}
      <a className={LIEN} href={adresse} target="_blank" rel="noopener noreferrer">
        {adresse}
      </a>
    </span>
  )
}

/** « d'oto.now », « de Cellule ». */
const deLApplication = (nom: string) => (/^[aeiouyhàâéèêëîïôù]/i.test(nom) ? `d'${nom}` : `de ${nom}`)

/** Après une suppression : la même phrase pour tous ; sans `manageUrl`, le tiers ne prévoit pas de retrait et rien ne s'en dit. */
function IssueDeLaSuppression({ issue: { provider, application, manageUrl } }: { issue: AccountDisconnection }) {
  return (
    <Alert tone="ok" title={`Cet outil est déconnecté et ses accès sont effacés${application ? ` ${deLApplication(application)}` : ""}.`}>
      {manageUrl && (
        <span className="flex flex-col gap-1">
          {`L'autorisation peut rester active chez ${provider}.`}
          <PourToutRetirer adresse={manageUrl} />
        </span>
      )}
    </Alert>
  )
}

function IssueDuRetrait({ issue: { provider, confirmed, manageUrl } }: { issue: AuthorizationWithdrawal }) {
  if (confirmed) return <Alert tone="ok" title="Tous les accès sont retirés.">{`${provider} l'a confirmé.`}</Alert>
  return (
    <Alert tone="review" title={`${provider} n'a pas confirmé le retrait.`}>
      <span className="flex flex-col gap-1">
        {"Rien n'a changé ici, et l'accès est peut-être encore ouvert."}
        {manageUrl && <PourToutRetirer adresse={manageUrl} />}
      </span>
    </Alert>
  )
}

type GesteProps<T> = {
  compte: Pick<AccountView, "id" | "label">
  /** Le bouton de la zone « Arrêter », et celui qui confirme. */
  libelle: string
  question: string
  requete: { methode: "DELETE" | "POST"; ressource: string; corps?: unknown }
  effets: Effet[]
  issue: (rendu: T) => ReactNode
  /** L'issue lue et la fenêtre fermée. */
  apres: () => void
}

/** Un geste définitif : sa question, son envoi, et son issue dans la même fenêtre. */
function Geste<T>({ compte, libelle, question, requete, effets, issue, apres }: GesteProps<T>) {
  const [ouvert, setOuvert] = useState(false)
  const [envoi, setEnvoi] = useState(false)
  const [erreur, setErreur] = useState("")
  const [fini, setFini] = useState<{ rendu: T } | null>(null)
  const idDuCorps = useId()

  async function confirmer() {
    setErreur("")
    setEnvoi(true)
    const reponse = await appelerPlateforme<T>(requete)
    setEnvoi(false)
    if (reponse.erreur) return setErreur(messageDErreur(reponse.erreur))
    setFini({ rendu: reponse.data })
  }

  function fermerLaFenetre() {
    // Pendant l'envoi, la fenêtre reste : l'issue d'un geste définitif ne se perd pas.
    if (envoi) return
    setOuvert(false)
    setErreur("")
    if (fini) apres()
  }

  return (
    <>
      <Button variant="secondary" aria-label={`${libelle} ${compte.label}`} onClick={() => setOuvert(true)}>
        <span className="oto-etat" data-state="failed">{`${libelle}…`}</span>
      </Button>
      {ouvert && (
        <ConfirmDialog
          open
          role="alertdialog"
          aria-describedby={idDuCorps}
          title={fini ? compte.label : question}
          size="md"
          onCancel={fermerLaFenetre}
          footer={
            fini ? (
              <Button variant="primary" onClick={fermerLaFenetre}>
                Terminer
              </Button>
            ) : (
              <>
                <Button variant="secondary" onClick={fermerLaFenetre} disabled={envoi}>
                  Annuler
                </Button>
                <Button variant="danger" onClick={() => void confirmer()} disabled={envoi} aria-busy={envoi}>
                  {libelle}
                </Button>
              </>
            )
          }
        >
          <div id={idDuCorps} className="flex flex-col gap-3">
            {fini ? issue(fini.rendu) : <ListeDesEffets id={`${idDuCorps}-effets`} liste={effets} />}
            {erreur && <Alert tone="fail" title={erreur} />}
          </div>
        </ConfirmDialog>
      )}
    </>
  )
}

type DeconnexionProps = {
  compte: Pick<AccountView, "id" | "label">
  /** Partagé à quelqu'un, d'après les partages que le détail montre déjà. */
  partage: boolean
  /** L'adresse de la liste sans ce détail : le compte supprimé, son détail se ferme. */
  fermer: string
}

export function DeconnexionDuCompte({ compte, partage, fermer }: DeconnexionProps) {
  const rafraichir = useRafraichir()
  const { naviguer } = useHote()
  return (
    <Geste<AccountDisconnection>
      compte={compte}
      libelle="Déconnecter et supprimer"
      question={`Déconnecter et supprimer «\u00a0${compte.label}\u00a0» ?`}
      requete={{ methode: "DELETE", ressource: `admin/accounts/${encodeURIComponent(compte.id)}/disconnection` }}
      effets={effetsDeLaSuppression(partage)}
      issue={(rendu) => <IssueDeLaSuppression issue={rendu} />}
      apres={() => {
        naviguer(fermer)
        rafraichir()
      }}
    />
  )
}

export function RetraitDeTousLesAcces({ compte }: Pick<DeconnexionProps, "compte">) {
  const rafraichir = useRafraichir()
  const racine = useRef<HTMLSpanElement>(null)
  return (
    <span ref={racine} className="contents">
      <Geste<AuthorizationWithdrawal>
        compte={compte}
        libelle="Retirer tous les accès"
        question="Retirer tous les accès donnés à cette application ?"
        requete={{ methode: "POST", ressource: `admin/accounts/${encodeURIComponent(compte.id)}/provider-revocation`, corps: {} }}
        effets={EFFETS_DU_RETRAIT}
        issue={(rendu) => <IssueDuRetrait issue={rendu} />}
        apres={() => {
          rafraichir()
          queueMicrotask(() => replierLeFocusSur(ANCRE_DE_L_ETAT, racine.current))
        }}
      />
    </span>
  )
}
