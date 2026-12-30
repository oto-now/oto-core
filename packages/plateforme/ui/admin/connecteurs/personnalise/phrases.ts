// Ce que l'écran « Connecteur personnalisé » dit en français des codes que rend le service : les problèmes d'une définition,
// les opérations écartées d'un document et les refus d'une lecture ou d'un enregistrement. Le message technique du service,
// en anglais, reste consultable sous la phrase. Sans ce module, la personne lirait des codes.
import type { ConnectorProblem, PrivateConnectorChanges, PrivateConnectorHost } from "../../../../schemas"
import type { MessagesDuGeste } from "../../../api/messages"

const ADRESSE_HTTPS = "L'adresse doit commencer par https:// et ne contenir ni réglage entre accolades, ni paramètre."
const ADRESSE_INTERNE = "Cette adresse ne mène pas à un serveur public. Seule une adresse d'Internet est admise."
const EXEMPLE = "Il manque un exemple d'appel que cette fonction accepte. Écrivez-en un, sans donnée réelle."
const ADRESSE_REFUSEE = "Cette adresse n'est pas admise."
const CONDITIONS = "L'adresse des conditions commence par https://, sur un nom de domaine simple, sans « # » ni paramètre de suivi."
const FORMAT = "Cette partie ne suit pas le format des connecteurs."

const PAR_CODE: Readonly<Record<string, string>> = {
  custom_api_auth_not_supported: "Cette façon de se connecter n'est pas prise en charge. Choisissez-en une autre.",
  private_connector_auth_not_supported: "Cette façon de se connecter n'est pas prise en charge. Choisissez-en une autre.",
  openapi_openid_connect: "Le document renvoie à une découverte OpenID Connect, qui n'est pas suivie. Écrivez les adresses de connexion vous-même.",
  openapi_cookie_parameter: "Le document demande une clé dans un cookie, ce qui n'est pas pris en charge. Choisissez une autre façon de se connecter.",
  custom_api_base_url_not_https: ADRESSE_HTTPS,
  openapi_server_variables: "L'adresse du document contient des réglages à remplacer. Écrivez l'adresse complète.",
  private_connector_address_not_https: ADRESSE_HTTPS,
  private_connector_address_unreadable: "Cette adresse n'est pas lisible.",
  private_connector_address_query: ADRESSE_HTTPS,
  private_connector_address_port: "L'adresse ne doit pas nommer un port.",
  private_connector_address_userinfo: "L'adresse ne doit porter ni identifiant ni mot de passe.",
  private_connector_address_not_admitted: "Une adresse complète n'est pas admise ici.",
  private_connector_address_unresolved: "Ce nom de serveur n'existe pas, ou ne répond pas. Vérifiez l'adresse.",
  custom_api_base_url_internal: ADRESSE_INTERNE,
  private_connector_address_internal: ADRESSE_INTERNE,
  private_connector_literal_secret: "Cette valeur ressemble à une clé. Une clé ne s'écrit jamais ici : elle se saisit au moment de se connecter.",
  custom_api_header_authenticates: "Cet en-tête porte la connexion ou l'acheminement de la demande : il ne se règle pas ici.",
  custom_api_name_reserved: "Le nom technique doit commencer par « custom_ ».",
  private_connector_namespace_taken: "Ce nom technique est déjà pris. Choisissez-en un autre.",
  private_connector_terms_missing: "Donnez l'adresse des conditions du service, ou dites pourquoi il n'y en a pas.",
  private_connector_terms_address: CONDITIONS,
  private_connector_label_braces: "Le nom affiché ne peut pas contenir d'accolades.",
  custom_api_too_large: "Le connecteur est trop gros. Gardez moins de fonctions, 100 au plus.",
  custom_api_example_missing: EXEMPLE,
  custom_api_example_invalid: "L'exemple ne correspond pas à ce que la fonction attend.",
  private_connector_class_destroy: "Cette fonction supprime : elle se range dans « Écrit, après accord ».",
  private_connector_class_write: "Cette fonction modifie l'outil : choisissez « Écrit » ou « Écrit, après accord ».",
  exemple_illisible: "L'exemple n'est pas un objet JSON lisible.",
  aucune_fonction: "Cochez au moins une fonction.",
}

/** Une erreur de format se dit par la place où elle est. */
const PAR_PLACE: readonly [RegExp, string][] = [
  [/^connector\.(?:name|namespace)$/, "Le nom technique s'écrit en minuscules, chiffres et « _ », et commence par « custom_ »."],
  [/^connector\.label$/, "Le nom affiché est vide ou trop long."],
  [/^connector\.auth\.identity/, "Dites où lire le nom du compte connecté : une adresse, et le champ de sa réponse."],
  [/^connector\.auth/, "La façon de se connecter est incomplète."],
  [/^connector\.base_url$/, ADRESSE_REFUSEE],
  [/^connector\.terms/, CONDITIONS],
  [/name$/, "Le nom s'écrit en minuscules, chiffres et « _ », et commence par une lettre."],
  [/description$/, "La description est vide, ou dépasse 1 000 caractères."],
  [/examples/, EXEMPLE],
  [/input/, "Ce que la fonction attend n'est pas décrit d'une façon lisible."],
]

