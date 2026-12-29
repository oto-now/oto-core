// Les mots de « Transformer en équipe… » (`equipe-sur-place.tsx`, #445) : le dialogue, son récapitulatif et ses refus, par
// raison du service (`team-from-folder.ts`). Les refus du nom sont ceux d'une équipe neuve (`refusDuNom`). Sans eux, un
// refus se dirait « Certaines valeurs sont invalides. », sans dire quoi changer.
import { pluriel } from "../equipes/libelles"

/** Ce que la nature du contenu interdit : le menu ne le propose pas, il n'arrive que si le contenu a changé entre-temps. */
const NATURE = "Seule une page de Tout le monde devient une équipe : ni un tableau, ni une procédure, ni un Contexte, ni un contenu de Privé."

export const EQUIPE_SUR_PLACE = {
  action: "Transformer en équipe…",
  titre: (nom: string) => `Transformer « ${nom} » en équipe`,
  nom: "Nom de l'équipe",
  lecture: "Toute l'organisation garde la lecture",
  lectureDetail: "Décochée, seuls l'équipe, les administrateurs et ceux avec qui ce contenu est partagé le voient.",
  enLecture: "Lecture de qui gagne ou perd l'accès…",
  ceQuiChange: "Ce qui change",
  adresse: "Les adresses de cette page et de ses contenus ne changent pas.",
  contenus: (nombre: number) => (nombre === 0 ? "Aucun autre contenu ne passe à l'équipe." : `${pluriel(nombre, "contenu rangé dessous passe", "contenus rangés dessous passent")} aussi à l'équipe.`),
  gardes: (nombre: number) => `${pluriel(nombre, "contenu privé ou d'une autre équipe garde son espace", "contenus privés ou d'une autre équipe gardent leur espace")}.`,
  encoreOuverts: (nombre: number) =>
    `${pluriel(nombre, "contenu rangé dessous reste ouvert", "contenus rangés dessous restent ouverts")} à toute l'organisation, par ${nombre > 1 ? "leurs propres réglages : changez-les dans « Partager »" : "ses propres réglages : changez-les dans « Partager »"}.`,
  responsable: (nom: string) => `${nom} en est responsable ; les autres membres s'ajoutent ensuite.`,
  sansMembre: "L'équipe naît sans membre : ajoutez-les ensuite.",
  droitsAuDessus: "Les droits réglés sur les pages au-dessus ne comptent plus dedans.",
  acces: "Qui y a accès",
  personneNePerd: "Personne ne perd l'accès.",
  reessayer: "Réessayer",
  annuler: "Annuler",
  geste: "Transformer en équipe",
  enCours: "Transformation…",
} as const

export const REFUS_DE_L_EQUIPE_SUR_PLACE = {
  forbidden: "Seul un administrateur transforme une page en équipe.",
  not_found: "Cette page n'existe plus : elle a été déplacée ou supprimée.",
  conflict: "Cette page a changé pendant votre geste. Rien n'a été fait : relisez ce qui change, puis recommencez.",
  not_open: "Transformer une page en équipe n'est pas encore ouvert ici.",
  root: NATURE,
  private: NATURE,
  context: NATURE,
  kind: NATURE,
  other_space: NATURE,
  team_folder: "Cette page est déjà celle d'une équipe.",
  context_taken:
    "Le Contexte de l'équipe prendrait l'adresse « contexte » sous cette page, déjà prise par une autre page, même renommée ou à la corbeille. Effacez cette autre page pour de bon, après l'avoir dupliquée si vous la gardez.",
  public_link: "Cette page est publiée sur le web, ce que n'est jamais celle d'une équipe : désactivez d'abord son lien dans « Partager ».",
  public_link_above: "Une page au-dessus est publiée sur le web avec ses sous-contenus : désactivez d'abord son lien, ou n'y incluez plus les sous-contenus, dans « Partager ».",
  opens_other_space:
    "Des contenus d'une autre équipe sont rangés dessous, et toute l'organisation se mettrait à les lire : déplacez-les d'abord, ou décochez « Toute l'organisation garde la lecture ».",
} as const
