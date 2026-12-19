"use client"

// La vue de l'éditeur riche (étape 3, `docs/conception/editeur-de-blocs.md § Éditeur riche`) : un seul document TipTap
// pour toute la page, où l'on lit, sélectionne à travers les blocs, met en forme et écrit au même endroit, sans source
// visible ni bouton « Modifier ». Elle monte la synchronisation de l'étape 2 (`synchronisation.ts`) sur la file de la page :
// chaque transaction lui passe, ⌘S et la sortie de l'éditeur enregistrent, la veille lui est confiée. Elle porte, comme
// l'éditeur actuel, l'indication d'enregistrement, la publication, l'alerte d'un refus et, en attendant leur panneau
// (étape 6), les conflits ouverts, chacun avec ses trois gestes. Chargée par `import()` (`editeur-riche.tsx`) : une page
// lue, ou écrite avec l'éditeur actuel, ne télécharge pas TipTap.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { undo } from "@tiptap/pm/history"
import { EditorContent, useEditor } from "@tiptap/react"
import type { BlockView, NodeKind } from "../../../schemas"
import type { Resultat } from "../../api/resultat"
import { Reader } from "../../ds/react/reader"
import { Button } from "../../ds/react/primitives"
import { useFileDOperations } from "../editeur/file-d-operations"
import { IndicationDEnregistrement } from "../editeur/lignes-d-etat"
import { premiersMots } from "../editeur/modele"
import type { CiblesDesLiens } from "../en-ligne"
import { Publication } from "../publication"
import { EDITEUR_RICHE } from "./libelles"
import { morceauDuTexteColle } from "./collage"
import { documentDesBlocs } from "./document"
import { extensionsDeLaVue, type GestesDeLaVue } from "./extensions-de-la-vue"
import { BulleDuLien } from "./bulle-du-lien"
import { Gouttiere } from "./gouttiere"
import { MenuDeMiseEnForme } from "./menu-de-mise-en-forme"
import { PiedDuDocument } from "./pied-du-document"
import { ListesDeSaisie } from "./saisies-de-la-vue"
import { schemaDuDocument } from "./schema"
import { lireLaPage, SynchronisationDuDocument, type EtatDeLaSynchronisation } from "./synchronisation"
import { ContexteDesLiens, type LiensDeLaVue } from "./vues-de-noeud"

export type VueDuDocumentProps = {
  /** Les blocs servis : ceux du brouillon s'il existe, sinon ceux de la version publiée. */
  blocs: BlockView[]
  prefixeDesPages: string
  referencesRendues?: Readonly<Record<string, ReactNode>>
  genre?: NodeKind
  cibles?: CiblesDesLiens
  liens?: Promise<Resultat<Record<string, unknown>>>
  /** Une page vide dont le titre est écrit : le document prend le focus à l'ouverture (AC-g2 d'E11-S05). */
  focusALOuverture?: boolean
}

/** Dix secondes : le temps de lire l'annonce d'un geste et de l'annuler, comme dans l'éditeur actuel. */
const DUREE_D_ANNONCE_MS = 10_000

const ETAT_VIDE: EtatDeLaSynchronisation = { conflits: [], alerte: null, retenus: [], annonce: null, occupee: false }

