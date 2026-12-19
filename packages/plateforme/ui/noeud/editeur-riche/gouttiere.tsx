"use client"

// La gouttière de l'éditeur riche (étape 5) : le « + » et la poignée, dans la marge gauche du bloc survolé ou du bloc du
// curseur, à la place qu'ils ont dans l'éditeur actuel (`.oto-block-gutter` de `blocks.css` : deux cases de
// `--space-6`, à gauche du bloc, alignées sur sa première ligne). Le « + » ouvre le choix du bloc à insérer après lui
// (`itemsDuChoix`) ; la poignée ouvre le menu du bloc (Monter, Descendre, Style, Dupliquer, Supprimer), prend des blocs
// avec Maj ou Ctrl/⌘, et se glisse (`glisse-de-la-poignee.ts`). Tirer depuis la marge dessine un rectangle qui sélectionne
// les blocs couverts. Souris et stylet seulement : au doigt, la gouttière ne se montre pas (`hover: none`), comme dans
// l'éditeur actuel, mais les gestes de chaque bloc restent montrés à sa droite (`bulles-des-blocs.tsx`).
//
// Comme dans l'éditeur actuel (`rangee-de-bloc.tsx`) : la gouttière précède le document dans la tabulation (posée dans
// `devant`), Tab sur la poignée entre dans le bloc, ou en sort pour une liste ou un tableau, dont le texte garde Tab ; la
// poignée d'un bloc sélectionné le dit (« Bloc sélectionné ») ; celle d'un bloc en conflit n'ouvre pas de menu ; tout le
// texte d'un bloc sélectionné ouvre le menu de sa poignée, le focus laissé au texte (AC-28 d'E05-S11).
import { useEffect, useRef, useState, useId, type KeyboardEvent as EvenementDeClavier, type MouseEvent as EvenementDeSouris, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { DotsSixVertical } from "@phosphor-icons/react/dist/csr/DotsSixVertical"
import { Plus } from "@phosphor-icons/react/dist/csr/Plus"
import type { Editor } from "@tiptap/core"
import { Selection, type Transaction } from "@tiptap/pm/state"
import { useMediaQuery } from "../../ds/react/hooks"
import { Icon } from "../../ds/react/icon"
import { DropdownMenu } from "../../ds/react/overlays"
import { IconButton } from "../../ds/react/primitives"
import { itemsDuChoix } from "../editeur/choix-de-bloc"
import { apres, GARDENT_TAB, horsDeLaTabulationUnInstant, tabulable } from "../editeur/clavier"
import { formeDe, premiersMots, type Choix } from "../editeur/modele"
import { CHOIX_DE_BLOC, SELECTION } from "../libelles"
import { GestesDeChaqueBloc, GestesDuBloc } from "./bulles-des-blocs"
import { blocDuNoeud } from "./document"
import { positionDuBloc } from "./gestes-des-blocs"
import { useGlisseDeLaPoignee } from "./glisse-de-la-poignee"
import { insertion, itemsDeLaPoignee, type Composes } from "./menus-de-la-gouttiere"
import { EDITEUR_RICHE } from "./libelles"
import { blocALaHauteur, elementDuBloc, placeDuBloc, suivantMontre, type Place } from "./places-des-blocs"
import { basculer, blocDuTexteEntier, deRangs, gesteRefuse, jusqua, poser, rangsSelectionnes } from "./selection-de-blocs"

/** Le seuil d'un rectangle tiré (4 px), en deçà un clic. */
const SEUIL_PX = 4
/** La marge où le pointeur montre encore la gouttière : ses deux cases, et les gestes du bloc à droite. */
const MARGE_PX = 64

type GouttiereProps = {
  editor: Editor
  zone: HTMLElement | null
  /** Où se pose la gouttière : avant le document, pour qu'elle le précède dans la tabulation. */
  devant: HTMLElement | null
  annoncer: (message: string, annulable?: boolean) => void
  composes: Composes
  /** Les blocs en conflit, par `id` : leur poignée n'ouvre pas de menu, et aucun geste qui écrit ne part. */
  conflits: readonly string[]
}

/** Le rang du bloc du curseur ; dans un champ d'un bloc composé (une cellule, un résumé), le bloc de ce champ. */
function rangDuCurseur(editor: Editor): number {
  const actif = document.activeElement
  const dansUnChamp = actif instanceof HTMLElement && actif !== editor.view.dom && editor.view.dom.contains(actif)
  return dansUnChamp ? editor.state.doc.resolve(editor.view.posAtDOM(actif, 0)).index(0) : editor.state.selection.$from.index(0)
}

type Cadre = { haut: number; bas: number; gauche: number; droite: number }

/**
 * Le rectangle de sélection, tiré depuis la marge ou le vide autour du document (tout élément qui contient la zone), jamais
 * depuis un bloc ni un bouton : il prend les blocs qu'il couvre en hauteur (HN-E11S17-a1).
 */
function useRectangle(editor: Editor, zone: HTMLElement | null): Cadre | null {
  const [rectangle, setRectangle] = useState<Cadre | null>(null)
  useEffect(() => {
    if (!zone) return
    const appui = (evenement: PointerEvent) => {
      if (evenement.button !== 0 || evenement.pointerType === "touch" || !(evenement.target instanceof Element)) return
      const cible = evenement.target
      // La marge : un élément qui contient la zone (la colonne, les marges de la page), ou la zone hors du document.
      const dansLaMarge = cible.contains(zone) || (zone.contains(cible) && !editor.view.dom.contains(cible))
      if (!dansLaMarge || cible.closest("button, a, input, textarea, [role=menu], .oto-pop")) return
      const depart = { x: evenement.clientX, y: evenement.clientY }
      let tire = false
      const bouger = (suite: PointerEvent) => {
        if (!tire && Math.hypot(suite.clientX - depart.x, suite.clientY - depart.y) < SEUIL_PX) return
        tire = true
        const [haut, bas] = [Math.min(depart.y, suite.clientY), Math.max(depart.y, suite.clientY)]
        const repere = zone.getBoundingClientRect()
        setRectangle({ haut: haut - repere.top, bas: bas - repere.top, gauche: Math.min(depart.x, suite.clientX) - repere.left, droite: Math.max(depart.x, suite.clientX) - repere.left })
        const rangs: number[] = []
        editor.state.doc.forEach((_noeud, position, un) => {
          const element = editor.view.nodeDOM(position)
          if (!(element instanceof HTMLElement)) return
          const cadre = element.getBoundingClientRect()
          if (cadre.bottom >= haut && cadre.top <= bas) rangs.push(un)
        })
        editor.view.dispatch(poser(editor.state.tr, deRangs(editor.state, rangs)))
      }
      const lacher = () => {
        window.removeEventListener("pointermove", bouger)
        window.removeEventListener("pointerup", lacher)
        setRectangle(null)
        if (tire) editor.view.focus()
      }
      window.addEventListener("pointermove", bouger)
      window.addEventListener("pointerup", lacher)
    }
    document.addEventListener("pointerdown", appui)
    return () => document.removeEventListener("pointerdown", appui)
  }, [editor, zone])

  return rectangle
}

/**
 * Le bloc dont tout le texte est sélectionné (AC-28 d'E05-S11) : son menu s'ouvre à la sélection qui le prend entier, et se
 * ferme quand elle change ; fermé à la main, il ne se rouvre qu'à la prochaine sélection.
 */
function useTexteEntier(editor: Editor): [number | null, () => void] {
  const [rang, setRang] = useState<number | null>(null)
  useEffect(() => {
    const selection = () => setRang(blocDuTexteEntier(editor.state))
    const transaction = () => {
      if (blocDuTexteEntier(editor.state) === null) setRang(null)
    }
    editor.on("selectionUpdate", selection)
    editor.on("transaction", transaction)
    return () => {
      editor.off("selectionUpdate", selection)
      editor.off("transaction", transaction)
    }
  }, [editor])
  return [rang, () => setRang(null)]
}

/**
 * Tab sur la poignée (AC-a6 d'E10-S06, `sortirDuBlocAuClavier`) : le texte d'une liste à puces, numérotée ou d'un tableau
 * garde Tab, la touche sort donc du bloc, vers le « + » du bloc montré suivant (`aller`) ; sans bloc après lui, elle reste
 * au navigateur, qui sort de la page, ce qui suit la poignée dans la zone hors de la tabulation le temps du geste. D'un
 * autre bloc, elle y entre : son texte, le curseur au début s'il était ailleurs, ou le premier champ d'un bloc composé.
 */
function tabulerDepuisLaPoignee(evenement: EvenementDeClavier<HTMLButtonElement>, { editor, zone, rang, aller }: { editor: Editor; zone: HTMLElement | null; rang: number; aller: (rang: number) => void }) {
  if (evenement.key !== "Tab" || evenement.shiftKey || evenement.altKey || evenement.ctrlKey || evenement.metaKey) return
  const noeud = editor.state.doc.child(rang)
  const forme = formeDe(blocDuNoeud(noeud))
  if (forme !== null && GARDENT_TAB.has(forme)) {
    const suivant = suivantMontre(editor, rang + 1)
    if (suivant !== null) {
      evenement.preventDefault()
      return aller(suivant)
    }
    const poignee = evenement.currentTarget
    const suite = zone ? Array.from(zone.querySelectorAll<HTMLElement>("*")).filter((element) => apres(poignee, element) && tabulable(element)) : []
    // Sans doublon : un élément pris deux fois retrouverait le `tabindex` posé par la première prise.
    return horsDeLaTabulationUnInstant([...new Set([editor.view.dom as HTMLElement, ...suite])])
  }
  evenement.preventDefault()
  let texte = noeud.isTextblock
  noeud.descendants((un) => {
    if (un.isTextblock) texte = true
    return !texte
  })
  const champ = texte ? undefined : Array.from(elementDuBloc(editor, rang)?.querySelectorAll<HTMLElement>("*") ?? []).find(tabulable)
  if (champ) return champ.focus()
  const { state } = editor
  if (state.selection.$from.index(0) !== rang) editor.view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(positionDuBloc(state.doc, rang) + 1))))
  editor.view.focus()
}

