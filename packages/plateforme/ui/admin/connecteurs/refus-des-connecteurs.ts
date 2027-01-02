// Les refus du moteur que l'écran Connecteurs dit par leur raison : un outil fermé par un administrateur, un propriétaire
// non admis, un plafond de l'offre, un nom déjà porté, trop de tests, un service non ouvert. Lus par l'ajout, le
// renommage, le test, la réactivation, la connexion et les sièges : sans ce module, chacun écrirait ses phrases, et le
// même refus se dirait de quatre façons.
import type { ConnectorAccountForm } from "../../../schemas"
import type { ErreurPlateforme } from "../../api/client"
import { messageDErreur, type MessagesDuGeste } from "../../api/messages"

const FERME = "Cet outil a été bloqué pour l'organisation par un administrateur"

/**
 * Les administrateurs qu'un refus `closed` ou `seat_required` nomme (`details.administrators`), trois au plus : chacun peut
 * rouvrir l'outil ou attribuer un siège.
 */
function administrateurs(details: ErreurPlateforme["details"]): string {
  const lus: unknown = details?.administrators
  if (!Array.isArray(lus)) return ""
  const noms = lus.flatMap((un: unknown) => (typeof un === "object" && un !== null && "name" in un && typeof un.name === "string" ? [un.name] : []))
  return noms.length > 0 ? ` : ${noms.slice(0, 3).join(", ")}` : ""
}

/** Les plafonds de l'offre que la table commune des limites ne connaît pas. */
const PLAFONDS: Readonly<Record<string, string>> = {
  accounts_per_owner_max: "Le nombre de connecteurs de ce propriétaire est au plafond de l'offre.",
  account_owner_kinds: "L'offre de l'organisation n'admet pas ce propriétaire pour un connecteur.",
}

/** Le compte personnel d'une autre personne, qui n'a pas accepté le texte de l'hôte (`owner_terms_required`) : nul n'accepte pour elle. */
export const ACCORD_DE_SA_PERSONNE = "Ce connecteur est à une autre personne : elle doit d'abord accepter elle-même le texte à jour. Rien n'a été enregistré."

/** Une clé, un compte ou une réactivation refusés faute de l'accord au texte de l'hôte. */
export const REFUS_FAUTE_D_ACCORD: MessagesDuGeste = {
  terms_required: "Un texte est à accepter d'abord, ou vient de changer. Rien n'a été enregistré. Rechargez la page pour le lire.",
  owner_terms_required: ACCORD_DE_SA_PERSONNE,
}

/** Ce que la saisie d'une clé dit de ses refus : l'accord manquant, et un réglage que le service devait donner avec elle. */
export const REFUS_DE_LA_CLE: MessagesDuGeste = {
  ...REFUS_FAUTE_D_ACCORD,
  key_for_new_address: "L'adresse du service change : saisissez aussi la clé de nouveau, tous ses champs. Rien n'a été enregistré.",
  setting_key_refused: "Le service a refusé cette clé. Rien n'a été enregistré.",
  setting_unavailable: "Le service n'a pas pu vérifier cette clé. Rien n'a été enregistré. Réessayez plus tard.",
  setting_unreadable: "Le service n'a pas dit à quelle société cette clé appartient. Rien n'a été enregistré.",
  setting_other_value:
    "Cette clé est celle d'une autre société que ce connecteur. Rien n'a changé. Ajoutez un autre connecteur pour elle ; si la première clé était la mauvaise, supprimez celui-ci et recommencez.",
}

const PROPRES: MessagesDuGeste = {
  ...REFUS_DE_LA_CLE,
  owner_kind: "Cet outil n'admet pas ce propriétaire.",
  not_disabled: "Ce connecteur est déjà actif. Rechargez la page.",
  no_probe: "Pas de test automatique pour cet outil.",
  limit: "Un plafond de l'offre de l'organisation est atteint.",
}

/**
 * Un connecteur à sièges dont la personne n'a pas de siège valide (`seat_required`) : au départ et au retour d'une
 * connexion, la même phrase ; au départ, les administrateurs nommés par le refus (`siegeRequis`).
 */
export const SANS_SIEGE = "Aucun siège ne vous est attribué pour ce service dans cette organisation. Demandez-en un à un administrateur."

