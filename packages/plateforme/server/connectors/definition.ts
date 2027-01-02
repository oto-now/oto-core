// La définition d'un connecteur décrit, telle que l'hôte la déclare au paquet (`registerConnectors`,
// `connecteurs-et-comptes.md` § Moteur des connecteurs décrits) : des données structurelles, sans code, que le moteur
// exécute. Le paquet ne dépend d'aucun dépôt de connecteurs : ce type est le sien, de même forme que la sortie de la
// fabrique du dépôt `connectors` (`ts/src/types.ts`), qu'un hôte lui passe telle quelle ; un connecteur propre à
// l'hôte s'écrit à la main dans cette même forme. Ce qui n'y figure pas (version, quota, exposition) est ignoré ;
// `modes` y figure : il dit qui peut posséder un compte du connecteur. Un connecteur s'ouvre par un seul accès (`auth`,
// `credential`, `modes`) ou par plusieurs (`accesses`, à leur place) : chaque compte retient le sien. Aucun secret ici :
// `auth` nomme des champs de `credential`, les valeurs viennent du compte à l'appel ; celles d'un consentement
// (`oauth2_user`) viennent de la personne qui a consenti et de l'application OAuth de l'hôte.
import type { ConnectorHostSession, ConnectorSessionLogin } from "./definition-session"
import type { ConnectorTerms } from "./connector-terms"
import type { ConnectorFileOutput } from "./file-output-type"
import type { ConnectorInlineFiles } from "./inline-files-type"

export type { ConnectorFileOutput, ConnectorInlineFiles }

/**
 * Qui sert un compte du connecteur, comme la fabrique l'écrit : `byo_user`, la clé d'une personne (un compte personnel) ;
 * `byo_org`, celle de l'organisation ou d'une équipe (un compte d'organisation ou d'équipe) ; `platform`, la clé de
 * l'hôte (`holder: host`), qu'un compte d'organisation ou d'équipe ouvre sans rien saisir.
 */
export type ConnectorMode = "platform" | "byo_user" | "byo_org"

/**
 * Le connecteur des consentements à l'API de l'hôte d'une organisation (`host-api/consent-access.ts`) : le compte
 * personnel où se range le consentement d'une personne, quand son client MCP est tiers. Jamais déclaré par l'hôte :
 * `registerConnectors` refuse ce nom, l'import d'un document d'hôte aussi.
 */
export const HOST_CONSENT_CONNECTOR = "host_api"
/** Son libellé dans la liste `platform.connectors`, commune aux organisations ; le compte porte le titre de l'API. */
export const HOST_CONSENT_CONNECTOR_LABEL = "Host API"

/**
 * L'application OAuth d'un connecteur `oauth2_user`, fournie par l'hôte (jamais lue de l'environnement par le paquet).
 * `name` : le nom sous lequel le tiers la montre à la personne, rendu à la déconnexion pour qu'elle l'y retrouve.
 * `provider` : le nom du tiers chez qui l'autorisation se retire (« Google »), quand le libellé du connecteur en nomme un
 * service (« Google Agenda ») ; le libellé sans lui. `revocationGroup` : ce que le tiers révoque d'un coup, exigé dès que le connecteur déclare `revoke` ; chez Google, le
 * projet Cloud, dont tous les clients tombent ensemble. Le même pour toutes les applications de ce groupe.
 * `restrictedLevels` : `true` quand l'application a aussi déclaré chez le tiers les droits des niveaux d'accès restreints
 * (`accessLevels`, `gmail.readonly` par exemple) : la personne choisit alors le niveau en se connectant. Sans lui, aucun
 * choix : le consentement demande `full`, et aucun droit que l'application n'a pas déclaré ne part chez le tiers.
 */
export type OAuthApplication = { readonly clientId: string; readonly clientSecret: string; readonly name?: string; readonly provider?: string; readonly revocationGroup?: string; readonly restrictedLevels?: true }

export type ConnectorFunctionClass = "read" | "write" | "sensitive"

export type ConnectorHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

/** Un JSON Schema 2020-12, validé tel quel et servi tel quel par `read`. */
export type ConnectorJsonSchema = { readonly [key: string]: unknown }

export type ConnectorJsonValue = string | number | boolean | null | readonly ConnectorJsonValue[] | { readonly [key: string]: ConnectorJsonValue }

/**
 * Qui fournit un champ du credential. `account` (par défaut) : saisi avec le compte, chiffré avec lui. `host` : fourni par
 * l'hôte, une fois pour toutes ses organisations (`registerConnectors`, `hostCredentials`), lu à chaque appel ; jamais
 * gardé sur un compte, montré ni saisissable.
 */
export type ConnectorCredentialHolder = "account" | "host"

/**
 * Un champ du credential ; un compte garde, chiffrés ensemble, tous les champs que déclare son connecteur dont `holder`
 * est `account` ; l'hôte fournit les siens.
 */
export type ConnectorCredentialField = { readonly name: string; readonly label: string; readonly secret: boolean; readonly holder?: ConnectorCredentialHolder }

/**
 * L'identité d'un compte rattaché chez un tiers qui héberge les comptes de ses utilisateurs : l'identifiant du compte
 * chez le tiers (`accounts.linked_id`), qui satisfait `pattern` (expression ancrée), cité par la seule adresse de base,
 * après l'hôte, sous `{name}`. Aucun argument ne le porte : il vient du compte que la résolution a désigné.
 */
export type ConnectorAccountIdentity = { readonly name: string; readonly label: string; readonly pattern: string }

/** L'organisation pour laquelle le paquet demande les champs de l'hôte. */
export type HostCredentialContext = { readonly org: { readonly id: string; readonly slug: string } }

/**
 * Le lecteur des champs `holder: host` d'un connecteur, fourni par l'hôte (son environnement, son coffre) : appelé à
 * chaque appel, pour l'organisation qui appelle, jamais gardé par le paquet. `null` : l'hôte ne donne pas sa clé à cette
 * organisation (un connecteur que l'application paie, ouvert organisation par organisation) ; l'appel et le branchement
 * d'un compte sont refusés, nommément.
 */
export type HostCredentialReader = (context: HostCredentialContext) => Record<string, string> | null

