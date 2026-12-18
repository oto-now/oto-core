"use client"

// La gouttière de l'éditeur riche (étape 5) : le « + » et la poignée, dans la marge gauche du bloc survolé ou du bloc du
// curseur, à la place qu'ils ont dans l'éditeur actuel (`.oto-block-gutter` de `blocks.css` : deux cases de
// `--space-6`, à gauche du bloc, alignées sur sa première ligne). Le « + » ouvre le choix du bloc à insérer après lui
// (`itemsDuChoix`) ; la poignée ouvre le menu du bloc (Monter, Descendre, Style, Dupliquer, Supprimer), prend des blocs
// avec Maj ou Ctrl/⌘, et se glisse : le bloc, son groupe sélectionné ou un titre et sa section se posent où le pointeur
// les lâche, en une écriture. Tirer depuis la marge dessine un rectangle qui sélectionne les blocs couverts.
// Souris et stylet seulement : au doigt, la gouttière ne se montre pas (`hover: none`), comme dans l'éditeur actuel.
import { useEffect, useRef, useState, type MouseEvent as EvenementDeSouris, type PointerEvent as EvenementDePointeur, type ReactNode } from "react"
import { ArrowDown } from "@phosphor-icons/react/dist/csr/ArrowDown"
import { ArrowUp } from "@phosphor-icons/react/dist/csr/ArrowUp"
import { Copy } from "@phosphor-icons/react/dist/csr/Copy"
import { DotsSixVertical } from "@phosphor-icons/react/dist/csr/DotsSixVertical"
import { Plus } from "@phosphor-icons/react/dist/csr/Plus"
import { Trash } from "@phosphor-icons/react/dist/csr/Trash"
import type { Editor } from "@tiptap/core"
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Icon } from "../../ds/react/icon"
import { DropdownMenu, type MenuItem } from "../../ds/react/overlays"
import { IconButton } from "../../ds/react/primitives"
import { BulleDeBloc } from "../commentaires/bulle-de-bloc"
import { itemsDuChoix } from "../editeur/choix-de-bloc"
import { avecForme, formeDe, FORMES_ECRITES, premiersMots, type Choix } from "../editeur/modele"
import { CHOIX_DE_BLOC, EDITEUR, FORMES, MENU_DU_BLOC, SELECTION } from "../libelles"
import { blocDuNoeud, noeudDuBloc } from "./document"
import { avecLeursSections, avecSaSection, changerDeForme, deplacer, deplacerDUnRang, dupliquer, positionDuBloc, supprimer } from "./gestes-des-blocs"
import { EDITEUR_RICHE } from "./libelles"
import { basculer, deRangs, jusqua, poser, rangsSelectionnes } from "./selection-de-blocs"

/** Le seuil d'un glissé (4 px), en deçà un clic, comme l'éditeur actuel (`glisser.ts`). */
const SEUIL_PX = 4
/** La bande des bords de la fenêtre où un glissé fait défiler la page, et le pas par image. */
const BANDE_PX = 40
const PAS_PX = 12
/** La marge où le pointeur montre encore la gouttière : ses deux cases, et les gestes du bloc à droite. */
const MARGE_PX = 64
/** Le centre de la première ligne d'un bloc sans texte : 4 px de rembourrage, puis la moitié d'un bouton `sm`. */
const HAUT_D_UN_ATOME_PX = 18

/** Les formes que le choix du « + » propose ici ; tableau et menu dépliant viennent à l'étape 6. */
const PAS_ENCORE: ReadonlySet<string> = new Set([FORMES.tableau.libelle, FORMES.repli.libelle])

/** La place de la gouttière et de la rangée du bloc : `centre`, le centre de sa première ligne ; le cadre du bloc. */
type Place = { centre: number; haut: number; bas: number; gauche: number; droite: number }

type GouttiereProps = { editor: Editor; zone: HTMLElement | null; annoncer: (message: string) => void }

