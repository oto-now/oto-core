// Les gestes sur des blocs entiers de l'éditeur riche (étape 5, `docs/conception/editeur-de-blocs.md § Éditeur riche`),
// sans React : la section d'un titre, déplacer, dupliquer, supprimer, changer de forme, et le markdown d'un groupe. Chaque
// geste est une seule transaction, dans l'historique : un ⌘Z le défait, et la synchronisation envoie ce qui a changé
// (un bloc déplacé part en `move_block`, garde son `id`). Les règles sont celles de l'éditeur actuel (`groupe.ts`,
// `gestes-du-groupe.ts`, `modele.ts`) : un titre emmène sa section, un groupe épars se regroupe à la cible.
import { Fragment, type Node as Noeud } from "@tiptap/pm/model"
import { NodeSelection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { renderBlocks } from "../../../schemas/blocks-render"
import { avecForme, type Forme } from "../editeur/modele"
import { blocDuNoeud, noeudDuBloc } from "./document"

/** La position du bloc de rang `rang` ; `doc.childCount` : la fin du document. */
export function positionDuBloc(doc: Noeud, rang: number): number {
  let position = 0
  for (let un = 0; un < Math.min(rang, doc.childCount); un++) position += doc.child(un).nodeSize
  return position
}

/** Le rang du bloc de premier niveau qui contient `position`. */
export const rangDe = (doc: Noeud, position: number): number => doc.resolve(Math.min(position, doc.content.size)).index(0)

/** Le niveau d'un titre, `null` pour tout autre bloc. */
const niveauDe = (noeud: Noeud): number | null => (noeud.type.name === "heading" ? Number((noeud.attrs.donnees as { level?: unknown }).level ?? 1) : null)

/** Les rangs d'un bloc et, pour un titre, de sa section : jusqu'au titre suivant de niveau égal ou supérieur (`avecLeursSections`). */
export function avecSaSection(doc: Noeud, rang: number): number[] {
  const niveau = niveauDe(doc.child(rang))
  const rangs = [rang]
  if (niveau === null) return rangs
  for (let suivant = rang + 1; suivant < doc.childCount; suivant++) {
    const autre = niveauDe(doc.child(suivant))
    if (autre !== null && autre <= niveau) break
    rangs.push(suivant)
  }
  return rangs
}

/** Les rangs d'un groupe, chaque titre avec sa section, sans doublon, dans l'ordre. */
export function avecLeursSections(doc: Noeud, rangs: readonly number[]): number[] {
  return [...new Set(rangs.flatMap((rang) => avecSaSection(doc, rang)))].sort((a, b) => a - b)
}

/**
 * La transaction qui pose les blocs `rangs` avant le bloc de rang `cible` (`doc.childCount` : à la fin), dans l'ordre de
 * la page ; `null` si rien ne bougerait. Un groupe épars se regroupe à la cible (HN-E11S16-6).
 */
export function deplacer(etat: EditorState, rangs: readonly number[], cible: number): Transaction | null {
  const { doc } = etat
  const tries = [...rangs].sort((a, b) => a - b)
  const contigus = tries.every((rang, un) => un === 0 || rang === tries[un - 1] + 1)
  if (contigus && cible >= tries[0] && cible <= tries[tries.length - 1] + 1) return null
  const noeuds = tries.map((rang) => doc.child(rang))
  const tr = etat.tr
  const ancre = positionDuBloc(doc, cible)
  for (const rang of [...tries].reverse()) {
    const position = positionDuBloc(doc, rang)
    tr.delete(position, position + doc.child(rang).nodeSize)
  }
  const ou = tr.mapping.map(ancre, -1)
  tr.insert(ou, Fragment.from(noeuds))
  return tr.setSelection(TextSelection.near(tr.doc.resolve(ou + 1))).scrollIntoView()
}

/** Monter ou descendre un bloc d'un rang (⌥↑, ⌥↓, « Monter », « Descendre ») : un titre emmène sa section. */
export function deplacerDUnRang(etat: EditorState, rang: number, pas: -1 | 1): Transaction | null {
  const rangs = avecSaSection(etat.doc, rang)
  const premier = rangs[0]
  const dernier = rangs[rangs.length - 1]
  if (pas === -1) return premier === 0 ? null : deplacer(etat, rangs, premier - 1)
  if (dernier + 1 >= etat.doc.childCount) return null
  // Après le bloc suivant, ou après toute sa section s'il est un titre.
  const suivant = avecSaSection(etat.doc, dernier + 1)
  return deplacer(etat, rangs, suivant[suivant.length - 1] + 1)
}

/** La copie d'un bloc juste après lui : un bloc neuf, sans identité ni clé ; il ne part que s'il n'est pas vide. */
export function dupliquer(etat: EditorState, rang: number): Transaction {
  const noeud = etat.doc.child(rang)
  const copie = noeudDuBloc(blocDuNoeud(noeud, true), etat.schema)
  const apres = positionDuBloc(etat.doc, rang + 1)
  const tr = etat.tr.insert(apres, copie)
  return tr.setSelection(TextSelection.near(tr.doc.resolve(apres + 1))).scrollIntoView()
}

/** Les blocs `rangs` retirés en une transaction ; une page vidée garde un Texte vide, où va le curseur. */
export function supprimer(etat: EditorState, rangs: readonly number[]): Transaction {
  const { doc } = etat
  const tries = [...new Set(rangs)].sort((a, b) => a - b)
  const tr = etat.tr
  for (const rang of [...tries].reverse()) {
    const position = positionDuBloc(doc, rang)
    tr.delete(position, position + doc.child(rang).nodeSize)
  }
  if (tr.doc.childCount === 0) tr.insert(0, etat.schema.nodes.paragraph.create())
  const ici = Math.min(tr.mapping.map(positionDuBloc(doc, tries[0]), -1), tr.doc.content.size)
  return tr.setSelection(TextSelection.near(tr.doc.resolve(ici))).scrollIntoView()
}

/** Le bloc de rang `rang` sous une autre forme (le menu « Style ») : il garde son identité, et part en `replace_block`. */
export function changerDeForme(etat: EditorState, rang: number, forme: Forme): Transaction {
  const noeud = etat.doc.child(rang)
  const position = positionDuBloc(etat.doc, rang)
  const tr = etat.tr.replaceWith(position, position + noeud.nodeSize, noeudDuBloc(avecForme(blocDuNoeud(noeud), forme), etat.schema))
  const neuf = tr.doc.child(rang)
  return tr.setSelection(neuf.isAtom ? NodeSelection.create(tr.doc, position) : TextSelection.near(tr.doc.resolve(position + neuf.nodeSize - 1), -1))
}

/** Le markdown des blocs `rangs`, comme `read` le servirait (`renderBlocks`) : la copie d'un groupe (HN-E11S17-a11). */
export function markdownDes(doc: Noeud, rangs: readonly number[]): string {
  return renderBlocks([...rangs].sort((a, b) => a - b).map((rang) => blocDuNoeud(doc.child(rang))))
}