export function Gouttiere({ editor, zone, devant, annoncer, composes, conflits }: GouttiereProps) {
  const [rang, setRang] = useState<number | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [fige, setFige] = useState(false)
  const [texteEntier, fermerLeTexteEntier] = useTexteEntier(editor)
  const auDoigt = useMediaQuery("(hover: none)")
  const rectangle = useRectangle(editor, zone)
  const etatDeLaSelection = useId()
  const plus = useRef<HTMLButtonElement>(null)
  // Tab sur la poignée d'une liste : le « + » du bloc suivant prend le focus, une fois la gouttière posée sur lui.
  const versLePlus = useRef(false)
  useEffect(() => {
    if (!versLePlus.current) return
    versLePlus.current = false
    plus.current?.focus()
  })

  const ouvert = rang !== null && rang < editor.state.doc.childCount ? rang : null
  const groupe = rangsSelectionnes(editor.state)
  const dansLeGroupe = ouvert !== null && groupe.length > 1 && groupe.includes(ouvert)
  const refuser = (rangs: readonly number[]) => gesteRefuse(rangs, conflits.length > 0, annoncer)
  const envoyer = (tr: Transaction | null, message?: string) => {
    if (!tr) return
    editor.view.dispatch(tr)
    // Le menu rend le focus à son bouton en se fermant, juste après le choix : le document le reprend ensuite.
    setTimeout(() => editor.view.focus(), 0)
    if (message) annoncer(message, true)
  }
  const glissement = useGlisseDeLaPoignee({ editor, zone, rang: ouvert ?? 0, groupe: dansLeGroupe ? groupe : null, envoyer, refuser })
  const { glisse } = glissement

  // Le bloc survolé, sinon celui du curseur quand l'éditeur a le focus ; la gouttière se pose à sa gauche. Elle reste où
  // elle est quand un menu est ouvert, ou pendant un glissé.
  const tenue = fige || texteEntier !== null
  useEffect(() => {
    if (!zone) return
    const poserSur = (lu: { rang: number; element: HTMLElement } | null) => {
      if (!lu) return
      setRang(lu.rang)
      setPlace(placeDuBloc(editor, lu.rang, lu.element, zone))
    }
    // Le pointeur sur le document ou dans sa marge (la gouttière, les gestes du bloc) : un cadre intégré garde ses
    // propres mouvements, on l'approche donc par la marge.
    const survol = (evenement: MouseEvent) => {
      if (tenue || glisse.current) return
      const cadre = zone.getBoundingClientRect()
      if (evenement.clientX < cadre.left - MARGE_PX || evenement.clientX > cadre.right + MARGE_PX) return
      poserSur(blocALaHauteur(editor, evenement.clientY))
    }
    const curseur = () => {
      if (tenue || glisse.current || !editor.view.hasFocus()) return
      const rang = rangDuCurseur(editor)
      const element = elementDuBloc(editor, rang)
      if (element) poserSur({ rang, element })
    }
    document.addEventListener("mousemove", survol)
    editor.on("selectionUpdate", curseur)
    editor.on("transaction", curseur)
    return () => {
      document.removeEventListener("mousemove", survol)
      editor.off("selectionUpdate", curseur)
      editor.off("transaction", curseur)
    }
  }, [editor, zone, tenue, glisse])

  const bulles = auDoigt ? zone && <GestesDeChaqueBloc editor={editor} zone={zone} /> : null
  if (ouvert === null || !place) {
    return (
      <>
        {bulles}
        {rectangle && <Rectangle {...rectangle} />}
      </>
    )
  }
  const noeud = editor.state.doc.child(ouvert)
  const mots = premiersMots(blocDuNoeud(noeud))
  const enConflit = typeof noeud.attrs.id === "string" && conflits.includes(noeud.attrs.id)
  const selectionne = groupe.includes(ouvert)

  const inserer = (choix: Choix) => refuser([ouvert]) || envoyer(insertion(editor.state, ouvert, choix))
  const cible = { rang: ouvert, remplacer: false }
  const choixDuPlus = itemsDuChoix(inserer, composes.fichiers.stockageActif ? (quoi) => composes.fichiers.joindre(quoi, cible) : undefined, () => composes.fichiers.ouvrirLeCadre(cible))
  const items = itemsDeLaPoignee({ editor, rang: ouvert, groupe, envoyer, composes, refuser })
  const aller = (suivant: number) => {
    const element = elementDuBloc(editor, suivant)
    if (!element || !zone) return
    versLePlus.current = true
    setRang(suivant)
    setPlace(placeDuBloc(editor, suivant, element, zone))
  }

  const clic = (evenement: EvenementDeSouris<HTMLButtonElement>) => {
    if (glissement.avaler(evenement)) return
    // Maj + clic étend la sélection de blocs, Ctrl ou ⌘ + clic y ajoute ou en retire le bloc, sans ouvrir le menu.
    if (evenement.shiftKey || evenement.ctrlKey || evenement.metaKey) {
      evenement.preventDefault()
      evenement.stopPropagation()
      const selection = evenement.shiftKey ? jusqua(editor.state, ouvert) : basculer(editor.state, ouvert)
      editor.view.dispatch(poser(editor.state.tr, selection))
      editor.view.focus()
      return
    }
    // Un clic sur un bloc hors de la sélection la vide ; sur un bloc sélectionné, il la garde.
    if (!groupe.includes(ouvert)) editor.view.dispatch(poser(editor.state.tr, null))
    if (!enConflit) setFige(true)
  }

  const poignee = (
    <IconButton
      label={EDITEUR_RICHE.actionsSurLeBloc(mots)}
      variant="ghost"
      size="sm"
      data-geste="poignee"
      // Un bloc sélectionné le dit aux lecteurs d'écran, par la description de sa poignée (AC-a9 d'E11-S17).
      aria-describedby={selectionne ? etatDeLaSelection : undefined}
      {...glissement.gestionnaires}
      onClickCapture={clic}
      onKeyDown={(evenement) => tabulerDepuisLaPoignee(evenement, { editor, zone, rang: ouvert, aller })}
    >
      <Icon as={DotsSixVertical} size="xs" />
      {selectionne && (
        <span id={etatDeLaSelection} hidden>
          {SELECTION.selectionne}
        </span>
      )}
    </IconButton>
  )
  const boutonPlus = (
    <IconButton ref={plus} label={CHOIX_DE_BLOC.ajouter(mots)} variant="ghost" size="sm" data-geste="inserer" onPointerEnter={composes.fichiers.connaitreLeStockage} onFocus={composes.fichiers.connaitreLeStockage} onClickCapture={() => setFige(true)}>
      <Icon as={Plus} size="xs" />
    </IconButton>
  )
  const fermer = () => {
    setFige(false)
    fermerLeTexteEntier()
  }
  const gouttiere = (
    <div className="oto-editeur-gouttiere" style={{ top: place.centre, left: place.gauche }} data-tenue={glisse.current?.groupe ? "" : undefined}>
      <div className="oto-block-insert">
        <DropdownMenu side="bottom" align="start" className="oto-menu-du-plus" trigger={boutonPlus} items={choixDuPlus} surFermeture={() => setFige(false)} />
      </div>
      <div className="oto-block-handle">
        {/* Le bloc en conflit se règle dans son panneau : sa poignée n'ouvre pas de menu. */}
        {enConflit ? poignee : <DropdownMenu side="bottom" align="start" className="oto-menu-de-poignee" trigger={poignee} items={items} ouvertSansFocus={texteEntier === ouvert} surFermeture={fermer} />}
      </div>
    </div>
  )
  return (
    <>
      {/* Les gestes d'abord, à la même place que sans gouttière : au doigt, poser le curseur ne les remonte pas (leur menu ouvert se refermait). */}
      {bulles ?? <GestesDuBloc id={noeud.attrs.id} mots={mots} place={place} />}
      {devant ? createPortal(gouttiere, devant) : gouttiere}
      {glissement.ligne !== null && <div className="oto-editeur-ligne-de-depot" style={{ top: glissement.ligne }} aria-hidden="true" />}
      {rectangle && <Rectangle {...rectangle} />}
    </>
  )
}

function Rectangle({ haut, bas, gauche, droite }: { haut: number; bas: number; gauche: number; droite: number }): ReactNode {
  return <div className="oto-rectangle-de-selection" style={{ top: haut, left: gauche, width: droite - gauche, height: bas - haut }} aria-hidden="true" />
}
