// Les textes de la modale « Historique des versions » (maquette validée de la refonte) et la ligne de résumé d'une version,
// tirée de ce que le service compte (`HistorySummary`). Sans module directive : lu par la modale et par ses tests.
import type { NodeKind } from "../../../schemas"
import type { HistoryBlockPlace, HistoryEntry, HistoryPlaceKind, HistorySummary } from "../../../schemas/node-history"

// « 12 nov., 16:42 » : le jour et la minute d'une version, `fr-FR`, Europe/Paris comme les autres dates du paquet
// (`format/dates.ts`, où ce format pourrait rejoindre les autres).
const QUAND = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

export function quandLaVersion(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : QUAND.format(date)
}

export const HISTORIQUE = {
  titre: "Historique des versions",
  fermer: "Fermer",
  /** Les blocs changés que l'écart ne sert pas : le compteur nomme son objet. */
  autresBlocs: (nombre: number) => (nombre > 1 ? `et ${nombre} autres blocs` : "et 1 autre bloc"),
  portee: "Portée de l'historique",
  page: "Page",
  bloc: "Ce bloc",
  liste: "Versions, de la plus récente à la plus ancienne",
  vide: "Aucune version publiée",
  videDuBloc: "Ce bloc n'a changé dans aucune version publiée.",
  chargement: "Chargement de l'historique",
  echec: "Chargement impossible",
  echecDeLaListe: "L'historique n'a pas pu être lu.",
  echecDeLEcart: "Ce qui a changé n'a pas pu être lu.",
  reessayer: "Réessayer",
  plus: "Voir les versions plus anciennes",
  ancienMembre: "Ancien membre",
  lignesDuTableau: "L'historique des lignes viendra plus tard.",
  debutDeLaPage: "Début de la page",
  aucunTexte: "Le texte n'a pas changé.",
  version: (quand: string) => `Version du ${quand}`,
  revenir: "Revenir à cette version",
  question: "Publier de nouveau cette version ? La version actuelle reste dans l'historique.",
  /** Ajouté à la question quand le contenu a des sources : une version ne les garde pas. */
  sourcesRestent: "Les sources actuelles de la page restent.",
  confirmer: "Revenir",
  revenu: (quand: string) => `La version du ${quand} est publiée de nouveau.`,
  /** Portée « Ce bloc » : la question du retour du seul bloc, puis son succès (décision de JB du 03/12/2026). */
  questionDuBloc: (quand: string) => `Ce bloc revient au ${quand} ; le reste de la page ne change pas.`,
  revenuDuBloc: (quand: string) => `Ce bloc est revenu au ${quand}.`,
  /** Le bloc avait été retiré depuis : dit par la confirmation avant le retour, quand la liste n'a pas dit où il revient. */
  remisDansLaPage: "Ce bloc, supprimé depuis, est remis dans la page.",
  /** Le refus d'un retour qui recréerait un bloc déjà revenu dans la page (`already_in_page`). */
  dejaDansLaPage: "Ce bloc est déjà dans la page.",
  /** Le succès d'un retour qui a remis le bloc : il y vit sous un identifiant neuf (décision de JB du 04/12/2026). */
  remisAu: (quand: string) => `Ce bloc est remis dans la page, revenu au ${quand} ; son historique repart de cette version.`,
  /** À la place du bouton, sur toute autre version choisie après une remise, sur le modèle de `lectureSeule`. */
  dejaRemis: "Ce bloc a été remis dans la page : son ancien historique ne permet plus d'y revenir.",
  lectureSeule: "Seuls ceux qui écrivent ce contenu peuvent revenir à une version.",
  /** L'étiquette de la version actuelle dans la liste, et la fin du titre de son volet. */
  actuelle: "Actuelle",
  /** Sous 768 px, le retour du volet d'une version à la liste. */
  versions: "Versions",
} as const

/** Le bloc d'avant, nommé par son type quand il n'a pas de texte lisible (choix du pilote). */
const APRES_UN_BLOC_SANS_TEXTE: Record<HistoryPlaceKind, string> = {
  image: "l'image",
  divider: "le séparateur",
  call: "un appel de fonction",
  reference: "une référence",
  embed: "un cadre intégré",
  simple_table: "le tableau",
  file: "le fichier",
  paragraph: "un paragraphe vide",
  code: "le code",
  mermaid: "le schéma",
  callout: "l'encadré",
}

/**
 * Où revient un bloc supprimé depuis, dit par la confirmation avant le retour (`block_place` de la version) : après le
 * bloc qui le précède (le début de son texte entre guillemets, sinon son type), en tête de la page, ou en fin de page,
 * où il peut changer de section.
 */
// Les espaces entre les guillemets et l'extrait sont insécables (U+00A0) : la ligne ne se coupe pas après « .
export function placeDuBlocRemis(place: HistoryBlockPlace | undefined): string {
  if (place === undefined) return HISTORIQUE.remisDansLaPage
  if ("kind" in place) return `Ce bloc, supprimé depuis, revient après ${APRES_UN_BLOC_SANS_TEXTE[place.kind]}.`
  if (place.at === "after") return `Ce bloc, supprimé depuis, revient après « ${place.excerpt} ».`
  return place.at === "start" ? "Ce bloc, supprimé depuis, revient en tête de la page." : "Ce bloc, supprimé depuis, revient en fin de page."
}

/** Les mots de l'écart, ceux de la maquette. */
export const MOTS_DE_L_ECART = { deleted: "Supprimé", added: "Ajouté" } as const

const CREE: Record<NodeKind, string> = { page: "Page créée", procedure: "Procédure créée", context: "Contexte créé", table: "Tableau créé" }

const blocs = (n: number, participe: string) => (n === 1 ? `1 bloc ${participe}` : `${n} blocs ${participe}s`)

/** La ligne sous l'auteur : « Page créée », « Section Possible ajoutée », « Titre modifié, 3 blocs modifiés »… */
export function resumeDeLaVersion(resume: HistorySummary, genre: NodeKind): string {
  if (resume.created) return CREE[genre]
  const entete = [resume.title && "Titre modifié", resume.summary && "Résumé modifié", resume.kind && "Genre modifié", resume.schema && "Colonnes modifiées"].filter(
    (part): part is string => typeof part === "string",
  )
  const section = resume.section && `Section ${resume.section.title} ${resume.section.change === "added" ? "ajoutée" : "supprimée"}`
  const touches = resume.added + resume.changed + resume.moved + resume.deleted
  const corps = section
    ? [section]
    : touches === 0
      ? []
      : touches === resume.added
        ? [blocs(touches, "ajouté")]
        : touches === resume.deleted
          ? [blocs(touches, "supprimé")]
          : touches === resume.moved
            ? [blocs(touches, "déplacé")]
            : [blocs(touches, "modifié")]
  const parts = [...entete, ...corps]
  return parts.length > 0 ? parts.join(", ") : "Aucun changement du texte"
}

/**
 * Qui a écrit la version : le nom de la personne, même quand son assistant a écrit pour elle (décision de JB : le nom
 * seul, la porte reste dans la réponse du service), ou « Ancien membre ».
 */
export function auteurDeLaVersion(version: Pick<HistoryEntry, "author">): string {
  return version.author?.name ?? HISTORIQUE.ancienMembre
}
