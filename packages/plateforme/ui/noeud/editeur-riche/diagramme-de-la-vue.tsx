"use client"

// Le diagramme de l'éditeur riche, comme dans l'éditeur actuel (1.1.4, `DiagrammeAuRepos`) : au repos, il se lit comme à
// la lecture, le dessin puis « Voir le code » replié, qui déplie le code dessous ; un clic sur le dessin, ou le curseur
// qui y entre au clavier, montre sa source, qu'on écrit sur le fond du code. Pendant l'écriture, le dessin reste
// au-dessus de la source, redessiné peu après la frappe (décision de JB du 19/12/2026) : le dessin d'avant reste jusqu'au
// suivant, sans clignoter ; un code invalide garde le dernier dessin valide, et le dit en une ligne discrète. La source
// reste dans le document, cachée au repos : l'historique, la sélection et l'envoi ne changent pas.
import { useEffect, useId, useRef, useState } from "react"
import type { Editor } from "@tiptap/core"
import { TextSelection } from "@tiptap/pm/state"
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react"
import { dessinable, dessiner, nomDuDiagramme } from "../diagramme-mermaid"
import { DIAGRAMME } from "../libelles"
import { Preformate } from "../rendu-des-blocs"
import { EDITEUR_RICHE } from "./libelles"

/**
 * Début et Fin dans le code d'un diagramme : le début ou la fin de sa ligne, lus dans le texte. WebKit, laissé à lui-même,
 * sortait du code par Fin sur sa dernière ligne, et la frappe suivante partait dans le bloc d'après. `false` hors d'un
 * diagramme : la touche suit son cours.
 */
export function allerAuBordDeLaLigne(editor: Editor, sens: -1 | 1): boolean {
  const { $head } = editor.state.selection
  if ($head.parent.type.name !== "mermaid") return false
  const texte = $head.parent.textContent
  const ici = $head.parentOffset
  const saut = sens > 0 ? texte.indexOf("\n", ici) : texte.lastIndexOf("\n", ici - 1)
  const cible = sens > 0 ? (saut < 0 ? texte.length : saut) : saut + 1
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, $head.start() + cible)).scrollIntoView())
  return true
}

/** Le délai après la dernière frappe avant de redessiner : le dessin ne se refait pas à chaque touche. */
const DELAI_DU_DESSIN_MS = 400

/**
 * Le curseur est-il dans le nœud de la vue, le document ayant le focus ? La taille du nœud se lit dans l'état courant,
 * jamais celle du rendu précédent : une frappe à la fin du code (Entrée sur la dernière ligne) restait sinon « dehors »
 * le temps d'un rendu, la source se cachait, et la frappe suivante partait dans le bloc d'après.
 */
function useCurseurDedans(editor: Editor, getPos: () => number | undefined): boolean {
  const [dedans, setDedans] = useState(false)
  useEffect(() => {
    const suivre = () => {
      const position = getPos()
      const noeud = position === undefined ? null : editor.state.doc.nodeAt(position)
      const { from, to } = editor.state.selection
      setDedans(editor.view.hasFocus() && position !== undefined && noeud !== null && from > position && to < position + noeud.nodeSize)
    }
    suivre()
    const evenements = ["selectionUpdate", "focus", "blur", "transaction"] as const
    for (const evenement of evenements) editor.on(evenement, suivre)
    return () => {
      for (const evenement of evenements) editor.off(evenement, suivre)
    }
  }, [editor, getPos])
  return dedans
}

type Dessin = { svg: string | null; invalide: boolean }

