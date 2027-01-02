// Porte HTTP du paquet : `/api/platform/<ressource>[/<paramètres>]` (H03, H06). La route de
// l'hôte délègue ici avec le jeton de sa session ; chaque ressource délègue à ses services.
// Réponses `{ data }` ou `{ error: { code, message, details? } }`, au statut de `HTTP_STATUS`
// (H04). Une ligne de journal par mutation, écrite sans retenir la réponse (H07).
import type { VerifyToken } from "../mcp/auth"
import type { SignupOptions } from "../server/admin/signup"
import { FILE_ADDRESS, PLATFORM_API_PREFIX } from "../schemas/api"
import { ensureZodMessages } from "../schemas/zod-messages"
import type { Json } from "../server/database"
import type { PlatformDb } from "../server/db"
import { PlatformError } from "../server/errors"
import type { Identity, OrgLinks, ServedHost, ServedOrg } from "../server/identity"
import { wellFormed, writeJournal } from "../server/journal"
import { launched } from "../server/journal-live"
import { startGesture } from "../server/journal-started"
import { brandRoutes } from "./brand"
import { cellRoutes } from "./cell"
import { commentsRoutes, commentThreadsRoutes } from "./comments"
import { connectorConsentRoutes, consentReturnResponse, isConsentReturnRoute } from "./connector-consent"
import { connectorFilesRoutes } from "./connector-files"
import { feedbackRoutes } from "./feedback"
import { fileAddressRoute, filesRoutes } from "./files"
import { connectorSendsRoutes } from "./connector-sends"
import { hostedLinkRoutes } from "./hosted-link"
import { connectorLogoResponse, isConnectorLogoRoute } from "./connector-logo"
import { fileHtmlResponse, isFileHtmlRoute } from "./files-html"
import { homeRoutes } from "./home"
import { invitationsRoutes } from "./invitations"
import { readJson } from "./json-body"
import { membersRoutes } from "./members"
import { nodesRoutes } from "./nodes"
import { platformAccessRoutes } from "./platform-access"
import { profileRoutes } from "./profile"
import { isPublicRoute, publicResponse } from "./public"
import { rulesRoutes } from "./rules"
import { searchRoutes } from "./search"
import { orgKey, requestLinks, requireOrgOptions } from "./request-org"
import { addressOrigin, asPlatformError, authenticationRequired, errorResponse, requireSameOrigin, requireWebSession, sessionIdentity, verifiedSession, type VerifiedSession } from "./session"
import { sharesRoutes } from "./shares"
import { isSignupRoute, signupResponse } from "./signup"
import { trashRoutes } from "./trash"
import { isUploadFormRoute, isUploadRoute, uploadFormResponse, uploadResponse } from "./uploads"
import { tablesRoutes } from "./tables"
import { teamsRoutes } from "./teams"
import { journaled, journalLine, startedLine, targetOf, type Served } from "./journaled"
import { transitFilesRoutes } from "./transit-files"
import {
  accountCreationRoute,
  accountDeletionRoute,
  accountDisablingRoute,
  accountEnablingRoute,
  accountProbeRoute,
  accountRuleRemovalRoute,
  accountRuleSettingRoute,
  accountSecretRoute,
  accountShareJournalRoute,
  accountUpdateRoute,
  departedAccountsRoute,
  unsharedAccountsRoute,
} from "./admin/accounts"
import { accountDisconnectionRoute, authorizationWithdrawalRoute } from "./admin/account-disconnection"
import { activationRoute, connectorApplicationRemovalRoute, connectorApplicationRoute, connectorProbeRoute, orgApplicationRemovalRoute, orgApplicationRoute, providerOrganizationRemovalRoute, connectorSeatAssignmentRoute, connectorSeatRemovalRoute, connectorSeatsRoute, deactivationRoute } from "./admin/connectors"
import { flagRoute } from "./admin/flags"
import { openEntryRoute, orgRoute } from "./admin/org"
import {
  privateConnectorCheckRoute,
  privateConnectorProposalRoute,
  privateConnectorRestoreCheckRoute,
  privateConnectorRestoreRoute,
  privateConnectorRoute,
  privateConnectorSaveRoute,
} from "./admin/private-connectors"

type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE"

