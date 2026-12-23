// Les listes et les listes à cocher en nœuds à contenu (étape 3 de l'éditeur riche) : chaque élément est une ligne de
// texte dans le document, lue et écrite comme le texte d'un bloc (`lecture.ts`, `ecriture.ts`), et chaque sous-liste un
// nœud `list` dans son élément. Le `data` du bloc revient tel quel : un élément sans sous-liste est une chaîne, un élément
// avec sous-liste `{ text, children }` (`listItemSchema`), la numérotation de chaque niveau et les clés inconnues
// gardées ; une case garde son état et les autres clés de son élément. Un `data` qui n'a pas cette forme n'est pas
// réécrit : le bloc reste un atome (`peutSeLire`).
import type { Node as Noeud, NodeType, Schema } from "@tiptap/pm/model"
import { sinkListItem } from "@tiptap/pm/schema-list"
import type { EditorState, Transaction } from "@tiptap/pm/state"
import { isRecord } from "../../../schemas/tables"
import { texteDuContenu } from "./ecriture"
import { contenuDuTexte } from "./lecture"
import { CASE_A_COCHER, ELEMENT_DE_LISTE } from "./schema"

/** Un élément de liste bien formé : une chaîne, ou son texte et sa sous-liste, elle-même bien formée. */
function elementLisible(item: unknown): boolean {
  if (typeof item === "string") return true
  return isRecord(item) && typeof item.text === "string" && isRecord(item.children) && elementsLisibles(item.children.items)
}

const elementsLisibles = (items: unknown): boolean => Array.isArray(items) && items.length > 0 && items.every(elementLisible)

const caseLisible = (item: unknown) => isRecord(item) && typeof item.text === "string" && typeof item.checked === "boolean"

/** Le `data` d'une liste ou d'une liste à cocher se lit en éléments, et se réécrit à l'identique. */
export function peutSeLire(type: string, data: Record<string, unknown>): boolean {
  if (type === "list") return elementsLisibles(data.items)
  return Array.isArray(data.items) && data.items.length > 0 && data.items.every(caseLisible)
}

/** Le `data` sans ses éléments : ce que garde le nœud de la liste. */
function sansElements(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([champ]) => champ !== "items"))
}

const ligne = (texte: string, schema: Schema) => schema.nodes.paragraph.create(null, contenuDuTexte(texte, schema))

function elementsDeLaListe(items: readonly unknown[], schema: Schema): Noeud[] {
  return items.map((item) => {
    if (typeof item === "string") return schema.nodes[ELEMENT_DE_LISTE].create(null, ligne(item, schema))
    const { text, children } = item as { text: string; children: Record<string, unknown> }
    const sousListe = schema.nodes.list.create({ donnees: sansElements(children) }, elementsDeLaListe(children.items as unknown[], schema))
    return schema.nodes[ELEMENT_DE_LISTE].create(null, [ligne(text, schema), sousListe])
  })
}

/** Le contenu du nœud d'une liste ou d'une liste à cocher, et ce que garde son nœud ; `peutSeLire` l'a admis. */
export function contenuDeLaListe(type: string, data: Record<string, unknown>, schema: Schema): { donnees: Record<string, unknown>; contenu: Noeud[] } {
  const items = data.items as unknown[]
  if (type === "list") return { donnees: sansElements(data), contenu: elementsDeLaListe(items, schema) }
  const contenu = items.map((item) => {
    const { text, checked, ...reste } = item as { text: string; checked: boolean }
    return schema.nodes[CASE_A_COCHER].create({ coche: checked, reste }, ligne(text, schema))
  })
  return { donnees: sansElements(data), contenu }
}

/** Le texte d'une ligne : le premier enfant d'un élément ou d'une case. */
const texteDeLaLigne = (element: Noeud) => (element.firstChild ? texteDuContenu(element.firstChild.content, false) : "")

function elementsDuNoeud(liste: Noeud): unknown[] {
  const items: unknown[] = []
  liste.forEach((element) => {
    const texte = texteDeLaLigne(element)
    const sousListe = element.childCount > 1 ? element.child(1) : null
    if (!sousListe) return void items.push(texte)
    items.push({ text: texte, children: { ...(sousListe.attrs.donnees as Record<string, unknown>), items: elementsDuNoeud(sousListe) } })
  })
  return items
}

/** Le `data` d'un nœud de liste ou de liste à cocher : ce qu'il garde, et ses éléments relus. */
export function donneesDeLaListe(noeud: Noeud): Record<string, unknown> {
  const donnees = { ...(noeud.attrs.donnees as Record<string, unknown>) }
  if (noeud.type.name === "list") return { ...donnees, items: elementsDuNoeud(noeud) }
  const items: unknown[] = []
  noeud.forEach((une) => items.push({ ...(une.attrs.reste as Record<string, unknown>), text: texteDeLaLigne(une), checked: une.attrs.coche === true }))
  return { ...donnees, items }
}

/**
 * Tab dans une liste : l'élément du curseur descend d'un niveau (`sinkListItem`). La sous-liste qu'il ouvre prend la
 * numérotation du bloc, comme dans l'éditeur actuel (`niveauDeLigne` écrit `1. ` dans une liste numérotée, `- ` dans une
 * liste à puces) ; s'il rejoint la sous-liste de l'élément d'avant, elle garde la sienne. Une seule transaction.
 */
export function descendreDUnNiveau(etat: EditorState, dispatch: (tr: Transaction) => void, type: NodeType): boolean {
  const { $from } = etat.selection
  const liste = $from.node(-2)
  const avant = $from.index(-2) > 0 ? liste.child($from.index(-2) - 1) : null
  const rejoint = avant?.lastChild?.type === liste.type
  const numerotee = ($from.node(1).attrs.donnees as { ordered?: unknown } | null)?.ordered === true
  const suite: Transaction[] = []
  if (!sinkListItem(type)(etat, (tr) => suite.push(tr))) return false
  const tr = suite[0]
  if (!tr) return false
  if (numerotee && !rejoint) {
    const $ici = tr.selection.$from
    const sousListe = $ici.node(-2)
    tr.setNodeMarkup($ici.before($ici.depth - 2), undefined, { ...sousListe.attrs, donnees: { ...(sousListe.attrs.donnees as Record<string, unknown>), ordered: true } })
  }
  dispatch(tr)
  return true
}
