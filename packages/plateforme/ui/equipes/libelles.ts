// Les libellés français de l'écran « Équipes et droits » (E05-S03, porté sur oto-frontend par E05-S09
// partie d1) : rôles, niveaux, propriétaires, et les phrases des tableaux, des menus et des dialogues. Les
// refus vont dans la table de `messageDErreur` (`ui/api/messages.ts`) ; ici, seules les phrases de refus
// qui nomment l'organisation, que la table ne connaît pas, quand deux gestes les disent.
import type { AccessLevelName, EquipesTab, MemberRoleView, NodeRulesView } from "../../schemas"
import type { ErreurPlateforme } from "../api/client"
import type { MessagesDuGeste } from "../api/messages"
import { SECTION_PERSO } from "../arbre/depuis-l-arbre"

/** La saisie d'un nom d'équipe refusée avant l'envoi (AC11) : la phrase, jamais le message de Zod. */
export const NOM_D_EQUIPE_INVALIDE = "Le nom compte de 1 à 60 caractères."

/** Un refus qui se corrige en changeant le nom se rend sous le champ ; le reste est global. */
export function surLeNom(erreur: ErreurPlateforme): boolean {
  return erreur.raison === "name_taken" || erreur.raison === "slug_taken" || erreur.raison === "reserved_slug" || erreur.raison === "path_taken"
}

/** Les refus d'un nom d'équipe qui nomment l'organisation, à la création comme au renommage (AC11, AC12). */
/** Les refus d'un nom d'équipe ; sans le nom de l'organisation (le rail ne l'a pas), la phrase s'en passe. */
export function refusDuNom(nomOrganisation?: string): MessagesDuGeste {
  const de = nomOrganisation ? ` de ${nomOrganisation}` : ""
  return {
    name_taken: `Une équipe${de} porte déjà ce nom.`,
    slug_taken: `Une autre équipe${de} utilise déjà le chemin de ce nom : choisissez-en un autre.`,
  }
}

/** Le refus de rétrograder ou de retirer le dernier administrateur (AC7, AC9). */
export function refusDuDernierAdministrateur(nomOrganisation: string): MessagesDuGeste {
  return { last_admin: `C'est le dernier administrateur de ${nomOrganisation} : nommez-en un autre avant.` }
}

export const ROLES: Record<MemberRoleView, string> = {
  admin: "Administrateur",
  member: "Membre",
}

export const ROLES_D_EQUIPE: Record<"lead" | "member", string> = { lead: "Responsable", member: "Membre" }

export const NIVEAUX: Record<AccessLevelName, string> = {
  none: "Aucun accès",
  read: "Lecture",
  write: "Écriture",
  manage: "Gestion",
}

/** Ni « espace » ni « dossier » à l'écran (P39) : l'équipe, l'organisation, ou la personne et sa section Privé. */
export function proprietaire(owner: NodeRulesView["owner"]): string {
  if (owner.kind === "team") {
    const equipe = `équipe ${owner.teamName ?? "inconnue"}`
    // `leadName` joint les responsables par « , » (E05-S13, AC-23) ; le mot suit leur nombre, un nom
    // pouvant lui-même porter une virgule.
    return owner.leadName ? `${equipe} (${(owner.leadCount ?? 1) > 1 ? "responsables" : "responsable"} : ${owner.leadName})` : `${equipe} (sans responsable)`
  }
  if (owner.kind === "user") return `${owner.userName ?? "un ancien membre"} (${SECTION_PERSO})`
  return "l'organisation"
}

/** La règle qui s'applique sans règle posée, selon le propriétaire (H66 (3)). */
export const REGLE_PAR_DEFAUT: Record<NodeRulesView["owner"]["kind"], string> = {
  org: "Sans règle : lecture pour tous les membres.",
  team: "Sans règle : écriture pour l'équipe, gestion pour ses responsables, rien pour les autres.",
  user: "Sans règle : son propriétaire seul.",
}

/** Le motif posé à l'accord d'un accès plateforme ; `creation` est celui du créateur de l'organisation. */
export function motifDAcces(reason: string | null): string | undefined {
  if (!reason) return undefined
  return reason === "creation" ? "création de l'organisation" : reason
}

/** « 1 personne », « 3 personnes » : le nombre et le mot accordé (`pluralize` d'oto-frontend). */
export function pluriel(nombre: number, singulier: string, plurielDuMot: string): string {
  return `${nombre} ${nombre > 1 ? plurielDuMot : singulier}`
}