/**
 * Où l'hôte lit un réglage `text` avec la clé, quand elle est saisie (`setting-read.ts`) : une adresse fixe, le corps d'un
 * `POST` (nom côté API → champ du compte), ce que la réponse doit dire pour que la clé soit bonne (chemin → valeur exacte), et
 * le chemin de la valeur.
 */
export type ConnectorSettingRead = {
  readonly method: "GET" | "POST"
  readonly url: string
  readonly body?: { readonly [apiName: string]: string }
  readonly require?: { readonly [path: string]: string | boolean }
  readonly path: string
}

/**
 * Un réglage non secret d'un compte, saisi par qui le connecte et gardé en clair : `choice`, une valeur d'une liste
 * fermée (`default` à défaut) ; `text`, un texte qui satisfait `pattern` (expression ancrée) ; `url`, une adresse
 * `https://` libre, ou bornée par `host`, l'expression ancrée que l'hôte entier satisfait (`setting-host.ts`). Un `text` à `readFrom` ne se saisit pas : l'hôte le lit avec la clé. Un réglage n'est cité que par une adresse (`baseUrl`, `baseUrls`, `tokenUrl`, `tokenUrls`).
 */
export type ConnectorSetting =
  | { readonly name: string; readonly label: string; readonly type: "choice"; readonly choices: readonly string[]; readonly default?: string }
  | { readonly name: string; readonly label: string; readonly type: "text"; readonly pattern: string; readonly readFrom?: ConnectorSettingRead }
  | { readonly name: string; readonly label: string; readonly type: "url"; readonly host?: string }

/** Une adresse par valeur d'un réglage `choice`. */
export type ConnectorUrlsBySetting = { readonly setting: string; readonly values: { readonly [choice: string]: string } }

/** Le point de jeton d'un échange : une adresse (gabarit possible) ou une adresse par valeur d'un réglage `choice`. */
export type ConnectorTokenEndpoint = { readonly tokenUrl: string; readonly tokenUrls?: never } | { readonly tokenUrls: ConnectorUrlsBySetting; readonly tokenUrl?: never }

/**
 * Le renouvellement d'un consentement. `refresh_token` : la demande par jeton de rafraîchissement ; si `rotates`, chaque
 * réponse porte un nouveau jeton de rafraîchissement qui remplace l'ancien. `exchange` : le jeton d'accès courant,
 * envoyé dans `exchange.tokenParam` avec `grant_type` = `exchange.grantType`, contre un nouveau. `none` : le jeton vaut
 * jusqu'à expiration ou révocation, puis la personne consent de nouveau.
 */
export type ConnectorOAuthRefresh =
  | { readonly refresh: "refresh_token"; readonly rotates: boolean; readonly exchange?: never }
  | { readonly refresh: "exchange"; readonly exchange: { readonly grantType: string; readonly tokenParam: string }; readonly rotates?: never }
  | { readonly refresh: "none"; readonly rotates?: never; readonly exchange?: never }

/** Les droits que demande le consentement d'un niveau d'accès. */
export type ConnectorAccessLevel = { readonly scopes: readonly string[] }

/**
 * Les droits d'un consentement. Sans niveaux : `scopes`, qui est le niveau `full`. Avec niveaux (`accessLevels`, `full`
 * exigé, et `scopeImplies`, un droit qui en couvre d'autres) : chaque fonction déclare ses `scopes`. La personne choisit le
 * niveau au départ : le consentement en demande les droits, et le compte ne sert que les fonctions qu'il couvre.
 */
export type ConnectorOAuthScopes =
  | { readonly scopes?: readonly string[]; readonly accessLevels?: never; readonly scopeImplies?: never }
  | {
      readonly accessLevels: { readonly full: ConnectorAccessLevel; readonly [level: string]: ConnectorAccessLevel }
      readonly scopeImplies?: { readonly [scope: string]: readonly string[] }
      readonly scopes?: never
    }

/**
 * Les droits d'un compte de service : `scopes` (le niveau `full`), ou des niveaux d'accès comme ceux d'un consentement,
 * et `defaultLevel`, le niveau d'un compte qui n'en dit pas, un niveau déclaré (`full` sans lui). L'assertion demande
 * les droits du niveau du compte ; une fonction que le niveau n'accorde pas est refusée avant tout envoi (`levels.ts`).
 */
export type ConnectorServiceAccountScopes =
  | { readonly scopes: readonly string[]; readonly accessLevels?: never; readonly scopeImplies?: never; readonly defaultLevel?: never }
  | {
      readonly accessLevels: { readonly full: ConnectorAccessLevel; readonly [level: string]: ConnectorAccessLevel }
      readonly scopeImplies?: { readonly [scope: string]: readonly string[] }
      readonly defaultLevel?: string
      readonly scopes?: never
    }

/**
 * Qui a consenti, lu juste après le consentement : la valeur non vide au chemin `path` de la réponse nomme le compte.
 * Soit `function`, une lecture du connecteur sans argument requis, appelée avec `{}` ; soit `url`, une adresse complète
 * `https` fixe (le service d'identité commun d'un fournisseur), lue en `GET` avec le jeton d'accès, et `scopes`, les
 * droits qu'elle exige, que le consentement demande aussi. `subject` : dans la même réponse, le chemin de l'identifiant
 * stable du compte chez le tiers (`sub`), jamais son adresse, qui peut changer de compte ; exigé avec `revoke`.
 * `organization` : le chemin de l'identifiant de l'organisation du tiers où la personne a consenti, exigé quand l'adresse de
 * connexion vient de l'application de l'organisation (`consent-address.ts`), et refusé sinon. Chez un tiers à régions
 * (`login-region.ts`), `urls`, une adresse par région ; et `organization` peut être une seconde lecture : ses adresses, le chemin
 * d'un identifiant ou de ceux d'une liste (`data.id`), et `more`, le chemin qui dit qu'une page suit. `query` : des paramètres
 * fixes envoyés à l'adresse d'identité, jamais à celle de l'organisation (`type=CurrentUser`).
 */
