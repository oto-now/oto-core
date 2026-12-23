"use client"

// Les gestes d'un bloc à sa droite dans l'éditeur riche (étape 5) : « Commenter ce bloc », « Historique du bloc » et la
// pastille de ses fils, ceux de l'éditeur actuel (`BulleDeBloc`), dans une rangée posée sur le bloc (`.oto-block-menu`,
// `blocks.css`, `node-page.css`). À la souris, ceux du bloc survolé ou du curseur (`Gouttiere`) ; au doigt (`hover: none`),
// ceux de chaque bloc restent montrés, comme dans l'éditeur actuel, où chaque rangée porte sa bulle : leurs places se
// relisent à chaque transaction et quand le document change de taille, une fois par image.
import { useEffect, useState } from "react"
import { ChatText } from "@phosphor-icons/react/dist/csr/ChatText"
import { ClockCounterClockwise } from "@phosphor-icons/react/dist/csr/ClockCounterClockwise"
import type { Editor } from "@tiptap/core"
import { Icon } from "../../ds/react/icon"
import { DropdownMenu, type MenuItem } from "../../ds/react/overlays"
import { IconButton } from "../../ds/react/primitives"
import { BulleDeBloc } from "../commentaires/bulle-de-bloc"
import { useCommentaires } from "../commentaires/contexte"
import { BULLE } from "../commentaires/libelles"
import { useHistorique } from "../historique-du-noeud"
import { ACTIONS } from "../libelles"
import { premiersMots } from "../editeur/modele"
import { blocDuNoeud } from "./document"
import { cache, placeDuBloc, type Place } from "./places-des-blocs"

/**
 * Au doigt, les gestes d'un bloc tiennent dans un seul bouton, à droite de sa première ligne, dans la colonne gardée
 * pour eux : « Commenter ce bloc », « Historique du bloc », et ses fils ouverts, dans un menu. Les deux boutons de
 * l'éditeur actuel, côte à côte, sortaient de l'écran à 390 px, et l'un sous l'autre débordaient sur le bloc suivant.
 */
function GestesAuDoigt({ bloc, mots }: { bloc: string; mots: string }) {
  const commentaires = useCommentaires()
  const historique = useHistorique()
  if (!commentaires || !commentaires.blocsPublies.has(bloc)) return null
  const fils = commentaires.lecture.phase === "lue" ? commentaires.lecture.vue.threads : []
  const ouverts = fils.filter((fil) => fil.block === bloc && fil.status === "open")
  const items: MenuItem[] = [
    ...(ouverts.length > 0 ? [{ label: BULLE.filsAide(ouverts.length), icon: <Icon as={ChatText} size="xs" />, onSelect: () => commentaires.ouvrirLeFil(ouverts[0].id, true) }] : []),
    { label: BULLE.nom(mots), icon: <Icon as={ChatText} size="xs" />, onSelect: () => commentaires.commenter(bloc, null) },
    ...(historique ? [{ label: BULLE.historique(mots), icon: <Icon as={ClockCounterClockwise} size="xs" />, onSelect: () => historique.ouvrir({ block: bloc }) }] : []),
  ]
  const declencheur = (
    <IconButton size="sm" label={`${ACTIONS.gestesDuBloc} — ${mots}`} className="oto-bulle oto-editeur-gestes-au-doigt" data-actif={commentaires.blocActif === bloc ? "" : undefined}>
      <Icon as={ChatText} size="xs" />
      {ouverts.length > 0 && <span aria-hidden="true">{ouverts.length}</span>}
    </IconButton>
  )
  return <DropdownMenu side="bottom" align="end" trigger={declencheur} items={items} />
}

/**
 * La rangée des gestes d'un bloc, à sa hauteur, sur toute la largeur de la zone : ses gestes se posent dans la colonne
 * gardée à droite du texte, même pour un bloc plus large que lui (un code, un tableau qui défile). Rien pour un bloc
 * jamais écrit, ni hors d'une page qui se commente.
 */
export function GestesDuBloc({ id, mots, place, auDoigt = false }: { id: unknown; mots: string; place: Place; auDoigt?: boolean }) {
  if (typeof id !== "string") return null
  return (
    <div className="oto-editeur-rangee" style={{ top: place.haut, left: 0, right: 0, height: place.bas - place.haut }}>
      <div className="oto-block-menu">{auDoigt ? <GestesAuDoigt bloc={id} mots={mots} /> : <BulleDeBloc bloc={id} mots={mots} />}</div>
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
  return rangees.map(({ id, mots, place }) => <GestesDuBloc key={id} id={id} mots={mots} place={place} auDoigt />)
}
