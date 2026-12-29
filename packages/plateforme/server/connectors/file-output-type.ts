// La déclaration du fichier que rend une fonction, `output.file` : la forme qu'écrit la fabrique de `connectors`, contrôlée par
// `file-output.ts`. `definition.ts` la réexporte.
/** Une étape de `within` : la liste au chemin pointé `list`, puis son dernier objet dont chaque clé de `last` vaut ce texte. */
export type FileWithinStep = { readonly list: string; readonly last: { readonly [key: string]: string } }

/**
 * Le fichier que rend une fonction (`connecteurs-et-comptes.md` § Fichiers rendus par un tiers), rangé en fichier en
 * transit de l'appelant, dont seul l'identifiant revient à l'assistant. `from` : où sont les octets, le corps de la
 * réponse (`body`), une adresse que porte la réponse JSON au chemin `path`, téléchargée aussitôt (`url`), un champ
 * encodé (`base64`, `base64url`), ou la réponse JSON elle-même, ou sa branche au chemin `path` facultatif, écrite en
 * JSON (`json`). `auth` (`url` seulement) : `account`, l'authentification du compte, vers l'origine de l'adresse de base
 * seulement ; `none` par défaut. `origin` (sous `account` seulement) : l'unique origine qui reçoit cette authentification
 * au téléchargement, à la place de celle de l'adresse de base (un tiers qui sert ses fichiers d'un autre hôte). `types` (hors `json`, dont le type est fixe) : extension → types MIME que le tiers peut
 * annoncer, le premier celui du paquet (`FILE_TYPES`). `name` : un en-tête (`Content-Disposition` selon la RFC 6266),
 * un champ, puis le gabarit sur les arguments requis, toujours là (seul, fini par `.json`, pour `json`). `maxBytes` :
 * 50 Mo au plus, et par défaut ; 4 Mo pour `json`. `fallbackEncoding` (`body`, `txt`, `csv` et `md` seulement) : l'encodage d'un
 * texte qui n'est pas de l'UTF-8, converti avant d'être rangé ; `maxBytes` vaut alors aussi pour le texte converti. `within`
 * (`base64` et `base64url` seulement) : l'élément de liste d'où part `path`, désigné par ce qu'il dit de lui, quand le tiers
 * n'en fixe pas la place.
 */
export type ConnectorFileOutput = {
  readonly from: "body" | "url" | "base64" | "base64url" | "json" | "text"
  readonly within?: readonly FileWithinStep[]
  readonly path?: string
  readonly auth?: "none" | "account"
  readonly origin?: string
  readonly types?: { readonly [extension: string]: readonly string[] }
  readonly name: { readonly header?: string; readonly path?: string; readonly template: string }
  readonly maxBytes?: number
  readonly fallbackEncoding?: "windows-1252"
}