/** Le dessin du code : le premier tout de suite, les suivants après la frappe ; le dernier dessin valide reste. */
function useDessin(texte: string, racine: React.RefObject<HTMLElement | null>): Dessin {
  const prefixe = `mermaid-vue-${useId().replace(/[^\w-]/g, "")}`
  const [dessin, setDessin] = useState<Dessin>({ svg: null, invalide: false })
  const tour = useRef(0)
  const premier = useRef(true)
  useEffect(() => {
    if (!dessinable() || texte.trim() === "") return
    const ce = ++tour.current
    const lancer = () => {
      const sombre = racine.current?.closest(".dark") != null
      // Un id par dessin : mermaid retire du document tout élément qui porte l'id qu'il dessine.
      dessiner(`${prefixe}-${ce}`, texte, sombre).then(
        (svg) => {
          if (ce === tour.current && svg !== null) setDessin({ svg, invalide: false })
        },
        () => {
          if (ce === tour.current) setDessin((avant) => ({ svg: avant.svg, invalide: true }))
        },
      )
    }
    if (premier.current) {
      premier.current = false
      lancer()
      return
    }
    const minuteur = setTimeout(lancer, DELAI_DU_DESSIN_MS)
    return () => clearTimeout(minuteur)
  }, [texte, prefixe, racine])
  return dessin
}

export function VueDuDiagramme({ node, editor, getPos }: ReactNodeViewProps) {
  const dedans = useCurseurDedans(editor, getPos)
  const texte = node.textContent
  const auRepos = !dedans && texte.trim() !== ""
  const racine = useRef<HTMLDivElement>(null)
  const { svg, invalide } = useDessin(texte, racine)
  const ouvrir = () => {
    const position = getPos()
    const noeud = position === undefined ? null : editor.state.doc.nodeAt(position)
    if (position === undefined || !noeud) return
    editor.chain().focus().setTextSelection(position + noeud.nodeSize - 1).run()
  }
  const image = svg && (
    // Assaini par mermaid (`securityLevel: "strict"`, DOMPurify), comme à la lecture (`diagramme-mermaid.tsx`).
    <div role="img" aria-label={DIAGRAMME.nom(nomDuDiagramme(texte))} className="oto-diagramme-dessin" dangerouslySetInnerHTML={{ __html: svg }} />
  )
  return (
    <NodeViewWrapper className="oto-editeur-diagramme" data-au-repos={auRepos ? "" : undefined}>
      <div ref={racine} contentEditable={false}>
        {auRepos ? (
          <div role="group" aria-label={DIAGRAMME.legende} tabIndex={0} className="oto-editeur-diagramme-lu" onMouseDown={(evenement) => {
              // « Voir le code » se replie et se déplie seul ; ailleurs (le dessin, le code déplié), l'appui ouvre la
              // source, sans laisser au navigateur poser sa sélection dans ce qui va disparaître (WebKit l'y gardait).
              if (evenement.target instanceof Element && evenement.target.closest("summary")) return
              evenement.preventDefault()
              ouvrir()
            }} onFocus={(evenement) => evenement.target === evenement.currentTarget && ouvrir()}>
            {image}
            {image ? (
              <details className="oto-diagramme-code">
                <summary className="oto-caption rounded-sm focus-visible:ring-2 focus-visible:ring-ink">{DIAGRAMME.voirLeCode}</summary>
                <Preformate genre="mermaid" legende={DIAGRAMME.legende} texte={texte} />
              </details>
            ) : (
              <>
                {invalide && <p className="oto-caption">{DIAGRAMME.invalide}</p>}
                <Preformate genre="mermaid" legende={DIAGRAMME.legende} texte={texte} />
              </>
            )}
          </div>
        ) : (
          texte.trim() !== "" && (
            <div className="oto-editeur-dessin-en-direct">
              {image}
              <p className="oto-caption oto-editeur-dessin-etat" role="status">
                {invalide ? (image ? EDITEUR_RICHE.diagrammeInvalideGarde : DIAGRAMME.invalide) : ""}
              </p>
            </div>
          )
        )}
      </div>
      <figure className="oto-code oto-editeur-source" data-kind="mermaid" hidden={auRepos}>
        <figcaption className="oto-code-head" contentEditable={false}>
          {DIAGRAMME.legende}
        </figcaption>
        <pre>
          <NodeViewContent<"code"> as="code" />
        </pre>
      </figure>
    </NodeViewWrapper>
  )
}