/** `defer`, quand l'hôte le donne : ce que la réponse n'attend pas, un email (`trashNode`). */
type RouteContext = Pick<PlatformRequestOptions, "defer"> & {
  db: PlatformDb
  identity: Identity
  request: Request
  /** Segments de l'URL après la ressource, décodés. */
  params: string[]
  /** Corps JSON d'un `POST` ou d'un `PATCH` ; `undefined` sinon. */
  body: unknown
  /** Origine appelée (`https://acme.oto.cx`), protocole de `x-forwarded-proto` compris : contrôle d'`Origin`, retours du navigateur ; jamais l'adresse servie. */
  origin: string
  /**
   * Origine des liens envoyés hors de la requête, l'email d'invitation (hypothèse N2) : celle que l'hôte donne pour
   * l'organisation (`links`), sinon `identityLinkOrigin`, l'adresse qui l'a désignée.
   */
  linkOrigin: string
  /** Les paramètres que l'hôte ajoute à chaque lien de l'organisation (`links`, `{ espace: "acme" }`) ; absents : aucun. */
  linkParams?: Readonly<Record<string, string>>
  /** À qui le jeton a été émis, pour un geste que son service réserve, selon son objet, à la session web. */
  holder: VerifiedSession["holder"]
}

type RouteResult = {
  status: number
  data: unknown
  /**
   * Ce que le service rend pour le journal : sa cible et son équipe ; `error`, le refus qu'une route sert autrement
   * qu'en erreur (le retour d'un consentement, une redirection), journalisé comme un échec.
   */
  /** `args` : les arguments de la ligne, posés par la route sur un succès (ce que le geste a fait), à la place du corps. */
  journal?: { target?: string | null; teamId?: string | null; error?: PlatformError; args?: Json }
  /**
   * Une redirection (`status` 302 ou 308) vers cette adresse, sans corps et jamais gardée en cache (`private, no-store`) :
   * la lecture d'un fichier, vers son URL présignée (E10-S02, AC-a5), ou son ancienne adresse, vers `/f/<id>`. `data`
   * n'est alors pas servi.
   */
  redirect?: string
}

type Route = {
  /** Nombre exact de segments après la ressource. */
  params: number
  /**
   * Segments fixes, par rang après la ressource (`{ 1: "members" }` pour `teams/<id>/members`) : ils
   * départagent deux routes d'une même méthode et nomment l'outil du journal (« POST teams/members »,
   * comme « POST nodes/move » de H07).
   */
  fixed?: Readonly<Record<number, string>>
  handle: (context: RouteContext) => Promise<RouteResult>
  /** Cible journalisée quand le service échoue : celle de la requête validée, sinon `null`. */
  target?: (request: { params: string[]; body: unknown; db: PlatformDb; identity: Identity }) => string | null | Promise<string | null>
  /** Un geste qui prend un accord de la personne, ou qui l'exige : jamais ouvert au jeton d'un assistant (`web_session_required`). */
  webSession?: true
  /**
   * Sans elle, une mutation se journalise et une lecture non. `true` : une lecture (`GET`) qui écrit pourtant. `false` :
   * un geste privé, que le journal lu par qui administre ne doit pas dire (les favoris).
   */
  journaled?: boolean
  /**
   * Liste blanche des arguments journalisés, tirée de l'adresse, du corps et, servie, de la réponse, au lieu du corps
   * entier : posée, un refus se journalise par son seul code, son message pouvant citer le corps (un nom de fichier), et
   * toute valeur du corps qu'elle ne garde pas est retirée de la cible. C'est ainsi qu'une route tient une donnée
   * personnelle hors du journal ; elle peut y mettre `PERSONAL` (`[personal]`) à sa place.
   */
  journalArgs?: (request: { params: string[]; body: unknown; data?: unknown }) => Json
}

// Les routes `admin/*` du tableau de bord (E08-S03) vivent dans quatre fichiers et se réunissent ici.
export type { Route }

/** Une route par méthode, ou plusieurs que leurs segments départagent (`teams` et `teams/<id>/members`). */
export type ResourceRoutes = Partial<Record<HttpMethod, Route | readonly Route[]>>

