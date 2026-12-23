// Le presse-papiers de l'éditeur riche (étape 4), comme l'éditeur actuel (E10-S01, E10-S02, E10-S06) :
// - copier ou couper écrit le markdown d'oto de la sélection en `text/plain` (`renderBlocks`, `texteDuContenu`), et ses
//   blocs en `MIME_DES_BLOCS` : recollés dans une page d'oto, un tableau, une image ou un fichier reviennent tels quels,
//   sans leur identité (le serveur leur en donne une neuve) ; un bloc qui appelle un outil (`call`) ne se recolle pas, d'où
//   que viennent les blocs : rien ne le montre dans le texte copié (`BLOCS_ECARTES_AU_COLLAGE`) ;
// - un tableur collé dans un Texte vide devient un tableau simple (`tableauColle`) ;
// - un texte collé au-delà d'`OP_TEXT_MAX` caractères est refusé, l'annonce dit d'importer un fichier .md ;
// - Ctrl+Maj+V (⌘⇧V) colle le texte brut : chaque ligne en Texte, rien n'est lu en markdown, quelle que soit sa longueur ;
// - une image collée, ou un fichier lâché sur la page, se joint après le bloc (stockage activé, `fichiers-et-cadres.tsx`).
// Le reste d'un collage passe à ProseMirror : le HTML par le schéma, le texte par `collage.ts`.
import { Fragment, Slice, type Node as Noeud, type Schema } from "@tiptap/pm/model"
import { Plugin, TextSelection } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import { OP_TEXT_MAX } from "../../../schemas"
import { chars } from "../../../schemas/blocks"
import { renderBlocks } from "../../../schemas/blocks-render"
import { nombreLisible } from "../../format/nombres"
import { avecTableau, tableauColle } from "../editeur/blocs-de-page"
import type { BlocEdite } from "../editeur/modele"
import { MARKDOWN_DANS_L_EDITEUR } from "../libelles"
import { blocDuNoeud, noeudDuBloc } from "./document"
import { texteDuContenu } from "./ecriture"

/** Le type des blocs copiés d'une page d'oto : leur JSON, sans identité. */
export const MIME_DES_BLOCS = "application/x-oto-blocs+json"

/** Ce que le collage demande à la vue : joindre un fichier après le bloc de rang `rang` (`image` : collée), et dire un refus. */
export type GestesDuCollage = { joindre: (fichier: File, rang: number, image: boolean) => void; annoncer: (message: string) => void }

/** Les blocs d'un morceau du document, sans identité ; un bloc ouvert (coupé par la sélection) garde ce qui en est pris. */
export function blocsDuMorceau(morceau: Slice): BlocEdite[] {
  const blocs: BlocEdite[] = []
  morceau.content.forEach((noeud) => blocs.push(blocDuNoeud(noeud, true)))
  return blocs
}

/**
 * Le markdown d'un morceau copié : le texte seul d'un morceau pris dans un seul bloc de texte (sans `#` ni `>` ajoutés),
 * sinon le markdown de ses blocs, comme la copie d'une sélection de blocs (`markdownDes`).
 */
export function markdownDuMorceau(morceau: Slice): string {
  const { content, openStart } = morceau
  const seul = content.childCount === 1 ? content.firstChild : null
  if (seul && openStart > 0 && seul.isTextblock) return seul.type.spec.code ? seul.textContent : texteDuContenu(seul.content)
  return renderBlocks(blocsDuMorceau(morceau))
}

