// Adaptateur MCP (mcp-patterns.md § 1) : la route (`handler.ts`) et les tests (InMemoryTransport)
// l'installent sur un `McpServer`. Il ne fait que garder, valider, appeler un service, mettre en
// forme et journaliser ; aucune logique métier. Handlers BAS NIVEAU, pas `registerTool` (H21) :
// la garde `ctx` doit rendre le message de H27, pas l'erreur de validation générique du SDK.
//
// Repris de la maquette (`mcp-test/src/proto/mcp/server.ts` l. 30-150) : options, capacités, table
// des services, ordre `ctx` → Zod → service, une ligne de journal par requête, message de panne,
// prompts. Ajouté : la garde d'appartenance (banc E03, `auth-test/mcp/server.ts` l. 61-64 et
// 174-184). Retiré : `structuredContent: { text }` seul (H26), `ProtoError` (→ `PlatformError`).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import pkg from "../package.json"
import { CTX_PATTERN } from "../schemas"
import type { CatalogFunction } from "../server/catalog/define"
import { isJsonObject } from "../server/json"
import { admittedAs, fieldsReason, markedRefusal, refusalMessage, refusalOf, targetNamed, UNREADABLE, WITHHELD } from "../server/journal-refusal"
import { functionNamed, functionUnread } from "../server/journal-names"
import { asksToRun, runCall, runRead, type CallDeps, type CallTrace } from "../server/calls"
import { visibleOrgFunctions } from "../server/catalog/org-catalog"
import { hostUnavailableNotice } from "../server/host-api/index-view"
import { assistantFunctions, callExamples, catalogNames, findFunction } from "../server/catalog/registry"
import { servesCapability } from "../server/catalog/surface-source"
import { readBrand } from "../server/brand"
import { buildContext } from "../server/context"
import { requireCtx } from "../server/ctx"
import type { PlatformDb } from "../server/db"
import { isPlatformError, PlatformError } from "../server/errors"
import { recordFeedback } from "../server/feedback"
import { find } from "../server/find"
import type { Identity, IdentityOrg } from "../server/identity"
import { jsonShapeRefusal } from "../server/json"
import type { JournalSink } from "../server/journal-live"
import type { Marked } from "../server/journal-marks"
import { startedCall, startGesture } from "../server/journal-started"
import { clip, failedEntry, journalError, openedEntry, servedEntry, withoutRequest, type JournalEntry } from "../server/journal"
import { preferredTheme } from "../server/language"
import { sayingPublished, withoutDraftRequest } from "../server/nodes/publish-always"
import { readNode } from "../server/nodes/read"
import { writeNode } from "../server/nodes/write"
import { listPrompts, type ProcedurePrompt, unknownPromptMessage } from "../server/prompts"
import { pseudonymizationFor, pseudonymizerFor, type Pseudonymizer } from "../server/pseudonym/service"
import type { ToolOutput } from "../server/tool-output"
import { failureOf, notRecorded, withCtxNotice, type ValidCtx } from "./outcome"
import { gatedOutput, gatedPrompt, gatedPrompts, resolvedToolInput, withoutPersons } from "./pseudonym"
import { formatError, formatResult, type ToolResult } from "./result"
import { inputSchemas, parseInput, type ToolInput } from "./schemas"
import { buildTools, displayOrg, serverInstructions, toolKey, type ToolKey, type ToolOrg } from "./tools"
import { readWidgetResource, widgetResources } from "./widget-meta"

/** Version du contrat servi : aucun host ne la montre, elle date le journal (mcp-patterns.md § 2). */
export const PLATFORM_MCP_VERSION = pkg.version

/** Au-delà, un appel est refusé avant tout traitement (N11 ; un modèle en écrit ~50 000 au plus). */
export const MAX_ARGS_CHARS = 1_000_000

/** Borne d'un nom venu du host, non validé, au journal et dans un message (N22). */
const MAX_NAME_CHARS = 200