export type ConnectorConsentIdentity = { readonly subject?: string; readonly query?: { readonly [param: string]: string } } & (
  | { readonly function: string; readonly path: string; readonly url?: never; readonly scopes?: never; readonly organization?: never }
  | { readonly url: string; readonly path: string; readonly scopes: readonly string[]; readonly organization?: string; readonly function?: never; readonly urls?: never }
  | { readonly urls: ConnectorUrlsBySetting; readonly path: string; readonly scopes: readonly string[]; readonly organization: string | ConnectorOrganizationReading; readonly function?: never; readonly url?: never }
)

/** L'organisation du tiers, lue en `GET` avec le jeton neuf quand l'identité ne la dit pas. */
export type ConnectorOrganizationReading = { readonly urls: ConnectorUrlsBySetting; readonly path: string; readonly more?: string }

/**
 * La révocation d'un consentement chez le tiers (RFC 7009) : son adresse `https` fixe, le jeton qu'elle prend, où va le
 * client (`none` : il n'est pas envoyé), et la page `https` où la personne retire elle-même l'autorisation. `urls` : par région.
 */
export type ConnectorRevocation = ({ readonly url: string; readonly urls?: never } | { readonly urls: ConnectorUrlsBySetting; readonly url?: never }) & { readonly token: "refresh_token" | "access_token"; readonly clientAuth: "body" | "basic" | "none"; readonly manageUrl?: string }

/**
 * Le consentement d'une personne (code d'autorisation, OAuth 2.0), de la forme que rend la fabrique. L'application OAuth
 * (identifiant et secret du client) n'est ni ici ni dans `credential` (vide) : l'hôte la fournit à `registerConnectors`.
 * `fromToken` : le champ de la réponse de jeton qui porte l'adresse de l'API, en tête de `baseUrl` ; il doit nommer l'hôte de
 * l'adresse de connexion (`consent-address.ts`). `authorizeUrls` : les adresses d'autorisation d'un tiers à régions.
 * `scopeSeparator` : ce qui joint les droits à l'autorisation (une espace par défaut). `organizationHeader` : l'en-tête où chaque appel
 * porte l'organisation du tiers retenue avec l'application ; l'assistant ne la donne ni ne la choisit.
 */
export type ConnectorOAuthUser = {
  readonly kind: "oauth2_user"
  readonly scopeSeparator?: ","
  readonly organizationHeader?: string
  readonly clientAuth: "body" | "basic"
  readonly authorizeParams?: { readonly [param: string]: string }
  readonly pkce?: "S256"
  /** L'indicateur de ressource (RFC 8707), posé à l'autorisation, à l'échange du code et à chaque renouvellement. */
  readonly resource?: string
  readonly expiresInDefault?: number
  readonly identity: ConnectorConsentIdentity; readonly revoke?: ConnectorRevocation
  readonly fromToken?: readonly string[]
  readonly prefix?: string
} & ({ readonly authorizeUrl: string; readonly authorizeUrls?: never } | { readonly authorizeUrls: ConnectorUrlsBySetting; readonly authorizeUrl?: never }) &
  ConnectorTokenEndpoint &
  ConnectorOAuthRefresh &
  ConnectorOAuthScopes

/**
 * L'authentification : `api_key` (en en-tête ou en query), `bearer`, `basic`, `oauth2_client_credentials`,
 * `oauth2_refresh_token` (le jeton de rafraîchissement que tient le compte, pour son propre client), `oauth2_user` (le
 * consentement d'une personne), `oauth2_jwt_bearer` (un compte de service), `session_login` (un mot de passe), `host_session` (un mot de passe, par le code de l'hôte) et `none` s'exécutent ; toute autre sorte se
 * déclare mais est refusée nommément par `registerConnectors`, comme toute clé que sa sorte ne connaît pas. Les modes
 * OAuth posent leur jeton derrière `prefix` (`Bearer ` par défaut). Chaque valeur qui désigne un secret
 * nomme un champ de `credential`. `basic` : `Authorization: Basic base64(username + ":" + password)`, en UTF-8 ; sans
 * `username`, l'identifiant est vide (une clé seule passée en mot de passe). `oauth2_jwt_bearer` : `key` nomme le seul
 * champ, secret, qui porte le fichier JSON de la clé ; l'assertion RS256 s'échange à `tokenUrl`, fixe (`service-account.ts`),
 * contre les droits de `scopes` ou du niveau du compte. `host_delegated` (profil hôte de la lib) : le jeton de la personne
 * obtenu de `issuer` pour l'audience `resource`, réservé aux fonctions de l'API d'un hôte (`host-api/`), refusé par
 * `registerConnectors`.
 */
export type ConnectorAuth =
  | { readonly kind: "api_key"; readonly in: "header"; readonly name: string; readonly prefix?: string; readonly key: string }
  | { readonly kind: "api_key"; readonly in: "query"; readonly name: string; readonly prefix?: never; readonly key: string }
  | { readonly kind: "bearer"; readonly token: string }
  | { readonly kind: "basic"; readonly username?: string; readonly password: string }
  | ({
      readonly kind: "oauth2_client_credentials"
      readonly tokenRequest: "json" | "form"
      readonly clientAuth: "body" | "basic"
      readonly clientId: string
      readonly clientSecret: string
      readonly scope?: string
      readonly expiresInDefault?: number
      readonly prefix?: string
    } & ConnectorTokenEndpoint)
  | ({
      readonly kind: "oauth2_refresh_token"
      readonly tokenRequest: "json" | "form"
      readonly clientAuth: "body" | "basic"
      readonly clientId: string
      readonly clientSecret: string
      readonly refreshToken: string
      readonly expiresInDefault?: number
      readonly prefix?: string
    } & ConnectorTokenEndpoint)
  | ConnectorOAuthUser
  | ({ readonly kind: "oauth2_jwt_bearer"; readonly tokenUrl: string; readonly key: string; readonly prefix?: string } & ConnectorServiceAccountScopes)
  | ConnectorSessionLogin
  | ConnectorHostSession
  | { readonly kind: "host_delegated"; readonly issuer: string; readonly resource: string }
  | { readonly kind: string }

/**
 * Ce qu'une réponse du tiers révèle du compte, qui le marque jusqu'au premier appel réussi : la clé refusée
 * (`credential_rejected`) ou les crédits épuisés (`quota_exhausted`).
 */
