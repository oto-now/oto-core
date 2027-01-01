// Toutes les portes HTTP du paquet derrière un seul gestionnaire `(Request) => Promise<Response>`, pour un hôte qui
// n'est pas Next (un serveur Fastify, ou `node:http`) : `docs/conception/portes-http-hors-next.md`. Une application Next
// monte chaque porte par sa route (`src/app/`) ; sans ce module, un autre hôte recopiait l'aiguillage des chemins, les
// 405 et le travail après la réponse, que Next tient par `after` : il garde le processus en vie jusqu'à la
// dernière ligne du journal, quand des outils tournent encore après la réponse. Le gestionnaire ne pose aucun contrôle de l'hôte : celui-ci
// place les siens avant de l'appeler.
import { handleAdminMcp } from "../mcp/admin/handler"
import { makeVerifyToken, type VerifyToken } from "../mcp/auth"
import { handleMcpPost, mcpMethodNotAllowed } from "../mcp/handler"
import { handleResourceMetadata, metadataOptions } from "../mcp/metadata"
import { FILE_ADDRESS, PLATFORM_API_PREFIX } from "../schemas/api"
import type { OrgCreationHook } from "../server/admin/org-creation"
import type { SignupOptions } from "../server/admin/signup"
import { registerFunctions, type ErpFunction } from "../server/catalog/erp"
import { registerConnectors, type ConnectorOptions } from "../server/connectors/declaration"
import type { ConnectorDefinition } from "../server/connectors/definition"
import { PlatformError } from "../server/errors"
import { rawRequestHost, type OrgLinks, type ServedHost, type ServedOrg } from "../server/identity"
import { MCP_ADMIN_RESOURCE_PATH, MCP_RESOURCE_PATH } from "../server/oauth"
import { handlePlateforme } from "./handler"
import { orgOptionsProblem } from "./request-org"
import { errorResponse } from "./session"

/** Une tâche après la réponse (le journal) : `after` de Next, `waitUntil` d'un hébergeur, ou la fin du corps ici. */
type Defer = (task: () => Promise<void>) => void

/** Ce que l'hôte passe une fois, au démarrage ; tout est facultatif. */
export type PlatformHandlerOptions = {
  /** Vérificateur des jetons des trois portes ; défaut : `makeVerifyToken()`, l'émetteur de la configuration (`server/issuer.ts`). */
  verifyToken?: VerifyToken
  /**
   * Où part le travail d'après la réponse. Défaut : à la fin du corps de la réponse, lu jusqu'au bout ou abandonné par
   * le client ; une erreur part au log serveur. Un hébergeur qui arrête le processus après la réponse passe le sien.
   */
  defer?: Defer
  /**
   * Le jeton de la session pour `/api/platform/*` et `/f/<id>` ; défaut : le jeton `Bearer` de l'en-tête
   * `Authorization`. Un hôte à cookie de session passe sa lecture.
   */
  accessToken?: (request: Request) => string | null | undefined | Promise<string | null | undefined>
  /**
   * L'adresse à servir (`ServedHost`), à la place de l'adresse appelée, sur toutes les portes qui lisent l'organisation par
   * l'adresse : MCP, métadonnées, `/api/platform/*` et `/f/<id>` (`servedHost` de `handlePlateforme`). L'organisation reste
   * lue dans `org_domains` et l'appartenance revérifiée ; `null` : aucune organisation. L'origine du 401, de `resource` et
   * le contrôle d'`Origin` des mutations gardent l'adresse appelée. Le MCP admin ne la lit pas.
   */
  host?: ServedHost
  /**
   * L'organisation de la requête, désignée par l'hôte par son id (`ServedOrg`), sur toutes les portes qui lisent
   * l'organisation : MCP, métadonnées, `/api/platform/*` et `/f/<id>`. Pour un hôte qui sert plusieurs organisations sur
   * une même adresse : l'adresse n'est plus une clé, l'hôte choisit l'organisation (sélecteur, adresse MCP par
   * organisation…) après avoir vérifié que la personne en est membre ; le paquet revérifie l'appartenance (`not_member`,
   * 403). `null` : aucune organisation (404 `unknown_org`). Exige `links`, exclut `host` : sinon la création lève.
   */
  org?: ServedOrg
  /**
   * L'origine des liens d'une organisation et les paramètres que l'hôte y ajoute (`OrgLinks`), pour les liens envoyés hors
   * de la requête par `/api/platform/*` (invitation, consentement d'un connecteur) ; exigée avec `org`. Absente : les
   * liens partent de l'adresse qui a désigné l'organisation, comme avant.
   */
  links?: OrgLinks
  /** Le widget routeur dans la conversation (`handleMcpPost`) ; éteint par défaut. */
  widgets?: boolean
  /** Le point de création d'organisation de l'hôte, pour `admin_org create` et `add_host` du MCP admin. */
  orgCreation?: OrgCreationHook
  /** L'inscription libre (`POST /api/platform/signup`) ; absente, la route n'existe pas. */
  signup?: SignupOptions
  /** Les connecteurs décrits de l'hôte, déclarés à la création (`registerConnectors`), avant ses fonctions. */
  connectors?: readonly ConnectorDefinition[]
  /** Les options de `registerConnectors` (exécutant des fonctions longues, consentements). */
  connectorOptions?: ConnectorOptions
  /** Les fonctions métier de l'hôte, inscrites à la création (`registerFunctions`). */
  functions?: readonly ErpFunction[]
}

