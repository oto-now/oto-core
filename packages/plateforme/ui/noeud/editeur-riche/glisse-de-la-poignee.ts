"use client"

// Le glissé de la poignée de l'éditeur riche (étape 5), comme dans l'éditeur actuel (`glisser.ts`) : un appui qui bouge de
// plus de 4 px glisse le bloc, son groupe sélectionné, ou un titre et sa section, repliée ou non ; une ligne montre où il
// se posera, la page défile aux bords, et le lâcher le pose en une écriture ; en deçà, c'est un clic, et le clic qui finit
// un glissé n'ouvre pas le menu. Le dépôt est refusé, et le dit, pendant un conflit ou au-delà de `BLOCKS_MAX` blocs.
import { useRef, useState, type MouseEvent as EvenementDeSouris, type PointerEvent as EvenementDePointeur } from "react"
import type { Editor } from "@tiptap/core"
import type { Transaction } from "@tiptap/pm/state"
import { SELECTION } from "../libelles"
import { avecLeursSections, avecSaSection, deplacer } from "./gestes-des-blocs"
import { cibleALaHauteur } from "./places-des-blocs"
import { deRangs, poser } from "./selection-de-blocs"

/** Le seuil d'un glissé (4 px), en deçà un clic, comme l'éditeur actuel (`glisser.ts`). */
const SEUIL_PX = 4
/** La bande des bords de la fenêtre où un glissé fait défiler la page, et le pas par image. */
const BANDE_PX = 40
const PAS_PX = 12

/** Le geste en cours : d'où il part, le groupe qu'il glisse (dès 4 px), et le clic de fin à avaler. */
export type Glisse = { debut: number; groupe: number[] | null; avale: boolean }

type Parametres = {
  editor: Editor
  zone: HTMLElement | null
  rang: number
  /** Le groupe sélectionné, quand la poignée en est. */
  groupe: readonly number[] | null
  envoyer: (tr: Transaction | null, message?: string) => void
  /** Le dépôt sur ces rangs est refusé (un conflit ouvert, plus de `BLOCKS_MAX` blocs), et l'a dit. */
  refuser: (rangs: readonly number[]) => boolean
}

export function useGlisseDeLaPoignee({ editor, zone, rang, groupe, envoyer, refuser }: Parametres) {
  const [ligne, setLigne] = useState<number | null>(null)
  const glisse = useRef<Glisse | null>(null)
  const defile = useRef<number | null>(null)
  const arreterLeDefilement = () => {
    if (defile.current !== null) cancelAnimationFrame(defile.current)
    defile.current = null
  }

  const onPointerDown = (evenement: EvenementDePointeur<HTMLButtonElement>) => {
    if (evenement.button !== 0) return
    evenement.currentTarget.setPointerCapture(evenement.pointerId)
    glisse.current = { debut: evenement.clientY, groupe: null, avale: false }
  }
  const onPointerMove = (evenement: EvenementDePointeur<HTMLButtonElement>) => {
    const tenu = glisse.current
    if (!tenu) return
    if (!tenu.groupe) {
      if (Math.abs(evenement.clientY - tenu.debut) < SEUIL_PX) return
      tenu.groupe = avecLeursSections(editor.state.doc, groupe ?? avecSaSection(editor.state.doc, rang))
      editor.view.dispatch(poser(editor.state.tr, deRangs(editor.state, tenu.groupe)))
    }
    const lu = cibleALaHauteur(editor, evenement.clientY)
    setLigne(lu && zone ? lu.ligne - zone.getBoundingClientRect().top : null)
    // Aux bords de la fenêtre, la page défile, et continue tant que le pointeur y reste.
    const pas = evenement.clientY < BANDE_PX ? -PAS_PX : evenement.clientY > window.innerHeight - BANDE_PX ? PAS_PX : 0
    arreterLeDefilement()
    if (pas !== 0) {
      const tour = () => {
        window.scrollBy(0, pas)
        defile.current = requestAnimationFrame(tour)
      }
      defile.current = requestAnimationFrame(tour)
    }
  }
  const onPointerUp = (evenement: EvenementDePointeur<HTMLButtonElement>) => {
    const tenu = glisse.current
    glisse.current = null
    arreterLeDefilement()
    setLigne(null)
    if (!tenu?.groupe) return
    // Le clic qui termine le glissé n'ouvre pas le menu.
    glisse.current = { debut: 0, groupe: null, avale: true }
    const lu = cibleALaHauteur(editor, evenement.clientY)
    const tr = lu && !refuser(tenu.groupe) ? deplacer(editor.state, tenu.groupe, lu.cible) : null
    if (tr) envoyer(poser(tr, null), tenu.groupe.length > 1 ? SELECTION.deplaces(tenu.groupe.length) : undefined)
    else editor.view.dispatch(poser(editor.state.tr, null))
  }
  const onPointerCancel = () => {
    glisse.current = null
    arreterLeDefilement()
    setLigne(null)
  }
  /** Le clic qui finit un glissé : avalé, il n'ouvre pas le menu ; `true` s'il l'a été. */
  const avaler = (evenement: EvenementDeSouris<HTMLButtonElement>): boolean => {
    if (!glisse.current?.avale) return false
    glisse.current = null
    evenement.preventDefault()
    evenement.stopPropagation()
    return true
  }
  return { ligne, glisse, avaler, gestionnaires: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel } }
}
