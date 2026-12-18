"use client"

// L'éditeur riche d'une page (étape 3, `docs/conception/editeur-de-blocs.md § Éditeur riche`), derrière l'option de
// l'hôte `editeurRiche` (désactivée par défaut) : il charge sa vue par `import()`, pour qu'une page lue, ou écrite avec
// l'éditeur actuel, ne télécharge ni TipTap ni ProseMirror. Le temps du chargement, la page se lit comme à la lecture.
import { useEffect, useState, type ComponentType } from "react"
import { Reader } from "../../ds/react/reader"
import { EDITEUR_RICHE } from "../libelles"
import { RenduDUnBloc } from "../rendu-des-blocs"
import type { VueDuDocumentProps } from "./vue"

export function EditeurRiche(props: VueDuDocumentProps) {
  const [Vue, setVue] = useState<ComponentType<VueDuDocumentProps> | null>(null)
  useEffect(() => {
    let monte = true
    void import("./vue").then((module) => {
      if (monte) setVue(() => module.VueDuDocument)
    })
    return () => {
      monte = false
    }
  }, [])
  if (Vue) return <Vue {...props} />
  return (
    <Reader data-reading="blocs" aria-busy="true" aria-label={EDITEUR_RICHE.chargement}>
      {props.blocs.map((bloc) => (
        <RenduDUnBloc key={bloc.id} bloc={bloc} Lien="a" hrefDuChemin={(chemin) => `${props.prefixeDesPages}${chemin}`} cibles={props.cibles} rendu={props.referencesRendues?.[bloc.id]} />
      ))}
    </Reader>
  )
}
