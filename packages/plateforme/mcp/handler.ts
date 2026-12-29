// Porte HTTP du MCP (H06, H20) : `POST /api/mcp` de l'hôte délègue ici. Le jeton d'abord (401 et
// `WWW-Authenticate` vers les métadonnées de l'adresse appelée, jamais de mode anonyme) ; puis
// l'organisation par l'adresse et l'appartenance, relues à chaque requête (ADR-004) ; puis un
// serveur MCP construit pour cette requête, sans état (ADR-009). Chaque appel écrit sa ligne dès qu'il finit.
//
// Repris du banc E03 (`mcp-test/src/auth-test/http.ts` l. 98-156) : jeton exigé (`withBearer`), serveur construit
// par requête (`serveStateless`), corps illisible refusé avant le transport, 405. Retiré : l'organisation résolue
// avant le jeton par une clé de service (N1) et les lignes de refus au journal (N2, AC2).
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"
import { DEFAULT_MAX_REQUEST_BODY_SIZE, requestBodyTooLargeMessage } from "@modelcontextprotocol/sdk/server/requestBody.js"
import { ensureZodMessages } from "../schemas/zod-messages"
import { readBounded } from "../server/bounded-read"
import { servesCapability } from "../server/catalog/surface-source"
import { loadActiveConnectors, loadOpenConnectors } from "../server/connectors/activations"
import { createPlatformDb } from "../server/db"
import { isPlatformError } from "../server/errors"
import { requestHost, resolveIdentity, resolveOrg, servedHost, servedOrg, type IdentityOrg, type OrgKey, type ServedHost, type ServedOrg } from "../server/identity"
import { isSecondFactorRefusal } from "../server/second-factor-refusal"
import { initializeSignatures, writeJournal, type JournalEntry } from "../server/journal"
import { liveJournal } from "../server/journal-live"
import type { Marked } from "../server/journal-marks"
import { verifiedCaller, type VerifyToken } from "./auth"
import { installPlatformMcp, serverOptions, type McpDeps, type McpServerDeps } from "./server"
import { mcpMethodNotAllowed, publicOrigin, serveStateless, withBearer } from "./transport"

export { mcpMethodNotAllowed }

/** Forme suffixée des métadonnées RFC 9728, celle que lisent les trois hosts (E02-S02 la sert). */
const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/api/mcp"
const SERVICE_UNAVAILABLE = "Service unavailable. Retry in a moment."

/** Exécute une tâche après la réponse (`after` de `next/server` dans l'hôte). */
type Defer = (task: () => Promise<void>) => void

export type McpRequestFacts = {
  accessToken: string
  /** `extra` de l'`AuthInfo` rendu par `makeVerifyToken` : `sub`, `email` et `name` du jeton, son émetteur (`iss`, `issuer_kind`). */
  claims: Record<string, unknown> | undefined
  /** Hôte appelé, normalisé, qui désigne l'organisation ; ou l'organisation que l'hôte désigne (`OrgChoice`). */
  host: OrgKey
  /** Origine appelée, lue comme pour le 401 (`publicOrigin`) : lien d'un refus de `call` (E03-S04). */
  origin: string
  userAgent: string | null
}

export type ResolvedMcpRequest =
  | { kind: "member" | "not_member"; org: IdentityOrg; deps: McpDeps }
  | { kind: "unknown_org"; host: OrgKey; message: string }

export function rpcError(status: number, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status })
}

/**
 * Le corps JSON-RPC d'une porte (celle-ci, `admin/handler.ts`), lu après le jeton sous la borne du transport du SDK
 * (4 Mio) : un `Content-Length` au-delà est refusé sans rien lire, sinon la lecture s'arrête au premier morceau de trop
 * (`readBounded`). Le 413 est celui que le transport rendrait ; sans cette lecture, la copie du corps se lisait entière.
 */
export async function readRpcBody(request: Request): Promise<string | Response> {
  const tooLarge = () => rpcError(413, -32000, requestBodyTooLargeMessage(DEFAULT_MAX_REQUEST_BODY_SIZE))
  if (Number(request.headers.get("content-length")) > DEFAULT_MAX_REQUEST_BODY_SIZE) return tooLarge()
  const source = request.clone().body
  if (!source) return ""
  const bytes = await readBounded(source, DEFAULT_MAX_REQUEST_BODY_SIZE, tooLarge)
  return bytes instanceof Response ? bytes : new TextDecoder().decode(bytes)
}

