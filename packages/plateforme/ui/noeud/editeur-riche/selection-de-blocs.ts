// La sélection de blocs entiers de l'éditeur riche (étape 5, ADR-021 § 8, E11-S17 lot a) : un ensemble de blocs de premier
// niveau, distinct de la sélection de texte, que l'on prend par Échap, Maj+↑↓, Maj ou Ctrl+clic sur une poignée, ou un
// rectangle tiré depuis la marge. Tant qu'elle est ouverte, ses touches sont les siennes : Suppr ou Retour arrière
// retirent le groupe, ⌘C et ⌘X le copient en markdown, ⌥↑ et ⌥↓ le déplacent, ↑ et ↓ passent au bloc voisin, Entrée
// rend le curseur au premier bloc, Échap la vide ; la frappe ne remplace rien. Chaque geste est une seule transaction,
// donc un seul ⌘Z. Les blocs sélectionnés portent `oto-editeur-bloc-selectionne`. Comme dans l'éditeur actuel
// (`gestes-du-groupe.ts`), un geste qui écrit est refusé, et le dit, tant qu'un conflit est ouvert, ou au-delà de
// `BLOCKS_MAX` blocs (`gesteRefuse`).
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { BLOCKS_MAX } from "../../../schemas/nodes"
import { nombreLisible } from "../../format/nombres"
import { EDITEUR, SELECTION } from "../libelles"
import { avecLeursSections, deplacer, deplacerDUnRang, markdownDes, positionDuBloc, rangDe, supprimer } from "./gestes-des-blocs"
import { blocDuNoeud } from "./document"
import { direUnAppelCoupe, poserLesBlocs } from "./presse-papiers"

/** Les blocs sélectionnés, par la position de leur début (suivie à travers chaque transaction), et l'ancre de Maj. */
export type SelectionDeBlocs = { positions: readonly number[]; ancre: number }

export const CLE_DE_LA_SELECTION = new PluginKey<SelectionDeBlocs | null>("selectionDeBlocs")

/** Une transaction qui pose la sélection de blocs (`null` : la vide). */
export const poser = (tr: Transaction, selection: SelectionDeBlocs | null): Transaction => tr.setMeta(CLE_DE_LA_SELECTION, { selection })

export const selectionDe = (etat: EditorState): SelectionDeBlocs | null => CLE_DE_LA_SELECTION.getState(etat) ?? null

/** Les rangs des blocs sélectionnés, dans l'ordre de la page. */
export function rangsSelectionnes(etat: EditorState): number[] {
  const selection = selectionDe(etat)
  return selection ? [...new Set(selection.positions.map((position) => rangDe(etat.doc, position)))].sort((a, b) => a - b) : []
}

/** La sélection des rangs `de` à `a`, bornes comprises, ancrée en `ancre`. */
export function plage(etat: EditorState, ancre: number, tete: number): SelectionDeBlocs {
  const [de, a] = ancre <= tete ? [ancre, tete] : [tete, ancre]
  const rangs = Array.from({ length: a - de + 1 }, (_, un) => de + un)
  return { positions: rangs.map((rang) => positionDuBloc(etat.doc, rang)), ancre: positionDuBloc(etat.doc, ancre) }
}

/** La sélection de ces rangs, l'ancre au premier. */
export const deRangs = (etat: EditorState, rangs: readonly number[]): SelectionDeBlocs | null =>
  rangs.length === 0 ? null : { positions: rangs.map((rang) => positionDuBloc(etat.doc, rang)), ancre: positionDuBloc(etat.doc, rangs[0]) }

/** Un rang ajouté à la sélection ou retiré d'elle (Ctrl ou ⌘ + clic sur une poignée) ; il devient l'ancre. */
export function basculer(etat: EditorState, rang: number): SelectionDeBlocs | null {
  const rangs = rangsSelectionnes(etat)
  const suite = rangs.includes(rang) ? rangs.filter((un) => un !== rang) : [...rangs, rang].sort((a, b) => a - b)
  const selection = deRangs(etat, suite)
  return selection && { ...selection, ancre: positionDuBloc(etat.doc, rang) }
}

/** Maj + clic sur une poignée : de l'ancre jusqu'au bloc ; sans sélection, le bloc seul. */
export function jusqua(etat: EditorState, rang: number): SelectionDeBlocs {
  const selection = selectionDe(etat)
  return selection ? plage(etat, rangDe(etat.doc, selection.ancre), rang) : plage(etat, rang, rang)
}