/** La phrase d'un problème : par son code, sinon par sa place. */
export function phraseDuProbleme({ code, path, message }: Pick<ConnectorProblem, "code" | "path" | "message">): string {
  if (Object.hasOwn(PAR_CODE, code)) return PAR_CODE[code]
  if (/^(?:private_connector_address|custom_api_base_url)_/.test(code)) return ADRESSE_REFUSEE
  if (/declared twice/.test(message)) return "Deux fonctions portent le même nom. Changez-en un."
  return PAR_PLACE.find(([place]) => place.test(path))?.[1] ?? FORMAT
}

const ECARTEES: Readonly<Record<string, string>> = {
  openapi_method_not_supported: "Ce type d'appel n'est pas pris en charge.",
  openapi_body_not_json: "Elle envoie un fichier ou un formulaire, pas du JSON.",
  openapi_body_not_object: "Ce qu'elle envoie n'est pas décrit champ par champ.",
  openapi_ref_external: "Sa description renvoie à un autre document, qui n'est pas lu.",
  openapi_ref_too_deep: "Sa description se renvoie à elle-même, ou trop loin.",
  openapi_ref_missing: "Sa description renvoie à une partie absente du document.",
  openapi_operation_too_large: "Sa description est trop longue.",
  openapi_too_many_operations: "Le document en compte trop, ou de trop complexes, pour les proposer toutes.",
  openapi_cookie_parameter: "Elle demande un cookie.",
  custom_api_argument_name_collision: "Deux de ses paramètres porteraient le même nom.",
}

/** Pourquoi une opération n'est pas proposée. */
export const raisonDeLEcart = (code: string): string => (Object.hasOwn(ECARTEES, code) ? ECARTEES[code] : "Sa description n'est pas lisible.")

/** Les refus de la lecture d'un document, par leur raison. */
export const REFUS_DU_DOCUMENT: MessagesDuGeste = {
  document_address: "L'adresse doit commencer par https://, sans identifiant ni port.",
  document_unreachable: "Le document n'a pas pu être lu à cette adresse. Vérifiez qu'elle s'ouvre sans se connecter et sans redirection, ou donnez le fichier.",
  document_too_large: "Le document est trop gros : 5 Mo au plus.",
  document_not_json: "Le document n'est pas au format JSON. Un document YAML se convertit d'abord en JSON.",
  document_not_openapi: "Ce n'est pas un document OpenAPI 3 ou Swagger 2.0.",
  document_too_complex: "Le document est trop complexe pour être lu ici.",
  document_unreadable: "Le document n'a pas pu être converti : sa description est mal formée.",
  forbidden: "Seule l'équipe plateforme crée un connecteur personnalisé.",
}

/** Les refus d'un contrôle, d'un enregistrement ou d'un retour ; un connecteur neuf rencontre un nom déjà pris. */
export const refusDeLEcriture = (neuf: boolean): MessagesDuGeste => ({
  forbidden: "Seule l'équipe plateforme crée ou change un connecteur personnalisé.",
  conflict: neuf
    ? "Un connecteur personnalisé porte déjà ce nom technique : rien n'a été enregistré. Changez de nom, ou importez une nouvelle version depuis sa fiche."
    : "Ce connecteur a changé entre-temps, ou cette version n'est plus disponible : rien n'a été enregistré. Fermez cette fenêtre et recommencez.",
  too_large: "Le connecteur est trop gros. Gardez moins de fonctions.",
})

const RECOIT: Readonly<Record<NonNullable<PrivateConnectorHost["role"]>, string>> = {
  token: "reçoit le secret de l'application",
  authorize: "affiche la page où chacun donne son accord",
  api: "reçoit le jeton d'accès de chaque personne connectée",
  identity: "reçoit aussi ce jeton, pour lire le nom du compte",
}

/** « id.exemple.fr reçoit le secret de l'application » ; une clé : son hôte seul. */
export const phraseDeLHote = ({ role, host }: PrivateConnectorHost): string => (role === null ? host : `${host} ${RECOIT[role]}`)

/** Comment on se connecte, dit à qui enregistre. */
export const MODES: Readonly<Record<PrivateConnectorChanges["mode"], string>> = {
  none: "Sans clé : l'outil est ouvert.",
  key: "Avec une clé, saisie au moment de se connecter.",
  consent: "Chacun avec son propre compte, après l'enregistrement de l'application OAuth.",
}

/** Les trois classes d'une fonction, telles que l'écran les nomme. */
export const CLASSES = [
  { value: "read", label: "Lit" },
  { value: "write", label: "Écrit" },
  { value: "sensitive", label: "Écrit, après accord" },
]
export const libelleDeLaClasse = (classe: string): string => CLASSES.find(({ value }) => value === classe)?.label ?? classe

/** « 1 fonction », « 3 fonctions » : un nombre et son nom accordé. */
export const compte = (nombre: number, un: string, plusieurs = `${un}s`): string => `${nombre} ${nombre > 1 ? plusieurs : un}`
