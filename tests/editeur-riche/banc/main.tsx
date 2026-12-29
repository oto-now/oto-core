// Le banc de l'éditeur riche : le vrai éditeur (`EcranDeNoeud` n'y est pas, seulement son corps et sa file), monté sur
// une page d'exemple, avec le service simulé en mémoire (`service-simule.ts`). Il sert à l'essayer à la main
// (`pnpm demo:editeur`, ordinateur ou téléphone sur le réseau local) et aux specs Playwright de l'éditeur. À côté de la
// page, repliables : le markdown stocké de chaque bloc, tel que le service le tient, et le journal des écritures.
import { StrictMode, useState, useSyncExternalStore } from "react"
import { createRoot } from "react-dom/client"
import type { ReactNode } from "react"
import type { Editor } from "@tiptap/core"
import { FournisseurDeCommentaires } from "../../../packages/plateforme/ui/noeud/commentaires/fournisseur-de-commentaires"
import { ColonnesDuNoeud } from "../../../packages/plateforme/ui/noeud/colonnes-du-noeud"
import { CorpsDuNoeud } from "../../../packages/plateforme/ui/noeud/corps-du-noeud"
import { FournisseurDHistorique } from "../../../packages/plateforme/ui/noeud/historique-du-noeud"
import { FileDOperations, useFileDOperations } from "../../../packages/plateforme/ui/noeud/editeur/file-d-operations"
import { VeilleDeLaPage } from "../../../packages/plateforme/ui/noeud/veille-de-la-page"
import { ContexteDeRafraichissement } from "../../../packages/plateforme/ui/hote/rafraichir"
import type { BlocDExemple } from "./page-d-exemple"
import { CHEMIN_DE_LA_PAGE, ServiceSimule } from "./service-simule"
import "./banc.css"

/** `?editeur=actuel` : la même page dans l'éditeur actuel, pour comparer les deux. */
const EDITEUR_ACTUEL = new URLSearchParams(window.location.search).get("editeur") === "actuel"

// Une spec peut servir sa propre page : ses blocs, posés avant le chargement du banc (`ouvrir-sans-ecrire.spec.ts`).
const service = new ServiceSimule((window as { blocsDuBanc?: BlocDExemple[] }).blocsDuBanc)
service.brancher()
// Les specs lisent le service : les blocs stockés et le journal.
Object.assign(window, { banc: service })

/** L'`id` du bloc qui tient le curseur, lu dans l'éditeur (TipTap le pose sur sa racine). */
function blocDuCurseur(): string | null {
  const racine = document.querySelector<HTMLElement & { editor?: Editor }>(".oto-editeur-riche-texte")
  const editeur = racine?.editor
  if (!editeur) return null
  const { $from } = editeur.state.selection
  const id: unknown = $from.depth >= 1 ? $from.node(1).attrs.id : null
  return typeof id === "string" ? id : null
}

function useService() {
  return useSyncExternalStore(
    (abonne) => service.abonner(abonne),
    () => service.journal,
  )
}

/** Les deux écritures venues d'ailleurs : la veille de la page, confiée à l'éditeur, les relit comme celles d'un assistant. */
function GestesDeLAssistant() {
  const file = useFileDOperations()
  const [message, setMessage] = useState("")
  const ecrire = (surLeCurseur: boolean) => {
    const id = surLeCurseur ? blocDuCurseur() : undefined
    if (surLeCurseur && !id) return setMessage("Placez d'abord le curseur dans un bloc déjà enregistré.")
    const ecrit = service.ecrireCommeLAssistant(id ?? undefined)
    setMessage(ecrit ? "L'assistant a écrit et publié : la veille relit la page." : "L'écriture de l'assistant a été refusée.")
    file.veilleConfiee()?.()
  }
  return (
    <div className="banc-gestes">
      <button type="button" className="banc-bouton" onMouseDown={(evenement) => evenement.preventDefault()} onClick={() => ecrire(false)}>
        Simuler une écriture de l&apos;assistant
      </button>
      <button type="button" className="banc-bouton" onMouseDown={(evenement) => evenement.preventDefault()} onClick={() => ecrire(true)}>
        … sur le bloc du curseur
      </button>
      <p role="status" className="banc-message">
        {message}
      </p>
    </div>
  )
}