// Table de dispatch : une ligne par ressource (E05-S03 et les stories suivantes l'étendent). Exportée pour l'essai qui parcourt
// toutes les routes (`second-facteur-exige.test.ts`), jamais par `api/index.ts`.
export const RESOURCES: Record<string, ResourceRoutes> = {
  invitations: invitationsRoutes,
  brand: brandRoutes,
  teams: teamsRoutes,
  members: membersRoutes,
  rules: rulesRoutes,
  "platform-access": platformAccessRoutes,
  nodes: nodesRoutes,
  feedback: feedbackRoutes,
  // Tableau de bord (E08-S03) : `admin/org`, `admin/open-entry`, `admin/connectors/<nom>/activation`,
  // `admin/connectors/<nom>/probe` (sonde à blanc), `admin/accounts`, `admin/accounts/<id>` (libellé, description),
  // `admin/accounts/<id>/disable`, `…/enable`, `…/secret`, `…/probe`, `…/disconnection`, `…/provider-revocation`,
  // `admin/accounts/<id>/share-journal` (lecture), `admin/account-rules` et `admin/account-rules/<id>` (le partage d'un
  // compte, pour qui le gère), `admin/flags`,
  // `admin/connector-seats/<nom>[/<personne>]` (les sièges d'un connecteur à clé de l'hôte),
  // `admin/connector-applications/<clé>` (l'application OAuth d'un connecteur privé), `admin/oauth-applications/<tiers>`
  // (celle de l'organisation chez un tiers) et son `…/organization` (l'organisation du tiers retenue), `admin/private-connectors/*` (créer
  // et versionner un connecteur privé, pour l'équipe plateforme), `admin/accounts/departed`
  // (lecture) et `DELETE admin/accounts/<id>` (les comptes personnels des membres partis), `admin/accounts/unshared`
  // (lecture : les comptes jamais partagés des autres), départagées par leurs segments fixes.
  admin: {
    GET: [accountShareJournalRoute, connectorSeatsRoute, departedAccountsRoute, unsharedAccountsRoute, privateConnectorRoute],
    PATCH: [orgRoute, flagRoute, openEntryRoute, accountUpdateRoute],
    POST: [
      activationRoute,
      connectorProbeRoute,
      accountCreationRoute,
      accountDisablingRoute, accountEnablingRoute,
      accountSecretRoute, accountProbeRoute,
      authorizationWithdrawalRoute,
      accountRuleSettingRoute,
      connectorSeatAssignmentRoute,
      connectorApplicationRoute,
      orgApplicationRoute,
      privateConnectorProposalRoute, privateConnectorCheckRoute, privateConnectorSaveRoute,
      privateConnectorRestoreCheckRoute, privateConnectorRestoreRoute,
    ],
    DELETE: [deactivationRoute, accountRuleRemovalRoute, connectorSeatRemovalRoute, connectorApplicationRemovalRoute, orgApplicationRemovalRoute, providerOrganizationRemovalRoute, accountDeletionRoute, accountDisconnectionRoute],
  },
  tables: tablesRoutes,
  profile: profileRoutes,
  // E05-S09 : la recherche de la palette du rail (⌘K).
  search: searchRoutes,
  // 1.4.13 : la carte « Reprendre » de l'accueil, page par page.
  home: homeRoutes,
  // E05-S10 : la corbeille (partie e) et les liens publics (partie d, ADR-013).
  trash: trashRoutes,
  shares: sharesRoutes,
  // E10-S02 : les fichiers joints (ADR-016).
  files: filesRoutes,
  // Les fichiers en transit, entre une personne et un connecteur : sans nœud, lisibles par leur seul auteur, à échéance.
  "transit-files": transitFilesRoutes,
  // Le consentement d'une personne à un connecteur `oauth2_user` : son départ, et l'adresse de retour du tiers.
  "connector-consent": connectorConsentRoutes,
  // Les fichiers qu'une personne ouvre à l'application dans le sélecteur d'un tiers : les siens, et le contrôle d'un choix.
  "connector-files": connectorFilesRoutes,
  // Le branchement hébergé d'un compte à un connecteur à `accountIdentity` : son départ, et l'adresse de retour du tiers.
  "hosted-link": hostedLinkRoutes,
  // Les envois d'une personne depuis ses comptes hébergés : l'API ne les rend qu'à elle.
  "connector-sends": connectorSendsRoutes,
  // Les commentaires d'une page (parcours 5.4) : les fils d'un nœud et leurs commentaires, puis l'état d'un fil.
  comments: commentsRoutes,
  "comment-threads": commentThreadsRoutes,
}

