// Où sont les blocs de premier niveau de l'éditeur riche, lus dans le DOM (étape 5) : le bloc à une hauteur de la fenêtre,
// la limite où un glissé pose son groupe, le centre de la première ligne d'un bloc, sa place dans la zone. Un bloc caché
// par le pli d'un titre n'a pas de boîte : il se lit à la place de son titre, et une limite après un titre replié tombe
// après sa section, qui se passe d'un tenant, comme dans l'éditeur actuel (`cibleSous`, `glisser.ts`).
import type { Editor } from "@tiptap/core"
import { positionDuBloc } from "./gestes-des-blocs"

/** Le centre de la première ligne d'un bloc sans texte : 4 px de rembourrage, puis la moitié d'un bouton `sm`. */
const HAUT_D_UN_ATOME_PX = 18

/** La place de la gouttière et de la rangée du bloc, dans la zone : `centre`, le centre de sa première ligne ; le cadre du bloc. */
export type Place = { centre: number; haut: number; bas: number; gauche: number; droite: number }

/** L'élément du bloc de rang `rang`. */
export function elementDuBloc(editor: Editor, rang: number): HTMLElement | null {
  const element = editor.view.nodeDOM(positionDuBloc(editor.state.doc, rang))
  return element instanceof HTMLElement ? element : null
}

/** Un bloc caché (la section d'un titre replié) : il n'a pas de boîte. */
export const cache = (element: Element): boolean => element.getClientRects().length === 0

/** Le premier bloc montré à partir du rang `depuis`, compris ; `null` après le dernier. */
export function suivantMontre(editor: Editor, depuis: number): number | null {
  for (let rang = depuis; rang < editor.state.doc.childCount; rang++) {
    const element = elementDuBloc(editor, rang)
    if (element && !cache(element)) return rang
  }
  return null
}

/** Le bloc montré de rang `rang` ou, caché, le titre replié qui le cache : le dernier bloc montré avant lui. */
function montreAvant(editor: Editor, rang: number): { rang: number; element: HTMLElement } | null {
  for (let un = rang; un >= 0; un--) {
    const element = elementDuBloc(editor, un)
    if (element && !cache(element)) return { rang: un, element }
  }
  return null
}

/** Le rang du bloc de premier niveau à la hauteur `y` de la fenêtre, et son élément ; `null` hors du document. */
export function blocALaHauteur(editor: Editor, y: number): { rang: number; element: HTMLElement } | null {
  const racine = editor.view.dom.getBoundingClientRect()
  if (y < racine.top || y > racine.bottom) return null
  // Par dichotomie sur les blocs de premier niveau, leur cadre lu dans le DOM : un atome (tableau, cadre) se trouve aussi
  // bien qu'un texte, et une longue page ne se parcourt pas à chaque mouvement. Un bloc caché se lit au bas de son titre :
  // les bas restent croissants, et la dichotomie juste.
  let bas = 0
  let haut = editor.state.doc.childCount - 1
  while (bas < haut) {
    const milieu = (bas + haut) >> 1
    const lu = montreAvant(editor, milieu)
    if (lu && lu.element.getBoundingClientRect().bottom < y) bas = milieu + 1
    else haut = milieu
  }
  return montreAvant(editor, bas)
}

/** La limite où un glissé pose son groupe : avant le bloc sous le pointeur, ou après lui (et sa section repliée) dans sa moitié basse. */
export function cibleALaHauteur(editor: Editor, y: number): { cible: number; ligne: number } | null {
  const bloc = blocALaHauteur(editor, y)
  const { doc } = editor.state
  if (!bloc) {
    const racine = editor.view.dom.getBoundingClientRect()
    return y > racine.bottom ? { cible: doc.childCount, ligne: racine.bottom } : y < racine.top ? { cible: 0, ligne: racine.top } : null
  }
  const cadre = bloc.element.getBoundingClientRect()
  if (y <= cadre.top + cadre.height / 2) return { cible: bloc.rang, ligne: cadre.top }
  return { cible: suivantMontre(editor, bloc.rang + 1) ?? doc.childCount, ligne: cadre.bottom }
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

/** La place du bloc de rang `rang`, d'élément `element`, relative à la zone `zone`. */
export function placeDuBloc(editor: Editor, rang: number, element: HTMLElement, zone: HTMLElement): Place {
  const cadre = element.getBoundingClientRect()
  const repere = zone.getBoundingClientRect()
  return { centre: centreDeLaPremiereLigne(editor, rang, element) - repere.top, haut: cadre.top - repere.top, bas: cadre.bottom - repere.top, gauche: cadre.left - repere.left, droite: cadre.right - repere.left }
}