/**
 * Organisation de l'adresse, personne et appartenance, au jeton de l'appelant (sous RLS). Sert
 * la route et les tests `InMemoryTransport`, qui câblent ainsi exactement comme la route. Lève
 * sur une base injoignable ou une erreur inattendue.
 */
export async function resolveMcpRequest(facts: McpRequestFacts): Promise<ResolvedMcpRequest> {
  // La base voit l'appelant du jeton (E01-S10), traduit par elle (E01-S11), jamais le repli d'affichage
  // du refus ci-dessous.
  const db = createPlatformDb({ caller: verifiedCaller(facts.claims) ?? undefined })
  const sub = String(facts.claims?.sub ?? "")
  const email = typeof facts.claims?.email === "string" ? facts.claims.email : ""
  // Le refus d'un non-membre le nomme par son email, sinon par son sujet (AC5, N19) ; l'identifiant
  // interne est celui de la session, traduit par la base.
  const caller = { email: email || `user ${sub}` }
  const journal: Marked<JournalEntry>[] = []
  try {
    const identity = await resolveIdentity(db, facts.host, caller)
    // Lus au premier usage, gardés pour cette requête seule (N9, N27) : une activation vaut dès la
    // requête suivante, et une requête qui ne les lit pas (`initialize`, `prompts/*`, un appel
    // d'outil qui n'en a pas besoin) ne les paie pas.
    let open: Promise<ReadonlySet<string>> | undefined
    let adopted: Promise<ReadonlySet<string>> | undefined
    const activeConnectors = () => (open ??= loadOpenConnectors(db, identity.org.id))
    const adoptedConnectors = () => (adopted ??= loadActiveConnectors(db, identity.org.id))
    // `accessToken` : le jeton vérifié de la requête, sous lequel s'exécutent les fonctions ERP (E08-S05, NH4).
    const deps: McpDeps = { db, org: identity.org, caller: { kind: "member", identity }, userAgent: facts.userAgent, journal, activeConnectors, adoptedConnectors, origin: facts.origin, accessToken: facts.accessToken }
    return { kind: "member", org: identity.org, deps }
  } catch (error) {
    if (!isPlatformError(error)) throw error
    if (error.code === "unknown_org") return { kind: "unknown_org", host: facts.host, message: error.message }
    // Le plafond de membres atteint à l'entrée sans invitation (`enterOrg`) : un refus d'appartenance qui dit sa raison.
    const atLimit = error.code === "forbidden" && error.details?.reason === "limit"
    // Le second facteur qu'exige l'organisation : une réponse d'outil lisible, jamais un 401, qui relancerait l'autorisation en boucle.
    if (error.code !== "not_member" && !atLimit && !isSecondFactorRefusal(error)) throw error
    const found = await resolveOrg(db, facts.host)
    // Un membre refusé faute de second facteur ne reçoit que le nom de l'organisation : ses domaines de travail sont du contenu.
    const org = isSecondFactorRefusal(error) ? { ...found, domains: null } : found
    // Un non-membre ne lit pas les activations (RLS) : sa liste d'outils n'a pas d'exemples de connecteur.
    const none = () => Promise.resolve(new Set<string>())
    const deps: McpDeps = { db, org, caller: { kind: "not_member", refusal: error.message }, userAgent: facts.userAgent, journal, activeConnectors: none, adoptedConnectors: none, origin: facts.origin }
    return { kind: "not_member", org, deps }
  }
}

function isJson(body: string): boolean {
  try {
    JSON.parse(body)
    return true
  } catch {
    // Illisible : la porte répond l'erreur JSON-RPC elle-même.
    return false
  }
}

/** Lignes `initialize` d'un membre (H29) : aucun handler du SDK ne les voit passer. */
function initializeEntries(deps: McpServerDeps, body: string): JournalEntry[] {
  if (deps.caller.kind !== "member") return []
  const { identity } = deps.caller
  return initializeSignatures(body).map((host) => ({
    org_id: identity.org.id,
    user_id: identity.user.id,
    method: "initialize",
    host,
    user_agent: deps.userAgent,
  }))
}

