// Les données du rail (E05-S09, partie a), lues par la page de l'hôte avec le jeton de la session et
// passées telles quelles : aucune fonction ne traverse la frontière client (portage-ecrans.md § 2).
import type { EquipeDeLArbre } from "../arbre/types"
import type { PersonOrganisation, TreeNode } from "../../schemas"
import type { Resultat } from "../api/resultat"

/**
 * Les adresses des écrans de l'hôte : une adresse absente retire son entrée des menus et de la palette
 * (un ERP ne monte pas forcément tous les écrans).
 */
export type AdressesDuRail = {
  /** Le préfixe des pages de l'arbre (« /n/ ») : l'adresse d'un nœud est ce préfixe suivi de son chemin. */
  pages: string
  accueil?: string
  journal?: string
  equipes?: string
  /** « Brancher un assistant ». */
  brancher?: string
  usage?: string
  retours?: string
  organisation?: string
  /** Écrans retirés du rail et des menus par E05-S11 (AC-31, AC-33) : lus par aucune entrée ; clés gardées jusqu'au retrait de ces écrans (HN-E05S11-15). */
  marque?: string
  drapeaux?: string
  acces?: string
  /** Les connecteurs : au menu du compte, groupe « Vous », pour chaque membre (#221). */
  connecteurs?: string
  /** La corbeille (E05-S10, AC-b11) : au menu du compte (E05-S11, AC-e22), et dans la palette. */
  corbeille?: string
  /** La page « Profil » (E05-S11, AC-6) : au menu du compte, et dans la palette. */
  profil?: string
  /** La vue « Contexte », ce que lit l'assistant (E11-S10, AC-e1) : dans la palette (hors du menu du compte depuis #221). */
  contexte?: string
  /** L'écran d'abonnement de l'hôte (E12-S02) : aux réglages de l'entreprise, pour qui administre, et dans la palette ; absente, rien. */
  abonnement?: string
  /**
   * La page d'inscription de l'hôte, un chemin de son application (elle monte `FormulaireDInscription`) : « Créer une
   * organisation », dans le menu de « Changer d'espace », pour toute personne ; absente, rien.
   */
  inscription?: string
  /**
   * La page de l'hôte qui liste ses textes légaux (conditions, confidentialité, mentions) : « Conditions et mentions
   * légales », en fin du menu du compte avant Déconnexion, pour chaque membre, et dans la palette ; absente, rien.
   */
  conditions?: string
}

export type EquipeDuRail = EquipeDeLArbre

export type DonneesDuRail = {
  /** Le nom affiché et le logo de l'organisation (marque, E09-S01) ; `null` quand l'identité n'a pas été lue. */
  entreprise: { nom: string; logo: string | null } | null
  /** `visibleTree` tel quel ; `favorites`, les chemins des favoris de la personne : absents, ni favoris ni étoile. */
  arbre: Resultat<{ tree: TreeNode[]; truncated: boolean; favorites?: string[] }>
  equipes: Resultat<EquipeDuRail[]>
  /** L'espace de la personne, `private/<handle>` ; `null` sans profil. */
  handle: string | null
  /** Le nom de la personne, au pied ; `null` quand l'identité n'a pas été lue. */
  compte: string | null
  /** L'email de la personne, sous son nom en tête du menu du compte (#221) ; absent, le nom seul. */
  email?: string | null
  /** `isOrgAdmin` de l'identité : les entrées d'administration. */
  administre: boolean
  /** Les organisations de la personne (`listMyOrganisations`) : à partir de deux, « Changer d'espace » à droite du bloc de l'organisation. */
  organisations?: PersonOrganisation[]
  /**
   * Les slugs des équipes de la personne (`identity.teams`) : les sections des autres équipes, où elle ne voit que ce
   * qu'on partage avec elle, viennent après « Privé » sous « Partagé avec vous » ; absents, le rail d'avant.
   */
  equipesDeLaPersonne?: string[]
}