/** Le même refus pour qui attribue les sièges, là où ils sont sous ses yeux. */
export const siegeAPrendre = (outil: string) => `Aucun siège ne vous est attribué pour ce service. Attribuez-vous-en un dans « Sièges ${outil} », sur cette fiche.`

/** La phrase de `seat_required`, qui nomme les administrateurs du refus quand il les porte. */
export function siegeRequis(details: ErreurPlateforme["details"]): string {
  const noms = administrateurs(details)
  return noms ? `${SANS_SIEGE.slice(0, -1)}${noms}.` : SANS_SIEGE
}

/** Ce que la réactivation dit de ses refus, par raison (`ActionPlateforme`). */
export const REFUS_DE_LA_REACTIVATION: MessagesDuGeste = {
  ...PROPRES,
  closed: `${FERME}. Un administrateur peut le débloquer.`,
  seat_required: SANS_SIEGE,
}

/**
 * Deux refus d'un consentement ou d'un branchement, que le départ (`ConnexionParConsentement`) et le retour
 * (`echecDuConsentement`) disent de la même façon : l'application sans la configuration du service, le tiers en échec.
 */
export const CONNEXION_NON_CONFIGUREE = "La connexion à ce service n'est pas configurée sur cette application."
export const ECHEC_DU_TIERS = "Le service tiers n'a pas pu terminer la connexion. Réessayez plus tard."

/** La page où lire et accepter le texte de l'hôte, quand le départ ou la réactivation refuse faute d'accord (`terms_required`). */
export const pageDuTexte = (erreur: ErreurPlateforme): string | null =>
  erreur.code === "forbidden" && erreur.raison === "terms_required" && typeof erreur.details?.url === "string" ? erreur.details.url : null

/** Un partage refusé faute de l'accord au texte de l'hôte (`terms_required`), par le détail et par l'ajout. */
export const TEXTE_AVANT_UN_PARTAGE = "Un texte est à accepter avant de partager ce compte davantage. Rien n'a été partagé ; votre compte reste connecté."

/** Un service que l'application n'ouvre pas à l'organisation (`host_closed`) : au départ d'une connexion, à l'attribution d'un siège. */
export const SERVICE_NON_OUVERT = "Ce service n'est pas ouvert à votre organisation sur cette application. Demandez-le à l'équipe qui la gère."

/**
 * Ce que l'attribution et le retrait d'un siège disent de leurs refus (`assignConnectorSeat`, `removeConnectorSeat`) ; tous
 * les sièges attribués se disent par la table commune des limites (`host_seats_max`), avant ces phrases.
 */
export const REFUS_DES_SIEGES: MessagesDuGeste = {
  host_closed: SERVICE_NON_OUVERT,
  internal: "L'offre de l'organisation pour ce service n'a pas pu être lue : rien n'a été enregistré. Réessayez plus tard.",
  not_found: "Cette personne ne fait plus partie de l'organisation, ou n'a plus ce siège. Rechargez la page.",
  forbidden: "Seul un administrateur de l'organisation attribue ou retire un siège.",
}

/** L'état d'une application OAuth, privée ou de l'organisation, en un mot. */
export const MOT_DE_L_ETAT: Readonly<Record<"missing" | "stale" | "ready" | "unused", string>> = { missing: "À enregistrer", stale: "À ressaisir", ready: "Enregistrée", unused: "Inutilisée" }

/** Le titre de l'îlot où un administrateur enregistre une application OAuth, d'un connecteur privé ou chez un tiers. */
export const titreDeLApplication = (outil: string) => `Application OAuth de ${outil}`

/**
 * Pourquoi nul ne peut se connecter à un connecteur privé à consentement : son application OAuth n'a jamais été
 * enregistrée (`missing`), ou une version a changé une de ses adresses (`stale`). La même phrase dans la fiche d'ajout, sur
 * la page de connexion, au départ et au retour d'une connexion, où l'outil n'est pas nommé.
 */
export function connexionEnAttente(etat: Exclude<ConnectorAccountForm["application"], "ready" | undefined>, outil = "cet outil"): string {
  return etat === "missing"
    ? `La connexion à ${outil} n'est pas encore prête. Un administrateur doit d'abord enregistrer son application OAuth.`
    : `La connexion à ${outil} est suspendue. Un administrateur doit enregistrer de nouveau son application OAuth.`
}

