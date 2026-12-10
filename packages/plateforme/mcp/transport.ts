// Le transport HTTP des deux portes MCP (`handler.ts`, `admin/handler.ts`), et l'origine publique qu'annoncent leur 401
// et les métadonnées des ressources (`metadata.ts`), sur le seul SDK MCP : un `McpServer` construit pour la requête et le
// transport Streamable HTTP Web Standard, sans session (ADR-009). Repris de `mcp-handler` 1.1.0 (`withMcpAuth`,
// `getPublicOrigin`, `createMcpHandler` sans SSE), qui exige le SDK 1.26.0 exact alors que le paquet sert le 1.32.1 : chez
// un hôte installé par npm, deux SDK, deux `McpServer` incompatibles en types, et `npm ls` en erreur
// (`moteur-hors-next.md`). Retiré : SSE et Redis, le nettoyage périodique des serveurs (un `setInterval` jamais arrêté), le
// contexte d'auth par `AsyncLocalStorage` et `request.auth` : le jeton vérifié passe en argument.
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js"
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"
import type { ServerOptions } from "@modelcontextprotocol/sdk/server/index.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import type { Implementation } from "@modelcontextprotocol/sdk/types.js"
import type { VerifyToken } from "./auth"

/** GET et DELETE : ni flux SSE ni session (ADR-009). */
export function mcpMethodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } })
}

/** Premier élément d'un en-tête `Forwarded` (RFC 7239) : son hôte et son protocole, guillemets ôtés. */
function forwardedElement(forwarded: string): { host?: string; proto?: string } {
  const element: { host?: string; proto?: string } = {}
  for (const pair of forwarded.split(",")[0].split(";")) {
    const [key, value] = pair.split("=").map((part) => part.trim().toLowerCase())
    if (!value) continue
    if (key === "host") element.host = value.replace(/^"|"$/g, "")
    else if (key === "proto") element.proto = value.replace(/^"|"$/g, "")
  }
  return element
}

/**
 * L'origine publique de la requête : le premier `x-forwarded-host` (derrière un proxy), avec le premier
 * `x-forwarded-proto`, `https` à défaut ; sinon l'hôte de l'en-tête `Forwarded` ; sinon l'URL de la requête.
 */
export function publicOrigin(request: Request): string {
  const forwardedHost = request.headers.get("x-forwarded-host")
  if (forwardedHost) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() || "https"
    return `${proto}://${forwardedHost.split(",")[0].trim()}`
  }
  const forwarded = request.headers.get("forwarded")
  if (forwarded) {
    const { host, proto } = forwardedElement(forwarded)
    if (host) return `${proto || "https"}://${host}`
  }
  return new URL(request.url).origin
}

function unauthorized(error: InvalidTokenError, metadataUrl: string): Response {
  return Response.json(error.toResponseObject(), {
    status: 401,
    headers: { "WWW-Authenticate": `Bearer error="${error.errorCode}", error_description="${error.message}", resource_metadata="${metadataUrl}"` },
  })
}

/**
 * Le jeton porteur exigé (`Authorization: Bearer`), vérifié par `verifyToken` : absent ou refusé, échu (`expiresAt`), ou
 * vérification en erreur, 401 `invalid_token`, dont `WWW-Authenticate` désigne les métadonnées de la ressource à l'origine
 * publique (`resource_metadata`, RFC 9728) ; sinon `serve`, avec le jeton vérifié.
 */
export async function withBearer(
  request: Request,
  verifyToken: VerifyToken,
  resourceMetadataPath: string,
  serve: (request: Request, auth: AuthInfo) => Promise<Response>,
): Promise<Response> {
  const metadataUrl = `${publicOrigin(request)}${resourceMetadataPath}`
  const [scheme, token] = request.headers.get("authorization")?.split(" ") ?? []
  let auth: AuthInfo | undefined
  try {
    auth = await verifyToken(request, scheme?.toLowerCase() === "bearer" ? token : undefined)
  } catch (error) {
    console.error("[platform] mcp: token verification failed", error)
    return unauthorized(new InvalidTokenError("Invalid token"), metadataUrl)
  }
  if (!auth) return unauthorized(new InvalidTokenError("No authorization provided"), metadataUrl)
  if (auth.expiresAt && auth.expiresAt < Date.now() / 1000) return unauthorized(new InvalidTokenError("Token has expired"), metadataUrl)
  return serve(request, auth)
}

/** Le serveur à construire pour une requête : son identité et ses options (`serverOptions`, `buildAdminServerOptions`), ses outils. */
export type StatelessServer = {
  options: ServerOptions & { serverInfo: Implementation }
  install: (server: McpServer) => void
}

/**
 * Un `POST` JSON-RPC servi par un serveur MCP construit pour lui, sans session ni flux à part (ADR-009) : le transport du
 * SDK juge `Accept` (406), `Content-Type` (415), la taille (413) et le message (400), puis répond en SSE. Toute autre
 * méthode : 405.
 */
export async function serveStateless(request: Request, auth: AuthInfo, built: StatelessServer): Promise<Response> {
  if (request.method !== "POST") return mcpMethodNotAllowed()
  const { serverInfo, ...options } = built.options
  const server = new McpServer(serverInfo, options)
  built.install(server)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  await server.connect(transport)
  return transport.handleRequest(request, { authInfo: auth })
}