/** Qui appelle : un membre, ou une personne connectée qui ne l'est pas (sa liste d'outils reste servie). */
export type McpCaller = { kind: "member"; identity: Identity } | { kind: "not_member"; refusal: string }

export type McpServerDeps = {
  db: PlatformDb
  /** Organisation de l'adresse appelée, jamais du jeton (ADR-004). */
  org: IdentityOrg
  caller: McpCaller
  userAgent: string | null
  /** Où se posent les lignes de la requête ; la porte écrit chacune dès qu'elle y est (`liveJournal`, AC17). */
  journal: JournalSink<Marked<JournalEntry>>
  /** Suit un appel d'outil jusqu'à sa fin, que la réponse soit lue ou non (`liveJournal`). */
  follow?: <T>(call: Promise<T>) => Promise<T>
  /**
   * Connecteurs ouverts de l'organisation (E04-S01, N9, N27) : tout connecteur déclaré qu'un administrateur n'a pas
   * bloqué, ce que voient `find`, `read` et `call` ; lus au premier appel, puis gardés pour cette requête seule, jamais
   * d'une requête à l'autre.
   */
  activeConnectors: () => Promise<ReadonlySet<string>>
  /**
   * Connecteurs adoptés (`loadActiveConnectors` : débloqués, ou qui ont un compte), seuls cités par les exemples de
   * `tools/list` : le catalogue ouvert n'y entre pas. Lus comme `activeConnectors`.
   */
  adoptedConnectors: () => Promise<ReadonlySet<string>>
  /** Origine appelée (`publicOrigin`, celle du 401) : lien du tableau de bord d'un refus de `call` (E03-S04, AC8). */
  origin: string
  /** Jeton vérifié de la requête : une fonction ERP s'exécute sous lui (E08-S05, NH4) ; sans lui, aucune ne court. */
  accessToken?: string
  /**
   * Le widget routeur est allumé (`handleMcpPost`, story widgets-dans-la-conversation) : méta de `call` et `read`,
   * resources du bundle, vue des résultats. Éteint (défaut), le serveur sert le texte seul d'avant.
   */
  widgets?: boolean
}

/** Ce qu'une requête résolue donne à l'installation (`resolveMcpRequest`) : ses lignes s'empilent, tant que la porte ne les écrit pas. */
export type McpDeps = McpServerDeps & { journal: Marked<JournalEntry>[] }

/** `trace` : ce qu'un `call` a établi avant d'échouer (équipe, compte), pour sa ligne de journal (E03-S04, AC16). */
/**
 * `gate` : la porte de l'organisation, lue avant le service ; `null` quand l'hôte ne déclare aucune personne ou éteint
 * l'organisation. `entry` : ce qui résout les jetons de l'assistant, la porte, ou, éteinte, le dictionnaire quand ses
 * arguments portent un jeton (`pseudonymizationFor`). `begin` : écrit la ligne « commencé » de l'appel, juste avant un geste
 * (`journal-started.ts`) ; elle lève, et rien n'est fait, quand la ligne ne s'écrit pas.
 * `asked` : la requête de `find` sans ses personnes (`withoutPersons`).
 */
type MemberDeps = McpServerDeps & { identity: Identity; trace?: CallTrace; gate?: Pseudonymizer | null; entry?: Pseudonymizer | null; begin?: () => Promise<void>; asked?: string }

type Service<K extends ToolKey> = (deps: MemberDeps, input: ToolInput<K>, ctx: ValidCtx | null) => Promise<ToolOutput>
/** Un appel d'outil tel que reçu ; `size` : ses arguments sérialisés, en caractères. */
type ToolCall = { name: string; args: Record<string, unknown>; size: number }

/** Erreur JSON-RPC au code choisi : le SDK rend `code` et `message` tels quels. */
class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