/** L'alerte d'un refus (`alerteDuRefus`) : « Réessayer » relance l'écriture refusée, « Recharger » relit la page. */
function AlerteDuRefus({ alerte, relancer }: { alerte: EtatDeLaSynchronisation["alerte"]; relancer: () => void }) {
  if (!alerte) return null
  return (
    <div className="oto-alert" data-tone="fail">
      <div className="oto-alert-body">
        <p key={alerte.message} role="alert" className="oto-alert-title">
          {alerte.message}
        </p>
        <div className="oto-alert-actions flex-wrap items-center">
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

/** Les conflits ouverts, en attendant leur panneau (étape 6) : rien ne part avant leur règlement (HN-E05S08-3). */
function Conflits({ etat, synchronisation }: { etat: EtatDeLaSynchronisation; synchronisation: SynchronisationDuDocument | null }) {
  if (!synchronisation || etat.conflits.length === 0) return null
  return etat.conflits.map((conflit) => {
    const local = synchronisation.local(conflit.id)
    const mots = local ? premiersMots(local) : conflit.servi ? premiersMots(conflit.servi) : ""
    return (
      <div key={conflit.id} className="oto-alert" data-tone="review">
        <div className="oto-alert-body">
          <p role="alert" className="oto-alert-title">
            {conflit.nature === "supprime" ? EDITEUR_RICHE.supprimeDuBloc(mots) : EDITEUR_RICHE.conflitDuBloc(mots)}
          </p>
          <div className="oto-alert-actions flex-wrap items-center">
            {conflit.nature === "supprime" ? (
              <Button variant="primary" size="sm" onClick={() => synchronisation.reinsererMonTexte(conflit.id)}>
                {EDITEUR_RICHE.reinsererMonTexte}
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={() => synchronisation.enregistrerLeTexteFinal(conflit.id)}>
                {EDITEUR_RICHE.garderMonTexte}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => synchronisation.abandonnerMonTexte(conflit.id)}>
              {EDITEUR_RICHE.reprendreLaVersion}
            </Button>
          </div>
        </div>
      </div>
    )
  })
}

export function VueDuDocument(props: VueDuDocumentProps) {
  const { blocs, prefixeDesPages, cibles, genre } = props
  const file = useFileDOperations()
  // La file et les blocs servis du premier rendu : la synchronisation tient ensuite le document, les relectures passent par elle.
  const depart = useRef({ file, blocs })
  const synchronisation = useRef<SynchronisationDuDocument | null>(null)
  // ⌘K : sur une sélection, le champ d'adresse du menu ; sans sélection, la bulle du lien, en écriture.
  const ouvrirLeLien = useRef<(() => void) | null>(null)
  const ecrireLeLien = useRef<(() => void) | null>(null)
  const selectionVide = useRef<() => boolean>(() => true)
  // L'annonce d'un geste sur des blocs (supprimés, déplacés, copiés), dix secondes, « Annuler » quand il se défait.
  const [annonce, setAnnonce] = useState<{ id: number; message: string; annulable: boolean } | null>(null)
  const annoncer = useRef((message: string, annulable: boolean) => setAnnonce((avant) => ({ id: (avant?.id ?? 0) + 1, message, annulable })))
  const [zone, setZone] = useState<HTMLDivElement | null>(null)
  const [gestes] = useState<GestesDeLaVue>(() => ({
    enregistrer: () => synchronisation.current?.enregistrer(),
    annoncer: (message, annulable = false) => annoncer.current(message, annulable),
    ouvrirLeLien: () => (selectionVide.current() ? ecrireLeLien.current?.() : ouvrirLeLien.current?.()),
    clavier: { current: null },
  }))
  const [extensions] = useState(() => extensionsDeLaVue({ ...gestes, prefixe: prefixeDesPages, cibles }))
  const editor = useEditor({
    extensions,
    content: documentDesBlocs(depart.current.blocs, schemaDuDocument()).toJSON(),
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    autofocus: props.focusALOuverture ? "end" : false,
    editorProps: {
      attributes: { class: "oto-editeur-riche-texte", role: "textbox", "aria-multiline": "true", "aria-label": EDITEUR_RICHE.document },
      // Sans HTML, le texte collé se lit en markdown d'oto (`collage.ts`) ; un HTML se lit par le schéma.
      clipboardTextParser: (texte, _contexte, _brut, vue) => morceauDuTexteColle(texte, vue.state.schema),
    },
    // La sortie de l'éditeur enregistre, comme la sortie d'un champ (HN-E05S08-1).
    onBlur: () => synchronisation.current?.enregistrer(),
  })
  const [etat, setEtat] = useState<EtatDeLaSynchronisation>(ETAT_VIDE)
  const idDeLAnnonce = annonce?.id
  useEffect(() => {
    if (idDeLAnnonce === undefined) return
    const minuteur = setTimeout(() => setAnnonce(null), DUREE_D_ANNONCE_MS)
    return () => clearTimeout(minuteur)
  }, [idDeLAnnonce])

  useEffect(() => {
    if (!editor) return
    const { file: laFile, blocs: servis } = depart.current
    const une = new SynchronisationDuDocument({
      vue: {
        get state() {
          return editor.state
        },
        dispatch: (tr) => editor.view.dispatch(tr),
      },
      file: laFile,
      lire: () => lireLaPage(laFile.chemin),
      servis,
    })
    synchronisation.current = une
    selectionVide.current = () => editor.state.selection.empty
    const apres = ({ transaction }: { transaction: Parameters<SynchronisationDuDocument["apresTransaction"]>[0] }) => une.apresTransaction(transaction)
    editor.on("transaction", apres)
    const desabonner = une.abonner(() => setEtat(une.lire()))
    setEtat(une.lire())
    return () => {
      editor.off("transaction", apres)
      desabonner()
      une.detruire()
      if (synchronisation.current === une) synchronisation.current = null
    }
  }, [editor])

  const liens = useMemo<LiensDeLaVue>(() => ({ prefixe: prefixeDesPages, cibles, lecture: props.liens, referencesRendues: props.referencesRendues }), [prefixeDesPages, cibles, props.liens, props.referencesRendues])
  return (
    <ContexteDesLiens.Provider value={liens}>
      <Reader data-reading="blocs" className="oto-editeur-riche">
        <IndicationDEnregistrement />
        <div className="oto-editor-status">
          <Publication genre={genre} blocs={blocs} />
          <AlerteDuRefus alerte={etat.alerte} relancer={() => synchronisation.current?.relancer()} />
          <Conflits etat={etat} synchronisation={synchronisation.current} />
          {etat.retenus.map((retenu) => (
            <p key={retenu.rang} role="alert" className="oto-field-error">
              {retenu.message}
            </p>
          ))}
        </div>
        <div ref={setZone} className="oto-editeur-zone">
          <EditorContent editor={editor} />
          {editor && <PiedDuDocument editor={editor} />}
          {editor && <Gouttiere editor={editor} zone={zone} annoncer={(message) => gestes.annoncer(message, true)} />}
        </div>
        {editor && <MenuDeMiseEnForme editor={editor} ouvrirLeLien={ouvrirLeLien} />}
        {editor && <ListesDeSaisie editor={editor} clavier={gestes.clavier} />}
        {editor && <BulleDuLien editor={editor} prefixe={prefixeDesPages} ecrire={ecrireLeLien} />}
        <p role="status" className="oto-caption flex min-h-5 flex-wrap items-center gap-2">
          {annonce?.message ?? etat.annonce?.message}
          {annonce?.annulable && editor && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                undo(editor.state, editor.view.dispatch)
                setAnnonce(null)
                editor.view.focus()
              }}
            >
              Annuler
            </Button>
          )}
        </p>
      </Reader>
    </ContexteDesLiens.Provider>
  )
}
