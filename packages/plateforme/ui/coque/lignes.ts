// Les lignes du rail à plat, chacune avec son emplacement : les favoris, le dossier affiché seul et la palette y
// retrouvent un contenu par son chemin. Sans elles, chacun reparcourrait les sections à sa façon.
import { titreDeContexte } from "../arbre/depuis-l-arbre"
import type { NatureDeNoeud, NoeudDArbre, SectionCle } from "../arbre/types"

export type LigneDeLArbre = {
  chemin: string
  titre: string
  nature: NatureDeNoeud
  /** La section, puis les contenus au-dessus. */
  lieu: string[]
  noeud: NoeudDArbre
  /** Le titre de la section : celui que porte une ligne de Contexte. */
  section: string
}

function aPlat(noeuds: readonly NoeudDArbre[], section: string, lieu: string[]): LigneDeLArbre[] {
  return noeuds.flatMap((noeud) => {
    const titre = noeud.nature === "contexte" ? titreDeContexte(section) : noeud.titre.trim() === "" ? "Sans titre" : noeud.titre
    return [{ chemin: noeud.chemin, titre, nature: noeud.nature, lieu, noeud, section }, ...aPlat(noeud.enfants ?? [], section, [...lieu, titre])]
  })
}

/** Chaque ligne des sections, avant ses enfants. */
export function lignesDesSections(sections: readonly SectionCle[]): LigneDeLArbre[] {
  return sections.flatMap((section) => aPlat(section.noeuds, section.titre, [section.titre]))
}

/** L'emplacement en une ligne : « Ventes › Dossiers ». */
export const enUneLigne = (lieu: readonly string[]) => lieu.join(" › ")