/** Ce que la porte passe à une exécution, par `call` ou par `read` : le même chemin (`runCall`). */
function callDeps({ db, identity, origin, activeConnectors, trace, accessToken, gate, entry, begin }: MemberDeps, ctx: ValidCtx | null): CallDeps {
  return { db, identity, ctxCode: ctx?.code ?? null, ctxHost: ctx?.host ?? null, origin, activeConnectors, trace, accessToken, dictionary: entry?.dictionary, gated: Boolean(gate), confirmByToken: true, begin }
}

// Une ligne par outil : chaque story de la vague 4 remplace la sienne (E03-S02 à E03-S05).
const SERVICES: { [K in ToolKey]: Service<K> } = {
  // `accessToken` : la liste des fonctions de l'hôte que la personne voit se demande sous son jeton (`host-api/visibility.ts`).
  context: ({ db, identity, userAgent, gate, origin, accessToken }, input) => buildContext(db, identity, input, { userAgent, pseudonymized: Boolean(gate), origin, accessToken }),
  find: async ({ db, identity, activeConnectors, accessToken, origin, asked }, input, ctx) => {
    const { instance, host, visibility } = await visibleOrgFunctions(db, identity, { accessToken, origin, ctx: ctx?.code ?? null, host: ctx?.host ?? null })
    return find(db, identity, { ...input, asked }, { functions: [...instance, ...host], activeConnectors: await activeConnectors(), notice: hostUnavailableNotice(visibility, identity.org.prefix) })
  },
  // L'origine de la requête rend absolue l'adresse d'un fichier joint (E10-S02, AC-d1).
  // Avec `arguments` (ou `team`, `account`), une fonction de pure lecture court par le chemin de `call` (`runRead`).
  // `pseudonymized` : sous la porte, `read` refuse l'image, le PDF et l'URL d'un fichier avant toute lecture.
  read: (deps, input, ctx) =>
    asksToRun(input)
      ? runRead(callDeps(deps, ctx), input)
      : readNode(deps.db, deps.identity, input, {
          origin: deps.origin,
          views: deps.widgets,
          viewer: { accessToken: deps.accessToken, ctx: ctx?.code ?? null, host: ctx?.host ?? null },
          pseudonymized: Boolean(deps.gate),
        }),
  call: (deps, input, ctx) => runCall(callDeps(deps, ctx), input),
  // La provenance d'un bloc écrit par un assistant porte le code `ctx` de la conversation (AC28).
  // `places` : `find` de `replace_text` qui porte un jeton se cherche dans le texte pseudonymisé (pseudonymisation).
  // Un assistant ne laisse plus de brouillon : `publish: false` est retiré, et la réponse le dit (`publish-always.ts`).
  write: async ({ db, identity, entry }, input, ctx) => {
    const { input: body, asked } = withoutDraftRequest(input)
    const output = await writeNode(db, identity, body, { kind: "agent", ctx: ctx?.code ?? null, confirmable: true, ...(entry ? { places: entry.places } : {}) })
    return asked ? sayingPublished(output, identity.org.prefix) : output
  },
  // `ctx` est toujours validé ici : la garde précède tout outil autre que `context`.
  feedback: ({ db, identity }, input, ctx) => recordFeedback(db, identity, input, ctx?.code ?? null),
}

/** `brand` : la marque de l'organisation ; son logo (`https:` seulement, `readBrand`) devient l'icône du serveur. */
export function serverOptions(org: ToolOrg & { brand?: unknown }, options: { widgets?: boolean } = {}) {
  const { logoUrl } = readBrand({ name: org.name, brand: org.brand })
  return {
    serverInfo: {
      name: "oto-platform",
      title: displayOrg(org).name,
      version: PLATFORM_MCP_VERSION,
      ...(logoUrl ? { icons: [{ src: logoUrl }] } : {}),
    },
    instructions: serverInstructions(org),
    // `resources` : les deux variantes du bundle du widget, déclarées seulement quand il est allumé.
    // `prompts` : fermées par un hôte qui ne les sert pas (`registerHostSurface`).
    capabilities: { tools: {}, ...(servesCapability("prompts") ? { prompts: {} } : {}), ...(options.widgets ? { resources: {} } : {}) },
  }
}

