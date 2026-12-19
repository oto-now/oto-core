"use client"

// Les vues de nœud de l'éditeur riche (étape 3) : un bloc sans contenu dans le document (tableau, repli, image, fichier,
// cadre, référence, séparateur, appel, type inconnu) se rend comme à la lecture, par `RenduDUnBloc`, dans un atome qu'on
// sélectionne, copie, déplace et supprime d'un geste ; un diagramme montre sa source, qu'on écrit, et son dessin dessous.
// Les vues React sont des portails de `EditorContent` : elles lisent le contexte de l'éditeur (`ContexteDesLiens`).
import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react"
import type { Resultat } from "../../api/resultat"
import { DiagrammeMermaid } from "../diagramme-mermaid"
import type { CiblesDesLiens } from "../en-ligne"
import { DIAGRAMME } from "../libelles"
import { RenduDUnBloc } from "../rendu-des-blocs"

/** Ce que les vues de nœud lisent pour rendre un lien ou une référence, comme l'éditeur actuel (`LiensDesBlocs`). */
export type LiensDeLaVue = {
  prefixe: string
  cibles?: CiblesDesLiens
  lecture?: Promise<Resultat<Record<string, unknown>>>
  referencesRendues?: Readonly<Record<string, ReactNode>>
}

export const ContexteDesLiens = createContext<LiensDeLaVue>({ prefixe: "/n/" })

/** Un bloc sans contenu dans le document, rendu comme à la lecture ; sélectionné, il porte le contour de la sélection. */
export function VueDUnAtome({ node, selected }: ReactNodeViewProps) {
  const liens = useContext(ContexteDesLiens)
  const { id, ref, type, texte, donnees } = node.attrs as { id: string | null; ref: string | null; type: string; texte: string | null; donnees: Record<string, unknown> }
  const bloc = { ...(id ? { id } : {}), ...(ref ? { ref } : {}), type, text: texte, data: donnees }
  return (
    <NodeViewWrapper className="oto-editeur-atome" data-bloc={type} data-selectionne={selected ? "" : undefined} contentEditable={false}>
      <RenduDUnBloc bloc={bloc} Lien="a" hrefDuChemin={(chemin) => `${liens.prefixe}${chemin}`} cibles={liens.cibles} lecture={liens.lecture} rendu={id ? liens.referencesRendues?.[id] : undefined} />
    </NodeViewWrapper>
  )
}

/** Le texte après une pause de frappe : le dessin ne se refait pas à chaque touche. */
function useApresLaFrappe(texte: string, delai = 400): string {
  const [pose, setPose] = useState(texte)
  useEffect(() => {
    const minuteur = setTimeout(() => setPose(texte), delai)
    return () => clearTimeout(minuteur)
  }, [texte, delai])
  return pose
}

/** Un diagramme : sa source, qu'on écrit comme du code, puis son dessin, hors de l'édition. */
export function VueDuDiagramme({ node }: ReactNodeViewProps) {
  const texte = useApresLaFrappe(node.textContent)
  return (
    <NodeViewWrapper as="figure" className="oto-code oto-editeur-diagramme" data-kind="mermaid">
      <figcaption className="oto-code-head" contentEditable={false}>
        {DIAGRAMME.legende}
      </figcaption>
      <pre>
        <NodeViewContent<"code"> as="code" />
      </pre>
      <div className="oto-editeur-dessin" contentEditable={false}>
        {texte.trim() !== "" && <DiagrammeMermaid texte={texte}>{null}</DiagrammeMermaid>}
      </div>
    </NodeViewWrapper>
  )
}
