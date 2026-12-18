"use client"

// Les gestes d'un bloc à sa droite dans l'éditeur riche (étape 5) : « Commenter ce bloc », « Historique du bloc » et la
// pastille de ses fils, ceux de l'éditeur actuel (`BulleDeBloc`), dans une rangée posée sur le bloc (`.oto-block-menu`,
// `blocks.css`, `node-page.css`). À la souris, ceux du bloc survolé ou du curseur (`Gouttiere`) ; au doigt (`hover: none`),
// ceux de chaque bloc restent montrés, comme dans l'éditeur actuel, où chaque rangée porte sa bulle : leurs places se
// relisent à chaque transaction et quand le document change de taille, une fois par image.
import { useEffect, useState } from "react"
import type { Editor } from "@tiptap/core"
import { BulleDeBloc } from "../commentaires/bulle-de-bloc"
import { premiersMots } from "../editeur/modele"
import { blocDuNoeud } from "./document"
import { cache, placeDuBloc, type Place } from "./places-des-blocs"

/** La rangée des gestes d'un bloc, posée sur lui ; rien pour un bloc jamais écrit, ni hors d'une page qui se commente. */
export function GestesDuBloc({ id, mots, place }: { id: unknown; mots: string; place: Place }) {
  if (typeof id !== "string") return null
  return (
    <div className="oto-editeur-rangee" style={{ top: place.haut, left: place.gauche, width: place.droite - place.gauche, height: place.bas - place.haut }}>
      <div className="oto-block-menu">
        <BulleDeBloc bloc={id} mots={mots} />
      </div>
    </div>
  )
}

type Rangee = { id: string; mots: string; place: Place }

/** Les rangées de chaque bloc écrit et montré (une section repliée n'en a pas), à leur place dans la zone. */
function rangeesDe(editor: Editor, zone: HTMLElement): Rangee[] {
  const rangees: Rangee[] = []
  editor.state.doc.forEach((noeud, position, rang) => {
    const id: unknown = noeud.attrs.id
    const element = editor.view.nodeDOM(position)
    if (typeof id !== "string" || !(element instanceof HTMLElement) || cache(element)) return
    rangees.push({ id, mots: premiersMots(blocDuNoeud(noeud)), place: placeDuBloc(editor, rang, element, zone) })
  })
  return rangees
}

/** Au doigt : les gestes de chaque bloc, montrés sans survol. */
export function GestesDeChaqueBloc({ editor, zone }: { editor: Editor; zone: HTMLElement }) {
  const [rangees, setRangees] = useState<Rangee[]>([])
  useEffect(() => {
    let image: number | null = null
    const lire = () => {
      image = null
      setRangees(rangeesDe(editor, zone))
    }
    const relire = () => {
      image ??= requestAnimationFrame(lire)
    }
    relire()
    editor.on("transaction", relire)
    const observateur = new ResizeObserver(relire)
    observateur.observe(editor.view.dom)
    return () => {
      editor.off("transaction", relire)
      observateur.disconnect()
      if (image !== null) cancelAnimationFrame(image)
    }
  }, [editor, zone])
  return rangees.map(({ id, mots, place }) => <GestesDuBloc key={id} id={id} mots={mots} place={place} />)
}