/**
 * Le titre de l'écran, et celui de ses deux onglets (E05-S13, AC-5 : les droits se règlent contenu par
 * contenu dans « Partager », les accès plateforme depuis la console de l'équipe Oto).
 */
export const ECRAN = "Équipes & accès"

export const ONGLETS: readonly { cle: EquipesTab; libelle: string }[] = [
  { cle: "members", libelle: "Membres" },
  { cle: "teams", libelle: "Équipes" },
]

/** Les responsables d'une équipe à l'écran (E05-S13, AC-24 : une équipe en a zéro, un ou plusieurs). */
export const RESPONSABLES = {
  colonne: "Responsables",
  aucun: "—",
  nommer: "Nommer responsable",
  retirer: "Retirer des responsables",
  /** La bulle d'aide des deux gestes (1.4.13) : ce que donne le rôle, et qui le donne (`droits-d-acces.md`, H66 1 bis, H72). */
  aide: "Un responsable a l'accès complet aux pages de l'équipe, ajoute ou retire des membres, invite et partage ses pages en lecture ou en écriture. Seul un administrateur nomme ou retire un responsable.",
} as const

/** La confirmation de la suppression d'une équipe (1.4.13) : ce qui part, ce qui bloque, puis le geste. */
export const SUPPRESSION = {
  titre: (equipe: string) => `Supprimer ${equipe}`,
  lecture: "Lecture de ce que la suppression emporte…",
  illisible: (message: string) => `Ce que la suppression emporte n'a pas pu être lu : ${message}`,
  reessayer: "Réessayer",
  part: "Ce qui part",
  membres: (nombre: number) => (nombre === 0 ? "Personne n'en fait partie." : `${pluriel(nombre, "personne quitte", "personnes quittent")} l'équipe.`),
  regles: (nombre: number) => (nombre === 0 ? "Aucune règle d'accès ne la nomme." : `${pluriel(nombre, "règle d'accès qui la nomme est supprimée", "règles d'accès qui la nomment sont supprimées")}.`),
  contexte: "Son Contexte est supprimé.",
  corbeille: (nombre: number) => `${pluriel(nombre, "page de la corbeille est effacée", "pages de la corbeille sont effacées")} définitivement.`,
  bloque: "Ce qui bloque",
  bloqueDetail: "Déplacez ou supprimez d'abord :",
  compte: (libelle: string) => `le compte de connecteur « ${libelle} »`,
  sansRetour: "Il n'y a pas d'annulation.",
  annuler: "Annuler",
  geste: "Supprimer l'équipe",
  enCours: "Suppression…",
  refus: (equipe: string) => `${equipe} possède encore : {objets}. Transférez-les ou supprimez-les avant de supprimer l'équipe.`,
} as const

/** Les phrases du tableau des personnes (porté d'oto-frontend, `members-table.tsx`). */
export const PERSONNES = {
  chercher: "Chercher une personne",
  invitationsEnAttente: (nombre: number) => `Invitations en attente · ${nombre}`,
  legende: (organisation: string) => `Les personnes de ${organisation}`,
  aucunResultat: "Personne ne correspond",
  aucunResultatTexte: "D'autres personnes font partie de l'organisation, sous un autre état ou sous un autre nom.",
  voirTout: "Voir tout le monde",
  seul: "Vous êtes seul ici",
  seulTexte: "Les personnes que vous inviterez apparaîtront ici, avec les équipes dont elles font partie.",
  invitee: "En attente",
  equipePlateforme: "Équipe Oto",
  vous: " · vous",
  aucune: "Aucune",
  jamais: "Jamais",
  expire: (date: string) => `expire le ${date}`,
  sansEcheance: "sans échéance",
  invitePar: (nom: string | null) => (nom ? `invitée par ${nom}` : "invitée hors de l'organisation"),
} as const

/** Les colonnes du tableau des personnes, dans l'ordre. */
export const COLONNES_DES_PERSONNES = {
  personne: "Personne",
  role: "Rôle",
  equipes: "Équipes",
  connexion: "Dernière connexion",
  actions: "Actions",
} as const

/** Le niveau de chaque membre sur le dossier de l'équipe, dans « Les personnes de … » (1.4.12). */
export const NIVEAUX_DU_DOSSIER = {
  explication: "Le niveau d'un membre vaut pour toutes les pages de l'équipe ; « Partager » le change sur une page.",
} as const

/**
 * « Les partages de … » (`partages-de-l-equipe.tsx`) : ce que l'équipe partage hors d'elle, ce que d'autres équipes
 * partagent avec elle, et les liens de ses contenus que ses membres ne peuvent pas ouvrir.
 */
