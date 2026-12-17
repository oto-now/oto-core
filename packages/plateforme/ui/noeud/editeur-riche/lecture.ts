// Le texte en ligne d'un bloc en contenu du document (étape 1 de l'éditeur riche) : la lecture de `ui/noeud/en-ligne.ts`
// (`segmentsEcrits`), qui lit liens et code par `schemas/link-syntax.ts`, traduite en texte, marques et nœuds en ligne.
// Aucune syntaxe n'est relue ici : sans quoi l'éditeur et la publication pourraient lire deux liens différents dans le
// même texte (HN-E05S02-26). Chaque marque et chaque atome gardent ce qui les écrit, pour que `ecriture.ts` rende le
// texte à l'octet.
import type { Mark, Node as Noeud, Schema } from "@tiptap/pm/model"
import { segmentsEcrits, type SegmentEcrit } from "../en-ligne"

/** Les nœuds en ligne d'un texte de bloc, dans l'ordre ; un texte vide n'en a aucun. */
export function contenuDuTexte(texte: string, schema: Schema): Noeud[] {
  const noeuds: Noeud[] = []
  // Une marque est une valeur : la même se reprend d'un segment à l'autre, au lieu d'en créer une par segment.
  const marques = new Map<string, Mark>()
  const marque = (nom: string, attrs: Record<string, unknown> = {}) => {
    const cle = `${nom}${JSON.stringify(attrs)}`
    let une = marques.get(cle)
    if (!une) marques.set(cle, (une = schema.marks[nom].create(attrs)))
    return une
  }
  ajouter(segmentsEcrits(texte), [], 0, { schema, marque, noeuds })
  return noeuds
}

/** Ce que la lecture d'un texte partage : le schéma, ses marques déjà créées, les nœuds lus. */
type Lecture = { schema: Schema; marque: (nom: string, attrs?: Record<string, unknown>) => Mark; noeuds: Noeud[] }

/** Le texte et ses sauts de ligne écrits `\n`, en nœuds : un saut garde son écriture. */
function lignes(texte: string, marques: readonly Mark[], schema: Schema, noeuds: Noeud[]): void {
  texte.split("\n").forEach((ligne, rang) => {
    if (rang > 0) noeuds.push(schema.nodes.saut.create({ ecrit: "\n" }, null, marques))
    if (ligne !== "") noeuds.push(schema.text(ligne, marques))
  })
}

/** La forme écrite d'une adresse web : `[texte](https://…)`, `<https://…>`, ou nue. */
function formeDuLien(ecrit: string): "markdown" | "chevrons" | "nu" {
  if (ecrit.startsWith("[")) return "markdown"
  return ecrit.startsWith("<") ? "chevrons" : "nu"
}

/**
 * Les segments en nœuds, ajoutés aux nœuds lus, sous les marques de leurs parents ; `rang` : la profondeur d'imbrication
 * d'une marque de forme (0 dehors, 1 dans une autre), que l'écrivain suit pour ouvrir la marque du dehors d'abord.
 */
function ajouter(segments: readonly SegmentEcrit[], marques: readonly Mark[], rang: number, lecture: Lecture): void {
  const { schema, marque: une, noeuds } = lecture
  const avec = (marque: Mark) => marque.addToSet(marques)
  for (const segment of segments) {
    if ("contenu" in segment) {
      ajouter(segment.contenu, avec(une(segment.genre, { bord: segment.bord, rang })), rang + 1, lecture)
    } else if (segment.genre === "texte" && segment.ecrit !== undefined) {
      noeuds.push(schema.text(segment.texte, avec(une("echappement"))))
    } else if (segment.genre === "texte") {
      lignes(segment.texte, marques, schema, noeuds)
    } else if (segment.genre === "code") {
      // Le span écrit est le code entre deux suites d'accents graves de même longueur.
      const delimiteur = (segment.ecrit ?? "`").slice(0, ((segment.ecrit ?? "").length - segment.texte.length) / 2) || "`"
      noeuds.push(schema.text(segment.texte, avec(une("codeEnLigne", { delimiteur }))))
    } else if (segment.genre === "saut") {
      noeuds.push(schema.nodes.saut.create({ ecrit: segment.ecrit }, null, marques))
    } else if (segment.genre === "lien") {
      const { chemin, reference, libelle, ecrit } = segment
      noeuds.push(schema.nodes.lienDePage.create({ chemin, reference, libelle, ecrit }, null, marques))
    } else {
      const forme = formeDuLien(segment.ecrit)
      // Le texte d'un lien markdown est son libellé tel qu'il est écrit, blancs compris : la lecture le rogne pour l'écran.
      const texte = forme === "markdown" ? segment.ecrit.slice(1, segment.ecrit.indexOf("](")) : segment.adresse
      noeuds.push(schema.text(texte, avec(une("lien", { href: segment.adresse, forme }))))
    }
  }
}
