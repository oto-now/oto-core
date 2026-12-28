"use client"

// Joindre un fichier ou une image, et intégrer un cadre, dans l'éditeur riche (étape 6) : par le « + », par « / » ou par
// le menu de la poignée d'un cadre (« Modifier l'adresse »). Le dialogue du cadre est celui de l'éditeur actuel
// (`ChoixDeLIntegration`), et l'envoi d'un fichier aussi (`envoyerUnFichier` : demande, dépôt présigné, confirmation) ;
// le bloc n'entre dans le document qu'une fois le fichier confirmé. L'envoi se suit dans la ligne d'annonce, que
// « Annuler » arrête ; un refus s'y dit (`messageDEnvoi`). Quitter l'écran arrête l'envoi.
import { useEffect, useRef, useState, type ReactNode } from "react"
import type { Editor } from "@tiptap/core"
import type { Node as Noeud } from "@tiptap/pm/model"
import { TextSelection } from "@tiptap/pm/state"
import { useCheminDeLaFile } from "../editeur/file-d-operations"
import { fileExtension } from "../../../schemas"
import { filePath } from "../../../schemas/files"
import { lireUnFichier } from "../../api/client"
import { DialogueDesFichiers } from "../editeur/choix-au-depot"
import { accepteDe, admis, blocDuFichier, envoyerUnFichier, messageDEnvoi, nommer, typesAdmis, useFichiersDeLEditeur, type DialogueDeFichier, type Genre } from "../editeur/envoi-de-fichier"
import type { OptionDuDepot } from "../editeur/gestes-des-fichiers"
import { ChoixDeLIntegration } from "../editeur/integration-editee"
import { FICHIERS } from "../libelles-des-fichiers"
import { modifierLAtome } from "./blocs-composes"
import { blocsDuTexteColle } from "./collage"
import { blocDuNoeud, noeudDuBloc } from "./document"
import { positionDuBloc } from "./gestes-des-blocs"
import { BLOC_ATOME } from "./schema"

/** Où va un bloc neuf : après le bloc de rang `rang`, ou à sa place (le Texte de « / »). */
export type Cible = { rang: number; remplacer: boolean }

/** Le dialogue du cadre : un cadre neuf à poser, ou le cadre en `position` dont on change l'adresse. */
type Cadre = { cible: Cible; adresse: string } | { position: number; adresse: string }

/** Les nœuds posés à la cible, le curseur après eux. */
function poser(editor: Editor, cible: Cible, noeuds: readonly Noeud[]): void {
  const { doc } = editor.state
  const debut = positionDuBloc(doc, cible.rang + (cible.remplacer ? 0 : 1))
  const tr = cible.remplacer ? editor.state.tr.replaceWith(debut, debut + doc.child(cible.rang).nodeSize, noeuds) : editor.state.tr.insert(debut, noeuds)
  const fin = debut + noeuds.reduce((somme, noeud) => somme + noeud.nodeSize, 0)
  editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(fin, tr.doc.content.size)))).scrollIntoView())
  editor.view.focus()
}

type Annonce = (message: string, gestes?: { annuler?: () => void }) => void