export type ConnectorAccountMark = "credential_rejected" | "quota_exhausted"

/**
 * Une condition sur le corps JSON de la réponse, sur la valeur au chemin pointé `path`, par un seul opérateur : `equals`,
 * la valeur est égale (stricte) à l'une des valeurs listées ; `contains`, la valeur est un texte qui contient l'un des
 * textes listés, les deux mis en minuscules (`toLowerCase()`, sans locale) ; une valeur absente, nulle ou qui n'est pas
 * un texte, ou un corps qui n'est pas du JSON, ne contient rien. Le refus se lit ainsi sous un statut qui ne le dit pas
 * seul (une erreur GraphQL sous un 200, un code d'erreur sous un 400, un message de crédits épuisés sous un 422).
 */
export type ConnectorBodyCondition =
  | { readonly path: string; readonly equals: readonly (string | number | boolean)[]; readonly contains?: undefined }
  | { readonly path: string; readonly contains: readonly string[]; readonly equals?: undefined }

/**
 * Une ligne de la table d'erreurs : statut du tiers, refus nommé, message en anglais ; `body`, la condition sur le corps
 * sans laquelle la ligne ne s'applique pas ; `marksAccount`, la marque que pose la ligne sur le compte de l'appel. La
 * première ligne qui s'applique l'emporte.
 */
export type ConnectorApiError = {
  readonly status: number | readonly number[]
  readonly code: string
  readonly message: string
  readonly retryable?: boolean
  readonly body?: ConnectorBodyCondition
  readonly marksAccount?: ConnectorAccountMark
}

/**
 * La condition d'un refus sur un document rendu (`output.file`, `from: body`), sous un statut 2xx : le corps entier, ses
 * blancs de bord retirés, est ce texte, de 1 à 64 caractères ASCII. Pour un service qui répond un mot à la place du document.
 */
export type ConnectorWholeBody = { readonly text: string }

/**
 * Un refus propre à une fonction : `when` est un statut HTTP (il surcharge la table) ou une condition (contrôle) ;
 * `body` et `marksAccount`, comme une ligne de la table, avec un statut seulement ; `body` peut aussi porter sur le corps
 * entier d'un document (`ConnectorWholeBody`).
 */
export type ConnectorRefusal = {
  readonly code: string
  readonly when: number | string
  readonly message: string
  readonly body?: ConnectorBodyCondition | ConnectorWholeBody
  readonly marksAccount?: ConnectorAccountMark
}

export type ConnectorExample = { readonly title: string; readonly input: { readonly [argument: string]: unknown } }

/** Nom côté API → nom de l'argument. */
export type ConnectorArgumentMap = { readonly [apiName: string]: string }

/**
 * Le corps en table : nom côté API → argument, ou → une table de même forme, emboîtée à toute profondeur (`body-table.ts`,
 * règle 22 de la fabrique de `connectors`).
 */
export type ConnectorBodyMap = { readonly [apiName: string]: string | ConnectorBodyMap }

export type ConnectorRequest = {
  readonly method: ConnectorHttpMethod
  /** Relatif à `baseUrl`, avec des `{param}` listés dans `pathParams`. */
  readonly path: string
  readonly pathParams: readonly string[]
  /**
   * Argument du chemin → ce que deviennent ses barres obliques (`path-argument.ts`, règle 33 de la fabrique de `connectors`) :
   * `kept`, un chemin aux segments encodés un par un ; `encoded`, un seul segment, pour un service qui le documente ;
   * `refused`, `%` admis, jamais `/`. Sans déclaration, une valeur qui porte l'un ou l'autre est refusée.
   */
  readonly pathSlashes?: { readonly [argument: string]: "kept" | "encoded" | "refused" }
  readonly query: ConnectorArgumentMap
  /**
   * Corps JSON, quelle que soit la méthode, en table emboîtée ou non (`body-table.ts`) ; avec `files`, les parties texte du
   * corps multipart, une table plate. Ou le nom d'un argument,
   * un objet strict et requis du schéma, qui forme le corps entier, envoyé tel que validé (`body-argument.ts`, règle 20
   * de la fabrique de `connectors`).
   */
  readonly body: ConnectorBodyMap | string
  /**
   * `true` : le corps construit (table, emboîtée ou non, constante comprise, ou argument entier) part seul élément d'une
   * liste JSON, pour un tiers dont le corps est un tableau nu d'un objet (`body-list.ts`, règle 23 de la fabrique de
   * `connectors`). Exige un corps ; jamais en `GET` ni avec `files`.
   */
  readonly bodyList?: true
  readonly headers: ConnectorArgumentMap
  /**
   * Paramètre de query, sous son nom côté API → réglage du compte (`settings`), `choice` ou `text`, dont la valeur part à
   * chaque requête de la fonction, chaque page comprise, après les constantes et avant les arguments (`settings.ts`, règle
   * 34 de la fabrique de `connectors`) : l'identifiant de compte qu'une API exige à côté du jeton. Jamais un argument.
   */
  readonly querySettings?: { readonly [apiName: string]: string }
  /**
   * Nom de partie → argument qui porte l'identifiant d'un fichier en transit de l'appelant. Présent, le corps part en
   * `multipart/form-data` (entrées et constantes de `body` en parties texte, chaque fichier à son nom et à son type),
   * en `POST`, `PUT` ou `PATCH`, sans pagination ; le fichier se consomme après un appel réussi.
   */
  readonly files?: ConnectorArgumentMap
  /**
   * `"related"` : le corps de `files` part en `multipart/related` (les métadonnées de `body` et ses constantes en JSON,
   * puis le seul fichier, d'un argument requis ; règle 30 de la fabrique), au lieu de `multipart/form-data`.
   */
  readonly multipart?: "related"
  /**
   * Argument → l'objet que devient chaque fichier qu'il nomme, encodé en base64 dans le corps JSON à la place de
   * l'argument (règle 29 de la fabrique, `inline-files-declaration.ts`) : la pièce jointe d'un courriel, l'image d'un modèle.
   */
  readonly inlineFiles?: ConnectorInlineFiles
  readonly constants?: {
    readonly query?: { readonly [apiName: string]: string | number | boolean }
    readonly body?: { readonly [apiName: string]: ConnectorJsonValue }
    readonly headers?: { readonly [header: string]: string }
  }
  /** Argument → `json` : sérialisé en chaîne avant d'être placé. */
  readonly encode?: { readonly [argument: string]: "json" }
  /**
   * Un message que le moteur compose à partir d'arguments (RFC 5322, MIME, UTF-8 ; `message-compose.ts`), encodé en
   * base64url sans remplissage et posé au corps JSON au chemin `at`, après les constantes et les arguments du corps
   * (règle 31 de la fabrique de `connectors`, `message-declaration.ts`) : le `raw` d'un brouillon Gmail.
   */
  readonly message?: ConnectorBuiltMessage
}

