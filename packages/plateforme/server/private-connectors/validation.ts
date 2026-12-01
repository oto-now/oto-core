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
import { declarationProblem } from "../connectors/declaration-check"
import type { ConnectorDefinition } from "../connectors/definition"
import { schemaCompiler } from "../host-api/document"
import { isJsonObject } from "../json"
import { literalSecretPlaces, secretInPath } from "./literals"

/** Un problème d'une définition : son code (`custom_api_*` du profil, `private_connector_*` d'oto), sa place, son message. */
export type PrivateConnectorProblem = { code: string; path: string; message: string; rule?: string }

/** Les authentifications d'un connecteur privé en V1 : `oauth2_user`, que le profil admet, attend l'application OAuth d'une organisation. */
export const PRIVATE_AUTH_KINDS = ["none", "api_key", "bearer", "basic", "oauth2_client_credentials"]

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
 * autre valeur du connecteur n'est une adresse.
 */
const ADDRESS_PLACES = new Set(["connector.base_url", "connector.auth.token_url", "connector.auth.authorize_url", "connector.auth.identity.url", "connector.logo_domain"])

/** Une valeur entière en forme d'adresse absolue (`https://…`, `ftp://…`, `//…`), sans espace : pas une phrase qui en cite une. */
const ABSOLUTE_ADDRESS = /^(?:[a-z][a-z0-9+.-]*:)?\/\/\S*$/i

/**
 * Les places du bloc `connector` (son `auth` compris) dont la valeur est une adresse absolue hors des adresses
 * contrôlées : défense en profondeur, même là où le profil refuse déjà la clé.
 */
function strayAddresses(value: unknown, at: string): string[] {
  if (typeof value === "string") return !ADDRESS_PLACES.has(at) && ABSOLUTE_ADDRESS.test(value.trim()) ? [at] : []
  if (Array.isArray(value)) return value.flatMap((item, i) => strayAddresses(item, `${at}.${i}`))
  if (isJsonObject(value)) return Object.entries(value).flatMap(([key, item]) => strayAddresses(item, `${at}.${key}`))
  return []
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
  if (typeof connector.logo_domain === "string" && !LOGO_DOMAIN.test(connector.logo_domain)) {
    out.push(problem("private_connector_logo_domain", "connector.logo_domain", "the logo domain is a bare host name in lowercase (example.com): no scheme, port, path or user"))
  }
  for (const path of strayAddresses(connector, "connector")) {
    out.push(problem("private_connector_address_not_admitted", path, "an absolute address is admitted only in base_url, auth.token_url, auth.authorize_url and auth.identity.url"))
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
  for (const path of literalSecretPlaces(document)) out.push(problem("private_connector_literal_secret", path, LITERAL_SECRET))
  return out
}

/**
 * Tous les problèmes d'une définition de connecteur privé, dans l'ordre des trois contrôles ; `[]` : elle peut
 * s'enregistrer. `reserved` : les espaces de noms que l'instance sert déjà. La déclaration ne se juge que sur une
 * définition que le profil accepte ; les contrôles d'oto, sur tout ce qui s'en lit, sauf une place que le profil a déjà
 * nommée.
 */
export async function privateConnectorProblems(document: unknown, reserved: ReadonlySet<string>): Promise<PrivateConnectorProblem[]> {
  const profile: PrivateConnectorProblem[] = validate(document, schemaCompiler()).map(({ code, path, message, rule }: Problem) =>
    rule === undefined ? { code, path, message } : { code, path, message, rule },
  )
  const declaration = profile.length === 0 ? declarationProblems(document) : []
  const oto = await otoProblems(document, reserved, new Set(profile.map((item) => item.path)))
  return [...profile, ...declaration, ...oto]
}