/**
 * Un geste qui écrit sur les blocs `rangs` est refusé, et le dit, comme dans l'éditeur actuel : tant qu'un conflit est
 * ouvert (`verrouille`, HN-E05S08-3), ou au-delà des blocs qu'une écriture porte (`BLOCKS_MAX`, fiche D153). `true` : refusé.
 */
export function gesteRefuse(rangs: readonly number[], conflitOuvert: boolean, annoncer: (message: string) => void): boolean {
  if (conflitOuvert) annoncer(EDITEUR.conflitAReglerDAbord)
  else if (rangs.length > BLOCKS_MAX) annoncer(SELECTION.tropDeBlocs(nombreLisible(BLOCKS_MAX)))
  else return false
  return true
}

/** Ce que le greffon demande à l'écran : dire une phrase (`annulable` : avec « Annuler »), savoir si un conflit est ouvert. */
type Ecran = { annoncer: (message: string, annulable?: boolean) => void; conflitOuvert: () => boolean }

/**
 * Le rang du bloc dont tout le texte, et lui seul, est sélectionné : du début de son premier texte à la fin du dernier
 * (AC-28 d'E05-S11, le menu de sa poignée s'ouvre) ; `null` sinon, et pendant une sélection de blocs.
 */
export function blocDuTexteEntier(etat: EditorState): number | null {
  const { selection, doc } = etat
  if (selection.empty || !(selection instanceof TextSelection) || selectionDe(etat)) return null
  const rang = selection.$from.index(0)
  if (selection.$to.index(0) !== rang) return null
  const debut = positionDuBloc(doc, rang)
  const premier = Selection.findFrom(doc.resolve(debut), 1, true)
  const dernier = Selection.findFrom(doc.resolve(debut + doc.child(rang).nodeSize), -1, true)
  return premier && dernier && selection.from === premier.from && selection.to === dernier.to ? rang : null
}

/** Le texte de la sélection en markdown, dans le presse-papiers ; `false` si le navigateur le refuse, et il le dit. */
function copier(vue: EditorView, evenement: ClipboardEvent, annoncer: (message: string, annulable?: boolean) => void): boolean {
  const rangs = rangsSelectionnes(vue.state)
  evenement.preventDefault()
  if (!evenement.clipboardData) {
    annoncer(SELECTION.copieImpossible)
    return false
  }
  evenement.clipboardData.setData("text/plain", markdownDes(vue.state.doc, rangs))
  // Ses blocs aussi, pour qu'un tableau, une image ou un fichier recollés dans oto reviennent tels quels (`presse-papiers.ts`).
  const blocs = rangs.map((rang) => blocDuNoeud(vue.state.doc.child(rang), true))
  poserLesBlocs(vue, evenement.clipboardData, blocs)
  annoncer(SELECTION.copies(rangs.length))
  if (evenement.type === "cut") direUnAppelCoupe(blocs, annoncer)
  return true
}

