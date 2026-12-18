"use client"

// Les vues de nœud de l'éditeur riche (étape 3) : un bloc sans contenu dans le document (cadre, référence, séparateur,
// appel, type inconnu) se rend comme à la lecture ; depuis l'étape 6, un tableau simple, un menu dépliant, une image ou un
// fichier s'écrit avec le composant de l'éditeur actuel, par `RenduDUnBloc`, dans un atome qu'on
// sélectionne, copie, déplace et supprime d'un geste ; un diagramme montre sa source, qu'on écrit, et son dessin dessous.
// Les vues React sont des portails de `EditorContent` : elles lisent le contexte de l'éditeur (`ContexteDesLiens`).
import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react"
import type { Resultat } from "../../api/resultat"
import { DiagrammeMermaid } from "../diagramme-mermaid"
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