export function useFichiersEtCadres(lire: () => Editor | null, annoncer: Annonce) {
  const { stockage } = useFichiersDeLEditeur()
  const chemin = useCheminDeLaFile()
  const [cadre, setCadre] = useState<Cadre | null>(null)
  // Le choix au dépôt d'un `.md` ou d'un `.csv`, puis l'import d'un CSV en tableau (`choix-au-depot.tsx`), et leur cible.
  const [depot, setDepot] = useState<{ dialogue: DialogueDeFichier; cible: Cible } | null>(null)
  const entree = useRef<HTMLInputElement>(null)
  const attente = useRef<Cible | null>(null)
  const envois = useRef(new Set<AbortController>())
  useEffect(() => {
    const enCours = envois.current
    return () => {
      for (const controleur of enCours) controleur.abort()
    }
  }, [])

  const integrer = (url: string) => {
    const editor = lire()
    if (!editor || !cadre) return
    if ("position" in cadre) {
      const bloc = blocDuNoeud(editor.state.doc.nodeAt(cadre.position) ?? editor.state.doc.child(0))
      modifierLAtome(editor, cadre.position, { ...bloc, data: { ...bloc.data, url } })
    } else poser(editor, cadre.cible, [editor.schema.nodes[BLOC_ATOME].create({ type: "embed", texte: null, donnees: { url } })])
    setCadre(null)
  }

  const joindre = (genre: Genre, cible: Cible) => {
    void stockage.connaitre().then((actif) => {
      if (!actif || !entree.current) return
      attente.current = cible
      entree.current.accept = accepteDe(genre, stockage.typesDeLHote())
      entree.current.value = ""
      entree.current.click()
    })
  }

  const envoyer = async (brut: File, cible: Cible | null = attente.current) => {
    if (!cible) return
    const fichier = nommer(brut)
    const controleur = new AbortController()
    envois.current.add(controleur)
    const suivre = (part: number) => annoncer(`${FICHIERS.envoi(fichier.name)} : ${Math.round(part * 100)} %`, { annuler: () => controleur.abort() })
    suivre(0)
    const issue = await envoyerUnFichier(chemin, fichier, suivre, controleur.signal)
    envois.current.delete(controleur)
    const editor = lire()
    if ("annule" in issue || !editor) return annoncer("")
    if ("erreur" in issue) return annoncer(messageDEnvoi(issue.erreur, fichier, stockage.typesDeLHote()))
    annoncer("")
    poser(editor, cible, [noeudDuBloc(blocDuFichier(issue.pret), editor.schema)])
  }

  /** Le contenu d'un `.md`, lu en blocs (`collage.ts`) et posé à la cible. */
  const insererLeMarkdown = async (fichier: File, cible: Cible) => {
    const blocs = blocsDuTexteColle(await fichier.text())
    const editor = lire()
    if (editor && blocs.length > 0) poser(editor, cible, blocs.map((bloc) => noeudDuBloc(bloc, editor.schema)))
  }

  const rendu: ReactNode = (
    <>
      <input
        ref={entree}
        type="file"
        hidden
        onChange={(evenement) => {
          const fichier = evenement.target.files?.[0]
          if (fichier) void envoyer(fichier)
        }}
      />
      {cadre && <ChoixDeLIntegration adresse={cadre.adresse} modifier={"position" in cadre} />}
      {depot && <DialogueDesFichiers dialogue={depot.dialogue} chemin={chemin} />}
    </>
  )
  return {
    rendu,
    stockageActif: stockage.actif,
    connaitreLeStockage: () => void stockage.connaitre(),
    ouvrirLeCadre: (cible: Cible) => setCadre({ cible, adresse: "" }),
    modifierLeCadre: (position: number, adresse: string) => setCadre({ position, adresse }),
    integrer,
    fermer: () => {
      setCadre(null)
      setDepot(null)
    },
    joindre,
    /**
     * Un fichier collé ou lâché (`presse-papiers.ts`), comme dans l'éditeur actuel (`gestes-des-fichiers.ts`) : un `.md`
     * ou un `.csv` ouvre le choix au dépôt (insérer le contenu ou joindre ; importer en tableau ou joindre) ; un autre
     * type admis se joint ; sans stockage, un `.md` s'insère, une image le dit ; un type refusé le dit.
     */
    joindreLeFichier: (fichier: File, cible: Cible, image: boolean) => {
      void stockage.connaitre().then((actif) => {
        const extension = fileExtension(fichier.name)
        const lu = image ? null : extension === "md" || extension === "csv" ? extension : null
        if (actif && lu) return setDepot({ dialogue: { genre: "depot", cle: "", fichier, extension: lu }, cible })
        if (actif && admis(fichier.name, stockage.typesDeLHote())) return void envoyer(fichier, cible)
        if (!image && (extension === "md" || extension === "markdown")) return void insererLeMarkdown(fichier, cible)
        annoncer(actif ? FICHIERS.typeRefuse(typesAdmis(stockage.typesDeLHote()).join(", ")) : FICHIERS.desactives)
      })
    },
    /** L'option choisie au dépôt : le contenu inséré, le fichier joint, ou le dialogue d'import d'un CSV. */
    choisirAuDepot(option: OptionDuDepot) {
      if (depot?.dialogue.genre !== "depot") return setDepot(null)
      const { fichier } = depot.dialogue
      if (option === "tableau") return setDepot({ dialogue: { genre: "import", cle: "", fichier }, cible: depot.cible })
      setDepot(null)
      if (option === "contenu") void insererLeMarkdown(fichier, depot.cible)
      else void envoyer(fichier, depot.cible)
    },
    /**
     * « Convertir en tableau » d'un CSV joint, au bloc de rang `rang`, comme dans l'éditeur actuel (`convertirLeCsv`,
     * E10-S02 AC-b6) : ses octets lus par la route de lecture, puis le dialogue d'import d'E10-S01 ; le tableau créé sous
     * la page, sa référence se pose après le fichier.
     */
    async convertirLeCsv(rang: number) {
      const editor = lire()
      const bloc = editor ? blocDuNoeud(editor.state.doc.child(rang)) : null
      const id = typeof bloc?.data.file_id === "string" ? bloc.data.file_id : null
      if (id === null) return
      const nom = typeof bloc?.data.name === "string" ? bloc.data.name : "fichier.csv"
      const octets = await lireUnFichier(filePath(id))
      if (octets === null) return annoncer(FICHIERS.illisible)
      setDepot({ dialogue: { genre: "import", cle: "", fichier: new File([octets], nom, { type: "text/csv" }) }, cible: { rang, remplacer: false } })
    },
    /** Le CSV importé en tableau sous la page : une référence à ce tableau après le bloc, comme dans l'éditeur actuel. */
    tableauImporte(cheminDuTableau: string) {
      const editor = lire()
      const cible = depot?.cible
      setDepot(null)
      if (editor && cible) poser(editor, cible, [noeudDuBloc({ type: "reference", text: null, data: { path: cheminDuTableau }, key: null }, editor.schema)])
    },
  }
}

export type FichiersEtCadres = ReturnType<typeof useFichiersEtCadres>