/**
 * Un message construit : chaque champ nomme l'argument qui le donne (`to`, `cc`, `bcc` et `attachments` des listes de
 * textes, les autres des textes) ; `maxBytes`, toujours dit avec `attachments`, borne le total des octets joints.
 */
export type ConnectorBuiltMessage = {
  readonly at: string
  readonly to?: string
  readonly cc?: string
  readonly bcc?: string
  readonly subject?: string
  readonly inReplyTo?: string
  readonly references?: string
  readonly text?: string
  readonly html?: string
  readonly attachments?: string
  readonly maxBytes?: number
  readonly forward?: ConnectorForward
}

/** D'où vient un argument d'une lecture d'un transfert : un argument requis de l'appel, une constante, ou un champ de la partie lue (`files` seulement). */
export type ConnectorForwardSource = { readonly argument: string } | { readonly value: string | number | boolean } | { readonly part: string }

/**
 * Le message d'un compte que ce message transfère (`connecteurs-et-comptes.md` § Transférer un message) : `message`, la lecture
 * qui le rend en arbre de parties, à `mail` ; `files`, celle qui rend les octets d'une pièce, `max` au plus. Deux lectures
 * du même connecteur, faites sur le compte de l'appel. `maxBytes` borne alors les textes et toutes les pièces ensemble.
 */
export type ConnectorForward = {
  readonly message: { readonly function: string; readonly arguments: Readonly<Record<string, ConnectorForwardSource>>; readonly mail: string }
  readonly files: { readonly function: string; readonly arguments: Readonly<Record<string, ConnectorForwardSource>>; readonly max: number }
}

/** Suivie quand l'agent passe `all_pages` : `next` (chemin pointé de la réponse) va dans l'argument `requestParam`. */
export type ConnectorPagination = {
  readonly kind: "cursor" | "page"
  readonly requestParam: string
  readonly next: string
  readonly more?: string
  readonly maxPages: number
}

export type ConnectorOutput = {
  readonly items?: string
  readonly strip?: readonly string[]
  /** Clés gardées d'un objet embarqué, par le chemin de l'objet, après `strip` et avant `projection` ; absent, il fait échouer l'appel. Un chemin sous un autre réduit ce que le plus proche garde, qui doit garder la clé qui y mène. */
  readonly keep?: Readonly<Record<string, readonly string[]>>
  /** Les chemins de `keep` dont l'objet peut manquer, de premier niveau ; exige `projection`. */
  readonly keepOptional?: readonly string[]
  readonly projection?: readonly string[]
  /** La forme d'un enregistrement, que la fabrique écrit ; ignorée par le moteur. */
  readonly schema?: ConnectorJsonSchema
  /** Le fichier que rend la fonction, exclusif des autres clés ; toute autre clé est refusée à la déclaration. */
  readonly file?: ConnectorFileOutput
}

/** Contrôle des arguments avant l'appel : rien n'est envoyé s'il échoue. */
export type ConnectorCheck = {
  readonly kind: string
  readonly refusal: string
  readonly items: string
  readonly fields: readonly [string, string]
}

/**
 * Contrôle de la réponse : le refus nommé au lieu de la réponse s'il échoue. `non_empty` : une valeur au chemin `path` ;
 * `same_id` : un des identifiants lus aux chemins `paths` est celui de l'argument `argument`, et le genre au chemin `type.path`, s'il est dit, `type.equals`.
 */
export type ConnectorExpectation =
  | { readonly kind: "non_empty"; readonly refusal: string; readonly path: string }
  | { readonly kind: "same_id"; readonly refusal: string; readonly argument: string; readonly paths: readonly string[]; readonly type?: { readonly path: string; readonly equals: string } }

/** Où lire la quantité réelle d'un appel : un nombre JSON fini, positif ou nul, au chemin pointé `path` de sa réponse. */
export type ConnectorCostSettle = {
  readonly path: string
  /**
   * Le facteur de la valeur lue à `unit`, un entier de deux ou plus : la quantité réglée est la valeur fois `scale`,
   * arrondie à six décimales puis à l'entier supérieur (un coût lu en dollars, réglé en microdollars).
   */
  readonly scale?: number
}

/**
 * Le poids d'une valeur, à la place de `times` : chaque élément de la liste `items` compte la somme des poids des valeurs
 * que liste son champ `field` (une liste requise de l'élément, d'au moins une valeur, sans doublon, dont les valeurs
 * admises sont exactement les clés de `values`). Un poids est un entier d'un ou plus, dans l'unité du coût.
 */
export type ConnectorCostWeights = { readonly field: string; readonly values: Readonly<Record<string, number>> }

/**
 * Ce que coûte un appel (`connectors : docs/conception/format-de-description.md` § Coût d'un appel). Avant lui, son pire
 * cas, calculé sur les arguments : `request` et `page`, `quantity` unités (une sans elle) par requête envoyée (chaque
 * page avec `all_pages`) ;
 * `item`, la taille de la liste `items` fois celle de `times` (une si absente), deux arguments requis d'au moins un
 * élément, ou la somme des poids des valeurs que liste chaque élément (`weights`), jamais sur une fonction paginée. Après lui, `settle` : la quantité réelle, lue dans sa réponse (celle de sa
 * relève pour une fonction asynchrone) ; sans `settle`, `request` et `page` règlent les requêtes envoyées fois
 * `quantity`. `unit`, ce que comptent les deux, telle que l'éditeur la nomme : exigée par `item`, `settle` et `quantity`,
 * sinon `requests` ou `pages`. `quantity`, un entier de deux ou plus, ne vaut qu'avec `request` et `page`. Ou, sur
 * `request` seulement, plusieurs unités (`units`), chacune avec son pire cas et sa quantité relue, à la place de
 * `quantity`, `unit` et `settle` : lues par `costsOf` et `settledQuantities`, jamais par `costOf` ni `settledQuantity`.
 */
