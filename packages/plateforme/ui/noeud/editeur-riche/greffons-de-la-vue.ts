// Les greffons ProseMirror de la vue de l'éditeur riche (étape 3) : le clic qui suit un lien (D151), les invites d'une page
// vide et du Texte vide sous le curseur, et l'appui long au doigt qui sélectionne sans ouvrir le clavier (décision du
// 17/12/2026). Sans React : `extensions-de-la-vue.tsx` les monte.
import { Plugin } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { EDITEUR, EDITEUR_RICHE } from "../libelles"

/** Le temps d'un appui long au doigt, avant que le navigateur ne sélectionne : le clavier ne s'ouvre pas. */
const APPUI_LONG_MS = 350

/** Le lien sous un clic (D151) : une page citée s'ouvre dans l'onglet, une adresse web dans un nouvel onglet. */
export function suivreLesLiens(): Plugin {
  return new Plugin({
    props: {
      handleClick(view, _position, evenement) {
        if (evenement.button !== 0 || !view.state.selection.empty || !(evenement.target instanceof Element)) return false
        const lien = evenement.target.closest("a[href]")
        if (!(lien instanceof HTMLAnchorElement) || !view.dom.contains(lien) || lien.closest(".oto-editeur-atome")) return false
        if (lien.dataset.lienDePage !== undefined && !(evenement.metaKey || evenement.ctrlKey || evenement.shiftKey)) window.location.assign(lien.href)
        else window.open(lien.href, "_blank", "noopener,noreferrer")
        return true
      },
    },
  })
}

/** L'invite d'une page vide (EDITEUR.invite), et celle du Texte vide qui tient le curseur. */
export function invites(): Plugin {
  return new Plugin({
    props: {
      decorations(etat) {
        const { doc, selection } = etat
        const premier = doc.firstChild
        if (doc.childCount === 1 && premier?.type.name === "paragraph" && premier.content.size === 0) {
          return DecorationSet.create(doc, [Decoration.node(0, premier.nodeSize, { class: "oto-editeur-invite", "data-invite": EDITEUR.invite })])
        }
        const { $from } = selection
        if (!selection.empty || $from.depth !== 1 || $from.parent.type.name !== "paragraph" || $from.parent.content.size > 0) return null
        const position = $from.before(1)
        return DecorationSet.create(doc, [Decoration.node(position, position + $from.parent.nodeSize, { class: "oto-editeur-invite", "data-invite": EDITEUR_RICHE.inviteDuBloc })])
      },
    },
  })
}

/**
 * Au doigt (décision du 17/12/2026) : un toucher pose le curseur et ouvre le clavier ; un appui long sélectionne sans
 * l'ouvrir. L'appui qui dure passe la zone en `inputmode="none"` avant que le navigateur ne sélectionne ; le toucher
 * suivant le lui rend.
 */
export function gestesAuDoigt(): Plugin {
  let minuteur: ReturnType<typeof setTimeout> | undefined
  let depart: { x: number; y: number } | null = null
  const annuler = () => {
    clearTimeout(minuteur)
    minuteur = undefined
  }
  return new Plugin({
    props: {
      handleDOMEvents: {
        touchstart(view: EditorView, evenement: TouchEvent) {
          const doigt = evenement.touches[0]
          depart = doigt ? { x: doigt.clientX, y: doigt.clientY } : null
          annuler()
          minuteur = setTimeout(() => {
            minuteur = undefined
            view.dom.setAttribute("inputmode", "none")
          }, APPUI_LONG_MS)
          return false
        },
        touchmove(_view: EditorView, evenement: TouchEvent) {
          const doigt = evenement.touches[0]
          if (depart && doigt && Math.hypot(doigt.clientX - depart.x, doigt.clientY - depart.y) > 10) annuler()
          return false
        },
        touchend(view: EditorView) {
          // Un toucher court : le clavier revient.
          if (minuteur !== undefined) view.dom.removeAttribute("inputmode")
          annuler()
          return false
        },
      },
    },
  })
}
