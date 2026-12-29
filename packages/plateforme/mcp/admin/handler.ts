// Porte HTTP du MCP admin (E08-S02, H105) : `POST /api/mcp-admin` de l'hôte délègue ici. Même forme
// que celle des six outils (`../handler.ts`) : le jeton d'abord (401 et `WWW-Authenticate` vers les
// métadonnées suffixées `…/api/mcp-admin`), puis l'équipe plateforme, relue à chaque requête : hors
// d'elle, 401 sans métadonnées et rien d'annoncé (AC2, N2) ; puis un serveur construit pour la
// requête, sans état (ADR-009). Chaque appel écrit sa ligne au journal à part dès qu'il finit.
//
// Repris du banc E03 (`mcp-test/src/auth-test/http.ts` l. 111-155) : jeton exigé (`withBearer`), métadonnées
// suffixées, 401 sans motif au client ; (`src/app/api/proto/u/[user]/[transport]/route.ts` l. 49-59) :
// serveur par requête, sans SSE, journal dans `after()` ; retiré : l'identité par segment d'URL.
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"
import { ensureZodMessages } from "../../schemas/zod-messages"
import { adminJournalEntry, flushAdminJournal, requireStaff, type AdminJournalEntry } from "../../server/admin/context"
import type { OrgCreationHook } from "../../server/admin/org-creation"
import { createPlatformDb } from "../../server/db"
import { isPlatformError } from "../../server/errors"
import { isSecondFactorRefusal } from "../../server/second-factor-refusal"
import { rawRequestHost, requestOrigin } from "../../server/identity"
import { initializeSignatures } from "../../server/journal"
import { liveJournal } from "../../server/journal-live"
import type { Marked } from "../../server/journal-marks"
import { MCP_ADMIN_RESOURCE_PATH } from "../../server/oauth"
import { verifiedCaller, type VerifyToken } from "../auth"
import { readRpcBody, rpcError } from "../handler"
import { serveStateless, withBearer } from "../transport"
import { checkHostTools, type AdminHostTool } from "./host-tools"
import { buildAdminServerOptions, installAdmin, type AdminMcpDeps, type AdminServerDeps } from "./server"

const RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_ADMIN_RESOURCE_PATH}`
const SERVICE_UNAVAILABLE = "Service unavailable. Retry in a moment."

/** Exécute une tâche après la réponse (`after` de `next/server` dans l'hôte). */
type Defer = (task: () => Promise<void>) => void

export type AdminRequestFacts = {
  accessToken: string
  /** `extra` de l'`AuthInfo` rendu par `makeVerifyToken` : `sub`, `email` et `name` du jeton. */
  claims: Record<string, unknown> | undefined
  userAgent: string | null
  /** L'origine appelée (`calledOrigin`) : le lien d'une invitation envoyée par `admin_org` en reprend le port, sur le poste local seulement (`invitationLink`). */
  origin: string
}

/**
 * La requête d'un membre de l'équipe plateforme (AC2) : client au jeton de l'appelant, puis
 * `requireStaff`, qui lève `forbidden` hors de l'équipe et lit l'identifiant interne dans la session
 * (le sujet d'un émetteur OIDC n'en est pas un, E01-S11). Sert la route et les tests `InMemoryTransport`,
 * qui câblent ainsi exactement comme elle.
 */
export async function openAdminRequest(facts: AdminRequestFacts): Promise<AdminMcpDeps> {
  const db = createPlatformDb({ caller: verifiedCaller(facts.claims) ?? undefined })
  const email = typeof facts.claims?.email === "string" ? facts.claims.email : ""
  const caller = await requireStaff(db, { email })
  return { db, caller, origin: facts.origin, userAgent: facts.userAgent, journal: [] }
}

/** L'origine du MCP admin telle que le navigateur ou l'assistant l'a appelée, derrière un proxy compris (`requestOrigin`). */
export function calledOrigin(request: Request): string {
  const url = new URL(request.url)
  return requestOrigin(request.headers, rawRequestHost(request.headers) ?? url.host, url.protocol.replace(/:$/, ""))
}

/** Hors de l'équipe plateforme : 401 sans `resource_metadata`, corps JSON-RPC fixe (AC2, N2). */
function outsideStaff(): Response {
  // Aucun identifiant ni argument au log : la trace d'un refus n'est pas une donnée (N15).
  console.warn("[platform] mcp-admin: caller outside the platform team refused")
  const response = rpcError(401, -32001, "Unauthorized")
  response.headers.set("WWW-Authenticate", 'Bearer error="invalid_token"')
  return response
}

function parses(body: string): boolean {
  try {
    JSON.parse(body)
    return true
  } catch {
    // Illisible : la porte répond l'erreur JSON-RPC elle-même, avant le transport.
    return false
  }
}

/** Lignes `initialize` de la requête (H29) : aucun handler du SDK ne les voit passer. */
function initializeEntries(deps: AdminServerDeps, body: string): AdminJournalEntry[] {
  return initializeSignatures(body).map((host) => ({ ...adminJournalEntry(deps.caller, { method: "initialize", userAgent: deps.userAgent }), host }))
}

type RequestContext = { userAgent: string | null; defer: Defer; orgCreation: OrgCreationHook | undefined; hostTools: readonly AdminHostTool[] }

async function serveAdmin(request: Request, auth: AuthInfo, context: RequestContext): Promise<Response> {
  const body = await readRpcBody(request)
  if (body instanceof Response) return body
  if (!parses(body)) return rpcError(400, -32700, "Parse error")

  let deps: AdminServerDeps
  try {
    const opened = await openAdminRequest({ accessToken: auth.token, claims: auth.extra, userAgent: context.userAgent, origin: calledOrigin(request) })
    deps = { ...opened, orgCreation: context.orgCreation, hostTools: context.hostTools }
  } catch (error) {
    // Un 403 qui dit pourquoi, jamais un 401 : il relancerait l'autorisation, que la session sans second facteur accorderait en boucle.
    if (isSecondFactorRefusal(error)) return rpcError(403, -32001, error.message)
    if (isPlatformError(error) && error.code === "forbidden") return outsideStaff()
    console.error("[platform] mcp-admin: platform team unavailable", error)
    return rpcError(503, -32603, SERVICE_UNAVAILABLE)
  }
  // Comme la porte des membres (`../handler.ts`) : chaque ligne s'écrit dès qu'elle est posée, que le client soit là ou non.
  const { db, caller } = deps
  const live = liveJournal<Marked<AdminJournalEntry>>((lines) => flushAdminJournal(db, caller, lines))
  deps = { ...deps, journal: live, follow: live.follow }
  const response = await serveStateless(request, auth, { options: buildAdminServerOptions(), install: (server) => installAdmin(server, deps) })
  // Refus du transport (406, 415, version de protocole) : rien n'a été servi, aucun `initialize`.
  if (response.status < 400) live.push(...initializeEntries(deps, body))
  context.defer(live.settled)
  return response
}

/**
 * `POST /api/mcp-admin`. `verifyToken` : `makeVerifyToken()` de `../auth` ; `defer` : `after` de Next ;
 * `orgCreation` : le point de création de l'hôte (E09-S02), à relire à chaque requête, absent chez un ERP ;
 * `hostTools` : les outils d'administration de l'hôte (`defineAdminHostTool`), servis après ceux du paquet aux mêmes
 * gardes ; un outil mal formé ou qui reprend le nom d'un autre lève une `Error` qui le nomme, avant toute lecture.
 * Sans jeton valide : 401 avec métadonnées ; corps au-delà de 4 Mio : 413 ; hors de l'équipe plateforme : 401 sans ;
 * base injoignable : 503.
 */
export async function handleAdminMcp(
  request: Request,
  options: { verifyToken: VerifyToken; defer: Defer; orgCreation?: OrgCreationHook; hostTools?: readonly AdminHostTool[] },
): Promise<Response> {
  // Avant toute validation : chez un hôte empaqueté, Zod n'a pas ses messages (`schemas/zod-messages.ts`).
  ensureZodMessages()
  const hostTools = options.hostTools === undefined ? [] : checkHostTools(options.hostTools)
  const context: RequestContext = {
    userAgent: request.headers.get("user-agent"),
    defer: options.defer,
    orgCreation: options.orgCreation,
    hostTools,
  }
  return withBearer(request, options.verifyToken, RESOURCE_METADATA_PATH, (authorized, auth) => serveAdmin(authorized, auth, context))
}