export type ConnectorFunctionCost =
  | { readonly per: "request" | "page"; readonly quantity?: undefined; readonly unit?: string; readonly settle?: ConnectorCostSettle; readonly units?: undefined }
  | { readonly per: "request" | "page"; readonly quantity: number; readonly unit: string; readonly settle?: ConnectorCostSettle; readonly units?: undefined }
  | { readonly per: "item"; readonly items: string; readonly times?: string; readonly unit: string; readonly settle?: ConnectorCostSettle; readonly weights?: undefined; readonly units?: undefined }
  | { readonly per: "item"; readonly items: string; readonly weights: ConnectorCostWeights; readonly unit: string; readonly settle?: ConnectorCostSettle; readonly times?: undefined; readonly units?: undefined }
  | { readonly per: "request"; readonly units: readonly ConnectorCostUnit[]; readonly quantity?: undefined; readonly unit?: undefined; readonly settle?: undefined }

/**
 * Le pire cas d'une unité : une borne fixe, un entier d'un ou plus (la fenêtre de contexte d'un modèle), ou la valeur
 * d'un argument entier de l'appel qui la borne (`max_output_tokens`), `default` quand l'appel ne le donne pas.
 * L'argument est un entier de l'entrée, d'un `minimum` d'un ou plus et d'un `maximum` (règle 12 de la fabrique).
 */
export type ConnectorCostUnitWorst = number | { readonly argument: string; readonly default: number }

/**
 * Une unité d'un coût à plusieurs unités (`units`, sur une seule requête : ni pagination, ni travail asynchrone, ni
 * fonction longue) : `unit`, telle que l'éditeur la nomme (`input_tokens`), une fois par fonction ; `worst`, son pire
 * cas ; `settle`, sa quantité réelle lue dans la réponse, le pire cas sans elle ou quand elle est illisible. Des
 * quantités, jamais un prix : l'hôte tient le prix de chaque unité.
 */
export type ConnectorCostUnit = { readonly unit: string; readonly worst: ConnectorCostUnitWorst; readonly settle?: ConnectorCostSettle }

/**
 * Une fonction qui soumet un travail relevé plus tard (`connectors : docs/conception/format-de-description.md` § Travail
 * asynchrone) : `collect`, la lecture du connecteur qui le relève (nom qualifié), dont `jobId.to` est le seul argument
 * requis, reçoit l'identifiant lu au chemin pointé `jobId.from` de la réponse de la soumission. `withinMs`, le délai de
 * relève après la soumission, exigé quand le coût se règle : sa quantité se lit alors dans les réponses de la relève ; sauf
 * `noDeadline`, exclusif de `withinMs`, quand la référence de l'éditeur dit qu'un travail n'a pas d'échéance : la
 * réservation court alors jusqu'à la quantité lue, ou jusqu'au plafond que fixe le service qui réserve.
 */
export type ConnectorAsyncJob = {
  readonly collect: string
  readonly jobId: { readonly from: string; readonly to: string }
  readonly withinMs?: number
  readonly noDeadline?: true
}

/**
 * Un champ lu avant l'accord, au chemin pointé `path` de la réponse, montré sous `label` : `value`, une valeur simple ou une
 * liste de valeurs simples ; `mail`, un message de courrier (ses en-têtes et l'arbre de ses parties), montré entier ;
 * `list`, une liste dont on ne dit que si elle est vide (`empty`) ou non (`filled`), en deux phrases ;
 * `rows`, une liste d'objets, une ligne par élément avec ses champs `fields`, `more` nommant la clé de premier niveau dont la
 * présence dit la liste incomplète, et refuse ; `text`, un texte entier, lu comme du HTML si `html`. Absent chez le
 * service, il refuse l'appel ; `optional`, il se dit non donné par le service.
 */
export type ConnectorConfirmField = { readonly path: string; readonly label: string; readonly optional?: true } & (
  | { readonly kind: "value" | "mail"; readonly empty?: never; readonly filled?: never }
  | { readonly kind: "list"; readonly empty: string; readonly filled: string }
  | { readonly kind: "rows"; readonly fields: readonly string[]; readonly more?: string; readonly empty?: never; readonly filled?: never }
  | { readonly kind: "text"; readonly html?: true; readonly empty?: never; readonly filled?: never }
)

/** D'où vient un argument d'une lecture : un argument requis de la fonction, un champ déjà lu, ou une constante. */
export type ConnectorConfirmSource = { readonly argument: string } | { readonly field: string } | { readonly value: string | number | boolean }

/**
 * Ce qu'une lecture faite avant l'accord exige de sa réponse, au chemin pointé `path`, et la phrase qui refuse l'appel :
 * `equals`, la valeur exacte, absente comprise dans le refus ; ou `sameNumberAs`, l'argument de l'appel (un texte requis) dont
 * la valeur doit être le même numéro de téléphone, comparé quand les deux en donnent un (`sameNumber`), et sinon dit non comparé en tête du
 * récapitulatif, dont le jeton seul vaut alors accord. Jamais les deux.
 */
export type ConnectorConfirmCondition = { readonly path: string; readonly message: string } & (
  | { readonly equals: string | number | boolean; readonly sameNumberAs?: never }
  | { readonly sameNumberAs: string; readonly equals?: never }
)

/**
 * Une lecture faite avant de demander l'accord : `function`, une lecture `GET` du même connecteur (son nom qualifié), sans
 * coût facturé, fichier ni travail long ; ses `arguments` ; `require`, les valeurs exigées de sa réponse, chacune avec la phrase qui
 * refuse l'appel ; `show`, ses champs montrés, nommés une fois par fonction. `notFound: "empty"` : le service répond 404
 * quand il n'a rien à lister, et ce statut vaut une liste vide ; pour une lecture qui ne montre que des champs `list`.
 */
