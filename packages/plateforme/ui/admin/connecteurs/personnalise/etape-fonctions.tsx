"use client"

// Deuxième étape de « Connecteur personnalisé » : ce que le document propose, à relire. L'outil et sa connexion, puis les
// fonctions en groupes : celles déjà servies, les lectures, cochées d'office, les écritures, jamais ; enfin les opérations
// écartées, chacune avec sa raison. Les problèmes du contrôle à blanc reviennent ici, à leur place. Sans cette étape, un
// document écrit par un tiers donnerait à l'assistant des droits que personne n'a choisis.
import { useState, type Dispatch, type ReactNode } from "react"
import { MagnifyingGlass } from "@phosphor-icons/react/dist/csr/MagnifyingGlass"
import { Icon } from "../../../ds/react/icon"
import { InputAffix } from "../../../ds/react/input-affix"
import { Alert, Button } from "../../../ds/react/primitives"
import { PiedDeLaFiche } from "../pied-de-la-fiche"
import { demandeLesConditions, nombreDeProblemes, type Brouillon, type FonctionDuBrouillon, type GesteDuBrouillon } from "./brouillon"
import { CarteDeFonction } from "./carte-de-fonction"
import { ConnexionProposee } from "./connexion-proposee"
import { compte, raisonDeLEcart } from "./phrases"
import { Problemes } from "./problemes"
import { TitreDeLEtape } from "./titre-de-l-etape"

type Agir = Dispatch<GesteDuBrouillon>

type Groupe = { titre: string; aide: string; est: (fonction: FonctionDuBrouillon) => boolean }

/** Le groupe d'une fonction suit la classe du document : la changer ne déplace pas sa carte. */
const GROUPES: readonly Groupe[] = [
  { titre: "Déjà servies", aide: "Cochées d'office. Décochée, une fonction ne sera plus servie.", est: ({ proposee }) => proposee.state !== "new" },
  { titre: "Lectures", aide: "Cochées d'office : elles ne changent rien dans l'outil. Vérifiez que chacune ne fait que lire.", est: ({ proposee }) => proposee.state === "new" && proposee.definition.class === "read" },
  { titre: "Écritures", aide: "Décochées d'office : elles changent quelque chose dans l'outil. Cochez celles que l'assistant pourra faire.", est: ({ proposee }) => proposee.state === "new" && proposee.definition.class !== "read" },
]

const cherchee = ({ nom, description }: FonctionDuBrouillon, q: string) => `${nom} ${description}`.toLowerCase().includes(q.trim().toLowerCase())

function GroupeDeFonctions({ groupe, fonctions, q, agir }: { groupe: Groupe; fonctions: FonctionDuBrouillon[]; q: string; agir: Agir }) {
  const siennes = fonctions.filter(groupe.est)
  if (siennes.length === 0) return null
  const cochees = siennes.filter(({ cochee }) => cochee)
  // Les deux gestes ne portent que sur ce que la recherche montre.
  const montrees = siennes.filter((fonction) => cherchee(fonction, q))
  const gestes = [
    { mot: "Tout cocher", cochee: true, visees: montrees.filter(({ cochee }) => !cochee) },
    { mot: "Tout décocher", cochee: false, visees: montrees.filter(({ cochee }) => cochee) },
  ].filter(({ visees }) => visees.length > 0)
  const portee = montrees.length < siennes.length ? ` (${compte(montrees.length, "affichée")})` : ""
  return (
    <section aria-label={groupe.titre} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h5 className="font-semibold text-ink">{`${groupe.titre} · ${compte(cochees.length, "cochée")} sur ${siennes.length}`}</h5>
        <span className="flex flex-wrap gap-3">
          {gestes.map(({ mot, cochee, visees }) => (
            <Button key={mot} type="button" variant="link" size="sm" aria-label={`${mot} : ${groupe.titre}${portee}`} onClick={() => agir({ geste: "cocher", rangs: visees.map(({ rang }) => rang), cochee })}>
              {`${mot}${portee}`}
            </Button>
          ))}
        </span>
      </div>
      <p className="oto-caption">{groupe.aide}</p>
      <ul className="flex flex-col gap-2">
        {montrees.map((fonction) => (
          <CarteDeFonction key={fonction.rang} fonction={fonction} agir={agir} />
        ))}
      </ul>
    </section>
  )
}

