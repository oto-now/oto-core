"use client"

// La vue de l'éditeur riche (étape 3, `docs/conception/editeur-de-blocs.md § Éditeur riche`) : un seul document TipTap
// pour toute la page, où l'on lit, sélectionne à travers les blocs, met en forme et écrit au même endroit, sans source
// visible ni bouton « Modifier ». Elle monte la synchronisation de l'étape 2 (`synchronisation.ts`) sur la file de la page :
// chaque transaction lui passe, ⌘S et la sortie de l'éditeur enregistrent, la veille lui est confiée. Elle porte, comme
// l'éditeur actuel, l'indication d'enregistrement, la publication, l'alerte d'un refus et, en attendant leur panneau
// (étape 6), les conflits ouverts, chacun avec ses trois gestes. Chargée par `import()` (`editeur-riche.tsx`) : une page
// lue, ou écrite avec l'éditeur actuel, ne télécharge pas TipTap. Comme la zone des blocs de l'éditeur actuel
// (`editeur-de-blocs.tsx`), la zone du document est nommée, par le nombre de blocs sélectionnés quand il y en a, que dit
// aussi une région vivante ; elle porte un anneau quand le focus est sur une sélection de blocs (`editeur-riche.css`).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { undo } from "@tiptap/pm/history"
import type { Editor } from "@tiptap/core"
import { EditorContent, useEditor } from "@tiptap/react"
import type { BlockView, NodeKind } from "../../../schemas"
import type { Resultat } from "../../api/resultat"
import { Reader } from "../../ds/react/reader"
import { Button } from "../../ds/react/primitives"
import { rangSous, useDepotSurLaPage } from "../editeur/depot-sur-la-page"
import { useFileDOperations } from "../editeur/file-d-operations"
import { IndicationDEnregistrement } from "../editeur/lignes-d-etat"
import type { CiblesDesLiens } from "../en-ligne"
import { SELECTION } from "../libelles"
import { Publication } from "../publication"
import { EDITEUR_RICHE } from "./libelles"
import { useAnnulerHorsDuTexte } from "./annuler-hors-du-texte"
import { morceauDuTexteColle } from "./collage"
import { documentDesBlocs } from "./document"
import { extensionsDeLaVue, type GestesDeLaVue } from "./extensions-de-la-vue"
import { useBlocCommente } from "./bloc-commente"
import { BulleDuLien } from "./bulle-du-lien"
import { FournisseurDesBlocsComposes, gestesDesBlocsComposes, RegistreDesAtomes } from "./blocs-composes"
import { convertisseur } from "./conversion-en-tableau"
import { useFichiersEtCadres } from "./fichiers-et-cadres"
import { annulerLesModifications, EtatDeLEditeur } from "./etat-de-l-editeur"
import { markdownDes } from "./gestes-des-blocs"
import { Gouttiere } from "./gouttiere"
import { MenuDeMiseEnForme } from "./menu-de-mise-en-forme"
import { PiedDuDocument } from "./pied-du-document"
import { ListesDeSaisie } from "./saisies-de-la-vue"
import { schemaDuDocument } from "./schema"
import { gesteRefuse, rangsSelectionnes } from "./selection-de-blocs"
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

/** Le nombre de blocs sélectionnés, relu à chaque transaction ; l'écran ne se rend que quand il change. */
function useNombreDeBlocsSelectionnes(editor: Editor | null): number {
  const [nombre, setNombre] = useState(0)
  useEffect(() => {
    if (!editor) return
    const lire = () => setNombre(rangsSelectionnes(editor.state).length)
    editor.on("transaction", lire)
    return () => {
      editor.off("transaction", lire)
    }
  }, [editor])
  return nombre
}

/**
 * L'état de la synchronisation, à chaque changement ; son annonce (un bloc gardé) se dit une fois, dans la ligne des
 * gestes, et s'y efface comme eux. Rend le désabonnement.
 */
function suivreLEtat(synchronisation: SynchronisationDuDocument, recevoir: (etat: EtatDeLaSynchronisation) => void, annoncer: (message: string) => void): () => void {
  let dite: number | null = null
  return synchronisation.abonner(() => {
    const etat = synchronisation.lire()
    recevoir(etat)
    if (etat.annonce === null || etat.annonce.id === dite) return
    dite = etat.annonce.id
    annoncer(etat.annonce.message)
  })
}