/** Le rang du bloc de premier niveau à la hauteur `y` de la fenêtre, et son élément ; `null` hors du document. */
function blocALaHauteur(editor: Editor, y: number): { rang: number; element: HTMLElement } | null {
  const racine = editor.view.dom.getBoundingClientRect()
  if (y < racine.top || y > racine.bottom) return null
  // Par dichotomie sur les blocs de premier niveau, leur cadre lu dans le DOM : un atome (tableau, cadre) se trouve aussi
  // bien qu'un texte, et une longue page ne se parcourt pas à chaque mouvement.
  const { doc } = editor.state
  const elementDe = (rang: number) => editor.view.nodeDOM(positionDuBloc(doc, rang))
  let bas = 0
  let haut = doc.childCount - 1
  while (bas < haut) {
    const milieu = (bas + haut) >> 1
    const element = elementDe(milieu)
    if (element instanceof HTMLElement && element.getBoundingClientRect().bottom < y) bas = milieu + 1
    else haut = milieu
  }
  const element = elementDe(bas)
  return element instanceof HTMLElement ? { rang: bas, element } : null
}

/**
 * Le centre de la première ligne d'un bloc, dans la fenêtre : celle de son premier texte, lue comme le curseur la dessine ;
 * pour un bloc sans texte (tableau, fichier, cadre, séparateur), la première ligne de l'éditeur actuel (`HAUT_D_UN_ATOME_PX`).
 */
export function centreDeLaPremiereLigne(editor: Editor, rang: number, element: HTMLElement): number {
  const { doc } = editor.state
  const debut = positionDuBloc(doc, rang)
  const bloc = doc.child(rang)
  // Le bloc lui-même s'il est un texte (Texte, titre, citation, code), sinon son premier texte (un élément, une case).
  let texte: number | null = bloc.isTextblock ? debut + 1 : null
  bloc.descendants((noeud, position) => {
    if (texte !== null) return false
    if (noeud.isTextblock) texte = debut + 1 + position + 1
    return texte === null
  })
  if (texte === null) return element.getBoundingClientRect().top + HAUT_D_UN_ATOME_PX
  const ligne = editor.view.coordsAtPos(texte, 1)
  return (ligne.top + ligne.bottom) / 2
}

/** La limite où un glissé pose son groupe : avant le bloc sous le pointeur, ou après lui dans sa moitié basse. */
function cibleALaHauteur(editor: Editor, y: number): { cible: number; ligne: number } | null {
  const bloc = blocALaHauteur(editor, y)
  const doc = editor.state.doc
  if (!bloc) {
    const racine = editor.view.dom.getBoundingClientRect()
    return y > racine.bottom ? { cible: doc.childCount, ligne: racine.bottom } : y < racine.top ? { cible: 0, ligne: racine.top } : null
  }
  const cadre = bloc.element.getBoundingClientRect()
  const apres = y > cadre.top + cadre.height / 2
  return { cible: bloc.rang + (apres ? 1 : 0), ligne: apres ? cadre.bottom : cadre.top }
}

type Cadre = { haut: number; bas: number; gauche: number; droite: number }

/**
 * Le rectangle de sélection, tiré depuis la marge ou le vide autour du document (tout élément qui contient la zone), jamais
 * depuis un bloc ni un bouton : il prend les blocs qu'il couvre en hauteur (HN-E11S17-a1).
 */