function Ecartees({ ecartees, enTout }: { ecartees: Brouillon["ecartees"]; enTout: number }) {
  if (enTout === 0) return null
  return (
    <details className="text-sm text-ink">
      <summary className="font-semibold focus-visible:ring-2 focus-visible:ring-ink">{enTout > 1 ? `${enTout} opérations du document ne sont pas proposées` : "Une opération du document n'est pas proposée"}</summary>
      <ul className="flex flex-col gap-2 pt-2">
        {ecartees.map(({ method, path, code }) => (
          <li key={`${method} ${path} ${code}`} className="flex flex-col">
            <span className="break-all font-mono">{`${method === "*" ? "" : `${method} `}${path}`}</span>
            <span className="oto-caption">{raisonDeLEcart(code)}</span>
          </li>
        ))}
        {enTout > ecartees.length && <li className="oto-caption">{`Et ${enTout - ecartees.length} autres.`}</li>}
      </ul>
    </details>
  )
}

/** Les problèmes qu'aucun champ de la connexion ne montre déjà. */
const SOUS_UN_CHAMP = /^connector\.(?:label|name|namespace|base_url|terms|auth(?:$|\.(?:kind|name|token_url|authorize_url|identity)))/

/** Un même problème sous un champ d'une façon de se connecter qui ne l'affiche pas resterait muet : il se dit alors ici. */
function problemesSansChamp(brouillon: Brouillon) {
  const { problemes, auth } = brouillon
  const sansConditions = !demandeLesConditions(brouillon)
  const caches = auth.kind === "api_key" ? /^connector\.auth\.(?:token_url|authorize_url|identity)/ : auth.kind === "oauth2_user" ? /^connector\.auth\.name/ : auth.kind === "oauth2_client_credentials" ? /^connector\.auth\.(?:name|authorize_url|identity)/ : /^connector\.auth\../
  return problemes.filter(({ path }) => !SOUS_UN_CHAMP.test(path) || caches.test(path) || (sansConditions && path.startsWith("connector.terms")))
}

type EtapeFonctionsProps = {
  brouillon: Brouillon
  agir: Agir
  retour: () => void
  controler: () => void
  enCours: boolean
  /** Combien de contrôles ont rendu des problèmes : au suivant, leur nombre se dit en tête, où le focus revient. */
  controles: number
  /** Le refus d'un contrôle, dans le pied de l'étape. */
  erreur: ReactNode
}

export function EtapeFonctions({ brouillon, agir, retour, controler, enCours, controles, erreur }: EtapeFonctionsProps) {
  const [q, setQ] = useState("")
  const { fonctions, libelle, ecartees, ecarteesEnTout } = brouillon
  const cochees = fonctions.filter(({ cochee }) => cochee).length
  const restants = nombreDeProblemes(brouillon)
  return (
    <div className="flex flex-col gap-6">
      <TitreDeLEtape key={controles} etape={2} titre={`${libelle || "L'outil"} : choisir les fonctions`} />
      <div role="alert">
        {controles > 0 && restants > 0 && (
          <Alert role="presentation" tone="review" title={`${compte(restants, "point")} à corriger avant d'enregistrer.`}>
            Chacun est dit à sa place, ci-dessous. Rien n&apos;est encore enregistré.
          </Alert>
        )}
      </div>
      <ConnexionProposee brouillon={brouillon} agir={agir} />
      <Problemes problemes={problemesSansChamp(brouillon)} titre="À corriger" />
      <section aria-labelledby="fonctions-proposees" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h4 id="fonctions-proposees" className="oto-section-title">
            Ce que l&apos;assistant pourra faire
          </h4>
          <p className="oto-caption">{`${compte(fonctions.length, "fonction proposée", "fonctions proposées")}, ${compte(cochees, "cochée")}. 100 au plus par connecteur. Relisez le nom, la description, et si la fonction lit ou écrit.`}</p>
          <p className="oto-caption">Tous les membres de l&apos;organisation pourront lire cette définition, exemples compris : n&apos;y laissez rien de confidentiel.</p>
        </div>
        <InputAffix type="search" aria-label="Rechercher une fonction" placeholder="Rechercher une fonction…" start={<Icon as={MagnifyingGlass} size="sm" />} value={q} onChange={(evenement) => setQ(evenement.target.value)} />
        {GROUPES.map((groupe) => (
          <GroupeDeFonctions key={groupe.titre} groupe={groupe} fonctions={fonctions} q={q} agir={agir} />
        ))}
        <Ecartees ecartees={ecartees} enTout={ecarteesEnTout} />
      </section>
      {erreur}
      <PiedDeLaFiche>
        <Button type="button" variant="ghost" disabled={enCours} onClick={retour}>
          Retour
        </Button>
        <Button type="button" variant="primary" loading={enCours} aria-busy={enCours} onClick={controler}>
          {enCours ? "Contrôle…" : "Contrôler"}
        </Button>
      </PiedDeLaFiche>
    </div>
  )
}