type PlatformRequestOptions = {
  /** Jeton de la session de l'hôte ; vérifié ici par `verifyToken`. */
  accessToken: string | null | undefined
  /**
   * Hôte brut de la requête (`x-forwarded-host` puis `host`), l'adresse appelée : l'origine contrôlée des mutations et
   * des retours du navigateur ; sans `servedHost`, il désigne aussi l'organisation.
   */
  host: string | null
  /**
   * L'adresse à servir, choisie par l'hôte de l'application à la place de l'adresse appelée (`ServedHost`, la même
   * fonction que l'option `host` du MCP) : une organisation à plusieurs adresses dont une seule figure dans
   * `org_domains`, une preview. Elle reçoit `host`, normalisé, et la requête ; ce qu'elle rend désigne l'organisation
   * (identité, lien public, dépôt par lien) et l'origine des liens envoyés hors de la requête ; `null` : aucune
   * organisation, le refus d'une adresse inconnue (`unknown_org`) ; une exception, une panne (500). L'organisation reste
   * lue dans `org_domains`, l'appartenance revérifiée ; le contrôle d'`Origin` garde l'adresse appelée. Absente :
   * l'adresse appelée partout, comme avant.
   */
  servedHost?: ServedHost
  /**
   * L'organisation de la requête, désignée par l'hôte par son id (`ServedOrg`), à la place de toute adresse : un hôte qui
   * sert plusieurs organisations sur une même adresse. Elle reçoit `host`, normalisé, et la requête ; `null` : aucune
   * organisation (`unknown_org`) ; une exception, une panne (500). L'appartenance est revérifiée (`not_member`), le
   * contrôle d'`Origin` garde l'adresse appelée. Exige `links` ; exclut `servedHost`.
   */
  servedOrg?: ServedOrg
  /**
   * Les liens de l'organisation, choisis par l'hôte (`OrgLinks`) : l'origine et les paramètres des liens envoyés hors de
   * la requête (invitation, consentement d'un connecteur), à la place de l'adresse qui a désigné l'organisation. Lue à
   * chaque requête servie sous session : une fonction rapide, sans réseau. Absente : `identityLinkOrigin`, comme avant.
   */
  links?: OrgLinks
  /** Exécute une tâche après la réponse (`after` de `next/server` dans l'hôte). */
  defer?: (task: () => Promise<void>) => void
  /**
   * Vérificateur du jeton, du type de celui du MCP (`makeVerifyToken({ jwks, issuer })`, ADR-012
   * § 5 b) ; l'appelant est ce qu'en tire `verifiedCaller` : l'émetteur et le sujet de son `extra`,
   * traduits par la base (E01-S11), sinon `extra.sub` pour un vérificateur qui ne dit pas son émetteur,
   * et `extra.email`. Sans lui, `makeVerifyToken()` : l'émetteur de l'hôte (`server/issuer.ts`), Supabase
   * Auth du projet par défaut ou l'émetteur OIDC de `PLATFORM_OIDC_ISSUER`, comme `/api/mcp`.
   */
  verifyToken?: VerifyToken
  /** L'inscription libre (E12-S01, ADR-023) : son point de création et son contrôle d'abus ; absente, `POST signup` n'existe pas. */
  signup?: SignupOptions
}

const PREFIX = PLATFORM_API_PREFIX
const MUTATIONS: ReadonlySet<string> = new Set(["POST", "PATCH", "DELETE"])

/** `tool` : le nom de la ligne de journal, « <VERBE> <ressource>[/<segment fixe>] » (H07). */
type MatchedRoute = { route: Route; params: string[]; tool: string }

function isHttpMethod(value: string): value is HttpMethod {
  return value === "GET" || value === "POST" || value === "PATCH" || value === "DELETE"
}

function fits(route: Route, segments: string[]): boolean {
  if (route.params !== segments.length) return false
  return Object.entries(route.fixed ?? {}).every(([at, segment]) => segments[Number(at)] === segment)
}

/** Segments du chemin après `/api/platform/`, encore encodés ; aucun hors de ce préfixe. */
function routeSegments(request: Request): string[] {
  const { pathname } = new URL(request.url)
  const at = pathname.indexOf(PREFIX)
  return at === -1 ? [] : pathname.slice(at + PREFIX.length).split("/").filter(Boolean)
}

