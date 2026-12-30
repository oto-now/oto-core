// Un bloc de code de l'éditeur riche : son `<pre>`, tel que le lecteur le montre, et « Copier » posé dans son coin. Sans
// cette vue, le bouton n'existait qu'à la lecture. En DOM simple, sans la vue React de Tiptap : son enveloppe changeait
// le premier niveau du document, où la gouttière et les styles attendent le `<pre>`.
import type { NodeViewRenderer } from "@tiptap/core"
import { copierLeTexte } from "../../components/presse-papiers"
import { CODE } from "../libelles"

const RETOUR_MS = 2_000

export const vueDuCode: NodeViewRenderer = ({ node }) => {
  let courant = node
  let minuterie: ReturnType<typeof setTimeout> | undefined

  const dom = document.createElement("pre")
  dom.className = "oto-editeur-code"
  const contentDOM = dom.appendChild(document.createElement("code"))
  const zone = dom.appendChild(document.createElement("span"))
  zone.className = "oto-code-copy"
  zone.contentEditable = "false"
  const bouton = zone.appendChild(document.createElement("button"))
  bouton.type = "button"
  bouton.className = "oto-btn"
  bouton.dataset.variant = "secondary"
  bouton.dataset.size = "sm"
  const dire = (texte: string) => {
    bouton.textContent = texte
  }
  const montrer = () => {
    zone.hidden = courant.textContent === ""
  }
  dire(CODE.copier)
  montrer()
  // L'appui ne déplace ni le focus ni la sélection de l'écriture.
  bouton.addEventListener("mousedown", (evenement) => evenement.preventDefault())
  bouton.addEventListener("click", async () => {
    dire((await copierLeTexte(courant.textContent)) ? CODE.copie : CODE.echec)
    clearTimeout(minuterie)
    minuterie = setTimeout(() => dire(CODE.copier), RETOUR_MS)
  })

  return {
    dom,
    contentDOM,
    update: (suivant) => {
      if (suivant.type !== courant.type) return false
      courant = suivant
      montrer()
      return true
    },
    stopEvent: (evenement) => evenement.target instanceof Node && zone.contains(evenement.target),
    ignoreMutation: (mutation) => mutation.type !== "selection" && !contentDOM.contains(mutation.target),
    destroy: () => clearTimeout(minuterie),
  }
}
