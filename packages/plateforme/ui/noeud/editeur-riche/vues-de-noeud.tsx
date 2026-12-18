"use client"

// Les vues de nœud de l'éditeur riche (étape 3) : un bloc sans contenu dans le document (cadre, référence, séparateur,
// appel, type inconnu) se rend comme à la lecture ; depuis l'étape 6, un tableau simple, un menu dépliant, une image ou un
// fichier s'écrit avec le composant de l'éditeur actuel, par `RenduDUnBloc`, dans un atome qu'on
// sélectionne, copie, déplace et supprime d'un geste ; un diagramme se lit dessiné, sa source montrée par un clic.
// Les vues React sont des portails de `EditorContent` : elles lisent le contexte de l'éditeur (`ContexteDesLiens`).
import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import type { Editor } from "@tiptap/core"
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react"
import type { Resultat } from "../../api/resultat"
import type { CiblesDesLiens } from "../en-ligne"
import { DIAGRAMME } from "../libelles"
import type { LiensDesBlocs } from "../editeur/champ-de-bloc"
import { FichierEdite } from "../editeur/fichier-edite"
import { premiersMots, type BlocEdite } from "../editeur/modele"
import { RepliEdite } from "../editeur/repli-edite"
import { TableauEdite } from "../editeur/tableau-edite"
import { RenduDUnBloc } from "../rendu-des-blocs"
import { ContexteDuRegistre, useCleDeLAtome } from "./blocs-composes"

/** Ce que les vues de nœud lisent pour rendre un lien ou une référence, comme l'éditeur actuel (`LiensDesBlocs`). */
export type LiensDeLaVue = {
  prefixe: string
  cibles?: CiblesDesLiens
  lecture?: Promise<Resultat<Record<string, unknown>>>
  referencesRendues?: Readonly<Record<string, ReactNode>>
}

export const ContexteDesLiens = createContext<LiensDeLaVue>({ prefixe: "/n/" })

/** Les blocs composés que l'éditeur actuel écrit en place, avec ses composants (étape 6). */
const COMPOSES: ReadonlySet<string> = new Set(["simple_table", "toggle", "image", "file"])

/**
 * Un bloc sans contenu dans le document : un tableau simple, un menu dépliant, une image ou un fichier s'écrivent avec les
 * composants de l'éditeur actuel (`blocs-composes.tsx`) ; tout autre bloc se rend comme à la lecture. Sélectionné, il
 * porte le contour de la sélection.
 */
export function VueDUnAtome({ node, selected, getPos }: ReactNodeViewProps) {
  const liens = useContext(ContexteDesLiens)
  const { cle } = useCleDeLAtome(() => getPos())
  const { id, ref, type, texte, donnees, revision, cle: clef } = node.attrs as { id: string | null; ref: string | null; type: string; texte: string | null; donnees: Record<string, unknown>; revision: number | null; cle: string | null }
  const bloc = { ...(id ? { id } : {}), ...(ref ? { ref } : {}), ...(revision !== null ? { revision } : {}), type, text: texte, data: donnees, key: clef }
  const pourLActuel = { prefixe: liens.prefixe, cibles: liens.cibles, lecture: liens.lecture }
  return (
    <NodeViewWrapper className="oto-editeur-atome" data-bloc={type} data-compose={COMPOSES.has(type) ? "" : undefined} data-selectionne={selected ? "" : undefined} contentEditable={false}>
      {type === "simple_table" ? (
        <BlocCompose cle={cle} genre="tableau" bloc={bloc} liens={pourLActuel} />
      ) : type === "toggle" ? (
        <BlocCompose cle={cle} genre="repli" bloc={bloc} liens={pourLActuel} />
      ) : type === "image" || type === "file" ? (
        <FichierEdite rangee={{ cle, bloc }} erreur={null} lectureSeule={false} prefixe={liens.prefixe} />
      ) : (
        <RenduDUnBloc bloc={bloc} Lien="a" hrefDuChemin={(chemin) => `${liens.prefixe}${chemin}`} cibles={liens.cibles} lecture={liens.lecture} rendu={id ? liens.referencesRendues?.[id] : undefined} />
      )}
    </NodeViewWrapper>
  )
}

/** Un tableau simple ou un menu dépliant, écrit par le composant de l'éditeur actuel ; la cellule courante va au registre. */
function BlocCompose({ cle, genre, bloc, liens }: { cle: string; genre: "tableau" | "repli"; bloc: BlocEdite; liens: LiensDesBlocs }) {
  const registre = useContext(ContexteDuRegistre)
  if (genre === "tableau") return <TableauEdite cle={cle} bloc={bloc} lectureSeule={false} liens={liens} suivre={(cellule) => registre?.suivre(cle, cellule)} />
  return <RepliEdite cle={cle} bloc={bloc} mots={premiersMots(bloc)} lectureSeule={false} liens={liens} />
}

/**
 * Le curseur est-il dans le nœud de la vue, le document ayant le focus ? Un diagramme ne montre sa source que là, comme
 * le champ de l'éditeur actuel ne se monte que sur le bloc touché.
 */
function useCurseurDedans(editor: Editor, getPos: () => number | undefined, taille: number): boolean {
  const [dedans, setDedans] = useState(false)
  useEffect(() => {
    const suivre = () => {
      const position = getPos()
      const { from, to } = editor.state.selection
      setDedans(editor.view.hasFocus() && position !== undefined && from > position && to < position + taille)
    }
    suivre()
    const evenements = ["selectionUpdate", "focus", "blur", "transaction"] as const
    for (const evenement of evenements) editor.on(evenement, suivre)
    return () => {
      for (const evenement of evenements) editor.off(evenement, suivre)
    }
  }, [editor, getPos, taille])
  return dedans
}

/**
 * Un diagramme, comme dans l'éditeur actuel (1.1.4, `DiagrammeAuRepos`) : non vide et hors du curseur, il se lit comme
 * à la lecture, le dessin puis « Voir le code » replié (`RenduDUnBloc`) ; un clic sur le dessin, ou le curseur qui y
 * entre au clavier, montre sa source, qu'on écrit sur le fond du code ; le curseur sorti, le dessin revient. La source
 * reste dans le document, cachée au repos : l'historique, la sélection et l'envoi ne changent pas.
 */
export function VueDuDiagramme({ node, editor, getPos }: ReactNodeViewProps) {
  const dedans = useCurseurDedans(editor, getPos, node.nodeSize)
  const texte = node.textContent
  const auRepos = !dedans && texte.trim() !== ""
  const ouvrir = () => {
    const position = getPos()
    if (position === undefined) return
    editor.chain().focus().setTextSelection(position + node.nodeSize - 1).run()
  }
  return (
    <NodeViewWrapper className="oto-editeur-diagramme" data-au-repos={auRepos ? "" : undefined}>
      {auRepos && (
        <div role="group" aria-label={DIAGRAMME.legende} tabIndex={0} className="oto-editeur-diagramme-lu" contentEditable={false} onClick={(evenement) => !(evenement.target instanceof Element && evenement.target.closest("details")) && ouvrir()} onFocus={(evenement) => evenement.target === evenement.currentTarget && ouvrir()}>
          <RenduDUnBloc bloc={{ type: "mermaid", text: texte, data: node.attrs.donnees as Record<string, unknown> }} Lien="a" hrefDuChemin={(chemin) => chemin} />
        </div>
      )}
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
