// Ce qu'un collage venu d'ailleurs ne garde pas : les caractères qu'un écran ne montre pas et qu'un assistant lit quand
// même (espace de largeur nulle, sens d'écriture forcé, étiquettes Unicode). La liaison des emojis et des écritures
// liées (U+200C, U+200D) reste, comme les étiquettes d'un drapeau de région, après son drapeau noir.
import { Fragment, Slice, type Mark, type Node as Noeud } from "@tiptap/pm/model"

// Les seuls drapeaux de région reconnus (Angleterre, Écosse, pays de Galles) : toute autre suite d'étiquettes, même après
// un drapeau noir, est retirée. Les sélecteurs de variante supplémentaires partent aussi, et une suite de sélecteurs de
// variante se réduit au premier.
const DRAPEAUX = String.raw`\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}`
const CACHES = String.raw`[\u200B\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]`
const INVISIBLES = new RegExp(`(${DRAPEAUX})|${CACHES}|(?<=[\\uFE00-\\uFE0F])[\\uFE00-\\uFE0F]+`, "gu")

export const sansInvisibles = (texte: string): string => texte.replace(INVISIBLES, (_tout, drapeau: string | undefined) => drapeau ?? "")

/** La même valeur, chacun de ses textes sans caractère invisible. */
export function sansInvisiblesPartout(valeur: unknown): unknown {
  if (typeof valeur === "string") return sansInvisibles(valeur)
  if (Array.isArray(valeur)) return valeur.map(sansInvisiblesPartout)
  if (typeof valeur !== "object" || valeur === null) return valeur
  return Object.fromEntries(Object.entries(valeur).map(([cle, une]) => [cle, sansInvisiblesPartout(une)]))
}

/** Les marques d'un texte, leurs attributs nettoyés : l'adresse d'un lien se lit aussi dans le markdown enregistré. */
const marquesSans = (marques: readonly Mark[]): Mark[] => marques.map((marque) => marque.type.create(sansInvisiblesPartout(marque.attrs) as Mark["attrs"]))

function fragmentSans(fragment: Fragment): Fragment {
  const noeuds: Noeud[] = []
  fragment.forEach((noeud) => {
    if (!noeud.isText) return void noeuds.push(noeud.type.create(sansInvisiblesPartout(noeud.attrs) as Noeud["attrs"], fragmentSans(noeud.content), marquesSans(noeud.marks)))
    const texte = sansInvisibles(noeud.text ?? "")
    if (texte !== "") noeuds.push(noeud.type.schema.text(texte, marquesSans(noeud.marks)))
  })
  return Fragment.from(noeuds)
}

/** Le morceau que ProseMirror s'apprête à coller, texte et données des blocs nettoyés. */
export const morceauSansInvisibles = (morceau: Slice): Slice => new Slice(fragmentSans(morceau.content), morceau.openStart, morceau.openEnd)