/** Ligne de journal d'une requête d'un membre : qui, quoi, arguments masqués et bornés (`openedEntry`). */
function openEntry(deps: MemberDeps, method: string, params: unknown): JournalEntry & { args_chars: number } {
  return openedEntry(deps.identity, { method, params, userAgent: deps.userAgent })
}

/** Code de l'argument `ctx` s'il en a la forme, sinon `null` (AC16). */
function ctxOfArgs(args: Record<string, unknown>): string | null {
  const code = typeof args.ctx === "string" ? args.ctx.trim().toUpperCase() : ""
  return CTX_PATTERN.test(code) ? code : null
}

/** Vrai pour un appel de fonction : `call`, ou `read` qui l'exécute (`asksToRun`). */
const runsFunction = (key: ToolKey | null, args: Record<string, unknown>): boolean => key === "call" || (key === "read" && asksToRun(args))

/**
 * Fonction demandée par un `call`, ou par un `read` qui l'exécute (`asksToRun`), telle qu'envoyée, sans espace de bord
 * et bornée (N22) ; sinon `null`.
 */
function functionOfArgs(key: ToolKey | null, args: Record<string, unknown>): string | null {
  const name = key === "call" ? args.function : key === "read" && asksToRun(args) ? args.path : undefined
  return typeof name === "string" ? clip(name.trim(), MAX_NAME_CHARS) : null
}

/** Gardes dans l'ordre, après la forme (`runTool`) : nom d'outil, taille, `ctx` (sauf `context`), Zod ; puis le service. */
async function serve(deps: MemberDeps, call: ToolCall, validated: { ctx: ValidCtx | null }) {
  const { name, args, size } = call
  const prefix = deps.org.prefix
  const key = toolKey(prefix, name)
  if (!key) throw new PlatformError("not_found", `Unknown tool ${clip(name, MAX_NAME_CHARS)}. The tools of this server all start with ${prefix}_.`)
  if (size > MAX_ARGS_CHARS) {
    throw new PlatformError("too_large", `Arguments too large (${size} characters, max ${MAX_ARGS_CHARS}). Split the content into several calls.`)
  }
  // `feedback` accepte un code connu mais périmé (E11-S03, AC-a6) : un retour sur la panne n'exige pas de relire le contexte.
  if (key !== "context") validated.ctx = await requireCtx(deps.db, deps.identity, args.ctx, { staleAllowed: key === "feedback" })
  // Les jetons de l'assistant (pseudonymisation), résolus avant le schéma : un chemin de `write` n'admet pas de jeton.
  const inputs = deps.entry ? { db: deps.db, identity: deps.identity, dictionary: deps.entry.dictionary } : null
  const parsed = parseInput(inputSchemas(prefix)[key], await resolvedToolInput(inputs, key, args))
  if ("issues" in parsed) {
    if (deps.trace?.refusal) deps.trace.refusal = { ...deps.trace.refusal, reason: fieldsReason(parsed.fields, Object.keys(inputSchemas(prefix)[key].shape)) }
    throw new PlatformError("invalid_arguments", `Invalid arguments for ${name}: ${parsed.issues}`)
  }
  if (key === "find" && typeof args.query === "string") deps.asked = withoutPersons(deps.entry, args.query)
  // Les champs de l'outil admis, sa ligne les garde, sauf si une valeur est refusée ensuite ; ceux d'un appel de fonction attendent que la fonction les admette.
  if (deps.trace && !runsFunction(key, args)) deps.trace.refusal = admittedAs(deps.trace.refusal, "tool")
  // `parsed.data` suit le schéma de `key` : TypeScript ne relie pas `SERVICES[key]` à ce schéma.
  const service = SERVICES[key] as Service<ToolKey>
  // Un appel de fonction ouvre sa ligne lui-même, une fois ses contrôles passés (`runCall`).
  if (key === "write" || key === "feedback") await deps.begin?.()
  return service(deps, parsed.data, validated.ctx)
}

