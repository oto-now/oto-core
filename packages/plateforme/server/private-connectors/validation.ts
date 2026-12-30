// La validation d'une définition de connecteur privé à l'écriture (`connecteurs-prives.md` § Validation) : trois
// contrôles, dont tous les problèmes se rendent d'un coup. 1. Le profil Custom API de la lib (`validate`), qui borne
// aussi la définition à 100 fonctions et 256 Ko. 2. Sa projection (`toDefinition`), puis le contrôle de déclaration
// d'oto-core sur elle seule (`declarationProblem`). 3. Ce qu'oto exige en plus : l'espace servi est le nom, il n'est pas
// déjà servi par l'instance, l'authentification est de la V1, chaque adresse est une adresse `https` fixe, sans
// identifiants, query ni autre port que 443, qui passe la garde par sa résolution, et aucune valeur fixe, segment de
// chemin d'une adresse compris, ne ressemble à un secret (la définition est lue par tous les membres). Oto juge les adresses et les secrets lui-même, sans s'en
// remettre au profil. Sans ce module, une définition s'enregistrerait sans que rien ne dise qu'elle se déclarerait, où
// elle enverrait, ni ce qu'elle montre.
import { NotGenerated, toDefinition, validate, type Problem } from "@otomata_tech/connectors/custom-api"
import { resolutionFault, type ResolutionFault } from "../connectors/address-guard"
import { termsDomain } from "../connectors/connector-terms"
import { declarationProblem } from "../connectors/declaration-check"
import type { ConnectorDefinition } from "../connectors/definition"
import { schemaCompiler } from "../host-api/document"
import { isJsonObject } from "../json"
import { classProblems } from "./function-classes"
import { literalSecretPlaces, looksSecret, secretInPath } from "./literals"

/** Un problème d'une définition : son code (`custom_api_*` du profil, `private_connector_*` d'oto), sa place, son message. */
export type PrivateConnectorProblem = { code: string; path: string; message: string; rule?: string }

/**
 * Les authentifications d'un connecteur privé. `oauth2_user` : chacun connecte son compte, sous l'application OAuth qu'un
 * administrateur de l'organisation enregistre à l'écran Connecteurs (`application.ts`), jamais dans la définition.
 */
export const PRIVATE_AUTH_KINDS = ["none", "api_key", "bearer", "basic", "oauth2_client_credentials", "oauth2_user"]

const RESOLUTION_MESSAGES: Record<ResolutionFault, string> = {
  internal: "the address resolves to a private, loopback, link-local or reserved address: only public hosts are reached",
  unresolved: "the address does not resolve: a definition names a host on the public internet",
}

const problem = (code: string, path: string, message: string): PrivateConnectorProblem => ({ code, path, message })

/**
 * Les adresses fixes d'une définition, avec leur place : l'API, le jeton, l'autorisation, l'identité, et le domaine du
 * logo, que le serveur lit (`https://<domaine>/favicon.ico`). Le profil n'en admet pas d'autre : le chemin d'une
 * fonction est relatif (`/…`, sans query), la pagination lit un curseur ou un numéro dans la réponse, jamais une
 * adresse, et ni `base_urls`, ni `settings`, ni le fichier rendu (`output.file`) n'y sont admis. L'origine d'un secret
 * (`secretOrigin`, `served.ts`) part de cette liste.
 */
export function addressesOf(connector: Record<string, unknown>): [string, string][] {
  const auth = isJsonObject(connector.auth) ? connector.auth : {}
  const identity = isJsonObject(auth.identity) ? auth.identity : {}
  const found: [string, unknown][] = [
    ["connector.base_url", connector.base_url],
    ["connector.auth.token_url", auth.token_url],
    ["connector.auth.authorize_url", auth.authorize_url],
    ["connector.auth.identity.url", identity.url],
    ["connector.logo_domain", typeof connector.logo_domain === "string" && LOGO_DOMAIN.test(connector.logo_domain) ? `https://${connector.logo_domain}/` : undefined],
  ]
  return found.filter((entry): entry is [string, string] => typeof entry[1] === "string")
}