function useRectangle(editor: Editor, zone: HTMLElement | null): Cadre | null {
  const [rectangle, setRectangle] = useState<Cadre | null>(null)
  // Le rectangle de sélection, tiré depuis la marge ou le vide autour du document, jamais depuis un bloc ni un bouton.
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

/** Le « + » : le bloc choisi, vide, après le bloc de rang `rang`, le curseur dedans ; un séparateur, puis un Texte vide. */
function insertion(etat: EditorState, rang: number, choix: Choix): Transaction {
  const apres = positionDuBloc(etat.doc, rang + 1)
  const vide = { type: "paragraph", text: "", data: {}, key: null }
  const neufs = choix === "separateur" ? [etat.schema.nodes.blocAtome.create({ type: "divider", texte: null, donnees: {} }), etat.schema.nodes.paragraph.create()] : [noeudDuBloc(avecForme(vide, choix), etat.schema)]
  const tr = etat.tr.insert(apres, neufs)
  const ici = apres + (choix === "separateur" ? neufs[0].nodeSize : 0)
  return tr.setSelection(TextSelection.near(tr.doc.resolve(ici + 1))).scrollIntoView()
}

/** Le menu de la poignée : Monter, Descendre (le groupe sélectionné, chaque titre avec sa section), Style, Dupliquer, Supprimer. */
function itemsDeLaPoignee({ editor, rang, groupe, envoyer }: { editor: Editor; rang: number; groupe: readonly number[]; envoyer: (tr: Transaction | null, message?: string) => void }): MenuItem[] {
  const bloc = blocDuNoeud(editor.state.doc.child(rang))
  const forme = formeDe(bloc)
  const dansLeGroupe = groupe.length > 1 && groupe.includes(rang)
  const cibles = dansLeGroupe ? groupe : [rang]
  const styles: MenuItem[] =
    bloc.type === "divider" || bloc.type === "file"
      ? []
      : forme && forme !== "tableau" && forme !== "repli"
        ? [{ group: MENU_DU_BLOC.style }, ...FORMES_ECRITES.filter((une) => une !== "repli").map((une) => ({ label: FORMES[une].libelle, radio: true, checked: une === forme, onSelect: () => envoyer(changerDeForme(editor.state, rang, une)) }))]
        : [{ group: EDITEUR.lectureSeule }]
  const items: MenuItem[] = [
    { label: MENU_DU_BLOC.monter, icon: <Icon as={ArrowUp} size="xs" />, shortcut: "⌥↑", disabled: Math.min(...cibles) === 0, onSelect: () => envoyer(dansLeGroupe ? deplacer(editor.state, avecLeursSections(editor.state.doc, cibles), Math.max(Math.min(...cibles) - 1, 0)) : deplacerDUnRang(editor.state, rang, -1)) },
    { label: MENU_DU_BLOC.descendre, icon: <Icon as={ArrowDown} size="xs" />, shortcut: "⌥↓", disabled: Math.max(...avecLeursSections(editor.state.doc, cibles)) >= editor.state.doc.childCount - 1, onSelect: () => envoyer(dansLeGroupe ? deplacer(editor.state, avecLeursSections(editor.state.doc, cibles), Math.max(...cibles) + 2) : deplacerDUnRang(editor.state, rang, 1)) },
    ...styles,
    { separator: true },
    { label: MENU_DU_BLOC.dupliquer, icon: <Icon as={Copy} size="xs" />, onSelect: () => envoyer(dupliquer(editor.state, rang)) },
    { label: MENU_DU_BLOC.supprimer, icon: <Icon as={Trash} size="xs" />, destructive: true, onSelect: () => envoyer(poser(supprimer(editor.state, cibles), null), cibles.length > 1 ? SELECTION.supprimes(cibles.length) : EDITEUR.supprime) },
  ]

  return items
}

export function Gouttiere({ editor, zone, annoncer }: GouttiereProps) {
  const [rang, setRang] = useState<number | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [fige, setFige] = useState(false)
  const [ligne, setLigne] = useState<number | null>(null)
  const rectangle = useRectangle(editor, zone)
  const glisse = useRef<{ debut: number; groupe: number[] | null; avale: boolean } | null>(null)
  const defile = useRef<number | null>(null)

  // Le bloc survolé, sinon celui du curseur quand l'éditeur a le focus ; la gouttière se pose à sa gauche.
  useEffect(() => {
    if (!zone) return
    const poserSur = (lu: { rang: number; element: HTMLElement } | null) => {
      if (!lu) return
      const cadre = lu.element.getBoundingClientRect()
      const repere = zone.getBoundingClientRect()
      setRang(lu.rang)
      setPlace({ centre: centreDeLaPremiereLigne(editor, lu.rang, lu.element) - repere.top, haut: cadre.top - repere.top, bas: cadre.bottom - repere.top, gauche: cadre.left - repere.left, droite: cadre.right - repere.left })
    }
    // Le pointeur sur le document ou dans sa marge (la gouttière, les gestes du bloc) : un cadre intégré garde ses
    // propres mouvements, on l'approche donc par la marge.
    const survol = (evenement: MouseEvent) => {
      if (fige || glisse.current) return
      const cadre = zone.getBoundingClientRect()
      if (evenement.clientX < cadre.left - MARGE_PX || evenement.clientX > cadre.right + MARGE_PX) return
      poserSur(blocALaHauteur(editor, evenement.clientY))
    }
    const curseur = () => {
      if (fige || glisse.current || !editor.view.hasFocus()) return
      const position = positionDuBloc(editor.state.doc, editor.state.selection.$from.index(0))
      const element = editor.view.nodeDOM(position)
      if (element instanceof HTMLElement) poserSur({ rang: editor.state.selection.$from.index(0), element })
    }
    document.addEventListener("mousemove", survol)
    editor.on("selectionUpdate", curseur)
    editor.on("transaction", curseur)
    return () => {
      document.removeEventListener("mousemove", survol)
      editor.off("selectionUpdate", curseur)
      editor.off("transaction", curseur)
    }
  }, [editor, zone, fige])

  if (rang === null || !place || rang >= editor.state.doc.childCount) return rectangle ? <Rectangle {...rectangle} /> : null
  const noeud = editor.state.doc.child(rang)
  const bloc = blocDuNoeud(noeud)
  const mots = premiersMots(bloc)
  const envoyer = (tr: Transaction | null, message?: string) => {
    if (!tr) return
    editor.view.dispatch(tr)
    // Le menu rend le focus à son bouton en se fermant, juste après le choix : le document le reprend ensuite.
    setTimeout(() => editor.view.focus(), 0)
    if (message) annoncer(message)
  }

  const inserer = (choix: Choix) => envoyer(insertion(editor.state, rang, choix))

  const groupe = rangsSelectionnes(editor.state)
  const dansLeGroupe = groupe.length > 1 && groupe.includes(rang)
  const items = itemsDeLaPoignee({ editor, rang, groupe, envoyer })

  // La poignée : un appui qui bouge de plus de 4 px glisse le bloc (ou son groupe, ou sa section) ; sinon, le clic.
  const appui = (evenement: EvenementDePointeur<HTMLButtonElement>) => {
    if (evenement.button !== 0) return
    evenement.currentTarget.setPointerCapture(evenement.pointerId)
    glisse.current = { debut: evenement.clientY, groupe: null, avale: false }
  }
  const mouvement = (evenement: EvenementDePointeur<HTMLButtonElement>) => {
    const tenu = glisse.current
    if (!tenu) return
    if (!tenu.groupe) {
      if (Math.abs(evenement.clientY - tenu.debut) < SEUIL_PX) return
      tenu.groupe = avecLeursSections(editor.state.doc, dansLeGroupe ? groupe : avecSaSection(editor.state.doc, rang))
      editor.view.dispatch(poser(editor.state.tr, deRangs(editor.state, tenu.groupe)))
    }
    const lu = cibleALaHauteur(editor, evenement.clientY)
    setLigne(lu && zone ? lu.ligne - zone.getBoundingClientRect().top : null)
    // Aux bords de la fenêtre, la page défile, et continue tant que le pointeur y reste.
    const pas = evenement.clientY < BANDE_PX ? -PAS_PX : evenement.clientY > window.innerHeight - BANDE_PX ? PAS_PX : 0
    if (defile.current !== null) cancelAnimationFrame(defile.current)
    defile.current = null
    if (pas !== 0) {
      const tour = () => {
        window.scrollBy(0, pas)
        defile.current = requestAnimationFrame(tour)
      }
      defile.current = requestAnimationFrame(tour)
    }
  }
  const lacher = (evenement: EvenementDePointeur<HTMLButtonElement>) => {
    const tenu = glisse.current
    glisse.current = null
    if (defile.current !== null) cancelAnimationFrame(defile.current)
    defile.current = null
    setLigne(null)
    if (!tenu?.groupe) return
    // Le clic qui termine le glissé n'ouvre pas le menu.
    glisse.current = { debut: 0, groupe: null, avale: true }
    const lu = cibleALaHauteur(editor, evenement.clientY)
    const tr = lu ? deplacer(editor.state, tenu.groupe, lu.cible) : null
    if (tr) envoyer(poser(tr, null), tenu.groupe.length > 1 ? SELECTION.deplaces(tenu.groupe.length) : undefined)
    else editor.view.dispatch(poser(editor.state.tr, null))
  }
  const clic = (evenement: EvenementDeSouris<HTMLButtonElement>) => {
    if (glisse.current?.avale) {
      glisse.current = null
      evenement.preventDefault()
      evenement.stopPropagation()
      return
    }
    // Maj + clic étend la sélection de blocs, Ctrl ou ⌘ + clic y ajoute ou en retire le bloc, sans ouvrir le menu.
    if (evenement.shiftKey || evenement.ctrlKey || evenement.metaKey) {
      evenement.preventDefault()
      evenement.stopPropagation()
      const selection = evenement.shiftKey ? jusqua(editor.state, rang) : basculer(editor.state, rang)
      editor.view.dispatch(poser(editor.state.tr, selection))
      editor.view.focus()
      return
    }
    // Un clic sur un bloc hors de la sélection la vide ; sur un bloc sélectionné, il la garde.
    if (!groupe.includes(rang)) editor.view.dispatch(poser(editor.state.tr, null))
    setFige(true)
  }

  const poignee = (
    <IconButton
      label={EDITEUR_RICHE.actionsSurLeBloc(mots)}
      variant="ghost"
      size="sm"
      data-geste="poignee"
      onPointerDown={appui}
      onPointerMove={mouvement}
      onPointerUp={lacher}
      onPointerCancel={() => {
        glisse.current = null
        setLigne(null)
      }}
      onClickCapture={clic}
    >
      <Icon as={DotsSixVertical} size="xs" />
    </IconButton>
  )
  const plus = (
    <IconButton label={CHOIX_DE_BLOC.ajouter(mots)} variant="ghost" size="sm" data-geste="inserer" onClickCapture={() => setFige(true)}>
      <Icon as={Plus} size="xs" />
    </IconButton>
  )
  return (
    <>
      <div className="oto-editeur-gouttiere" style={{ top: place.centre, left: place.gauche }} data-tenue={glisse.current?.groupe ? "" : undefined}>
        <div className="oto-block-insert">
          <DropdownMenu side="bottom" align="start" className="oto-menu-du-plus" trigger={plus} items={itemsDuChoix(inserer).filter((item) => !item.label || !PAS_ENCORE.has(item.label))} surFermeture={() => setFige(false)} />
        </div>
        <div className="oto-block-handle">
          <DropdownMenu side="bottom" align="start" className="oto-menu-de-poignee" trigger={poignee} items={items} surFermeture={() => setFige(false)} />
        </div>
      </div>
      <GestesDuBloc id={noeud.attrs.id} mots={mots} place={place} />
      {ligne !== null && <div className="oto-editeur-ligne-de-depot" style={{ top: ligne }} aria-hidden="true" />}
      {rectangle && <Rectangle {...rectangle} />}
    </>
  )
}

/**
 * Les gestes du bloc à sa droite, « Commenter ce bloc » et « Historique du bloc », et la pastille de ses fils : ceux de
 * l'éditeur actuel (`BulleDeBloc`), dans une rangée posée sur le bloc (`.oto-block-menu`, `blocks.css`, `node-page.css`),
 * révélée avec lui. Rien pour un bloc jamais écrit, ni hors d'une page qui se commente.
 */
function GestesDuBloc({ id, mots, place }: { id: unknown; mots: string; place: Place }) {
  if (typeof id !== "string") return null
  return (
    <div className="oto-editeur-rangee" style={{ top: place.haut, left: place.gauche, width: place.droite - place.gauche, height: place.bas - place.haut }}>
      <div className="oto-block-menu"><BulleDeBloc bloc={id} mots={mots} /></div>
    </div>
  )
}

function Rectangle({ haut, bas, gauche, droite }: { haut: number; bas: number; gauche: number; droite: number }): ReactNode {
  return <div className="oto-rectangle-de-selection" style={{ top: haut, left: gauche, width: droite - gauche, height: bas - haut }} aria-hidden="true" />
}