/**
 * L'adresse d'un fichier, `GET /f/<id>`, hors du préfixe de la porte : sa route de lecture, l'identifiant décodé ; `null`
 * pour toute autre adresse ou méthode. Un `%` mal formé ne désigne aucun fichier.
 */
function fileAddressMatch(request: Request, method: string): MatchedRoute | null {
  const { pathname } = new URL(request.url)
  const prefix = `${FILE_ADDRESS}/`
  if (method !== "GET" || !pathname.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length).split("/").filter(Boolean)
  if (rest.length !== 1) return null
  try {
    return { route: fileAddressRoute, params: [decodeURIComponent(rest[0])], tool: "GET f" }
  } catch {
    return null
  }
}

/** `GET /api/platform/cell`, sans paramètre : servie hors de `RESOURCES` (NH11). */
function isCellRoute(segments: readonly string[], method: string): boolean {
  return method === "GET" && segments.length === 1 && segments[0] === "cell"
}

function matchRoute(segments: readonly string[], method: string): MatchedRoute | null {
  if (!isHttpMethod(method)) return null
  const [resource = "", ...rest] = segments
  const routes = Object.hasOwn(RESOURCES, resource) ? [RESOURCES[resource][method] ?? []].flat() : []
  const route = routes.find((candidate) => fits(candidate, rest))
  if (!route) return null
  const tool = `${method} ${[resource, ...Object.values(route.fixed ?? {})].join("/")}`
  try {
    return { route, params: rest.map((segment) => decodeURIComponent(segment)), tool }
  } catch {
    // Un `%` mal formé ne désigne aucune ressource.
    return null
  }
}

/** Une redirection sans corps, jamais gardée par un cache (E10-S02, AC-a5) : une adresse signée pour 60 s, ou `/f/<id>`. */
function redirection(location: string, status: number): Response {
  return new Response(null, { status, headers: { Location: location, "Cache-Control": "private, no-store" } })
}

/** `begin` : pour une route journalisée, écrit la ligne « commencé » avant le service ; elle lève, et rien n'est fait, quand la ligne ne s'écrit pas. */
async function serve(match: MatchedRoute, context: Omit<RouteContext, "params" | "body">, begin?: (body: Json | undefined, target: string | null) => Promise<void>): Promise<Served> {
  const { request, db, identity, holder } = context
  let body: Json | undefined
  try {
    if (request.method === "POST" || request.method === "PATCH") body = await readJson(request)
    await begin?.(body, await targetOf(match.route, { params: match.params, body, db, identity }))
    if (match.route.webSession) requireWebSession(holder)
    const result = await match.route.handle({ ...context, params: match.params, body })
    const failure = result.journal?.error ?? null
    const lined = journaled(match.route, { params: match.params, body, data: result.data }, failure, result.journal?.target ?? (await targetOf(match.route, { params: match.params, body, db, identity })))
    return {
      response: result.redirect ? redirection(result.redirect, result.status) : Response.json({ data: result.data }, { status: result.status }),
      failure,
      teamId: result.journal?.teamId ?? null,
      ...lined,
      ...(result.journal?.args !== undefined ? { args: wellFormed(result.journal.args) } : {}),
    }
  } catch (error) {
    const failure = asPlatformError(error)
    return {
      response: errorResponse(failure),
      failure,
      teamId: null,
      ...journaled(match.route, { params: match.params, body }, failure, await targetOf(match.route, { params: match.params, body, db, identity })),
    }
  }
}

/**
 * La porte : jeton vérifié, origine contrôlée pour les mutations, route, identité par l'adresse,
 * service, réponse. Une mutation est journalisée avant de partir (`journal-started.ts`), puis par la ligne de son issue,
 * que la réponse n'attend pas : `defer` la laisse finir ; son échec part au log serveur.
 */