export type ConnectorConfirmRead = {
  readonly function: string
  readonly arguments: Readonly<Record<string, ConnectorConfirmSource>>
  readonly require?: readonly ConnectorConfirmCondition[]
  readonly show: Readonly<Record<string, ConnectorConfirmField>>
  readonly notFound?: "empty"
}

/**
 * Les plafonds d'une sorte d'envoi, par compte hébergé, sur vingt-quatre heures glissantes : `perDay`, tous destinataires
 * réunis (0 ferme la sorte) ; `perTargetPerDay`, vers un même destinataire ; `afterLinkMs`, l'attente après chaque
 * branchement ou reconnexion du compte chez le tiers.
 */
export type ConnectorSendLimit = { readonly perDay: number; readonly perTargetPerDay?: number; readonly afterLinkMs?: number }

/**
 * Les plafonds d'envoi d'un connecteur (`connecteurs-et-comptes.md` § Plafonds d'envoi) : `intervalMs`, l'écart entre deux
 * envois du compte, toutes sortes réunies ; `kinds`, une entrée par sorte que nomment ses fonctions (`send.kind`). L'hôte
 * change chaque valeur au démarrage (`registerConnectors`, `sendLimits`).
 */
export type ConnectorSendLimits = { readonly intervalMs?: number; readonly kinds: { readonly [kind: string]: ConnectorSendLimit } }

/**
 * Un envoi direct depuis le compte hébergé d'une personne : sa sorte, plafonnée par `sendLimits`, et `target`, l'argument
 * qui nomme la conversation ou le destinataire (un texte requis), exigé quand sa sorte a un `perTargetPerDay`. Un appel est un envoi. `messageId` : le chemin pointé de
 * l'identifiant du message dans la réponse, gardé dans la liste des envois de la personne.
 */
export type ConnectorSend = { readonly kind: string; readonly target?: string; readonly messageId?: string }

export type ConnectorFunctionDefinition = {
  /** `<connecteur>.<fonction>`. */
  readonly name: string
  readonly connector: string
  readonly class: ConnectorFunctionClass
  /**
   * La fonction engage ou détruit (envoi, corbeille, archive, déplacement) : servie sous `<connecteur>_act.<fonction>`,
   * les autres sous `<connecteur>.<fonction>`. Jamais `true` pour `read`, jamais `false` pour `sensitive`.
   */
  readonly act: boolean
  /**
   * Les droits que la fonction exige, tous : présents si et seulement si le connecteur a des niveaux d'accès
   * (consentement ou compte de service), et accordés par l'un d'eux au moins.
   */
  readonly scopes?: readonly string[]
  readonly description: string
  /** Racine `type: object`, `additionalProperties: false`. */
  readonly schema: ConnectorJsonSchema
  readonly examples: readonly ConnectorExample[]
  readonly refusals: readonly ConnectorRefusal[]
  readonly checks?: readonly ConnectorCheck[]
  readonly expect?: readonly ConnectorExpectation[]
  readonly request: ConnectorRequest
  readonly pagination?: ConnectorPagination
  readonly output?: ConnectorOutput
  /**
   * Le délai de chaque requête de la fonction (chaque page d'une pagination), en millisecondes, à la place de celui du
   * connecteur, plus court ou plus long, jamais égal ; absent, celui du connecteur.
   */
  readonly timeoutMs?: number
  /** Le travail que la fonction soumet, relevé plus tard ; contrôlé à la déclaration, rien n'est relevé par le moteur. */
  readonly async?: ConnectorAsyncJob
  /**
   * Une fonction longue (`fonctions-longues.md`) : le tiers répond en minutes ; `call` met l'appel en file et rend aussitôt
   * un travail, que l'exécutant de l'hôte court (`runJobs`) et que relève `job.read`. Exige son propre `timeoutMs`.
   */
  readonly background?: true
  /** Ce que coûte un appel ; contrôlé à la déclaration, lu par `costOf` et `settledQuantity` (une unité), `costsOf` et `settledQuantities` (chaque unité) ; réservé puis réglé au grand livre sur la clé de l'hôte seulement (`ledger.ts`). */
  readonly cost?: ConnectorFunctionCost
  /**
   * Lecture libre (`free_read` de la description, règle 28 de la fabrique) : gratuite chez le tiers et sans effet, ni chez
   * lui ni chez nous. `read` l'exécute (`runsByRead`) ; absente, la fonction ne court que par `call`.
   */
  readonly freeRead?: true
  /** Présente sur une fonction sensible qui envoie vers une messagerie hébergée : chaque appel se plafonne (`send-limits.ts`). */
  readonly send?: ConnectorSend
  /**
   * Sans plafond : `true`, la fonction sensible envoie à quelqu'un, donc jamais dans une organisation qui pseudonymise ;
   * `false`, elle n'envoie rien à personne. Jamais avec `send`. Chaque fonction sensible d'un connecteur
   * `accountsNeverShared`, ou hébergé avec `sendLimits`, porte `send` ou `sends` (`functionSendProblem`).
   */
  readonly sends?: boolean
  /**
   * La confirmation d'une fonction sensible : le gabarit du récapitulatif, avec des `{argument}` ; ou `by: "host"`, les
   * deux temps de l'API elle-même (profil hôte de la lib, règle 26 de la fabrique), réservés aux fonctions de l'API d'un
   * hôte (`host-api/`) et refusés par `registerConnectors`. `reads` : ce que le moteur lit chez le service avant de demander
   * l'accord, trois lectures au plus, dans l'ordre (`confirm-read.ts`).
   */
  readonly confirm?: { readonly summary: string; readonly reads?: readonly ConnectorConfirmRead[]; readonly by?: never } | { readonly by: "host"; readonly summary?: never; readonly reads?: never }
  /**
   * Ce que le paquet doit savoir tenir pour servir la fonction, posé par la fabrique du dépôt `connectors` : `confirm.reads`,
   * `accountsNeverShared`. Une valeur que le paquet ne tient pas refuse la fonction (`functionKeysProblem`).
   */
  readonly requires?: readonly string[]
}