/** Le clavier de la sélection de blocs ; `true` si la touche est prise. */
function toucher(vue: EditorView, evenement: KeyboardEvent, { annoncer, conflitOuvert }: Ecran): boolean {
  const etat = vue.state
  const selection = selectionDe(etat)
  const rangs = rangsSelectionnes(etat)
  const envoyer = (tr: Transaction | null) => {
    if (tr) vue.dispatch(tr)
    return true
  }
  if (!selection) {
    // Échap dans le texte : le bloc du curseur, seul (HN-E11S17-a5).
    if (evenement.key !== "Escape" || evenement.defaultPrevented) return false
    // Une sélection de texte se replie d'abord (le clavier de la vue) : le menu de mise en forme se ferme.
    if (!etat.selection.empty) return false
    const rang = rangDe(etat.doc, etat.selection.from)
    return envoyer(poser(etat.tr, plage(etat, rang, rang)))
  }
  const premier = rangs[0]
  const dernier = rangs[rangs.length - 1]
  const tete = rangDe(etat.doc, selection.positions[selection.positions.length - 1])
  if (evenement.key === "Escape") return envoyer(poser(etat.tr, null))
  if (evenement.key === "Backspace" || evenement.key === "Delete") {
    if (gesteRefuse(rangs, conflitOuvert(), annoncer)) return true
    annoncer(rangs.length > 1 ? SELECTION.supprimes(rangs.length) : EDITEUR.supprime, true)
    return envoyer(poser(supprimer(etat, rangs), null))
  }
  if (evenement.key === "Enter") {
    const fin = positionDuBloc(etat.doc, premier) + etat.doc.child(premier).nodeSize
    return envoyer(poser(etat.tr.setSelection(TextSelection.near(etat.doc.resolve(fin - 1), -1)), null))
  }
  if ((evenement.metaKey || evenement.ctrlKey) && evenement.key.toLowerCase() === "a") return envoyer(poser(etat.tr, plage(etat, 0, etat.doc.childCount - 1)))
  if (evenement.key === "ArrowUp" || evenement.key === "ArrowDown") {
    const pas = evenement.key === "ArrowUp" ? -1 : 1
    if (evenement.altKey) {
      // Le groupe, chaque titre avec sa section, d'un rang (⌥↑, ⌥↓).
      const groupe = avecLeursSections(etat.doc, rangs)
      if (gesteRefuse(groupe, conflitOuvert(), annoncer)) return true
      if (groupe.length === 1) return envoyer(deplacerDUnRang(etat, groupe[0], pas))
      const cible = pas === -1 ? Math.max(groupe[0] - 1, 0) : Math.min(groupe[groupe.length - 1] + 2, etat.doc.childCount)
      const tr = deplacer(etat, groupe, cible)
      if (!tr) return true
      const debut = rangDe(tr.doc, tr.selection.from)
      annoncer(SELECTION.deplaces(groupe.length), true)
      return envoyer(poser(tr, { positions: groupe.map((_, un) => positionDuBloc(tr.doc, debut + un)), ancre: positionDuBloc(tr.doc, debut) }))
    }
    const suivant = Math.min(Math.max((evenement.shiftKey ? tete : pas === -1 ? premier : dernier) + pas, 0), etat.doc.childCount - 1)
    return envoyer(poser(etat.tr, evenement.shiftKey ? plage(etat, rangDe(etat.doc, selection.ancre), suivant) : plage(etat, suivant, suivant)))
  }
  // Une touche de frappe ne remplace pas les blocs : elle est ignorée, la sélection reste.
  return evenement.key.length === 1 && !evenement.metaKey && !evenement.ctrlKey
}

/** Le greffon de la sélection de blocs : son état, son rendu, ses touches, la copie et la coupe en markdown. */
export function selectionDeBlocs(ecran: Ecran): Plugin {
  const { annoncer } = ecran
  return new Plugin<SelectionDeBlocs | null>({
    key: CLE_DE_LA_SELECTION,
    state: {
      init: () => null,
      apply(tr, avant) {
        const meta = tr.getMeta(CLE_DE_LA_SELECTION) as { selection: SelectionDeBlocs | null } | undefined
        if (meta) return meta.selection
        if (!avant) return null
        // Une sélection de texte posée à la main (clic, flèches) la vide ; une écriture la suit.
        if (tr.selectionSet && !tr.docChanged) return null
        if (!tr.docChanged) return avant
        const positions = avant.positions.flatMap((position) => {
          const suite = tr.mapping.mapResult(position, 1)
          return suite.deleted ? [] : [suite.pos]
        })
        return positions.length === 0 ? null : { positions, ancre: tr.mapping.map(avant.ancre, 1) }
      },
    },
    props: {
      decorations(etat) {
        const rangs = rangsSelectionnes(etat)
        if (rangs.length === 0) return null
        return DecorationSet.create(
          etat.doc,
          rangs.map((rang) => {
            const position = positionDuBloc(etat.doc, rang)
            return Decoration.node(position, position + etat.doc.child(rang).nodeSize, { class: "oto-editeur-bloc-selectionne" })
          }),
        )
      },
      handleKeyDown: (vue, evenement) => toucher(vue, evenement, ecran),
      handleTextInput: (vue) => selectionDe(vue.state) !== null,
      handleClick(vue) {
        if (selectionDe(vue.state)) vue.dispatch(poser(vue.state.tr, null))
        return false
      },
      handleDOMEvents: {
        copy: (vue, evenement) => selectionDe(vue.state) !== null && copier(vue, evenement, annoncer),
        cut(vue, evenement) {
          if (!selectionDe(vue.state)) return false
          // ⌘X refusé ne copie rien, comme dans l'éditeur actuel (`couperLeGroupe`).
          if (gesteRefuse(rangsSelectionnes(vue.state), ecran.conflitOuvert(), annoncer)) {
            evenement.preventDefault()
            return true
          }
          if (!copier(vue, evenement, annoncer)) return true
          vue.dispatch(poser(supprimer(vue.state, rangsSelectionnes(vue.state)), null))
          return true
        },
      },
      attributes: (etat): Record<string, string> => (selectionDe(etat) ? { "data-blocs-selectionnes": String(rangsSelectionnes(etat).length) } : {}),
    },
  })
}