async function runTool(deps: McpServerDeps, functions: readonly CatalogFunction[], name: string, args: Record<string, unknown>): Promise<ToolResult> {
  // Appartenance d'abord (ADR-004 § 2) ; aucune ligne : la RLS du journal exige d'être membre (N2).
  if (deps.caller.kind === "not_member") return formatError(deps.caller.refusal)
  // Ce qu'un `call` établit avant d'échouer (équipe, compte) reste à sa ligne de journal (E03-S04, AC16).
  const trace: CallTrace = {}
  const member: MemberDeps = { ...deps, identity: deps.caller.identity, trace }
  const started = Date.now()
  // La forme d'abord : sérialiser, masquer ou pseudonymiser une imbrication sans borne épuiserait la pile avant toute
  // garde. Refusée, la ligne de journal ne porte pas les arguments, ni leur taille.
  const misshapen = jsonShapeRefusal(args, "Arguments")
  // La demande de la personne (phrase de `context`, mots de `find`) ne va jamais au journal ; sa taille réelle, si.
  const opened = misshapen
    ? { ...openEntry(member, "tools/call", {}), args_chars: null }
    : { ...openEntry(member, "tools/call", withoutRequest(toolKey(deps.org.prefix, name), args)), args_chars: JSON.stringify(args).length }
  // Le nom d'un outil que rien ne sert est du texte de l'appel.
  const key = toolKey(deps.org.prefix, name)
  const entry: Marked<JournalEntry> = { ...opened, tool: key ? name : UNREADABLE, ctx: ctxOfArgs(args) }
  // La fonction demandée, posée avant les gardes : un `call` refusé la garde (E03-S04, N7), un `read` qui l'exécute aussi.
  const named = runsFunction(key, args) ? (key === "call" ? "function" : "path") : undefined
  if (named) entry.target = functionOfArgs(key, args)
  // Jusqu'à ce que l'entrée soit admise, un refus écrit une ligne construite (`journal-refusal.ts`), à toutes les gardes.
  const refusalAt = (target: string | null) => refusalOf(misshapen ? {} : args, key ? Object.keys(inputSchemas(deps.org.prefix)[key].shape) : [], target, named)
  trace.refusal = refusalAt(named ? functionUnread(args[named]) : null)
  // La demande de la personne ne revient pas non plus par le message d'un refus qui suit.
  const request = key === "context" ? args.phrase : key === "find" ? args.query : undefined
  if (typeof request === "string") trace.personal = [request]
  const validated: { ctx: ValidCtx | null } = { ctx: null }
  // La porte (pseudonymisation) : lue avant le service, fermée en cas de panne ; rien ne part en clair.
  let gate: Pseudonymizer | null = null
  member.begin = async () => {
    const at = { ctx: validated.ctx?.code ?? entry.ctx, host: validated.ctx?.host ?? null }
    entry.started = await startGesture(member.db, startedCall({ ...entry, ...at }, { refusal: trace.refusal, accountId: trace.accountId, personal: trace.personal }))
  }
  try {
    if (named) trace.refusal = refusalAt(await functionNamed(member.db, member.identity.org.id, args[named]))
    if (misshapen) throw misshapen
    const pseudonymization = await pseudonymizationFor(member.db, member.identity.org.id)
    gate = pseudonymization.gate
    member.gate = gate
    member.entry = await pseudonymization.entry(args)
    const served = await serve(member, { name, args, size: opened.args_chars ?? 0 }, validated)
    // Un code périmé : l'avis en tête du texte, le nouveau code aussi en champ (`new_ctx`).
    const output = validated.ctx?.changed
      ? { ...served, text: withCtxNotice(served.text, deps.org.prefix, validated.ctx), data: { ...served.data, new_ctx: validated.ctx.code } }
      : served
    // La vue du widget, au thème de la personne sinon de l'organisation, comme ses écrans (ADR-008 § 3).
    // `call` : l'outil que le widget appelle (page suivante, vue de l'ERP), sous le préfixe de l'organisation.
    const view = deps.widgets && output.view ? { kind: output.view, theme: preferredTheme(member.identity), call: `${deps.org.prefix}_call` } : undefined
    const result = formatResult(gatedOutput(gate, output), (next) => findFunction(functions, next)?.class === "sensitive", view)
    servedEntry(entry, output, { ctx: validated.ctx?.code ?? entry.ctx ?? null, host: validated.ctx?.host ?? null, resultChars: result.content[0].text.length })
    return result
  } catch (error) {
    const failure = failureOf(error, deps.org.prefix)
    const message = gate ? gate.text(failure.message) : failure.message
    // Un refus d'un service n'a rien écrit ; une panne a pu courir en partie : l'avis le dit autrement.
    const result = formatError(withCtxNotice(message, deps.org.prefix, validated.ctx, failure.code === "internal" && !notRecorded(error) ? "failed" : "refused"))
    failedEntry(entry, failure, { ctx: validated.ctx?.code ?? entry.ctx ?? null, host: validated.ctx?.host ?? null, trace, resultChars: result.content[0].text.length })
    return result
  } finally {
    entry.duration_ms = Date.now() - started
    member.journal.push(entry)
  }
}