/** Le gestionnaire rendu : une requête du standard Web, sa réponse. */
export type PlatformHandler = (request: Request) => Promise<Response>

const METADATA_ROOT = "/.well-known/oauth-protected-resource"
const API_METHODS = ["GET", "POST", "PATCH", "DELETE"]

function methodNotAllowed(allowed: readonly string[]): Response {
  return new Response(null, { status: 405, headers: { Allow: allowed.join(", ") } })
}

/** Le jeton `Bearer` de l'en-tête `Authorization` ; `null` sans lui. */
export function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")
  return match ? match[1] : null
}

function runAll(tasks: ReadonlyArray<() => Promise<void>>): void {
  for (const task of tasks) {
    void task().catch((error: unknown) => console.error("[platform] http: work after the response failed", error))
  }
}

/**
 * La réponse, dont le corps lance `tasks` quand il a été lu jusqu'au bout, en erreur, ou abandonné par le client : le
 * moment où `after` de Next les lance. Sans corps, elles partent aussitôt.
 */
export function afterBody(response: Response, tasks: ReadonlyArray<() => Promise<void>>): Response {
  if (!response.body) {
    runAll(tasks)
    return response
  }
  const reader = response.body.getReader()
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    runAll(tasks)
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await reader.read()
      } catch (error) {
        controller.error(error)
        finish()
        return
      }
      if (chunk.done) {
        controller.close()
        finish()
        return
      }
      controller.enqueue(chunk.value)
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } finally {
        finish()
      }
    },
  })
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

type Gate = (request: Request, defer: Defer) => Promise<Response>

/** La porte d'un chemin et d'une méthode, ou la réponse 404 / 405 qu'elle remplace. */
function gateOf(request: Request, options: PlatformHandlerOptions, verifyToken: VerifyToken): Gate | Response {
  const { pathname } = new URL(request.url)
  const method = request.method.toUpperCase()
  if (pathname === MCP_RESOURCE_PATH || pathname === MCP_ADMIN_RESOURCE_PATH) {
    if (method !== "POST") return mcpMethodNotAllowed()
    if (pathname === MCP_RESOURCE_PATH) return (r, defer) => handleMcpPost(r, { verifyToken, defer, widgets: options.widgets, host: options.host, org: options.org })
    return (r, defer) => handleAdminMcp(r, { verifyToken, defer, orgCreation: options.orgCreation })
  }
  if (pathname === METADATA_ROOT || pathname.startsWith(`${METADATA_ROOT}/`)) {
    if (method === "OPTIONS") return metadataOptions()
    if (method !== "GET") return methodNotAllowed(["GET", "OPTIONS"])
    return (r) => handleResourceMetadata(r, { host: options.host, org: options.org })
  }
  const api = pathname.startsWith(PLATFORM_API_PREFIX)
  const file = pathname.startsWith(`${FILE_ADDRESS}/`) && pathname.split("/").filter(Boolean).length === 2
  if (api || file) {
    const allowed = api ? API_METHODS : ["GET"]
    if (!allowed.includes(method)) return methodNotAllowed(allowed)
    const accessToken = options.accessToken ?? bearerToken
    return async (r, defer) =>
      handlePlateforme(r, {
        accessToken: await accessToken(r),
        host: rawRequestHost(r.headers),
        servedHost: options.host,
        servedOrg: options.org,
        links: options.links,
        defer,
        verifyToken,
        signup: options.signup,
      })
  }
  return errorResponse(new PlatformError("not_found", `Nothing is served at ${pathname}.`))
}

/**
 * Le gestionnaire de toutes les portes HTTP du paquet : `POST /api/mcp`, `POST /api/mcp-admin`,
 * `GET|OPTIONS /.well-known/oauth-protected-resource[/…]`, `/api/platform/*` et `GET /f/<id>` ; 405 pour une autre
 * méthode d'un de ces chemins, 404 `not_found` ailleurs. Inscrit les connecteurs puis les fonctions de l'hôte s'il en
 * passe (une liste remplace la précédente) ; ne lit rien d'autre à la création : l'émetteur, ses clés et la base se
 * lisent au premier appel. Lève sur des options d'organisation qui se contredisent (`org` avec `host`, ou sans `links`).
 */
export function createPlatformHandler(options: PlatformHandlerOptions = {}): PlatformHandler {
  const problem = orgOptionsProblem({ servedOrg: options.org, servedHost: options.host, links: options.links })
  if (problem) throw new Error(problem)
  if (options.connectors) registerConnectors(options.connectors, options.connectorOptions)
  if (options.functions) registerFunctions(options.functions)
  const verifyToken = options.verifyToken ?? makeVerifyToken()
  return async (request) => {
    const gate = gateOf(request, options, verifyToken)
    if (gate instanceof Response) return gate
    if (options.defer) return gate(request, options.defer)
    const tasks: Array<() => Promise<void>> = []
    const response = await gate(request, (task) => tasks.push(task))
    return afterBody(response, tasks)
  }
}