/** Un nom d'hôte nu : deux étiquettes ou plus en minuscules, la dernière en lettres ; ni schéma, ni port, ni chemin. */
const LOGO_DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/**
 * Les places contrôlées comme adresses (`addressesOf`), et `logo_domain`, jugé comme nom d'hôte (`LOGO_DOMAIN`) : aucune
 * autre valeur du connecteur n'est une adresse. Celle des conditions du service se juge à part (`termsProblems`) : une page
 * qu'une personne ouvre, jamais appelée, hors de la liaison d'un secret et de la résolution.
 */
const ADDRESS_PLACES = new Set(["connector.base_url", "connector.auth.token_url", "connector.auth.authorize_url", "connector.auth.identity.url", "connector.logo_domain", "connector.terms.url"])

/** Une valeur en forme d'adresse à schéma et autorité (`ftp://…`, `foo://…`), que le test d'origine dit opaque. */
const SCHEME_AUTHORITY = /^[a-z][a-z0-9+.-]*:\/\//i

/**
 * Les deux bases du test d'origine : sous une seule, une valeur au même schéma sans `//` (`https:hôte`, `https:/hôte`)
 * se lit relative ; sous l'autre, elle mène à son hôte, comme le parseur la lit sans base.
 */
const LOCAL_BASES = ["https://x.invalid/", "http://x.invalid/"].map((base) => new URL(base))

/** Les origines où mène une valeur lue relative à chaque base (`URL`), hors de cette base ; une valeur illisible n'en a pas. */
function originsOutside(value: string): string[] {
  return LOCAL_BASES.flatMap((base) => (URL.canParse(value, base) && new URL(value, base).origin !== base.origin ? [new URL(value, base).origin] : []))
}

/**
 * Une valeur qui mène hors de l'adresse où elle se lit, comme le parseur d'adresses la lit : une tabulation ou un saut
 * de ligne effacés, `\` pris pour `/`, un schéma sans `//`. Un chemin (`call.path`), qui se colle à `base_url`,
 * commence par `/` et reste sous sa base, lisible (sinon `@hôte`, `.hôte` ou `:port` changeraient l'hôte collé) ; une
 * autre valeur, sans espace (pas une phrase qui en cite une), ne mène à aucune autre origine web ni n'a la forme
 * `schéma://`.
 */
function leavesItsBase(value: string, path: boolean): boolean {
  const compact = value.replace(/[\t\n\r]/g, "").trim()
  if (path) return !value.startsWith("/") || LOCAL_BASES.some((base) => !URL.canParse(compact, base)) || originsOutside(compact).length > 0
  if (/\s/.test(compact)) return false
  return SCHEME_AUTHORITY.test(compact) || originsOutside(compact).some((origin) => origin !== "null")
}

/** Le chemin d'une fonction (`functions.<i>.call.path`), qui se colle à `base_url`. */
const FUNCTION_PATH = /^functions\.\d+\.call\.path$/

/**
 * Les places d'un identifiant qui a la forme d'une adresse sans en être une : `resource` et les scopes d'un consentement
 * partent comme paramètres, jamais appelés. Ils n'entrent ni dans la liaison d'un secret, ni dans la résolution.
 */
const IDENTIFIER_PLACES = /^connector\.auth\.(?:resource|scopes\.\d+|identity\.scopes\.\d+)$/

/**
 * Les places du bloc `connector` (son `auth` compris) et de l'appel de chaque fonction (`functions.<i>.call` : chemin,
 * correspondances, constantes) dont la valeur mène hors de l'adresse où elle se lit, hors des adresses contrôlées :
 * défense en profondeur, même là où le profil refuse déjà la clé ou la forme.
 */
function strayAddresses(value: unknown, at: string): string[] {
  if (typeof value === "string") return !ADDRESS_PLACES.has(at) && !IDENTIFIER_PLACES.test(at) && leavesItsBase(value, FUNCTION_PATH.test(at)) ? [at] : []
  if (Array.isArray(value)) return value.flatMap((item, i) => strayAddresses(item, `${at}.${i}`))
  if (isJsonObject(value)) return Object.entries(value).flatMap(([key, item]) => strayAddresses(item, `${at}.${key}`))
  return []
}