type HandledRequest = { method: string; params?: unknown; started: number }

/** Une ligne pour une requête d'un membre sans outil (`tools/list`, `prompts/*`). */
function record(deps: McpServerDeps, request: HandledRequest, fields: Partial<JournalEntry>): void {
  if (deps.caller.kind !== "member") return
  const entry = openEntry({ ...deps, identity: deps.caller.identity }, request.method, request.params)
  deps.journal.push({ ...entry, duration_ms: Date.now() - request.started, ...fields })
}

/**
 * Connecteurs adoptés cités par les exemples de `call` (E04-S01, AC22) : jamais tout le catalogue ouvert. Leur lecture en panne sert la
 * liste sans exemples de connecteur, comme sans connecteur actif, au lieu de refuser `tools/list`
 * (N38) : la description reste vraie, et la liste est servie à tout jeton valide.
 */
async function exampleConnectors(deps: McpServerDeps): Promise<ReadonlySet<string>> {
  try {
    return await deps.adoptedConnectors()
  } catch (error) {
    console.error("[platform] mcp: tools/list served without connector examples", isPlatformError(error) ? error.code : error)
    return new Set()
  }
}

/** `prompts/list` : nom, titre et description de chaque prompt ; aucun pour un non-membre (N5). */
async function visiblePrompts(deps: McpServerDeps): Promise<ProcedurePrompt[]> {
  if (deps.caller.kind !== "member") return []
  const gate = await pseudonymizerFor(deps.db, deps.caller.identity.org.id)
  return gatedPrompts(gate, await listPrompts(deps.db, deps.caller.identity))
}

/** `prompts/get` : un message de la personne, le titre de la procédure (P37) ; inconnu pour un non-membre. */
async function servedPrompt(deps: McpServerDeps, name: string) {
  if (deps.caller.kind !== "member") throw new PlatformError("not_found", unknownPromptMessage(name))
  const gate = await pseudonymizerFor(deps.db, deps.caller.identity.org.id)
  return gatedPrompt(deps.db, deps.caller.identity, gate, name)
}

/**
 * Refus d'une requête `prompts/*`, journalisé : un nom inconnu rend -32602 et son message (N21) ;
 * toute autre erreur, -32603 « Internal error. », le détail au log serveur seulement (N23).
 */
