// Ce que la frappe ouvre dans l'éditeur riche (étape 3) : « / » tapé seul dans un Texte vide ouvre le choix d'un bloc,
// filtré par ce qui suit (D116, HN-E10S06-11) ; « @ » tapé en début de texte ou après un blanc, ou `[[`, ouvre la liste
// des contenus à citer (AC-a9 d'E05-S10, `citer.tsx`). Lu de l'état seul, sans DOM : la vue (`saisies-de-la-vue.tsx`)
// montre la liste et prend le clavier tant qu'elle est ouverte. Le choix d'un bloc change la forme du bloc où « / » a été
// tapé, comme le menu « Style » (`avecForme`) : il garde son identité et part en `replace_block`.
import type { Node as Noeud } from "@tiptap/pm/model"
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import type { SearchMatch } from "../../../schemas/search"
import { choixRetenus, type ChoixDeBarre } from "../editeur/choix-de-bloc"
import { citationAuCurseur } from "../editeur/citer"
import { avecForme, type Choix } from "../editeur/modele"
import { blocDuNoeud, noeudDuBloc } from "./document"
import { BLOC_ATOME } from "./schema"

/** Une saisie en cours : sa place dans le document (de « / », « @ » ou `[[` jusqu'au curseur) et ce qui est tapé après. */
export type Saisie = { genre: "bloc" | "citation"; de: number; a: number; requete: string }

/** Ce que « / » propose ici : les formes qui ont un contenu dans le document, et le séparateur ; les blocs composés viendront à l'étape 6. */
const CHOIX_DE_L_EDITEUR: ReadonlySet<ChoixDeBarre> = new Set(["texte", "grandTitre", "moyenTitre", "petitTitre", "puces", "numerotee", "cases", "citation", "code", "diagramme", "separateur"])

/** Les entrées de « / » que retient ce qui est tapé après lui, dans l'ordre de la liste de l'éditeur actuel. */
export const choixDeLaBarre = (requete: string): Choix[] => choixRetenus(requete).filter((choix): choix is Choix => CHOIX_DE_L_EDITEUR.has(choix))

/** Une citation ne cherche qu'un mot, comme « @ » (`citationAuCurseur`) ; `[[` prend aussi les blancs d'un titre. */
const REQUETE_DE_LIEN_MAX = 60

/** Le texte tapé avant le curseur dans son bloc, chaque atome compté pour un caractère, et sa place. */
function avantLeCurseur(etat: EditorState): { texte: string; debut: number } | null {
  const { selection } = etat
  if (!selection.empty) return null
  const { $from } = selection
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null
  const debut = $from.start()
  return { texte: etat.doc.textBetween(debut, $from.pos, undefined, "\ufffc"), debut }
}

/** La saisie que termine le curseur, ou `null`. */
export function saisieAuCurseur(etat: EditorState): Saisie | null {
  const avant = avantLeCurseur(etat)
  if (!avant) return null
  const { $from } = etat.selection
  const { texte, debut } = avant
  // « / » : dans un Texte de premier niveau qui ne contient rien d'autre, le curseur à sa fin.
  if ($from.depth === 1 && $from.parent.type.name === "paragraph" && texte.startsWith("/") && $from.pos === $from.end() && !texte.includes("\ufffc")) {
    return { genre: "bloc", de: debut, a: $from.pos, requete: texte.slice(1) }
  }
  const citation = citationAuCurseur(texte, texte.length)
  if (citation) return { genre: "citation", de: debut + citation.debut, a: $from.pos, requete: citation.requete }
  const crochets = texte.lastIndexOf("[[")
  const requete = crochets < 0 ? "" : texte.slice(crochets + 2)
  if (crochets >= 0 && requete.length <= REQUETE_DE_LIEN_MAX && !/[[\]|\n\ufffc]/u.test(requete)) return { genre: "citation", de: debut + crochets, a: $from.pos, requete }
  return null
}

/** La transaction qui remplace la saisie par le lien vers le contenu choisi, le curseur après lui. */
export function citer(etat: EditorState, saisie: Saisie, trouve: Pick<SearchMatch, "path" | "title">): Transaction {
  const titre = trouve.title.replace(/[\]\r\n]/gu, " ").trim()
  const lien = etat.schema.nodes.lienDePage.create({ chemin: trouve.path, reference: null, libelle: titre, ecrit: null })
  const tr = etat.tr.replaceWith(saisie.de, saisie.a, lien)
  return tr.setSelection(TextSelection.create(tr.doc, saisie.de + lien.nodeSize))
}

/** La première position de texte d'un nœud posé en `position`. */
const dansLeNoeud = (doc: Noeud, position: number) => TextSelection.near(doc.resolve(position + 1))

/**
 * La transaction qui donne au Texte de « / » la forme choisie, vidé de sa saisie, le curseur dedans ; un séparateur prend
 * sa place, suivi d'un Texte vide où va le curseur.
 */
export function choisir(etat: EditorState, saisie: Saisie, choix: Choix): Transaction {
  const $de = etat.doc.resolve(saisie.de)
  const position = $de.before(1)
  const noeud = $de.node(1)
  const fin = position + noeud.nodeSize
  const tr = etat.tr
  const vide = { ...blocDuNoeud(noeud), text: "" }
  if (choix === "separateur") {
    const separateur = etat.schema.nodes[BLOC_ATOME].create({ ...noeud.attrs, type: "divider", texte: null, donnees: {} })
    tr.replaceWith(position, fin, [separateur, etat.schema.nodes.paragraph.create()])
    return tr.setSelection(dansLeNoeud(tr.doc, position + separateur.nodeSize))
  }
  tr.replaceWith(position, fin, noeudDuBloc(avecForme(vide, choix), etat.schema))
  return tr.setSelection(dansLeNoeud(tr.doc, position))
}
