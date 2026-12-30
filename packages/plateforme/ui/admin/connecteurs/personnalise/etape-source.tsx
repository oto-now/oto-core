"use client"

// Première étape de « Connecteur personnalisé » : l'adresse du document OpenAPI de l'outil, son fichier, ou son texte collé.
// Le navigateur ne lit que le fichier que la personne choisit ; une adresse se lit par le serveur
// (`POST admin/private-connectors/proposal`), et c'est lui qui juge le document, quelle qu'en soit la source. Sans
// document, l'étape renvoie vers l'assistant, qui sait rédiger un connecteur d'après une documentation.
import { useId, useState, type FormEvent } from "react"
import { UploadSimple } from "@phosphor-icons/react/dist/csr/UploadSimple"
import { OPENAPI_DOCUMENT_BYTES_MAX, type PrivateConnectorProposal, type PrivateConnectorSource } from "../../../../schemas"
import { appelerPlateforme } from "../../../api/client"
import { messageDErreur } from "../../../api/messages"
import { ValeurCopiable } from "../../../connexion/valeur-copiable"
import { Field, Input } from "../../../ds/react/forms"
import { Icon } from "../../../ds/react/icon"
import { Alert, Button } from "../../../ds/react/primitives"
import { Textarea } from "../../../ds/react/textarea"
import { PiedDeLaFiche } from "../pied-de-la-fiche"
import { REFUS_DU_DOCUMENT } from "./phrases"
import { TitreDeLEtape } from "./titre-de-l-etape"

const DEMANDE = "Crée un connecteur personnalisé pour cet outil. Voici l'adresse de sa documentation : "

/** Le document donné par la personne : le nom du fichier, ou « texte collé ». */
type Document = { nom: string; texte: string }

function ChoixDuFichier({ choisir }: { choisir: (fichier: File) => void }) {
  const id = useId()
  return (
    <label htmlFor={id} className="oto-filedrop relative focus-within:ring-2 focus-within:ring-ink">
      <Icon as={UploadSimple} size="md" />
      <span className="text-ink">Choisir le fichier openapi.json</span>
      <span>JSON, 5 Mo au plus</span>
      <input
        id={id}
        type="file"
        accept=".json,application/json"
        className="oto-sr-only"
        onChange={(evenement) => {
          const fichier = evenement.target.files?.[0]
          evenement.target.value = ""
          if (fichier) choisir(fichier)
        }}
      />
    </label>
  )
}

/** Sans document OpenAPI, l'assistant rédige le connecteur : la phrase à lui dire, prête à copier. */
function SansDocument() {
  return (
    <details className="text-sm text-ink">
      <summary className="font-semibold focus-visible:ring-2 focus-visible:ring-ink">Pas de document OpenAPI ?</summary>
      <div className="flex flex-col gap-2 pt-2">
        <p>Demandez à votre assistant de créer le connecteur, en lui donnant la documentation de l&apos;outil :</p>
        <ValeurCopiable valeur={DEMANDE} cible="la demande à votre assistant" />
      </div>
    </details>
  )
}

type EtapeSourceProps = {
  /** Le connecteur dont c'est une nouvelle version ; absent : un connecteur neuf. */
  espace?: string
  titre: string
  annuler: () => void
  proposer: (proposition: PrivateConnectorProposal) => void
}

export function EtapeSource({ espace, titre, annuler, proposer }: EtapeSourceProps) {
  const formulaire = useId()
  const [adresse, setAdresse] = useState("")
  const [document, setDocument] = useState<Document | null>(null)
  const [enCours, setEnCours] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)

  async function choisir(fichier: File) {
    if (fichier.size > OPENAPI_DOCUMENT_BYTES_MAX) return setErreur(REFUS_DU_DOCUMENT.document_too_large)
    setErreur(null)
    setDocument({ nom: fichier.name, texte: await fichier.text() })
  }

  async function lire(evenement: FormEvent) {
    evenement.preventDefault()
    if (enCours) return
    const texte = document?.texte.trim() ? document.texte : null
    if (texte === null && adresse.trim() === "") return setErreur("Donnez l'adresse du document, ou choisissez son fichier.")
    setEnCours(true)
    setErreur(null)
    const source = { ...(texte === null ? { url: adresse.trim() } : { text: texte }), ...(espace ? { namespace: espace } : {}) } satisfies PrivateConnectorSource
    const reponse = await appelerPlateforme<{ proposal: PrivateConnectorProposal }>({ methode: "POST", ressource: "admin/private-connectors/proposal", corps: source })
    setEnCours(false)
    if (reponse.erreur) return setErreur(messageDErreur(reponse.erreur, REFUS_DU_DOCUMENT))
    proposer(reponse.data.proposal)
  }

  return (
    <form id={formulaire} noValidate onSubmit={(evenement) => void lire(evenement)} className="flex flex-col gap-5">
      <TitreDeLEtape etape={1} titre={titre} />
      <Field label="Adresse de la description de l'outil (openapi.json)" hint="Une adresse publique en https://, qui s'ouvre sans se connecter.">
        <Input type="url" inputMode="url" autoComplete="off" spellCheck={false} disabled={document !== null} placeholder="https://api.exemple.fr/openapi.json" value={adresse} onChange={(evenement) => setAdresse(evenement.target.value)} />
      </Field>
      {document ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-ink">
          <span className="min-w-0 break-words">{`Document retenu : ${document.nom}`}</span>
          <Button type="button" size="sm" onClick={() => setDocument(null)}>
            Ne pas l&apos;utiliser
          </Button>
        </div>
      ) : (
        <ChoixDuFichier choisir={(fichier) => void choisir(fichier)} />
      )}
      <details className="text-sm text-ink">
        <summary className="font-semibold focus-visible:ring-2 focus-visible:ring-ink">Coller le texte du document</summary>
        <div className="pt-2">
          <Field label="Texte du document (JSON)">
            <Textarea rows={6} spellCheck={false} className="font-mono" value={document?.nom === "texte collé" ? document.texte : ""} onChange={(evenement) => setDocument(evenement.target.value === "" ? null : { nom: "texte collé", texte: evenement.target.value })} />
          </Field>
        </div>
      </details>
      <SansDocument />
      {/* Montée d'emblée, vide : une région montée avec son message n'est pas annoncée. */}
      <div role="alert">{erreur && <Alert role="presentation" tone="fail" title={erreur} />}</div>
      <PiedDeLaFiche>
        <Button type="button" variant="ghost" disabled={enCours} onClick={annuler}>
          Annuler
        </Button>
        <Button type="submit" form={formulaire} variant="primary" loading={enCours} aria-busy={enCours}>
          {enCours ? "Lecture…" : "Lire la description"}
        </Button>
      </PiedDeLaFiche>
    </form>
  )
}
