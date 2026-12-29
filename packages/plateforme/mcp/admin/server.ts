// Adaptateur du MCP admin (E08-S02, mcp-patterns.md § 1) : garder, valider, résoudre l'organisation,
// appeler le service, mettre en forme, journaliser ; aucune logique métier. Handlers BAS NIVEAU (H21) :
// la garde `ctx` rend nos messages, pas l'erreur de validation générique du SDK.
//
// Repris de la maquette (`mcp-test/src/proto/mcp/server.ts` l. 44-51, 68-128) : options du serveur,
// garde avant validation, service, texte identique dans les deux canaux, entrée de journal ouverte
// avant le service pour garder la cible d'un refus, handlers bas niveau ; retiré : `prompts`.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { CTX_PATTERN } from "../../schemas"
import { adminJournalEntry, openAdminSession, requireAdminCtx, startAdminGesture, type AdminJournalEntry, type StaffCaller } from "../../server/admin/context"
import type { OrgCreationHook } from "../../server/admin/org-creation"
import { newCtxCode } from "../../server/ctx"
import type { PlatformDb } from "../../server/db"
import { isPlatformError, PlatformError, type PlatformErrorCode } from "../../server/errors"
import { jsonShapeRefusal } from "../../server/json"
import { clip, journalError, lastHostSignature } from "../../server/journal"
import type { JournalSink } from "../../server/journal-live"
import type { Marked } from "../../server/journal-marks"
import { pseudonymizerFor } from "../../server/pseudonym/service"
import { gatedOutput } from "../pseudonym"
import { formatError, formatResult, type ToolResult } from "../result"
import { MAX_ARGS_CHARS } from "../server"
import { admittedAs, adminTargetNamed, builtRefusal, markedRefusal, opNamed, refusalMessage, refusalOf, UNREADABLE } from "../../server/journal-refusal"
import { ADMIN_INPUTS, opsOf } from "./inputs"
import { runHostTool, type AdminHostTool } from "./host-tools"
import { MAX_NAME_CHARS, runAdminOp, type AdminOutput, type OpTable, type OpTrace } from "./ops"
import { ADMIN_INSTRUCTIONS, ADMIN_SERVER_VERSION, adminToolKey, buildAdminTools, type AdminToolKey } from "./tools"
import { CELL_OPS } from "./tools/cell"
import { CONNECTOR_OPS } from "./tools/connector"
import { CONTEXT_OPS } from "./tools/context"
import { FEEDBACK_OPS } from "./tools/feedback"
import { JOURNAL_OPS } from "./tools/journal"
import { NODE_OPS } from "./tools/node"
import { ORG_OPS } from "./tools/org"
import { TEAM_OPS } from "./tools/team"

export type AdminServerDeps = {
  db: PlatformDb
  /** L'appelant, reconnu membre de l'équipe plateforme par la porte (`requireStaff`). */
  caller: StaffCaller
  /** L'origine du MCP admin appelé (`requestOrigin`) : le lien d'une invitation en reprend le port, sur le poste local seulement (`invitationLink`). */
  origin: string
  userAgent: string | null
  /** Où se posent les lignes de la requête ; la porte écrit chacune dès qu'elle y est (`liveJournal`, H07). */
  journal: JournalSink<Marked<AdminJournalEntry>>
  /** Suit un appel d'outil jusqu'à sa fin, que la réponse soit lue ou non (`liveJournal`). */
  follow?: <T>(call: Promise<T>) => Promise<T>
  /** Le point de création de l'hôte (E09-S02), absent chez un ERP : `admin_org` le déclare et le passe à `createOrg`. */
  orgCreation?: OrgCreationHook
  /** Les outils d'administration de l'hôte, vérifiés par la porte (`checkHostTools`), servis après ceux du paquet. */
  hostTools?: readonly AdminHostTool[]
}

/** Ce qu'une requête ouverte donne à l'installation (`openAdminRequest`) : ses lignes s'empilent, tant que la porte ne les écrit pas. */
export type AdminMcpDeps = AdminServerDeps & { journal: Marked<AdminJournalEntry>[] }

/**
 * Les opérations de chaque outil ; un outil sans table est déclaré mais pas encore rendu (N17 d'E08-S02) :
 * toute opération y rendrait `unavailable_in_v1`, après la garde. Depuis E08-S06, les huit en ont une.
 */
const TABLES: Partial<Record<AdminToolKey, OpTable>> = {
  admin_context: CONTEXT_OPS,
  admin_org: ORG_OPS,
  admin_team: TEAM_OPS,
  admin_node: NODE_OPS,
  admin_connector: CONNECTOR_OPS,
  admin_journal: JOURNAL_OPS,
  admin_feedback: FEEDBACK_OPS,
  admin_cell: CELL_OPS,
}