export const PARTAGES_D_EQUIPE = {
  titre: (equipe: string) => `Les partages de ${equipe}`,
  explication: "Calculés d'après les partages de chaque contenu. Pour en changer un : ouvrez le contenu, puis son menu « Partager ».",
  fermer: "Fermer",
  partages: (nombre: number) => `${pluriel(nombre, "contenu partagé", "contenus partagés")} hors de l'équipe`,
  listeDesPartages: (equipe: string) => `Les contenus de ${equipe} partagés hors de l'équipe`,
  commentPartager: "Pour partager un contenu : son menu « Partager ».",
  organisation: "toute l'organisation",
  /** « avec Support, Ventes », ou le compte au-delà de trois (la liste entière au survol). */
  avec: (noms: readonly string[]) => (noms.length > 3 ? `avec ${noms.length} équipes ou personnes` : `avec ${noms.join(", ")}`),
  recus: (nombre: number) => `${pluriel(nombre, "contenu partagé", "contenus partagés")} par d'autres équipes`,
  listeDesRecus: (equipe: string) => `Les contenus que d'autres équipes partagent avec ${equipe}`,
  de: (equipe: string) => `par ${equipe}`,
  dessous: (nombre: number) => `et ${pluriel(nombre, "contenu", "contenus")} dessous`,
  liensAVerifier: (nombre: number) => `${pluriel(nombre, "lien", "liens")} à vérifier`,
  liensCasses: (nombre: number, equipe: string) =>
    nombre > 1 ? `Ces liens mènent à des contenus que les membres de ${equipe} ne peuvent pas ouvrir.` : `Ce lien mène à un contenu que les membres de ${equipe} ne peuvent pas ouvrir.`,
  meneA: " mène à ",
  etAutresLiens: (nombre: number) => `et ${pluriel(nombre, "autre lien", "autres liens")}`,
} as const

/**
 * Les invités d'une équipe dans « Les personnes de … » (décidé par JB le 2026-12-15, `droits-d-acces.md` § Les invités
 * d'une équipe) : qui lit ou modifie toute l'équipe par un partage sur son dossier sans en être membre, et les gestes
 * de qui compose (« Peut lire », « Peut modifier », « Rendre membre… », « Retirer l'accès »).
 */
export const INVITES = {
  titre: (nombre: number) => `Invités · ${nombre}`,
  explication: (equipe: string) =>
    `Ils lisent ou modifient toutes les pages de ${equipe} par un partage, sans être membres : leur Claude ne reçoit pas le Contexte de l'équipe et n'utilise pas ses connecteurs.`,
  liste: (equipe: string) => `Les invités de ${equipe}`,
  equipe: "équipe",
  organisation: "Toute l'organisation",
  accesDe: (nom: string) => `Accès de ${nom} à toute l'équipe`,
  rendreMembre: "Rendre membre…",
  retirer: "Retirer l'accès",
  /** Le sujet d'une question : la personne par son nom, une équipe et l'organisation par leur article. */
  sujet: (invite: { kind: "person" | "team" | "organisation"; name: string }) =>
    invite.kind === "person" ? invite.name : invite.kind === "team" ? `l'équipe ${invite.name}` : "toute l'organisation",
  membre: {
    titre: (nom: string, equipe: string) => `Rendre ${nom} membre de ${equipe} ?`,
    texte: (niveau: string) =>
      `Il garde « ${niveau} » sur toutes les pages. En plus, son Claude recevra le Contexte de l'équipe à chaque conversation et pourra utiliser les connecteurs de l'équipe.`,
    geste: "Rendre membre",
    annuler: "Annuler",
    fait: (nom: string, equipe: string) => `${nom} est membre de ${equipe}.`,
  },
  retrait: {
    titre: (sujet: string, equipe: string) => `Retirer l'accès de ${sujet} à toute l'équipe ${equipe} ?`,
    texte: "Il garde les pages qu'on lui a partagées une à une.",
    geste: "Retirer l'accès",
    garder: "Garder",
    fait: (sujet: string, equipe: string) => `L'accès de ${sujet} à toute l'équipe ${equipe} est retiré.`,
  },
  change: (nom: string, niveau: string) => `${nom} : ${niveau.toLowerCase()} sur toute l'équipe.`,
  /** Ajouté à « Retirer X de l'équipe ? » quand la personne a son propre niveau sur le dossier, qui part avec elle. */
  niveauQuiPart: "Son niveau sur toutes les pages de l'équipe part avec elle ; les pages qu'on lui a partagées une à une restent.",
} as const