export async function handlePlateforme(request: Request, options: PlatformRequestOptions): Promise<Response> {
  // Avant toute validation : chez un hôte empaqueté, Zod n'a pas ses messages (`schemas/zod-messages.ts`).
  ensureZodMessages()
  const started = Date.now()
  try {
    // Des options d'organisation qui se contredisent : une panne de l'hôte, avant toute lecture.
    requireOrgOptions(options)
    // La lecture d'un lien public (E05-S10 partie d, ADR-013 § 4) : hors session, avant le jeton, sans journal.
    const publicSegments = routeSegments(request)
    if (isPublicRoute(publicSegments, request.method)) return await publicResponse(request, await orgKey(request, options), publicSegments)
    // La route isolée d'un fichier HTML (E10-S02, AC-c3, ADR-017) : du texte, jamais du JSON, 401 compris ; elle vérifie le jeton elle-même.
    if (isFileHtmlRoute(publicSegments, request.method)) return await fileHtmlResponse(request, { ...options, host: await orgKey(request, options) }, publicSegments)
    // Le logo d'un outil de l'écran Connecteurs : une image, jamais du JSON ; elle vérifie le jeton elle-même.
    if (isConnectorLogoRoute(publicSegments, request.method)) return await connectorLogoResponse(request, { ...options, host: await orgKey(request, options) }, publicSegments)
    // Le dépôt par lien (E10-S02 lot f, ADR-018) : la seule porte sans session qui écrit, le ticket en tient lieu, en texte
    // brut ; puis le formulaire de dépôt, à session, qui vérifie le jeton lui-même. Le corps de l'une et l'autre est le fichier.
    const uploads = async () => ({ ...options, host: await orgKey(request, options), origin: addressOrigin(request, options.host) })
    if (isUploadRoute(publicSegments)) return await uploadResponse(request, await uploads(), publicSegments)
    if (isUploadFormRoute(publicSegments, request.method)) return await uploadFormResponse(request, await uploads(), publicSegments)
    // Le retour commun des consentements, quand l'hôte en déclare un : le tiers y renvoie un navigateur sans session à
    // cette origine ; la demande désigne l'adresse de l'organisation, où le retour se fait sous la session.
    if (isConsentReturnRoute(publicSegments, request.method)) return await consentReturnResponse(request, publicSegments)
    const session = await verifiedSession(request, options)
    if (!session) return errorResponse(authenticationRequired(), 401)
    const { db } = session

    const method = request.method.toUpperCase()
    // L'adresse appelée, jamais l'adresse servie : c'est elle que le navigateur envoie dans `Origin`.
    const origin = addressOrigin(request, options.host)
    // Une mutation vient de l'adresse elle-même ; le refus rejoint le `catch` de la porte, même réponse.
    if (MUTATIONS.has(method)) requireSameOrigin(request, origin)
    const segments = routeSegments(request)
    // La cellule ne désigne aucune organisation : ni identité par l'adresse, ni journal (NH4, H07).
    if (isCellRoute(segments, method)) {
      const result = await cellRoutes.GET.handle({ db })
      return Response.json({ data: result.data }, { status: result.status })
    }
    // L'inscription (E12-S01) : sans organisation par l'adresse, sur l'option de l'hôte seule ; sans elle, route inconnue.
    if (options.signup && isSignupRoute(segments, method)) return await signupResponse(request, session, { signup: options.signup, defer: options.defer }, started)
    const match = fileAddressMatch(request, method) ?? matchRoute(segments, method)
    if (!match) return errorResponse(new PlatformError("not_found", "Unknown route."))

    // L'organisation ou l'adresse choisie par l'hôte ne se lit qu'après le jeton, comme au MCP.
    const key = await orgKey(request, options)
    let identity: Identity
    try {
      identity = await sessionIdentity(session, key)
    } catch (error) {
      return errorResponse(asPlatformError(error))
    }

    const links = await requestLinks(options, key, identity.org)
    const context = { db, identity, request, origin, holder: session.holder, linkOrigin: links.origin, ...(links.params ? { linkParams: links.params } : {}), defer: options.defer }
    const called = { method, tool: match.tool, identity, started, userAgent: request.headers.get("user-agent") }
    const journals = match.route.journaled ?? MUTATIONS.has(method)
    let mark: string | undefined
    const begin = async (body: Json | undefined, target: string | null) => {
      mark = await startGesture(db, startedLine(body, target, called))
    }
    const served = await serve(match, context, journals ? begin : undefined)
    if (journals) {
      const line = { ...journalLine(served, called), started: mark }
      // L'écrivain commun des portes (H07) : il ne lève jamais, un journal en panne ne change rien.
      void launched(() => writeJournal(db, [line]), options.defer)
    }
    return served.response
  } catch (error) {
    return errorResponse(asPlatformError(error))
  }
}