/**
 * Recharger ou fermer l'onglet avant qu'une modification ne soit enregistrée : le navigateur demande, comme dans
 * l'éditeur actuel (AC5 d'E05-S08, `use-editeur.ts`), tant que `aProteger` est vrai.
 */
function useGardeDeDepart(aProteger: boolean) {
  useEffect(() => {
    if (!aProteger) return
    const retenir = (evenement: BeforeUnloadEvent) => evenement.preventDefault()
    window.addEventListener("beforeunload", retenir)
    return () => window.removeEventListener("beforeunload", retenir)
  }, [aProteger])
}

/** Un fichier lâché hors du texte (la marge, le titre, le vide dessous) : après le bloc le plus proche au-dessus. */
function useDepotHorsDuTexte(zone: HTMLDivElement | null, editor: Editor | null, joindre: (fichier: File, rang: number) => void) {
  const racine = useRef(zone)
  useEffect(() => {
    racine.current = zone
  }, [zone])
  useDepotSurLaPage(racine, (fichiers, y) => {
    if (!editor) return
    const boites: Pick<DOMRect, "top" | "height">[] = []
    editor.state.doc.forEach((_noeud, position) => {
      const element = editor.view.nodeDOM(position)
      boites.push(element instanceof Element ? element.getBoundingClientRect() : { top: 0, height: 0 })
    })
    for (const fichier of fichiers) joindre(fichier, rangSous(boites, y))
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
  const [annonce, setAnnonce] = useState<{ id: number; message: string; annulable: boolean; annuler?: () => void } | null>(null)
  const annoncer = useRef((message: string, annulable: boolean, annuler?: () => void) => setAnnonce((avant) => (message === "" ? null : { id: (avant?.id ?? 0) + 1, message, annulable: annulable || annuler !== undefined, annuler })))
  const [zone, setZone] = useState<HTMLDivElement | null>(null)
  const [devant, setDevant] = useState<HTMLDivElement | null>(null)
  // Les blocs composés (étape 6) : leurs atomes montés, et les gestes de l'éditeur actuel qu'ils appellent.
  const [registre] = useState(() => new RegistreDesAtomes())
  const editeur = useRef<Editor | null>(null)
  const [gestes] = useState<GestesDeLaVue>(() => ({
    enregistrer: () => synchronisation.current?.enregistrer(),
    annoncer: (message, annulable = false) => annoncer.current(message, annulable),
    ouvrirLeLien: () => (selectionVide.current() ? ecrireLeLien.current?.() : ouvrirLeLien.current?.()),
    modifierLeLien: () => ecrireLeLien.current?.(),
    clavier: { current: null },
    collage: { current: null },
    conflitOuvert: () => (synchronisation.current?.lire().conflits.length ?? 0) > 0,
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
  useBlocCommente(editor)
  useAnnulerHorsDuTexte(zone, editor)
  useEffect(() => {
    editeur.current = editor
  }, [editor])
  const fichiersEtCadres = useFichiersEtCadres(
    () => editeur.current,
    (message, suite) => annoncer.current(message, false, suite?.annuler),
  )
  const lesFichiers = useRef(fichiersEtCadres)
  useEffect(() => {
    lesFichiers.current = fichiersEtCadres
    // Le collage d'une image et le dépôt d'un fichier passent par les fichiers de la vue (`presse-papiers.ts`).
    gestes.collage.current = {
      joindre: (fichier, rang, image) => fichiersEtCadres.joindreLeFichier(fichier, { rang, remplacer: false }, image),
      annoncer: (message, annulable = false) => annoncer.current(message, annulable),
    }
  })
  useDepotHorsDuTexte(zone, editor, (fichier, rang) => fichiersEtCadres.joindreLeFichier(fichier, { rang, remplacer: false }, false))
  const [gestesComposes] = useState(() =>
    gestesDesBlocsComposes({
      lire: () => editeur.current,
      registre,
      enregistrer: () => synchronisation.current?.enregistrer(),
      annoncer: (message) => annoncer.current(message, false),
      autres: { integrer: (url) => lesFichiers.current.integrer(url), fermerLeDialogue: () => lesFichiers.current.fermer(), choisirAuDepot: (option) => lesFichiers.current.choisirAuDepot(option), tableauImporte: (chemin) => lesFichiers.current.tableauImporte(chemin) },
    }),
  )
  // « Convertir en tableau de données » d'un tableau simple : refusé pendant un conflit, comme tout geste qui écrit.
  const [convertir] = useState(() => {
    const conversion = convertisseur({ lire: () => editeur.current, chemin: file.chemin, annoncer: (message) => annoncer.current(message, false), refuser: () => gesteRefuse([], gestes.conflitOuvert(), (message) => annoncer.current(message, false)) })
    return (rang: number) => void conversion(rang)
  })
  const nombreSelectionnes = useNombreDeBlocsSelectionnes(editor)
  const annonceDeLaSelection = nombreSelectionnes > 0 ? SELECTION.nombre(nombreSelectionnes) : ""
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
    const desabonner = suivreLEtat(une, setEtat, (message) => annoncer.current(message, false))
    setEtat(une.lire())
    return () => {
      editor.off("transaction", apres)
      desabonner()
      une.detruire()
      if (synchronisation.current === une) synchronisation.current = null
    }
  }, [editor])

  // Une modification attend de partir ou est en route, un conflit, un bloc retenu par le contrôle ou un refus la gardent ici.
  useGardeDeDepart(etat.occupee || etat.conflits.length > 0 || etat.retenus.length > 0 || etat.alerte !== null || file.occupee)

  const liens = useMemo<LiensDeLaVue>(() => ({ prefixe: prefixeDesPages, cibles, lecture: props.liens, referencesRendues: props.referencesRendues }), [prefixeDesPages, cibles, props.liens, props.referencesRendues])
  return (
    <ContexteDesLiens.Provider value={liens}>
      <Reader data-reading="blocs" className="oto-editeur-riche">
        <IndicationDEnregistrement />
        <div className="oto-editor-status">
          <Publication genre={genre} blocs={blocs} />
          <EtatDeLEditeur etat={etat} synchronisation={synchronisation.current} gestes={gestesComposes} texteDeLaPage={() => (editor ? markdownDes(editor.state.doc, Array.from({ length: editor.state.doc.childCount }, (_, rang) => rang)) : "")} annulerLesModifications={(rang) => editor && annulerLesModifications(editor, synchronisation.current, rang)} />
        </div>
        <div ref={setZone} className="oto-editeur-zone" role="group" aria-label={annonceDeLaSelection || SELECTION.zone}>
          {/* La gouttière se pose ici, avant le document : le « + » et la poignée le précèdent dans la tabulation. */}
          <div ref={setDevant} />
          <FournisseurDesBlocsComposes gestes={gestesComposes} registre={registre}>
            <EditorContent editor={editor} />
            {fichiersEtCadres.rendu}
          </FournisseurDesBlocsComposes>
          {editor && <PiedDuDocument editor={editor} />}
          {editor && <Gouttiere editor={editor} zone={zone} devant={devant} annoncer={gestes.annoncer} conflits={etat.conflits.map((conflit) => conflit.id)} composes={{ registre, gestes: gestesComposes, fichiers: fichiersEtCadres, convertir }} />}
          <p role="status" className="oto-sr-only">
            {annonceDeLaSelection}
          </p>
        </div>
        {editor && <MenuDeMiseEnForme editor={editor} ouvrirLeLien={ouvrirLeLien} />}
        {editor && <ListesDeSaisie editor={editor} clavier={gestes.clavier} fichiers={fichiersEtCadres} />}
        {editor && <BulleDuLien editor={editor} prefixe={prefixeDesPages} ecrire={ecrireLeLien} />}
        <p role="status" className="oto-caption flex min-h-5 flex-wrap items-center gap-2">
          {annonce?.message}
          {annonce?.annulable && editor && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (annonce.annuler) annonce.annuler()
                else undo(editor.state, editor.view.dispatch)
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