type RequestContext = { host: string | null; chooseHost?: ServedHost; chooseOrg?: ServedOrg; origin: string; userAgent: string | null; defer: Defer; widgets: boolean }

async function serveAuthenticated(request: Request, auth: AuthInfo, context: RequestContext): Promise<Response> {
  const body = await readRpcBody(request)
  if (body instanceof Response) return body
  // Refusé avant le transport, dans la forme que le banc E03 a fixée (`-32700`, « Parse error »).
  if (!isJson(body)) return rpcError(400, -32700, "Parse error")

  let resolved: ResolvedMcpRequest
  try {
    // L'organisation ou l'adresse que l'hôte choisit ne se lit qu'après le jeton (E03-S01 N1) ; sa panne ne sert aucune
    // organisation par défaut.
    const called = { host: context.host, request }
    const host = context.chooseOrg ? await servedOrg(context.chooseOrg, called) : await servedHost(context.chooseHost, called)
    resolved = await resolveMcpRequest({ accessToken: auth.token, claims: auth.extra, host, origin: context.origin, userAgent: context.userAgent })
  } catch (error) {
    console.error("[platform] mcp: organisation or membership unavailable", error)
    return rpcError(503, -32603, SERVICE_UNAVAILABLE)
  }
  if (resolved.kind === "unknown_org") return rpcError(404, -32001, resolved.message)

  // Le widget tient par les ressources MCP : un hôte qui ne les sert pas (`registerHostSurface`) sert le texte seul.
  const widgets = Boolean(context.widgets) && servesCapability("resources")
  // Les outils courent encore pendant le flux de la réponse, que le client peut quitter : chaque ligne s'écrit dès qu'elle
  // est posée ; `defer` ne fait que garder l'hôte en vie jusqu'à la dernière (AC17).
  const { db, caller } = resolved.deps
  const live = liveJournal<Marked<JournalEntry>>((lines) => writeJournal(db, lines))
  const deps: McpServerDeps = { ...resolved.deps, widgets, journal: live, follow: live.follow }
  const response = await serveStateless(request, auth, { options: serverOptions(resolved.org, { widgets }), install: (server) => installPlatformMcp(server, deps) })
  // Refus du transport (406, 415, version de protocole) : rien n'a été servi, aucun `initialize`.
  if (response.status < 400) live.push(...initializeEntries(deps, body))
  // Hors de l'organisation, aucune ligne : la RLS du journal exige d'être membre (N2).
  if (caller.kind === "member") context.defer(live.settled)
  return response
}

/**
 * `POST /api/mcp`. `verifyToken` : `makeVerifyToken()` de `./auth` ; `defer` : `after` de Next ; `widgets` : le
 * widget routeur sur `call` et `read` (éteint par défaut : texte seul, story widgets-dans-la-conversation) ; `host` :
 * l'adresse à servir, choisie par l'hôte (`ServedHost`), à défaut l'adresse appelée ; `org` : l'organisation que l'hôte
 * désigne (`ServedOrg`), à la place de toute adresse (exclut `host`) ; l'origine du 401 et des liens reste celle de la
 * requête.
 * Sans jeton valide : 401 ; corps au-delà de 4 Mio : 413 ; adresse sans organisation : 404 ; base injoignable : 503.
 */
export async function handleMcpPost(
  request: Request,
  options: { verifyToken: VerifyToken; defer: Defer; widgets?: boolean; host?: ServedHost; org?: ServedOrg },
): Promise<Response> {
  // Avant toute validation : chez un hôte empaqueté, Zod n'a pas ses messages (`schemas/zod-messages.ts`).
  ensureZodMessages()
  const context: RequestContext = {
    host: requestHost(request.headers),
    chooseHost: options.host,
    chooseOrg: options.org,
    origin: publicOrigin(request),
    userAgent: request.headers.get("user-agent"),
    defer: options.defer,
    widgets: options.widgets === true,
  }
  return withBearer(request, options.verifyToken, RESOURCE_METADATA_PATH, (authorized, auth) => serveAuthenticated(authorized, auth, context))
}