/** Ces deux refus par leur raison, au départ et au retour d'une connexion. */
export const APPLICATION_EN_ATTENTE: MessagesDuGeste = {
  application_missing: connexionEnAttente("missing"),
  application_stale: connexionEnAttente("stale"),
}

const RESERVE_DE_L_APPLICATION = "Seul un administrateur de l'organisation enregistre ou retire cette application."

/**
 * Ce que l'enregistrement et le retrait d'une application OAuth disent de leurs refus (`setConnectorApplication`,
 * `removeConnectorApplication`) ; une adresse changée entre-temps (`definition_changed`) se dit par l'îlot, qui se relit.
 */
export const REFUS_DE_L_APPLICATION: MessagesDuGeste = {
  forbidden: RESERVE_DE_L_APPLICATION,
  not_found: "Ce connecteur n'est plus servi à l'organisation. Rechargez la page.",
  invalid_arguments: "L'identifiant ou le secret n'est pas valide, ou cet outil ne se connecte plus de cette façon. Vérifiez-les, ou rechargez la page.",
}
export const REFUS_DU_RETRAIT_DE_L_APPLICATION: MessagesDuGeste = {
  forbidden: RESERVE_DE_L_APPLICATION,
  not_found: "Cette application est déjà retirée.",
  invalid_arguments: "Cet outil ne se connecte plus de cette façon. Rechargez la page.",
}

const RESERVE_DE_L_ORGANISATION = "Seul un administrateur de l'organisation, hors de l'équipe plateforme, enregistre ou retire cette application."
const APPLICATION_TENUE =
  "Rien n'a changé : des comptes dépendent encore de cette application ({nombre} comptes ou autorisations). Chaque personne concernée déconnecte le sien sur cet écran, puis recommencez. Une ancienne autorisation que le service n'a pas confirmé avoir retirée compte aussi, sept jours au plus."

/**
 * Ce que l'enregistrement et le retrait de l'application OAuth de l'organisation chez un tiers disent de leurs refus
 * (`setOrgOauthApplication`, `removeOrgOauthApplication`).
 */
const REFUS_DE_L_APPLICATION_D_ORGANISATION: MessagesDuGeste = {
  organisation_administrator_required: RESERVE_DE_L_ORGANISATION,
  client_id: "Cet identifiant n'a pas la forme d'un identifiant d'application de ce service. Copiez-le depuis l'application créée chez lui.",
  host_application: "Cet identifiant est celui de l'application de la plateforme. Créez une application dans un projet de votre organisation, et saisissez la sienne.",
  application_in_use: APPLICATION_TENUE,
  not_enabled: "Aucun connecteur n'est ouvert à votre organisation par sa propre application. Demandez-le à qui gère la plateforme.",
  not_found: "Ce service n'est plus proposé sur cette plateforme. Rechargez la page.",
  invalid_arguments: "L'identifiant ou le secret n'est pas valide. Vérifiez-les.",
}
export const REFUS_DU_RETRAIT_DE_L_APPLICATION_D_ORGANISATION: MessagesDuGeste = {
  organisation_administrator_required: RESERVE_DE_L_ORGANISATION,
  application_in_use: APPLICATION_TENUE,
  not_found: "Cette application est déjà retirée.",
}

export const REFUS_DE_L_OUBLI: MessagesDuGeste = {
  organisation_administrator_required: RESERVE_DE_L_ORGANISATION,
  not_found: "Aucune organisation n'est retenue. Rechargez la page.",
}

/** La règle d'une adresse de connexion, dite quand le service la refuse, sans répéter la valeur saisie. */
const ADRESSE_REFUSEE = "Cette adresse n'est pas admise. Elle commence par https://, puis le nom d'hôte propre à votre organisation chez ce service, sans rien après."

/** Le refus d'une saisie, et le champ sous lequel le dire. */
export function refusDeLApplicationDOrganisation(erreur: ErreurPlateforme): { champ?: "address"; message: string } {
  if (erreur.raison === "address") return { champ: "address", message: ADRESSE_REFUSEE }
  const message = messageDErreur(erreur, REFUS_DE_L_APPLICATION_D_ORGANISATION)
  const noms = erreur.raison === "organisation_administrator_required" ? administrateurs(erreur.details) : ""
  return { message: noms ? `${message} Demandez-le à l'un d'eux${noms}.` : message }
}