/** `"<outil> <op>"` des opérations en deux temps : jamais proposées en suite (N14, H26). */
const TWO_STEP: ReadonlySet<string> = new Set(
  Object.entries(TABLES).flatMap(([tool, table]) =>
    Object.entries(table ?? {})
      .filter(([, op]) => op.twoStep)
      .map(([name]) => `${tool} ${name}`),
  ),
)

export function isTwoStep(action: string): boolean {
  return TWO_STEP.has(action)
}

const INTERNAL = "Internal error. Retry once; if it fails again, report it to the platform developers."
/** Le message d'une panne que rien ne décrit (`fromDatabaseError`) : remplacé par la consigne de réessayer. */
const BARE_INTERNAL = "Internal error."

export function buildAdminServerOptions() {
  return {
    serverInfo: { name: "oto-platform-admin", title: "Platform admin", version: ADMIN_SERVER_VERSION },
    instructions: ADMIN_INSTRUCTIONS,
    capabilities: { tools: {} },
  }
}

/** Code de l'argument `ctx` s'il en a la forme, sinon `null` : il regroupe au journal les appels refusés. */
function ctxOfArgs(args: Record<string, unknown>): string | null {
  const code = typeof args.ctx === "string" ? args.ctx.trim().toUpperCase() : ""
  return CTX_PATTERN.test(code) ? code : null
}

/**
 * Refus nommé tel quel, panne décrite par son service comprise (session non ouverte, AC6 ; responsable
 * non posé, AC20) ; une panne sans description, ou qui n'est pas une `PlatformError`, devient la
 * consigne de réessayer.
 */
function failureOf(error: unknown): { code: PlatformErrorCode; message: string } {
  if (isPlatformError(error) && error.message !== BARE_INTERNAL) return { code: error.code, message: error.message }
  if (!isPlatformError(error)) console.error("[platform] mcp-admin: tools/call failed", error)
  return { code: "internal", message: INTERNAL }
}

type Call = { name: string; args: Record<string, unknown>; size: number }

/** Ce que l'appel établit pour ses lignes : la signature du client, et l'ouverture de sa ligne « commencé » (`journal-started.ts`). */
type CallSession = { host: string | null; begin: (ctx: string) => Promise<void> }

/**
 * Gardes dans l'ordre, après la forme (`runAdminCall`) : outil, taille, `ctx` (sauf `admin_context`, qui l'émet), table de l'outil ; puis
 * l'opération, ou l'outil de l'hôte. `session.host` : la signature du client (P6), celle du dernier `initialize` pour un code
 * émis, celle de l'ancrage pour un code reçu ; posée dès la garde passée, un refus la garde.
 */
async function serve(deps: AdminServerDeps, call: Call, trace: OpTrace, session: CallSession): Promise<{ output: AdminOutput; issued: string | null }> {
  const key = adminToolKey(call.name)
  // Un outil de l'hôte ne porte jamais le nom d'un outil du paquet (`checkHostTools`).
  const hostTool = key ? undefined : deps.hostTools?.find((tool) => tool.name === call.name)
  if (!key && !hostTool) throw new PlatformError("not_found", `Unknown tool ${clip(call.name, MAX_NAME_CHARS)}. The tools of this server all start with admin_.`)
  if (call.size > MAX_ARGS_CHARS) throw new PlatformError("too_large", `Arguments too large (${call.size} characters, max ${MAX_ARGS_CHARS}).`)
  if (key === "admin_context") {
    const code = newCtxCode()
    session.host = await lastHostSignature(deps.db, deps.caller, deps.userAgent)
    const output = await runAdminOp(key, CONTEXT_OPS, call.args, { deps, ctx: code, trace, defaultOp: "ctx" })
    return { output, issued: code }
  }
  const ctx = await requireAdminCtx(deps.db, deps.caller, call.args.ctx)
  session.host = ctx.host
  const begin = () => session.begin(ctx.code)
  if (hostTool) return { output: await runHostTool(hostTool, call.args, { deps, ctx: ctx.code, trace, begin }), issued: null }
  // Impossible : sans clé, l'outil de l'hôte a été servi ou refusé plus haut ; gardé pour que le type ne mente pas.
  if (!key) throw new PlatformError("internal", BARE_INTERNAL)
  const table = TABLES[key]
  if (!table) throw new PlatformError("unavailable_in_v1", "Not available yet in this version.")
  return { output: await runAdminOp(key, table, call.args, { deps, ctx: ctx.code, trace, begin }), issued: null }
}

