// Les écrans de l'hôte hors de l'arbre, une seule table (E05-S09, AC-a4, AC-a7) : le menu de l'entreprise
// les range sous ses deux titres, le pied du rail et le menu du compte prennent les leurs, la palette les
// propose tous sous « Aller à ». Sans elle, deux listes des mêmes écrans divergeraient au premier écran
// ajouté. E05-S11 : « Marque », « Drapeaux » et « Accès plateforme » n'y sont plus (AC-31, AC-33 ; leurs
// adresses redirigent vers « Organisation » et « Équipes & accès ») ; « Connecteurs » passe au pied du rail
// (AC-32) ; la Corbeille et Profil au menu du compte (AC-e22, AC-6). E05-S13 (AC-10) : « Journal » se range dans
// les réglages, après « Équipes & accès » ; au suivi restent Usage et Retours, que l'hôte ne donne qu'à qui y a droit.
// « Connecteurs » s'ouvre à chaque membre, qui y voit ses comptes personnels (`connecteurs-et-comptes.md` § Écran Connecteurs).
// 2026-11-27 (#221) : le menu de l'entreprise quitte le haut du rail ; ses écrans passent au menu du compte, sous le nom de
// l'organisation, et « Connecteurs » quitte le pied pour le groupe « Vous » du même menu ; la vue « Contexte » n'y est plus,
// la palette la garde. 2026-12-03 : « Connecteurs » revient au pied du rail, au-dessus du compte (décidé par JB) : dans le
// menu, l'écran des outils de l'organisation ne se trouvait plus.
// E11-S10 (AC-e1) : la vue « Contexte » en tête du menu du compte, hors de l'accueil. 1.1.3 : Usage et Retours
// sortent du menu (« Suivi de l'entreprise » disparaît), outils de l'équipe d'Oto : la palette les garde. 1.4.13 : « Activité »
// (la page des Statistiques, pour qui administre, et du Journal, à l'adresse du journal) prend la place du Journal dans
// les réglages ; le suivi ne revient que pour Retours, à qui les traite (« Retours visibles ») : un membre garde un seul
// groupe. Plus d'entrée « Journal » ni « Statistiques » à part. 2026-12-11 : « Conditions et mentions légales », la page
// des textes légaux de l'hôte, en fin du menu du compte pour chaque membre.
import { Buildings } from "@phosphor-icons/react/dist/csr/Buildings"
import { ChartBar } from "@phosphor-icons/react/dist/csr/ChartBar"
import { ChatCircleText } from "@phosphor-icons/react/dist/csr/ChatCircleText"
import { CreditCard } from "@phosphor-icons/react/dist/csr/CreditCard"
import { Plug } from "@phosphor-icons/react/dist/csr/Plug"
import { Info } from "@phosphor-icons/react/dist/csr/Info"
import { Robot } from "@phosphor-icons/react/dist/csr/Robot"
import { Scales } from "@phosphor-icons/react/dist/csr/Scales"
import { SquaresFour } from "@phosphor-icons/react/dist/csr/SquaresFour"
import { Trash } from "@phosphor-icons/react/dist/csr/Trash"
import { UserCircle } from "@phosphor-icons/react/dist/csr/UserCircle"
import { Users } from "@phosphor-icons/react/dist/csr/Users"
import type { Glyphe } from "../ds/react/icon"
import { COMPTE, ENTREPRISE, RAIL } from "./libelles"
import type { AdressesDuRail } from "./types"

/**
 * Où l'écran se range : dans le menu du compte, le groupe de l'organisation (ses réglages, puis son suivi) ou le groupe
 * « Vous » ; la fin du menu du compte, avant Déconnexion (les textes légaux de l'hôte) ; une ligne du pied du rail, au-dessus
 * du compte (Connecteurs) ; ou nulle part hors de la palette (Accueil, où mène le bloc de l'organisation ; la vue « Contexte »).
 */
export type Rangement = "reglages" | "suivi" | "compte" | "fin-du-compte" | "pied" | "hors-menu"

type Ecran = { cle: Exclude<keyof AdressesDuRail, "pages">; libelle: string; glyphe: Glyphe; rangement: Rangement; admin: boolean }

const ECRANS: readonly Ecran[] = [
  { cle: "accueil", libelle: RAIL.accueil, glyphe: SquaresFour, rangement: "hors-menu", admin: false },
  { cle: "organisation", libelle: ENTREPRISE.organisation, glyphe: Buildings, rangement: "reglages", admin: true },
  { cle: "equipes", libelle: ENTREPRISE.equipes, glyphe: Users, rangement: "reglages", admin: false },
  { cle: "journal", libelle: ENTREPRISE.journal, glyphe: ChartBar, rangement: "reglages", admin: false },
  // E12-S02 : l'abonnement de l'hôte qui vend le paquet, s'il en donne l'adresse.
  { cle: "abonnement", libelle: ENTREPRISE.abonnement, glyphe: CreditCard, rangement: "reglages", admin: true },
  { cle: "retours", libelle: ENTREPRISE.retours, glyphe: ChatCircleText, rangement: "suivi", admin: true },
  { cle: "contexte", libelle: COMPTE.contexte, glyphe: Info, rangement: "hors-menu", admin: false },
  { cle: "profil", libelle: COMPTE.profil, glyphe: UserCircle, rangement: "compte", admin: false },
  { cle: "connecteurs", libelle: RAIL.connecteurs, glyphe: Plug, rangement: "pied", admin: false },
  { cle: "brancher", libelle: COMPTE.brancher, glyphe: Robot, rangement: "compte", admin: false },
  { cle: "corbeille", libelle: RAIL.corbeille, glyphe: Trash, rangement: "compte", admin: false },
  // La page des textes légaux de l'hôte, s'il en donne l'adresse : le paquet n'en nomme aucun.
  { cle: "conditions", libelle: COMPTE.conditions, glyphe: Scales, rangement: "fin-du-compte", admin: false },
]

export type EcranPermis = { libelle: string; glyphe: Glyphe; adresse: string; rangement: Rangement }

/** Les écrans que l'hôte sert et que la personne peut ouvrir : ceux d'administration pour qui administre. */
export function ecransPermis(adresses: AdressesDuRail, administre: boolean): EcranPermis[] {
  return ECRANS.flatMap(({ cle, libelle, glyphe, rangement, admin }) => {
    const adresse = adresses[cle]
    return adresse !== undefined && (administre || !admin) ? [{ libelle, glyphe, adresse, rangement }] : []
  })
}
