"use client"

// Les menus de la gouttière de l'éditeur riche (étapes 5 et 6) : ce que le « + » insère, et le menu de la poignée d'un
// bloc. Les entrées sont celles de l'éditeur actuel (`rangee-de-bloc.tsx`) : Monter, Descendre, Style, Dupliquer,
// Supprimer ; un tableau simple a son menu (`itemsDuTableau`, rangées, colonnes, alignement), une image sa largeur, un
// cadre sa hauteur et « Modifier l'adresse » ; un tableau simple qui a des colonnes, « Convertir en tableau de données »
// (`conversion-en-tableau.ts`). Les gestes d'un tableau passent par le pont des blocs composés. Un geste qui écrit est
// refusé pendant un conflit, ou au-delà de `BLOCKS_MAX` blocs (`refuser`, `gesteRefuse`), comme dans l'éditeur actuel.
import { ArrowDown } from "@phosphor-icons/react/dist/csr/ArrowDown"
import { ArrowUp } from "@phosphor-icons/react/dist/csr/ArrowUp"
import { Copy } from "@phosphor-icons/react/dist/csr/Copy"
import { Table } from "@phosphor-icons/react/dist/csr/Table"
import { Trash } from "@phosphor-icons/react/dist/csr/Trash"
import type { Editor } from "@tiptap/core"
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { EMBED_HEIGHTS, IMAGE_WIDTHS } from "../../../schemas/blocks"
import { fileTypeOf } from "../../../schemas/files"
import { Icon } from "../../ds/react/icon"
import type { MenuItem } from "../../ds/react/overlays"
import { hauteurDe } from "../cadre-integre"
import type { Gestes } from "../editeur/gestes"
import { blocDuChoix, formeDe, FORMES_ECRITES, type BlocEdite, type Choix } from "../editeur/modele"
import { glypheDe } from "../editeur/choix-de-bloc"
import { itemsDuTableau } from "../editeur/tableau-edite"
import { EDITEUR, FORMES, INTEGRATION, MENU_DU_BLOC, SELECTION } from "../libelles"
import { FICHIERS } from "../libelles-des-fichiers"
import { largeurDe } from "../rendu-des-blocs"
import { modifierLAtome, type RegistreDesAtomes } from "./blocs-composes"
import { seConvertit } from "./conversion-en-tableau"
import { blocDuNoeud, noeudDuBloc } from "./document"
import type { FichiersEtCadres } from "./fichiers-et-cadres"
import { avecLeursSections, changerDeForme, deplacer, deplacerDUnRang, dupliquer, positionDuBloc, supprimer } from "./gestes-des-blocs"
import { poser } from "./selection-de-blocs"

/**
 * Ce que la gouttière prend des blocs composés : leurs atomes montés, leurs gestes, les fichiers et les cadres, et la
 * conversion d'un tableau simple en tableau de données.
 */
export type Composes = { registre: RegistreDesAtomes; gestes: Gestes; fichiers: FichiersEtCadres; convertir: (rang: number) => void }

/** Le « + » : le bloc choisi, vide, après le bloc de rang `rang`, le curseur dedans ; un séparateur, puis un Texte vide. */
export function insertion(etat: EditorState, rang: number, choix: Choix): Transaction {
  const apres = positionDuBloc(etat.doc, rang + 1)
  const neuf = noeudDuBloc(blocDuChoix(choix), etat.schema)
  const neufs = choix === "separateur" ? [neuf, etat.schema.nodes.paragraph.create()] : [neuf]
  const tr = etat.tr.insert(apres, neufs)
  const ici = apres + (choix === "separateur" ? neufs[0].nodeSize : 0)
  return tr.setSelection(TextSelection.near(tr.doc.resolve(ici + 1))).scrollIntoView()
}