/** Les appels des fonctions d'une définition, avec leur place (`functions.<i>.call`). */
function functionCalls(document: Record<string, unknown>): [string, unknown][] {
  const functions = Array.isArray(document.functions) ? document.functions : []
  return functions.flatMap((fn, i): [string, unknown][] => (isJsonObject(fn) && fn.call !== undefined ? [[`functions.${i}.call`, fn.call]] : []))
}

/** Ce qu'une adresse fixe d'une définition refuse avant toute résolution : son code et son message, ou `null`. */
function staticFault(raw: string): [string, string] | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return ["private_connector_address_unreadable", "the address is not a valid absolute address"]
  }
  if (url.protocol !== "https:") return ["private_connector_address_not_https", "the address must start with https://"]
  if (url.username || url.password) return ["private_connector_address_userinfo", "the address carries a user or a password (user:pass@): the definition is read by every member, a secret lives in the account"]
  if (url.search || url.hash || /[?#]/.test(raw)) return ["private_connector_address_query", "the address carries a query or a fragment: the definition is read by every member, a key goes in the account, a parameter in a function"]
  if (url.port !== "" && url.port !== "443") return ["private_connector_address_port", "the address must use the port 443"]
  return null
}

const LITERAL_SECRET = "a fixed value under a name or in a form that carries a secret: the definition is read by every member; declare a credential field (secret: true) or an argument instead"

/** L'adresse des conditions du service, que chaque personne lit et ouvre : un domaine qui se lit tel quel, sans suivi ni secret. */
function termsProblems(document: unknown): PrivateConnectorProblem[] {
  const terms = isJsonObject(document) && isJsonObject(document.connector) ? document.connector.terms : undefined
  if (!isJsonObject(terms) || typeof terms.url !== "string") return []
  if (termsDomain(terms.url) === null) {
    return [problem("private_connector_terms_address", "connector.terms.url", "the address of the terms must be https, on a domain in plain lowercase letters, without credentials, port, fragment or tracking parameter")]
  }
  const secret = secretInPath(terms.url) || [...new URL(terms.url).searchParams].some(([name, value]) => looksSecret(name, value))
  return secret ? [problem("private_connector_literal_secret", "connector.terms.url", LITERAL_SECRET)] : []
}

/** 2. La projection de la définition, puis le contrôle de déclaration d'oto-core sur elle seule. */
function declarationProblems(document: unknown): PrivateConnectorProblem[] {
  let definition: ConnectorDefinition
  try {
    // La lib rend sa propre forme de la définition (son type `Connector`, sans dépendance vers oto-core) : la même
    // structure que `ConnectorDefinition`, mais TypeScript ne relie pas deux types de paquets différents, d'où le
    // passage par `unknown` ; `declarationProblem` contrôle ensuite ce qui compte.
    definition = toDefinition(document) as unknown as ConnectorDefinition
  } catch (error) {
    if (error instanceof NotGenerated) return [problem("private_connector_not_generated", "functions", error.message)]
    throw error
  }
  // Les espaces réservés sont le 3e contrôle, qui nomme sa place : la déclaration ne juge ici que la définition.
  const found = declarationProblem(definition, new Set())
  return found ? [problem("private_connector_declaration", "", found)] : []
}

/**
 * 3. Ce qu'oto exige en plus du profil, sur ce qui se lit de la définition, même refusée par ailleurs. Adresses et
 * secrets se jugent toujours, même là où le profil a déjà nommé un problème ; une adresse ne se résout qu'une fois
 * passés ses contrôles fixes.
 */
async function otoProblems(document: unknown, reserved: ReadonlySet<string>, named: ReadonlySet<string>): Promise<PrivateConnectorProblem[]> {
  if (!isJsonObject(document) || !isJsonObject(document.connector)) return []
  const { connector } = document
  const out: PrivateConnectorProblem[] = []
  const { name, namespace } = connector
  if (typeof name === "string" && typeof namespace === "string" && namespace !== name) {
    out.push(problem("private_connector_namespace_mismatch", "connector.namespace", `the namespace must be the name (${name}): oto serves the functions under the name`))
  }
  if (typeof name === "string" && (reserved.has(name) || reserved.has(`${name}_act`))) {
    out.push(problem("private_connector_namespace_taken", "connector.name", `${name} is already served by this instance: choose another name`))
  }
  const kind = isJsonObject(connector.auth) ? connector.auth.kind : undefined
  if (typeof kind === "string" && !PRIVATE_AUTH_KINDS.includes(kind) && !named.has("connector.auth.kind")) {
    out.push(problem("private_connector_auth_not_supported", "connector.auth.kind", `${kind} is not available to a private connector yet (${PRIVATE_AUTH_KINDS.join(", ")})`))
  }
  // Un consentement est celui d'une personne : un compte d'équipe ou d'organisation n'aurait personne pour consentir.
  if (kind === "oauth2_user" && !named.has("connector.modes") && !(Array.isArray(connector.modes) && connector.modes.length === 1 && connector.modes[0] === "byo_user")) {
    out.push(problem("private_connector_modes", "connector.modes", 'with oauth2_user each person connects their own account: modes must be exactly ["byo_user"]'))
  }
  if (typeof connector.logo_domain === "string" && !LOGO_DOMAIN.test(connector.logo_domain)) {
    out.push(problem("private_connector_logo_domain", "connector.logo_domain", "the logo domain is a bare host name in lowercase (example.com): no scheme, port, path or user"))
  }
  const strays = [...strayAddresses(connector, "connector"), ...functionCalls(document).flatMap(([at, call]) => strayAddresses(call, at))]
  for (const path of strays) {
    out.push(problem("private_connector_address_not_admitted", path, "an absolute address is admitted only in base_url, auth.token_url, auth.authorize_url, auth.identity.url and terms.url; a function path stays under base_url"))
  }
  const judged: [string, string][] = []
  for (const [path, url] of addressesOf(connector)) {
    const fault = staticFault(url)
    if (fault) out.push(problem(fault[0], path, fault[1]))
    else judged.push([path, url])
  }
  const faults = await Promise.all(judged.map(([, url]) => resolutionFault(url)))
  judged.forEach(([path], i) => {
    const fault = faults[i]
    if (fault) out.push(problem(`private_connector_address_${fault}`, path, RESOLUTION_MESSAGES[fault]))
  })
  for (const [path, url] of addressesOf(connector)) if (secretInPath(url)) out.push(problem("private_connector_literal_secret", path, LITERAL_SECRET))
  const resource = isJsonObject(connector.auth) ? connector.auth.resource : undefined
  if (typeof resource === "string" && secretInPath(resource)) out.push(problem("private_connector_literal_secret", "connector.auth.resource", LITERAL_SECRET))
  for (const path of literalSecretPlaces(document)) out.push(problem("private_connector_literal_secret", path, LITERAL_SECRET))
  return out
}

/**
 * Tous les problèmes d'une définition de connecteur privé, dans l'ordre des trois contrôles ; `[]` : elle peut
 * s'enregistrer. `reserved` : les espaces de noms que l'instance sert déjà. La déclaration ne se juge que sur une
 * définition que le profil accepte ; la classe que la méthode impose (`function-classes.ts`) et les contrôles d'oto, sur tout ce qui s'en lit, sauf une place que le profil a déjà
 * nommée.
 */
export async function privateConnectorProblems(document: unknown, reserved: ReadonlySet<string>): Promise<PrivateConnectorProblem[]> {
  const profile: PrivateConnectorProblem[] = validate(document, schemaCompiler()).map(({ code, path, message, rule }: Problem) =>
    rule === undefined ? { code, path, message } : { code, path, message, rule },
  )
  const terms = termsProblems(document).filter(({ path }) => !profile.some((item) => item.path === path))
  // La déclaration juge aussi cette adresse, sans dire sa place.
  const declaration = profile.length + terms.length === 0 ? declarationProblems(document) : []
  const oto = await otoProblems(document, reserved, new Set(profile.map((item) => item.path)))
  return [...profile, ...terms, ...declaration, ...classProblems(document), ...oto]
}