/** « La connexion n'est pas prête », avec les administrateurs à qui le demander quand le refus les nomme. */
export function applicationARenseigner(erreur: ErreurPlateforme): string | null {
  if (erreur.raison !== "application_missing" && erreur.raison !== "application_stale") return null
  const noms = administrateurs(erreur.details)
  const phrase = connexionEnAttente(erreur.raison === "application_missing" ? "missing" : "stale")
  return noms ? `${phrase} Demandez-le à l'un d'eux${noms}.` : phrase
}

/** Un nom déjà porté par un connecteur du même propriétaire. */
export const NOM_PRIS = "Un connecteur du même propriétaire porte déjà ce nom."

export const estNomPris = (erreur: ErreurPlateforme) => erreur.code === "conflict" && erreur.raison === "label_taken"

/**
 * Le plafond d'outils de l'offre atteint, pour un outil que l'organisation n'utilise pas encore : dit avant la saisie à
 * qui lit les capacités (un administrateur), au refus de l'ajout pour les autres. La même phrase aux deux endroits.
 */
export function plafondDesOutils(max: number, outil: string, administre = false): string {
  const sortie = administre ? "relevez la limite" : "demandez à un administrateur de relever la limite"
  return `Votre organisation utilise déjà ${max} ${max > 1 ? "outils" : "outil"}, le maximum de son offre. ${outil} n'en fait pas partie. Ajoutez un connecteur à un outil déjà utilisé, ou ${sortie}.`
}

/** Le plafond de connecteurs d'un outil pour une même personne, désactivés exclus (`accounts_per_owner_max`), et sa sortie. */
function plafondDeLOutil(max: number, outil: string): string {
  return `Vous avez déjà ${max} ${max > 1 ? `connecteurs ${outil} actifs` : `connecteur ${outil} actif`}, le maximum. Désactivez-en un pour en ajouter un autre, ou demandez à un administrateur.`
}

/** Ce que l'ajout sait du refus : l'outil, et un connecteur pour soi (le plafond par propriétaire se dit alors à « vous »). */
export type ContexteDuRefus = { outil: string; pourMoi: boolean }

/** Un plafond que l'ajout dit avec l'outil : le nombre d'outils de l'offre, ou les connecteurs de l'outil à soi. */
function plafondDeLAjout(erreur: ErreurPlateforme, contexte: ContexteDuRefus | undefined): string | null {
  const limit = erreur.details?.limit
  const max = erreur.details?.max
  if (!contexte || erreur.code !== "forbidden" || erreur.raison !== "limit" || typeof max !== "number") return null
  if (limit === "connectors_max") return plafondDesOutils(max, contexte.outil)
  if (limit === "accounts_per_owner_max" && contexte.pourMoi) return plafondDeLOutil(max, contexte.outil)
  return null
}

/** La phrase d'un refus de l'ajout (avec son contexte), du renommage ou d'un test. */
export function refusDuConnecteur(erreur: ErreurPlateforme, contexte?: ContexteDuRefus): string {
  const dansLAjout = plafondDeLAjout(erreur, contexte)
  if (dansLAjout) return dansLAjout
  if (erreur.code === "not_enabled" && erreur.raison === "closed") return `${FERME}. Un administrateur peut le débloquer${administrateurs(erreur.details)}.`
  if (erreur.code === "rate_limited") {
    const attente = erreur.details?.retry_after_s
    const secondes = typeof attente === "number" ? Math.ceil(attente) : null
    return secondes === null ? "Trop de tests : réessayez dans un instant." : `Trop de tests : réessayez dans ${secondes} ${secondes > 1 ? "secondes" : "seconde"}.`
  }
  const plafond = erreur.details?.limit
  if (erreur.code === "forbidden" && erreur.raison === "limit" && typeof plafond === "string" && Object.hasOwn(PLAFONDS, plafond)) return PLAFONDS[plafond]
  if (estNomPris(erreur)) return NOM_PRIS
  return messageDErreur(erreur, PROPRES)
}