/** Copier ou couper : le markdown, le HTML de ProseMirror et les blocs ; `false` sans presse-papiers (ProseMirror le fait). */
export function copierLeMorceau(vue: EditorView, evenement: ClipboardEvent, couper: boolean): boolean {
  const { selection } = vue.state
  if (selection.empty || !evenement.clipboardData) return false
  const morceau = selection.content()
  const { dom, text } = vue.serializeForClipboard(morceau)
  evenement.preventDefault()
  evenement.clipboardData.clearData()
  evenement.clipboardData.setData("text/html", dom.innerHTML)
  evenement.clipboardData.setData("text/plain", text)
  evenement.clipboardData.setData(MIME_DES_BLOCS, JSON.stringify(blocsDuMorceau(morceau)))
  if (couper && vue.editable) vue.dispatch(vue.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"))
  return true
}

/** Les blocs écartés d'un collage de blocs d'oto, quelle que soit leur page : un bloc qui appelle un outil. */
export const BLOCS_ECARTES_AU_COLLAGE: ReadonlySet<string> = new Set(["call"])

/** Les blocs lus d'un presse-papiers d'oto, sans ceux qu'un collage écarte ; `null` si ce n'en est pas un. */
function blocsColles(donnees: string): BlocEdite[] | null {
  if (donnees === "") return null
  try {
    const lus: unknown = JSON.parse(donnees)
    if (!Array.isArray(lus)) return null
    const blocs = lus.filter(
      (un): un is BlocEdite => typeof un === "object" && un !== null && typeof (un as { type?: unknown }).type === "string" && !BLOCS_ECARTES_AU_COLLAGE.has((un as { type: string }).type),
    )
    return blocs.map(({ type, text, data }) => ({ type, text: typeof text === "string" ? text : null, data: typeof data === "object" && data !== null ? data : {}, key: null }))
  } catch {
    return null
  }
}

/** Un morceau de blocs collés : le premier et le dernier ouverts quand ce sont des Textes, pour se fondre où ils arrivent. */
function morceauDesNoeuds(noeuds: readonly Noeud[]): Slice {
  if (noeuds.length === 0) return Slice.empty
  const ouvert = (rang: number) => (noeuds[rang].type.name === "paragraph" ? 1 : 0)
  return new Slice(Fragment.from(noeuds), ouvert(0), ouvert(noeuds.length - 1))
}

/** Le texte brut (Ctrl+Maj+V) : une ligne par Texte, tel quel, sans lecture du markdown. */
export function morceauBrut(texte: string, schema: Schema): Slice {
  const lignes = texte.replace(/\r\n?/g, "\n").split("\n")
  const noeuds = lignes.map((ligne) => schema.nodes.paragraph.create(null, ligne === "" ? null : schema.text(ligne)))
  return morceauDesNoeuds(noeuds)
}

/** Le rang du bloc du curseur, et s'il est un Texte vide de premier niveau. */
function blocDuCurseur(vue: EditorView): { rang: number; texteVide: boolean } {
  const { $from } = vue.state.selection
  const bloc = vue.state.doc.child($from.index(0))
  return { rang: $from.index(0), texteVide: bloc.type.name === "paragraph" && bloc.content.size === 0 }
}

/**
 * Le collage, avant ProseMirror : `true` s'il est pris ici. `brut` : Ctrl+Maj+V. Une image se joint, des blocs d'oto se
 * recollent, un tableur dans un Texte vide devient un tableau, un texte trop long est refusé ; le reste suit son cours.
 */
export function coller(vue: EditorView, evenement: ClipboardEvent, brut: boolean, gestes: GestesDuCollage): boolean {
  const donnees = evenement.clipboardData
  if (!donnees || !vue.editable) return false
  const { rang, texteVide } = blocDuCurseur(vue)
  const image = Array.from(donnees.files ?? []).find((fichier) => fichier.type.startsWith("image/"))
  if (image) {
    evenement.preventDefault()
    gestes.joindre(image, rang, true)
    return true
  }
  const texte = donnees.getData("text/plain")
  if (brut) {
    if (texte === "") return false
    evenement.preventDefault()
    vue.dispatch(vue.state.tr.replaceSelection(morceauBrut(texte, vue.state.schema)).scrollIntoView().setMeta("uiEvent", "paste"))
    return true
  }
  const blocs = blocsColles(donnees.getData(MIME_DES_BLOCS))
  if (blocs && blocs.length > 0) {
    evenement.preventDefault()
    const morceau = morceauDesNoeuds(blocs.map((bloc) => noeudDuBloc(bloc, vue.state.schema)))
    vue.dispatch(vue.state.tr.replaceSelection(morceau).scrollIntoView().setMeta("uiEvent", "paste"))
    return true
  }
  if (chars(texte) > OP_TEXT_MAX) {
    evenement.preventDefault()
    gestes.annoncer(MARKDOWN_DANS_L_EDITEUR.tropLong(nombreLisible(OP_TEXT_MAX)))
    return true
  }
  const tableau = texteVide ? tableauColle(texte) : null
  if (!tableau) return false
  evenement.preventDefault()
  const debut = vue.state.doc.resolve(vue.state.selection.from).before(1)
  const noeud = noeudDuBloc({ type: "simple_table", text: null, data: avecTableau({}, tableau), key: null }, vue.state.schema)
  const tr = vue.state.tr.replaceWith(debut, debut + vue.state.doc.child(rang).nodeSize, noeud)
  vue.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(debut + noeud.nodeSize, tr.doc.content.size)))).scrollIntoView())
  return true
}

/** Un fichier lâché sur la page : joint après le bloc sous le pointeur ; `true` s'il est pris. */
export function deposer(vue: EditorView, evenement: DragEvent, gestes: GestesDuCollage): boolean {
  const fichiers = Array.from(evenement.dataTransfer?.files ?? [])
  if (fichiers.length === 0 || !vue.editable) return false
  evenement.preventDefault()
  const lu = vue.posAtCoords({ left: evenement.clientX, top: evenement.clientY })
  const rang = lu ? vue.state.doc.resolve(Math.min(lu.pos, vue.state.doc.content.size)).index(0) : vue.state.doc.childCount - 1
  // Chacun se pose après ce bloc, à mesure que son envoi aboutit.
  for (const fichier of fichiers) gestes.joindre(fichier, rang, false)
  return true
}

/** Ctrl+Maj+V (⌘⇧V) : la touche qui annonce un collage brut. */
const collageBrut = (evenement: KeyboardEvent) => (evenement.ctrlKey || evenement.metaKey) && evenement.shiftKey && !evenement.altKey && evenement.key.toLowerCase() === "v"

/** Le greffon du presse-papiers : la copie et la coupe, le collage, le dépôt d'un fichier, le markdown copié. */
export function pressePapiers(gestes: { current: GestesDuCollage | null }): Plugin {
  let brut = false
  return new Plugin({
    props: {
      clipboardTextSerializer: (morceau) => markdownDuMorceau(morceau),
      handleKeyDown(_vue, evenement) {
        brut = collageBrut(evenement)
        return false
      },
      handlePaste(vue, evenement) {
        const etaitBrut = brut
        brut = false
        return gestes.current ? coller(vue, evenement, etaitBrut, gestes.current) : false
      },
      handleDrop(vue, evenement, _morceau, deplace) {
        return !deplace && gestes.current ? deposer(vue, evenement, gestes.current) : false
      },
      handleDOMEvents: {
        copy: (vue, evenement) => copierLeMorceau(vue, evenement, false),
        cut: (vue, evenement) => copierLeMorceau(vue, evenement, true),
      },
    },
  })
}