function promptFailure(deps: McpServerDeps, request: HandledRequest, error: unknown, fields: Partial<JournalEntry>): JsonRpcError {
  const failure =
    isPlatformError(error) && error.code === "not_found"
      ? { code: error.code, message: error.message, rpc: ErrorCode.InvalidParams }
      : { code: "internal" as const, message: "Internal error.", rpc: ErrorCode.InternalError }
  if (!isPlatformError(error)) console.error(`[platform] mcp: ${request.method} failed`, error)
  const params = isJsonObject(request.params) ? request.params : {}
  const refusal = refusalOf(params, ["name", "arguments"], targetNamed(params.name))
  record(deps, request, {
    ...fields,
    is_error: true,
    // Le nom et les arguments d'un prompt refusé sont du texte de l'appel : la ligne n'en garde que les champs.
    args: markedRefusal(refusal.args, "before"),
    target: refusal.target,
    error: journalError(failure.code, refusalMessage({ ...refusal, reason: "Unknown prompt." }, failure)),
    result_chars: failure.message.length,
  })
  return new JsonRpcError(failure.rpc, failure.message)
}

export function installPlatformMcp(server: McpServer, deps: McpServerDeps): void {
  // Ce que voit l'assistant : sans les fonctions réservées au serveur de l'hôte (`serverOnly`).
  const functions = assistantFunctions()

  // Servie à tout jeton valide, membre ou non (banc E03) : la connexion passe, les appels sont refusés.
  server.server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    const started = Date.now()
    const tools = buildTools(deps.org, callExamples(functions, await exampleConnectors(deps)), { widgets: deps.widgets, served: catalogNames() })
    record(deps, { method: "tools/list", params: request.params, started }, { result_chars: JSON.stringify(tools).length })
    return { tools }
  })

  server.server.setRequestHandler(CallToolRequestSchema, (request) => {
    const call = runTool(deps, functions, request.params.name, request.params.arguments ?? {})
    return deps.follow ? deps.follow(call) : call
  })

  if (deps.widgets) installWidgetResources(server, deps)
  if (servesCapability("prompts")) installPrompts(server, deps)
}

/** Les procédures publiées lisibles (P37, E03-S05) : Claude Code lit `prompts/list` à chaque session. */
function installPrompts(server: McpServer, deps: McpServerDeps): void {
  server.server.setRequestHandler(ListPromptsRequestSchema, async (request) => {
    const handled = { method: "prompts/list", params: request.params, started: Date.now() }
    try {
      const prompts = await visiblePrompts(deps)
      record(deps, handled, { result_chars: JSON.stringify(prompts).length })
      return { prompts }
    } catch (error) {
      throw promptFailure(deps, handled, error, {})
    }
  })

  server.server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const handled = { method: "prompts/get", params: request.params, started: Date.now() }
    const name = clip(request.params.name, MAX_NAME_CHARS)
    try {
      const prompt = await servedPrompt(deps, name)
      record(deps, handled, { target: name, result_chars: JSON.stringify(prompt).length })
      return prompt
    } catch (error) {
      throw promptFailure(deps, handled, error, { target: name })
    }
  })
}

/** Adresse inconnue de `resources/read` : erreur JSON-RPC « resource not found » de la spécification MCP. */
const RESOURCE_NOT_FOUND = -32002

/**
 * Le bundle du widget (story widgets-dans-la-conversation) : servi à tout jeton valide, comme la liste d'outils ;
 * il ne porte aucune donnée, seulement le code qui rend un résultat déjà servi.
 */
function installWidgetResources(server: McpServer, deps: McpServerDeps): void {
  server.server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
    const resources = widgetResources()
    record(deps, { method: "resources/list", params: request.params, started: Date.now() }, { result_chars: JSON.stringify(resources).length })
    return { resources }
  })

  server.server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const handled = { method: "resources/read", params: request.params, started: Date.now() }
    const uri = clip(request.params.uri, MAX_NAME_CHARS)
    const resource = readWidgetResource(request.params.uri)
    if (!resource) {
      const message = `Unknown resource ${uri}.`
      // L'adresse reçue est du texte de l'appel : la ligne ne la garde pas.
      record(deps, handled, { args: markedRefusal({ uri: WITHHELD }, "before"), is_error: true, error: journalError("not_found", "Unknown resource."), result_chars: message.length })
      throw new JsonRpcError(RESOURCE_NOT_FOUND, message)
    }
    record(deps, handled, { target: uri, result_chars: resource.contents[0].text.length })
    return resource
  })
}
