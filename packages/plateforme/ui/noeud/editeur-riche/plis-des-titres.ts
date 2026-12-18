// Les plis des titres dans l'éditeur riche, comme dans l'éditeur actuel (`rangee-de-bloc.tsx`, `BoutonDuPli` de
// `plis-lus.tsx`) : chaque titre porte, à gauche de son texte, le même bouton à chevron (`.oto-pli-bouton`,
// `.oto-pli-chevron`, `content.css`), tourné vers le bas quand sa section est ouverte. Il replie sa section (jusqu'au
// titre suivant de niveau égal ou supérieur, `avecSaSection`) sans rien envoyer, et ce navigateur s'en souvient par
// l'`id` du bloc (`plis-gardes.ts`). Un titre sans section garde son chevron, à demi-opacité. Les blocs d'une section
// repliée restent dans le document, cachés (`oto-editeur-replie`). Un titre pas encore écrit (sans `id`) n'a pas de
// chevron : son état ne se garderait pas.
//
// ↑ et ↓ sautent une section repliée, comme dans l'éditeur actuel (`cleVisibleVoisine` de `clavier.ts`) : sans quoi
// ProseMirror sélectionne un atome caché (un tableau, un séparateur) au bord de la section.
import { NodeSelection, Plugin, PluginKey, Selection, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { PLIS } from "../libelles"
import { garderLePli, plisGardes } from "../plis-gardes"
import { avecSaSection, positionDuBloc } from "./gestes-des-blocs"

const CLE_DES_PLIS = new PluginKey<ReadonlySet<string>>("plisDesTitres")

/** Le tracé de `CaretRight` (Phosphor, `GlypheDuPli`), le glyphe du chevron de l'éditeur actuel. */
const TRACE_DU_CHEVRON = "M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z"
const SVG = "http://www.w3.org/2000/svg"

/** Les titres repliés, par `id`. */
export const titresReplies = (etat: EditorState): ReadonlySet<string> => CLE_DES_PLIS.getState(etat) ?? new Set()

/** Le chevron d'un titre : le bouton de l'éditeur actuel (`IconButton` `sm` fantôme, `GlypheDuPli`), nommé par ce qu'il fera. */
function chevron(id: string, ouvert: boolean, nom: string, vide: boolean): HTMLElement {
  const bouton = document.createElement("button")
  bouton.type = "button"
  bouton.className = "oto-icon-btn oto-pli-bouton oto-editeur-chevron"
  bouton.contentEditable = "false"
  Object.assign(bouton.dataset, { variant: "ghost", size: "sm", iconOnly: "", pli: id })
  bouton.setAttribute("aria-expanded", String(ouvert))
  bouton.setAttribute("aria-label", PLIS.section(ouvert, nom))
  if (vide) bouton.dataset.vide = ""
  const glyphe = document.createElement("span")
  glyphe.className = "oto-icon oto-pli-chevron"
  glyphe.dataset.size = "xs"
  glyphe.setAttribute("aria-hidden", "true")
  const svg = document.createElementNS(SVG, "svg")
  for (const [nomDAttribut, valeur] of [["width", "14"], ["height", "14"], ["fill", "currentColor"], ["viewBox", "0 0 256 256"]]) svg.setAttribute(nomDAttribut, valeur)
  const trace = document.createElementNS(SVG, "path")
  trace.setAttribute("d", TRACE_DU_CHEVRON)
  svg.append(trace)
  glyphe.append(svg)
  bouton.append(glyphe)
  return bouton
}

function decorer(etat: EditorState): DecorationSet {
  const replies = titresReplies(etat)
  const decorations: Decoration[] = []
  const { doc } = etat
  doc.forEach((noeud, position, rang) => {
    const id: unknown = noeud.attrs.id
    if (noeud.type.name !== "heading" || typeof id !== "string") return
    const section = avecSaSection(doc, rang).slice(1)
    const ouvert = !replies.has(id)
    const vide = section.length === 0
    decorations.push(Decoration.widget(position + 1, () => chevron(id, ouvert, noeud.textContent, vide), { side: -1, key: `${id}:${ouvert}:${vide}:${noeud.textContent}`, ignoreSelection: true }))
    decorations.push(Decoration.node(position, position + noeud.nodeSize, { class: "oto-editeur-titre-repliable", ...(ouvert ? {} : { "data-replie": "" }) }))
    if (ouvert) return
    for (const cache of section) {
      const debut = positionDuBloc(doc, cache)
      decorations.push(Decoration.node(debut, debut + doc.child(cache).nodeSize, { class: "oto-editeur-replie" }))
    }
  })
  return DecorationSet.create(doc, decorations)
}

/** Les rangs des blocs cachés sous un titre replié. */
function rangsCaches(etat: EditorState): ReadonlySet<number> {
  const replies = titresReplies(etat)
  const caches = new Set<number>()
  if (replies.size === 0) return caches
  etat.doc.forEach((noeud, _position, rang) => {
    if (noeud.type.name === "heading" && replies.has(noeud.attrs.id as string)) for (const cache of avecSaSection(etat.doc, rang).slice(1)) caches.add(cache)
  })
  return caches
}

/**
 * ↑ (`pas` -1) ou ↓ (1) au bord du bloc du curseur : si la place où il irait est cachée, le curseur va au début du bloc
 * montré suivant, ou à la fin du précédent ; `false` laisse la touche à ProseMirror et au navigateur.
 */
function sauterLesPlis(vue: EditorView, pas: 1 | -1): boolean {
  const etat = vue.state
  const caches = rangsCaches(etat)
  const { selection, doc } = etat
  if (caches.size === 0 || (!selection.empty && !(selection instanceof NodeSelection))) return false
  if (!(selection instanceof NodeSelection) && !vue.endOfTextblock(pas > 0 ? "down" : "up")) return false
  const bord = selection instanceof NodeSelection ? (pas > 0 ? selection.to : selection.from) : pas > 0 ? selection.$to.after() : selection.$from.before()
  const visee = Selection.findFrom(doc.resolve(bord), pas)
  if (!visee || !caches.has(visee.$from.index(0))) return false
  let rang = visee.$from.index(0)
  while (rang >= 0 && rang < doc.childCount && caches.has(rang)) rang += pas
  if (rang < 0 || rang >= doc.childCount) return true
  const debut = positionDuBloc(doc, rang)
  const cible = pas > 0 ? Selection.findFrom(doc.resolve(debut), 1) : Selection.findFrom(doc.resolve(debut + doc.child(rang).nodeSize), -1)
  if (cible) vue.dispatch(etat.tr.setSelection(cible).scrollIntoView())
  return true
}

/** Le greffon des plis : leur état (gardé dans ce navigateur), leurs chevrons, les sections cachées. */
export function plisDesTitres(): Plugin {
  return new Plugin<ReadonlySet<string>>({
    key: CLE_DES_PLIS,
    state: {
      init: () => new Set([...plisGardes()].filter(([, ouvert]) => !ouvert).map(([id]) => id)),
      apply(tr, avant) {
        const bascule = tr.getMeta(CLE_DES_PLIS) as string | undefined
        if (!bascule) return avant
        const suite = new Set(avant)
        if (suite.has(bascule)) suite.delete(bascule)
        else suite.add(bascule)
        garderLePli(bascule, !suite.has(bascule))
        return suite
      },
    },
    props: {
      decorations: decorer,
      handleKeyDown(vue, evenement) {
        if ((evenement.key !== "ArrowDown" && evenement.key !== "ArrowUp") || evenement.shiftKey || evenement.altKey || evenement.ctrlKey || evenement.metaKey) return false
        return sauterLesPlis(vue, evenement.key === "ArrowDown" ? 1 : -1)
      },
      handleDOMEvents: {
        // L'appui, et non le clic : le curseur ne se pose pas dans le titre ; Entrée et Espace sur le bouton passent par le clic.
        mousedown(vue, evenement) {
          const bouton = evenement.target instanceof Element ? evenement.target.closest<HTMLElement>(".oto-editeur-chevron") : null
          if (!bouton?.dataset.pli) return false
          evenement.preventDefault()
          vue.dispatch(vue.state.tr.setMeta(CLE_DES_PLIS, bouton.dataset.pli))
          return true
        },
        click(vue, evenement) {
          const bouton = evenement.target instanceof Element ? evenement.target.closest<HTMLElement>(".oto-editeur-chevron") : null
          if (!bouton?.dataset.pli) return false
          evenement.preventDefault()
          // Un clic au clavier (`detail` nul) ; celui de la souris a déjà basculé à l'appui.
          if (evenement.detail === 0) vue.dispatch(vue.state.tr.setMeta(CLE_DES_PLIS, bouton.dataset.pli))
          return true
        },
      },
    },
  })
}
