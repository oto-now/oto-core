// « Convertir en tableau de données » d'un tableau simple, dans l'éditeur riche, comme dans l'éditeur actuel
// (`gestes-du-menu.ts`, AC-b7 d'E10-S01) : le tableau est créé sous la page par les lots de l'éditeur actuel
// (`lotsDeLaConversion`, `envoyerLesLots`), titré par le titre qui précède le bloc ; puis le bloc devient sa référence
// dans le document, même identité, et la synchronisation l'envoie en `replace_block`. Un refus se dit dans la ligne
// d'annonce ; le tableau qu'un premier lot refusé a créé se remplit à la reprise, sans être recréé (HN-E10S01-21).
import type { Editor } from "@tiptap/core"
import type { Node as Noeud } from "@tiptap/pm/model"
import { simpleTableOf } from "../../../schemas/blocks"
import type { NodeHead } from "../../../schemas/search"
import { appelerPlateforme } from "../../api/client"
import { messageDErreur } from "../../api/messages"
import { envoyerLesLots } from "../../coque/envoi-d-import"
import { lotsDeLaConversion, refusDeLaConversion } from "../editeur/gestes-du-menu"
import type { BlocEdite } from "../editeur/modele"
import { MARKDOWN_DANS_L_EDITEUR } from "../libelles"
import { modifierLAtome } from "./blocs-composes"
import { blocDuNoeud } from "./document"

/** Un tableau simple qui se convertit : il a une colonne au moins, que le schéma d'un tableau de données demande. */
export const seConvertit = (bloc: Pick<BlocEdite, "type" | "data">): boolean => bloc.type === "simple_table" && simpleTableOf(bloc.data).columns.length > 0

/** Le texte du titre qui précède le bloc de rang `rang`, s'il y en a un. */
function titreQuiPrecede(doc: Noeud, rang: number): string | null {
  for (let avant = rang - 1; avant >= 0; avant--) {
    const noeud = doc.child(avant)
    if (noeud.type.name === "heading") return blocDuNoeud(noeud).text ?? null
  }
  return null
}

/** La position du bloc d'identité `id`, à l'instant ; `null` s'il n'est plus dans le document. */
function positionDe(doc: Noeud, id: string): number | null {
  let ici: number | null = null
  doc.forEach((noeud, position) => {
    if (noeud.attrs.id === id) ici = position
  })
  return ici
}

type Parametres = {
  /** L'éditeur, lu à chaque conversion. */
  lire: () => Editor | null
  /** Le chemin de la page, sous laquelle le tableau se crée. */
  chemin: string
  annoncer: (message: string) => void
  /** La conversion est refusée (un conflit ouvert), et l'a dit. */
  refuser: () => boolean
}

/** La conversion du tableau simple de rang `rang` ; les tableaux créés par une conversion refusée, gardés pour la reprise. */
export function convertisseur({ lire, chemin, annoncer, refuser }: Parametres): (rang: number) => Promise<void> {
  const crees = new Map<string, string>()
  return async (rang) => {
    const editor = lire()
    if (!editor || rang >= editor.state.doc.childCount) return
    const noeud = editor.state.doc.child(rang)
    const id: unknown = noeud.attrs.id
    const bloc = blocDuNoeud(noeud)
    // Un tableau jamais écrit n'a pas d'identité à remplacer, comme dans l'éditeur actuel.
    if (typeof id !== "string" || !seConvertit(bloc) || refuser()) return
    const tete = await appelerPlateforme<NodeHead>({ methode: "GET", ressource: `nodes?path=${encodeURIComponent(chemin)}` })
    if (tete.erreur) return annoncer(messageDErreur(tete.erreur))
    const lots = lotsDeLaConversion({ chemin, page: tete.data.title, titre: titreQuiPrecede(editor.state.doc, rang), simple: simpleTableOf(bloc.data), dejaCree: crees.get(id) })
    const issue = await envoyerLesLots(lots, 0, () => undefined)
    if ("refus" in issue) {
      if (issue.chemin !== null) crees.set(id, issue.chemin)
      return annoncer(refusDeLaConversion(issue.refus))
    }
    crees.delete(id)
    // Le bloc, relu à sa place du moment : la page a pu changer pendant la création ; retiré entre-temps, le tableau reste.
    const ici = positionDe(editor.state.doc, id)
    if (ici === null) return annoncer(MARKDOWN_DANS_L_EDITEUR.tableauGarde(issue.chemin))
    modifierLAtome(editor, ici, { ...bloc, type: "reference", text: null, data: { path: issue.chemin } })
  }
}
