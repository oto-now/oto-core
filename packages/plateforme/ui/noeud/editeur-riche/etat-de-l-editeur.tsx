"use client"

// Les lignes d'état de l'éditeur riche, au-dessus du document (étape 6), comme dans l'éditeur actuel : l'alerte d'un refus
// (« Réessayer », « Recharger la page », « Copier mon texte »), le panneau de conflit de chaque bloc changé ou supprimé
// ailleurs (`ConflitDeBloc` : votre texte, la version enregistrée, le texte final, ses trois gestes), et le message d'un
// bloc que le contrôle retient, avec « Annuler les modifications du bloc ».
import { useSyncExternalStore } from "react"
import type { Editor } from "@tiptap/core"
import type { BlockView } from "../../../schemas"
import { Button } from "../../ds/react/primitives"
import { CopieDuTexte } from "../copie-du-texte"
import { ConflitDeBloc } from "../editeur/conflit-de-bloc"
import { ContexteDesGestes, type Gestes } from "../editeur/gestes"
import { texteDe } from "../editeur/modele"
import { EDITEUR } from "../libelles"
import { positionDuBloc } from "./gestes-des-blocs"
import type { EtatDeLaSynchronisation, SynchronisationDuDocument } from "./synchronisation"

type EtatProps = {
  /** « Annuler les modifications du bloc » : la version enregistrée du bloc de ce rang reprend sa place. */
  annulerLesModifications: (rang: number) => void
  etat: EtatDeLaSynchronisation
  synchronisation: SynchronisationDuDocument | null
  /** Les gestes des blocs composés, auxquels un conflit ajoute les siens. */
  gestes: Gestes
  /** Le texte de la page en markdown, pour « Copier mon texte » : rien d'écrit ne se perd. */
  texteDeLaPage: () => string
}

/** L'alerte d'un refus (`alerteDuRefus`) : « Réessayer » relance l'écriture refusée, « Recharger » relit la page. */
function AlerteDuRefus({ alerte, relancer, texteDeLaPage }: { alerte: EtatDeLaSynchronisation["alerte"]; relancer: () => void; texteDeLaPage: () => string }) {
  if (!alerte) return null
  return (
    <div className="oto-alert" data-tone="fail">
      <div className="oto-alert-body">
        <p key={alerte.message} role="alert" className="oto-alert-title">
          {alerte.message}
        </p>
        <div className="oto-alert-actions flex-wrap items-center">
          {alerte.copier && <CopieDuTexte texte={texteDeLaPage()} />}
          {alerte.reessayer && (
            <Button variant="secondary" size="sm" onClick={relancer}>
              Réessayer
            </Button>
          )}
          {alerte.recharger && (
            <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
              Recharger la page
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Le panneau de conflit de l'éditeur actuel, ses trois gestes rendus à la synchronisation pour ce bloc. */
function PanneauDeConflit({ conflit, numero, synchronisation, gestes }: { conflit: EtatDeLaSynchronisation["conflits"][number]; numero: number; synchronisation: SynchronisationDuDocument; gestes: Gestes }) {
  // Le texte du document à chaque frappe : la personne lit ce qu'« Abandonner mon texte » jettera. Seul ce panneau se redessine.
  const lireLeTexte = () => {
    const local = synchronisation.local(conflit.id)
    return local ? texteDe(local) : ""
  }
  const texte = useSyncExternalStore(synchronisation.suivreLesTextes, lireLeTexte, lireLeTexte)
  const propres: Partial<Gestes> = {
    enregistrerLeTexteFinal: (texte) => synchronisation.enregistrerLeTexteFinal(conflit.id, texte),
    reinsererMonTexte: () => synchronisation.reinsererMonTexte(conflit.id),
    abandonnerMonTexte: () => synchronisation.abandonnerMonTexte(conflit.id),
  }
  const duConflit = new Proxy(gestes, { get: (cible, nom: string) => propres[nom as keyof Gestes] ?? cible[nom as keyof Gestes] })
  // La version enregistrée, lue comme l'éditeur actuel lit un bloc servi (`texteDe`) : seuls son type, son texte et ses données comptent.
  const version = conflit.servi ? ({ ...conflit.servi, ref: conflit.servi.ref ?? "", position: 0, provenance: {} } as BlockView) : null
  return (
    <ContexteDesGestes.Provider value={duConflit}>
      <ConflitDeBloc conflit={{ cle: conflit.id, nature: conflit.nature, texte, version, encore: conflit.encore, annonce: numero, erreur: null, envoi: false }} />
    </ContexteDesGestes.Provider>
  )
}

export function EtatDeLEditeur({ etat, synchronisation, gestes, texteDeLaPage, annulerLesModifications }: EtatProps) {
  if (!synchronisation) return null
  return (
    <>
      <AlerteDuRefus alerte={etat.alerte} relancer={() => synchronisation.relancer()} texteDeLaPage={texteDeLaPage} />
      {etat.conflits.map((conflit, numero) => (
        <PanneauDeConflit key={conflit.id} conflit={conflit} numero={numero} synchronisation={synchronisation} gestes={gestes} />
      ))}
      {etat.retenus.map((retenu) => (
        <div key={retenu.rang} className="flex flex-wrap items-center gap-2">
          <p role="alert" className="oto-field-error">
            {retenu.message}
          </p>
          <Button variant="ghost" size="sm" onClick={() => annulerLesModifications(retenu.rang)}>
            {EDITEUR.annulerLesModifications}
          </Button>
        </div>
      ))}
    </>
  )
}

/** La version enregistrée du bloc de rang `rang` reprend sa place ; un bloc neuf s'en va ; dans l'historique, comme un geste. */
export function annulerLesModifications(editor: Editor, synchronisation: SynchronisationDuDocument | null, rang: number): void {
  const { doc } = editor.state
  if (!synchronisation || rang >= doc.childCount) return
  const noeud = doc.child(rang)
  const id: unknown = noeud.attrs.id
  const tenu = typeof id === "string" ? synchronisation.noeudTenu(id) : null
  const debut = positionDuBloc(doc, rang)
  const fin = debut + noeud.nodeSize
  const tr = editor.state.tr
  if (tenu) tr.replaceWith(debut, fin, tenu)
  else if (doc.childCount === 1) tr.replaceWith(debut, fin, editor.schema.nodes.paragraph.create())
  else tr.delete(debut, fin)
  editor.view.dispatch(tr)
}
