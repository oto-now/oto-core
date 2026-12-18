// Les plis des titres dans l'éditeur riche (étape 6), comme dans l'éditeur actuel (`plis-de-l-editeur.ts`) : chaque titre
// porte un chevron devant son texte ; il replie sa section (jusqu'au titre suivant de niveau égal ou supérieur, `avecSaSection`)
// sans rien envoyer, et ce navigateur s'en souvient par l'`id` du bloc (`plis-gardes.ts`). Un titre sans section garde
// son chevron, à demi-opacité. Les blocs d'une section repliée restent dans le document, cachés (`oto-editeur-replie`).
// Un titre pas encore écrit (sans `id`) n'a pas de chevron : son état ne se garderait pas.
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { garderLePli, plisGardes } from "../plis-gardes"
import { PLIS } from "../libelles"
import { avecSaSection, positionDuBloc } from "./gestes-des-blocs"

const CLE_DES_PLIS = new PluginKey<ReadonlySet<string>>("plisDesTitres")

/** Les titres repliés, par `id`. */
export const titresReplies = (etat: EditorState): ReadonlySet<string> => CLE_DES_PLIS.getState(etat) ?? new Set()

/** Le chevron d'un titre : un bouton hors du texte, nommé par ce qu'il fera. */
function chevron(id: string, ouvert: boolean, nom: string, vide: boolean): HTMLElement {
  const bouton = document.createElement("button")
  bouton.type = "button"
  bouton.className = "oto-editeur-chevron"
  bouton.contentEditable = "false"
  bouton.dataset.pli = id
  bouton.setAttribute("aria-expanded", String(ouvert))
  bouton.setAttribute("aria-label", PLIS.section(ouvert, nom))
  if (vide) bouton.dataset.vide = ""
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
    decorations.push(Decoration.widget(position + 1, () => chevron(id, ouvert, noeud.textContent, section.length === 0), { side: -1, key: `${id}:${ouvert}:${section.length === 0}`, ignoreSelection: true }))
    if (ouvert) return
    decorations.push(Decoration.node(position, position + noeud.nodeSize, { "data-replie": "" }))
    for (const cache of section) {
      const debut = positionDuBloc(doc, cache)
      decorations.push(Decoration.node(debut, debut + doc.child(cache).nodeSize, { class: "oto-editeur-replie" }))
    }
  })
  return DecorationSet.create(doc, decorations)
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
      handleDOMEvents: {
        mousedown(vue, evenement) {
          const bouton = evenement.target instanceof Element ? evenement.target.closest<HTMLElement>(".oto-editeur-chevron") : null
          if (!bouton?.dataset.pli) return false
          evenement.preventDefault()
          vue.dispatch(vue.state.tr.setMeta(CLE_DES_PLIS, bouton.dataset.pli))
          return true
        },
      },
    },
  })
}