function Stockage() {
  const journal = useService()
  return (
    <aside className="banc-panneau">
      <details>
        <summary>Markdown stocké, bloc par bloc ({service.blocs.length} blocs, révision publiée {service.revision}{service.tampon ? ", brouillon ouvert" : ""})</summary>
        <ol className="banc-blocs" data-testid="stockage">
          {service.blocs.map((bloc) => (
            <li key={bloc.id} data-bloc={bloc.id}>
              <span className="banc-type">
                {bloc.type} · r{bloc.revision}
              </span>
              <pre>{bloc.text ?? JSON.stringify(bloc.data, null, 1)}</pre>
            </li>
          ))}
        </ol>
      </details>
      <details>
        <summary>Journal des écritures ({journal.length})</summary>
        <ol className="banc-journal">
          {journal.map((ecriture) => (
            <li key={ecriture.numero}>
              <span className="banc-type">
                {ecriture.quand} · {ecriture.par} · {ecriture.publier ? "publication" : `${ecriture.ops.length} opération(s)`}
                {ecriture.refus ? ` · refusée (${ecriture.refus})` : ""}
              </span>
              <pre>{ecriture.ops.map((op) => `${op.op} ${op.block?.slice(-4) ?? ""}${op.input ? ` ${op.input.type} ${op.input.text ?? JSON.stringify(op.input.data)}` : ""}`).join("\n")}</pre>
            </li>
          ))}
        </ol>
      </details>
    </aside>
  )
}

/** Le lien de l'hôte : une ancre, le banc n'a pas de routeur. */
const Lien = ({ href, className, children }: { href: string; className?: string; children: ReactNode }) => (
  <a href={href} className={className}>
    {children}
  </a>
)

function Banc() {
  const vue = service.vue()
  return (
    <ContexteDeRafraichissement.Provider value={() => {}}>
      <div className="oto min-h-dvh bg-desk text-ink banc">
        <FileDOperations chemin={CHEMIN_DE_LA_PAGE} revisionPubliee={vue.revision} tampon={vue.draft?.draftStamp ?? null}>
          {/* Le contenu de l'écran d'un nœud (`Content`, `.oto-content`) : l'en-tête et le texte dans la colonne de lecture,
              la piste des commentaires à droite, comme dans l'application ; le texte ne cède rien quand l'encart s'ouvre. */}
          <main className="oto-content banc-contenu">
            <header className="oto-content-max banc-entete" data-width="document">
              <p className="banc-fil">
                Banc de l&apos;éditeur riche · service simulé en mémoire ·{" "}
                <a className="oto-link" href={EDITEUR_ACTUEL ? "?" : "?editeur=actuel"}>
                  {EDITEUR_ACTUEL ? "revenir à l'éditeur riche" : "comparer avec l'éditeur actuel"}
                </a>
              </p>
              <h1>{vue.title}</h1>
              <p className="banc-resume">{vue.summary}</p>
              <GestesDeLAssistant />
              <VeilleDeLaPage chemin={CHEMIN_DE_LA_PAGE} revision={vue.revision} />
            </header>
            {/* Les commentaires et l'historique de la page, comme dans l'écran d'un nœud : les gestes d'un bloc, à sa droite. */}
            <FournisseurDeCommentaires chemin={CHEMIN_DE_LA_PAGE} revision={vue.revision} blocsPublies={vue.blocks.map((bloc) => bloc.id)}>
              <FournisseurDHistorique noeud={{ chemin: CHEMIN_DE_LA_PAGE, titre: vue.title }}>
                <ColonnesDuNoeud mesure="document">
                  <CorpsDuNoeud vue={vue} niveauDEcriture={2} titre={vue.title} versionPubliee={false} Lien={Lien} hrefDuChemin={(chemin) => `#/n/${chemin}`} prefixeDesPages="#/n/" editeurRiche={!EDITEUR_ACTUEL} />
                </ColonnesDuNoeud>
              </FournisseurDHistorique>
            </FournisseurDeCommentaires>
          </main>
          <Stockage />
        </FileDOperations>
      </div>
    </ContexteDeRafraichissement.Provider>
  )
}

const racine = document.getElementById("banc")
if (racine) {
  createRoot(racine).render(
    <StrictMode>
      <Banc />
    </StrictMode>,
  )
}