async function runAdminCall(deps: AdminServerDeps, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const started = Date.now()
  // La forme d'abord : sérialiser une imbrication sans borne épuiserait la pile avant toute garde. Refusée, la ligne de
  // journal ne porte pas les arguments, ni leur taille.
  const misshapen = jsonShapeRefusal(args, "Arguments")
  const opened = misshapen
    ? { ...adminJournalEntry(deps.caller, { method: "tools/call", params: {}, userAgent: deps.userAgent }), args_chars: null }
    : adminJournalEntry(deps.caller, { method: "tools/call", params: args, userAgent: deps.userAgent })
  const op = typeof args.op === "string" ? opNamed(args.op, opsOf(name, deps.hostTools)) : name === "admin_context" ? "ctx" : null
  const key = adminToolKey(name)
  const host = deps.hostTools?.find((tool) => tool.name === name)
  // `admin_context` n'a pas de `ctx` : sa ligne porte le code qu'il émet, ou aucun.
  const known = key !== null || host !== undefined
  const entry: Marked<AdminJournalEntry> = { ...opened, tool: known ? name : UNREADABLE, op, ctx: name === "admin_context" ? null : ctxOfArgs(args) }
  const trace: OpTrace = { orgId: null, target: null }
  // Ce que garde la ligne d'un appel que rien n'a admis : ses champs déclarés, sans une valeur (`journal-refusal.ts`).
  const declared = key ? Object.keys(ADMIN_INPUTS[key].shape) : host ? ["ctx", ...Object.keys(host.inputSchema.shape)] : []
  const opening = refusalOf(misshapen ? {} : args, declared, op, "op")
  const session: CallSession = {
    host: null,
    begin: async (ctx) => {
      entry.started = await startAdminGesture(deps.db, deps.caller, { ...entry, ctx, org_id: trace.orgId, target: adminTargetNamed(trace.target), host: session.host, args: opening.args })
    },
  }
  const refuse = async (failure: { code: PlatformErrorCode; message: string }) => {
    // Le refus d'une opération sur une organisation passe par sa porte ; sa porte en panne, le refus devient la panne.
    let message = failure.message
    if (trace.orgId) {
      try {
        const gate = await pseudonymizerFor(deps.db, trace.orgId)
        if (gate) message = gate.text(message)
      } catch {
        message = "Internal error."
      }
    }
    const result = formatError(message)
    // Refusée avant l'admission de son entrée, ou pour une valeur, la ligne est construite, sans rien de l'entrée (`journal-refusal.ts`).
    const refusal = builtRefusal(trace.admitted ? admittedAs(opening, "tool") : opening, failure.code)
    const kept = refusal
      ? { args: markedRefusal(refusal.args, trace.admitted ? "after" : "before"), error: journalError(failure.code, refusalMessage(refusal, failure)) }
      : { args: markedRefusal(entry.args, "kept"), error: journalError(failure.code, failure.message) }
    const fields = { org_id: trace.orgId, target: refusal ? adminTargetNamed(trace.target) : trace.target, host: session.host, is_error: true, ...kept }
    deps.journal.push({ ...entry, ...fields, result_chars: result.content[0].text.length, duration_ms: Date.now() - started })
    return result
  }

  let served: { output: AdminOutput; issued: string | null }
  let shown: AdminOutput
  try {
    if (misshapen) throw misshapen
    served = await serve(deps, { name, args, size: opened.args_chars ?? 0 }, trace, session)
    // Une opération sur une organisation : ce qu'elle sert passe par la porte de cette organisation (pseudonymisation).
    const orgId = served.output.orgId ?? trace.orgId
    shown = gatedOutput(orgId ? await pseudonymizerFor(deps.db, orgId) : null, served.output)
  } catch (error) {
    return refuse(failureOf(error))
  }
  const { output, issued } = served
  const result = formatResult(shown, isTwoStep)
  const done: AdminJournalEntry = {
    ...entry,
    host: session.host,
    org_id: output.orgId ?? trace.orgId,
    target: output.target ?? trace.target,
    result_chars: result.content[0].text.length,
    duration_ms: Date.now() - started,
  }
  if (!issued) {
    deps.journal.push(done)
    return result
  }
  // L'ancrage du code, écrit et attendu avant la réponse (AC6, N5) : sans lui, aucun code n'est servi.
  try {
    await openAdminSession(deps.db, deps.caller, { ...done, ctx: issued })
  } catch (error) {
    return refuse(failureOf(error))
  }
  return result
}

export function installAdmin(server: McpServer, deps: AdminServerDeps): void {
  server.server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    const started = Date.now()
    const tools = buildAdminTools({ orgCreation: deps.orgCreation !== undefined, hostTools: deps.hostTools })
    const entry = adminJournalEntry(deps.caller, { method: "tools/list", params: request.params ?? {}, userAgent: deps.userAgent })
    deps.journal.push({ ...entry, result_chars: JSON.stringify(tools).length, duration_ms: Date.now() - started })
    return { tools }
  })

  server.server.setRequestHandler(CallToolRequestSchema, (request) => {
    const call = runAdminCall(deps, request.params.name, request.params.arguments ?? {})
    return deps.follow ? deps.follow(call) : call
  })
}