/**
 * Le solde d'un compte payant, lu par la sonde : un nombre au chemin pointé `path` de sa réponse (un indice de liste en
 * chiffres), sain à `min` ou au-dessus, en `unit` (`credits`, `requests`, `EUR`). Sous `min`, absent ou qui n'est pas
 * un nombre JSON, la sonde n'est pas saine. Sa fonction ne déclare aucun coût : on ne paie pas pour savoir si l'on peut
 * payer.
 */
export type ConnectorProbeBalance = { readonly path: string; readonly min: number; readonly unit: string }

/** Comment un compte s'ouvre : son authentification, les champs de son credential, qui peut le posséder. */
export type ConnectorAccessFields = {
  readonly auth: ConnectorAuth
  /** Vide pour `oauth2_user` : les jetons d'un consentement ne sont pas des champs. */
  readonly credential: readonly ConnectorCredentialField[]
  /** Qui peut posséder un compte du connecteur ; au moins un, chacun une fois. */
  readonly modes: readonly ConnectorMode[]
}

/**
 * Un accès d'un connecteur qui s'ouvre par plusieurs (le compte de service d'une organisation, le consentement d'une
 * personne) : `name`, que le compte ouvert par lui retient (`accounts.access`), `label`, montré à qui connecte, et ses
 * `auth` (à niveaux d'accès), `credential` et `modes`. Les fonctions, l'adresse et la table d'erreurs sont communes.
 */
export type ConnectorAccess = { readonly name: string; readonly label: string } & ConnectorAccessFields

/** Ce qu'un connecteur déclare hors de ses accès. */
type ConnectorShared = {
  readonly name: string
  readonly label: string
  /**
   * Ce qu'est l'outil et quand s'en servir, écrit pour l'assistant (`connector.description` du format) : 1 à 2 000
   * caractères. Servi en entier avec le contrat de chaque fonction (`read <fonction>`), sa première phrase en tête du
   * connecteur dans `read functions`, et rendu à l'écran Connecteurs (`OrgConnector.description`).
   */
  readonly description?: string
  /**
   * Le domaine de l'outil (`connector.logo_domain` du format : `attio.com`), en minuscules, sans schéma, port ni chemin,
   * d'où l'écran tire son logo ; rendu tel quel à l'écran Connecteurs (`OrgConnector.logoDomain`).
   */
  readonly logoDomain?: string
  /**
   * Le logo de l'outil, tel que la bibliothèque `connectors` le stocke : le contenu base64 (sans préfixe `data:`) d'une
   * image PNG carrée, 16 Ko au plus une fois décodée. Servi en premier par `GET connectors/<nom>/logo`, sans lecture
   * réseau ; à défaut, le favicon de `logoDomain`.
   */
  readonly logo?: string
  /**
   * Les conditions du service (`connector.terms` du format) : leur adresse, que cite le texte à accepter avant de le brancher,
   * et le jour où elle a été relue ; ou leur absence. Exigées dès que l'hôte déclare `agreement`, d'un connecteur qu'une
   * personne branche.
   */
  readonly terms?: ConnectorTerms
  /**
   * Racine `https://` des chemins, sans `/` final ; gabarit possible sur les réglages (`https://{domain}.example.net`) et
   * sur l'identité du compte, après l'hôte (`https://api.example.com/v2/{account_id}`).
   */
  readonly baseUrl?: string
  /** Racine des chemins par valeur d'un réglage `choice` (une région), à la place de `baseUrl`. */
  readonly baseUrls?: ConnectorUrlsBySetting
  /** Présente pour un compte rattaché chez un tiers qui héberge les comptes de ses utilisateurs. */
  readonly accountIdentity?: ConnectorAccountIdentity
  /**
   * `true` : chaque compte de ce connecteur est personnel et ne se partage jamais (`droits-d-acces.md` § Compte jamais
   * partagé). Ni compte d'équipe ni d'organisation, aucune règle d'accès posée sur un compte, et à l'appel la seule
   * personne à qui est le compte, une règle déjà en base comprise. Absente : le partage reste ouvert.
   */
  readonly accountsNeverShared?: true
  /** Présents si et seulement si une fonction déclare `send`. */
  readonly sendLimits?: ConnectorSendLimits
  readonly settings?: readonly ConnectorSetting[]
  readonly timeoutMs: number
  readonly queryArrays?: "repeat" | "brackets" | "comma"
  /**
   * En-têtes de toute requête ; jamais l'en-tête d'authentification. Une valeur peut citer un réglage `choice` ou `text`
   * du compte en `{nom}`, résolu à chaque appel comme un gabarit d'adresse (`settings.ts`, `connectorHeaders`).
   */
  readonly headers?: { readonly [header: string]: string }
  /** Débit maximal du tiers, par compte : `requests` par fenêtre de `intervalMs`. */
  readonly rateLimit?: { readonly requests: number; readonly intervalMs: number }
  readonly errors: readonly ConnectorApiError[]
  /**
   * Une lecture sans argument requis, appelée avec `{}` ; chaque chemin de `nonEmpty` doit être non vide ; `balance`, le
   * solde d'un compte payant, lu dans sa réponse.
   */
  readonly probe?: { readonly function: string; readonly nonEmpty: readonly string[]; readonly balance?: ConnectorProbeBalance }
  readonly functions: readonly ConnectorFunctionDefinition[]
}

/**
 * Le connecteur tel qu'un seul accès l'ouvre : un connecteur à un seul accès, ou un connecteur à plusieurs vu par l'un
 * d'eux (`auth`, `credential` et `modes` de l'accès à la place de `accesses`, comme la fabrique le juge). Ce que lisent
 * l'authentification, les propriétaires, le formulaire et le moteur.
 */
export type ConnectorView = ConnectorShared & ConnectorAccessFields & { readonly accesses?: undefined }

/**
 * Un connecteur décrit : un seul accès (`auth`, `credential`, `modes`), ou plusieurs (`accesses`, au moins deux, à
 * leur place, jamais à côté).
 */
export type ConnectorDefinition =
  | ConnectorView
  | (ConnectorShared & {
      readonly accesses: readonly ConnectorAccess[]
      readonly auth?: undefined
      readonly credential?: undefined
      readonly modes?: undefined
    })