/** Les entrées propres à un bloc : son style, ou le menu d'un tableau, la largeur d'une image, la hauteur d'un cadre. */
function entreesPropres({ editor, rang, bloc, composes, envoyer }: { editor: Editor; rang: number; bloc: BlocEdite; composes: Composes; envoyer: (tr: Transaction | null) => void }): MenuItem[] {
  const position = positionDuBloc(editor.state.doc, rang)
  const modifier = (suivant: BlocEdite) => modifierLAtome(editor, position, suivant)
  if (bloc.type === "divider" || bloc.type === "file") return []
  if (bloc.type === "embed") {
    const hauteur = hauteurDe(bloc.data.height)
    const adresse = typeof bloc.data.url === "string" ? bloc.data.url : ""
    return [
      { group: INTEGRATION.hauteur },
      ...EMBED_HEIGHTS.map((une) => ({ label: INTEGRATION.hauteurs[une], radio: true, checked: une === hauteur, onSelect: () => modifier({ ...bloc, data: { ...bloc.data, height: une } }) })),
      { label: INTEGRATION.modifier, onSelect: () => composes.fichiers.modifierLeCadre(position, adresse) },
    ]
  }
  if (bloc.type === "image") {
    const largeur = largeurDe(bloc.data.width)
    return [{ group: FICHIERS.largeur }, ...IMAGE_WIDTHS.map((une) => ({ label: FICHIERS.largeurs[une], radio: true, checked: une === largeur, onSelect: () => modifier({ ...bloc, data: { ...bloc.data, width: une } }) }))]
  }
  const forme = formeDe(bloc)
  if (forme === "tableau") {
    const cle = composes.registre.cleEn(position)
    return cle ? itemsDuTableau(cle, bloc, composes.registre.cellule(cle), composes.gestes) : []
  }
  if (!forme) return [{ group: EDITEUR.lectureSeule }]
  return [{ group: MENU_DU_BLOC.style }, ...FORMES_ECRITES.map((une) => ({ label: FORMES[une].libelle, icon: glypheDe(une), radio: true, checked: une === forme, onSelect: () => envoyer(changerDeForme(editor.state, rang, une)) }))]
}

type MenuDeLaPoignee = {
  editor: Editor
  rang: number
  groupe: readonly number[]
  envoyer: (tr: Transaction | null, message?: string) => void
  composes: Composes
  /** Le geste sur ces rangs est refusé (un conflit ouvert, plus de `BLOCKS_MAX` blocs), et l'a dit. */
  refuser: (rangs: readonly number[]) => boolean
}

/** Alt+flèche, écrit comme le clavier de la personne : « ⌥↑ » sur un Mac, « Alt+↑ » ailleurs (le raccourci est `Alt-ArrowUp`). */
function raccourci(fleche: "↑" | "↓"): string {
  const plateforme = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent
  return /Mac|iPhone|iPad/.test(plateforme) ? `⌥${fleche}` : `Alt+${fleche}`
}

/** Le menu de la poignée : Monter, Descendre (le groupe sélectionné, chaque titre avec sa section), ses entrées propres, Dupliquer, Supprimer. */
export function itemsDeLaPoignee({ editor, rang, groupe, envoyer, composes, refuser }: MenuDeLaPoignee): MenuItem[] {
  const bloc = blocDuNoeud(editor.state.doc.child(rang))
  const dansLeGroupe = groupe.length > 1 && groupe.includes(rang)
  const cibles = dansLeGroupe ? groupe : [rang]
  const sections = avecLeursSections(editor.state.doc, cibles)
  return [
    { label: MENU_DU_BLOC.monter, icon: <Icon as={ArrowUp} size="xs" />, shortcut: raccourci("↑"), disabled: Math.min(...cibles) === 0, onSelect: () => refuser(sections) || envoyer(dansLeGroupe ? deplacer(editor.state, sections, Math.max(Math.min(...cibles) - 1, 0)) : deplacerDUnRang(editor.state, rang, -1)) },
    { label: MENU_DU_BLOC.descendre, icon: <Icon as={ArrowDown} size="xs" />, shortcut: raccourci("↓"), disabled: Math.max(...sections) >= editor.state.doc.childCount - 1, onSelect: () => refuser(sections) || envoyer(dansLeGroupe ? deplacer(editor.state, sections, Math.max(...cibles) + 2) : deplacerDUnRang(editor.state, rang, 1)) },
    ...entreesPropres({ editor, rang, bloc, composes, envoyer: (tr) => refuser([rang]) || envoyer(tr) }),
    { separator: true },
    ...(seConvertit(bloc) ? [{ label: MENU_DU_BLOC.convertir, icon: <Icon as={Table} size="xs" />, onSelect: () => composes.convertir(rang) }] : []),
    // Un CSV joint devient un tableau sous la page, comme dans l'éditeur actuel (E10-S02, AC-b6).
    ...(bloc.type === "file" && fileTypeOf(typeof bloc.data.name === "string" ? bloc.data.name : "") === "csv"
      ? [{ label: FICHIERS.convertir, icon: <Icon as={Table} size="xs" />, onSelect: () => void composes.fichiers.convertirLeCsv(rang) }]
      : []),
    { label: MENU_DU_BLOC.dupliquer, icon: <Icon as={Copy} size="xs" />, onSelect: () => refuser([rang]) || envoyer(dupliquer(editor.state, rang)) },
    { label: MENU_DU_BLOC.supprimer, icon: <Icon as={Trash} size="xs" />, destructive: true, onSelect: () => refuser(cibles) || envoyer(poser(supprimer(editor.state, cibles), null), cibles.length > 1 ? SELECTION.supprimes(cibles.length) : EDITEUR.supprime) },
  ]
}
