"use client"

// Les connecteurs personnalisés de l'organisation, sur l'écran Connecteurs, pour l'équipe plateforme seule : une ligne par
// connecteur, et sa fiche dans une fenêtre, avec ses fonctions, ses versions et l'import d'une nouvelle version. La page ne
// passe cette liste qu'à l'équipe plateforme (`platformPrivateConnectors`), et chaque porte le redécide. Rien ne se retire
// d'ici : un retrait passe par l'administration. Sans ce module, un connecteur créé à l'écran n'y serait plus modifiable.
import { useState, type ComponentProps } from "react"
import type { PrivateConnectorChanges, PrivateConnectorSheet, PrivateConnectorSummary } from "../../../../schemas"
import { appelerPlateforme } from "../../../api/client"
import { messageDErreur } from "../../../api/messages"
import { Dialog } from "../../../ds/react/dialog"
import { Alert, Badge, Button } from "../../../ds/react/primitives"
import { dateLisible } from "../../../format/dates"
import { useRafraichir } from "../../../hote/rafraichir"
import { Ilot } from "../../ilot"
import { PiedDeLaFiche, PlaceDuPied } from "../pied-de-la-fiche"
import { Section } from "../section-du-detail"
import { useAbandon } from "./abandon"
import { SuiteDeLEnregistrement, type Ecrit } from "./etape-branchement"
import { ParcoursPersonnalise } from "./parcours"
import { compte, libelleDeLaClasse } from "./phrases"
import { Versions } from "./versions"

const ANCRE = "connecteurs-personnalises"

type Fonction = PrivateConnectorSheet["servedFunctions"][number]

function FonctionServie({ fonction: { name, description, class: classe, method, path } }: { fonction: Fonction }) {
  return (
    <li className="flex flex-col gap-1 text-sm">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="break-all font-mono font-semibold text-ink">{name}</span>
        <Badge tone={classe === "read" ? "idle" : "review"}>{libelleDeLaClasse(classe)}</Badge>
      </span>
      <span className="break-words text-ink">{description}</span>
      <span className="oto-caption break-all font-mono">{`${method} ${path}`}</span>
    </li>
  )
}

type Contenu = { vue: "fiche"; fiche: PrivateConnectorSheet } | { vue: "import"; fiche: PrivateConnectorSheet } | { vue: "repris"; ecrit: Ecrit; application: PrivateConnectorChanges["application"] }

type ContenuProps = { contenu: Contenu; montrer: (contenu: Contenu) => void; fermer: () => void; occuper: (occupe: boolean) => void; garder: (brouillon: boolean) => void }

function ContenuDeLaFiche({ contenu, montrer, fermer, occuper, garder }: ContenuProps) {
  const rafraichir = useRafraichir()
  if (contenu.vue === "import") return <ParcoursPersonnalise existant={contenu.fiche} fermer={fermer} occuper={occuper} garder={garder} />
  if (contenu.vue === "repris") {
    return (
      <>
        <SuiteDeLEnregistrement ecrit={contenu.ecrit} application={contenu.application} />
        <PiedDeLaFiche>
          <Button type="button" variant="primary" autoFocus onClick={fermer}>
            Fermer
          </Button>
        </PiedDeLaFiche>
      </>
    )
  }
  const { fiche } = contenu
  const repris: ComponentProps<typeof Versions>["repris"] = (ecrit, application) => {
    montrer({ vue: "repris", ecrit, application })
    rafraichir()
  }
  return (
    <Versions fiche={fiche} occuper={occuper} repris={repris}>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-semibold text-ink">Adresse de l&apos;outil</dt>
          <dd className="break-all">{fiche.baseUrl}</dd>
        </div>
        <div>
          <dt className="font-semibold text-ink">Nom technique</dt>
          <dd className="break-all font-mono">{fiche.namespace}</dd>
        </div>
      </dl>
      {fiche.removedAt && <Alert tone="review" title="Ce connecteur est retiré : il n'est plus servi. Revenir à une version, ou en importer une, le rouvre." />}
      <Section titre={`Fonctions · ${fiche.servedFunctions.length}`}>
        <ul className="flex flex-col gap-4">
          {fiche.servedFunctions.map((fonction) => (
            <FonctionServie key={fonction.name} fonction={fonction} />
          ))}
        </ul>
      </Section>
      <PiedDeLaFiche>
        <Button type="button" variant="ghost" onClick={fermer}>
          Fermer
        </Button>
        <Button type="button" variant="primary" onClick={() => montrer({ vue: "import", fiche })}>
          Importer une nouvelle version
        </Button>
      </PiedDeLaFiche>
    </Versions>
  )
}

type LignesProps = { connecteurs: PrivateConnectorSummary[]; lecture: string | null; ouvrir: (connecteur: PrivateConnectorSummary) => void }

function Lignes({ connecteurs, lecture, ouvrir }: LignesProps) {
  return (
    <ul className="flex flex-col gap-2">
      {connecteurs.map((connecteur) => {
        const { key, label, version, functions, savedAt, removedAt } = connecteur
        return (
          <li key={key} className="flex min-h-11 flex-wrap items-center justify-between gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="break-words font-semibold text-ink">{label}</span>
              <span className="oto-caption">{[removedAt ? `Retiré le ${dateLisible(removedAt)}` : `Version ${version}, servie depuis le ${dateLisible(savedAt)}`, compte(functions, "fonction")].join(" · ")}</span>
            </span>
            <Button type="button" size="sm" loading={lecture === key} disabled={lecture !== null} aria-label={`Gérer ${label}`} onClick={() => ouvrir(connecteur)}>
              Gérer
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

export function ConnecteursPersonnalises({ connecteurs }: { connecteurs: PrivateConnectorSummary[] }) {
  const [lecture, setLecture] = useState<string | null>(null)
  const [contenu, setContenu] = useState<Contenu | null>(null)
  const [retenu, setRetenu] = useState(false)
  const [refus, setRefus] = useState<string | null>(null)
  const abandon = useAbandon(() => setContenu(null), retenu)

  async function ouvrir({ key, namespace }: PrivateConnectorSummary) {
    setLecture(key)
    setRefus(null)
    const reponse = await appelerPlateforme<{ connector: PrivateConnectorSheet }>({ methode: "GET", ressource: `admin/private-connectors/${encodeURIComponent(namespace)}` })
    setLecture(null)
    if (reponse.erreur) return setRefus(messageDErreur(reponse.erreur))
    setContenu({ vue: "fiche", fiche: reponse.data.connector })
  }

  return (
    <Ilot id={ANCRE} titre="Connecteurs personnalisés" compte="Équipe plateforme">
      <div className="flex flex-col gap-3">
        <div role="alert">{refus && <Alert role="presentation" tone="fail" title={refus} />}</div>
        <Lignes connecteurs={connecteurs} lecture={lecture} ouvrir={(connecteur) => void ouvrir(connecteur)} />
      </div>
      {contenu && (
        <Dialog open onClose={abandon.quitter} retenu={retenu} title={contenu.vue === "repris" ? contenu.ecrit.connector.label : contenu.fiche.label} size="lg" footer={<PlaceDuPied />}>
          <ContenuDeLaFiche contenu={contenu} montrer={setContenu} fermer={abandon.quitter} occuper={setRetenu} garder={abandon.garder} />
        </Dialog>
      )}
      {abandon.question}
    </Ilot>
  )
}
