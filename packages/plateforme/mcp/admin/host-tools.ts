// Outils d'administration de l'hôte : l'application qui monte le paquet ajoute au MCP admin ses propres outils
// `admin_<objet>` (un réglage qui vit chez elle, un fournisseur qu'elle seule connaît), sans que le paquet sache ce
// qu'ils font. Ils passent par la même porte que les huit outils du paquet (`server.ts`) : équipe plateforme, bornes de
// forme, garde `ctx`, refus nommés, journal admin, porte de pseudonymisation de l'organisation touchée. Sans ce
// module, un hôte n'avait que le choix d'un second MCP d'administration, hors du journal et de la garde.
import type * as z from "zod/v4"
import { resolveAdminOrg, type StaffCaller } from "../../server/admin/context"
import { isPlatformError, issuesText, PlatformError } from "../../server/errors"
import type { IdentityOrg } from "../../server/identity"
import { clip } from "../../server/journal"
import { MAX_NAME_CHARS, type AdminDeps, type AdminOutput, type Begin, type OpTrace } from "./ops"
import { ADMIN_PREREQUISITE, ADMIN_TOOL_KEYS } from "./tools"

/** Ce que reçoit `run`, après la garde de l'équipe plateforme et celle du code de session. */
export type AdminHostToolContext = {
  /** Le membre de l'équipe plateforme qui appelle, relu à chaque requête (`requireStaff`). */
  caller: { userId: string; email: string }
  /** L'origine du MCP admin appelé (`https://cell.example.com`), derrière un proxy compris. */
  origin: string
  /** Le code de la session admin (`admin_context`) passé en `ctx`. */
  session: string
  /**
   * L'organisation de ce slug, si l'appelant y a un accès plateforme en cours ou en est membre, sinon `not_found`, le
   * refus d'`admin_org get` ; la ligne de journal de l'appel la porte, et le résultat passe par sa pseudonymisation.
   */
  resolveOrg(slug: string): Promise<IdentityOrg>
}

/** Un texte, servi tel quel ; ou un objet JSON, servi en texte indenté et en champs de `structuredContent`. */
export type AdminHostToolResult = string | Record<string, unknown>

export type AdminHostTool<S extends z.ZodObject = z.ZodObject> = {
  /** `admin_<objet>`, minuscules ASCII, chiffres et `_`, 64 caractères au plus ; jamais le nom d'un outil du paquet. */
  name: string
  /** Libellé montré par l'assistant, après « Platform admin: » ; le nom sinon. */
  title?: string
  /** En anglais, l'essentiel dans la première phrase ; servie après la phrase du prérequis `ctx`. */
  description: string
  /** Schéma plat des arguments, sans `ctx`, que le paquet ajoute et vérifie. */
  inputSchema: S
  /** `readOnlyHint` : `false` par défaut ; l'appel est alors un geste, journalisé avant de partir. */
  readOnly?: boolean
  /** `openWorldHint` : `true` par défaut, le paquet ne sachant pas si l'outil sort de la plateforme. */
  openWorld?: boolean
  run(args: z.output<S>, context: AdminHostToolContext): AdminHostToolResult | Promise<AdminHostToolResult>
}

/** Un outil d'hôte, ses arguments typés par son schéma. */
export function defineAdminHostTool<S extends z.ZodObject>(tool: AdminHostTool<S>): AdminHostTool {
  return tool
}

const NAME = /^admin_[a-z0-9_]+$/
const NAME_MAX = 64
/** Une description servie tient sous 1 000 caractères (mcp-patterns.md § 3), prérequis compris. */
const DESCRIPTION_MAX = 1000 - ADMIN_PREREQUISITE.length - 1
const PACKAGE_TOOLS: readonly string[] = ADMIN_TOOL_KEYS

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Le défaut d'un outil d'hôte, ou `null` ; `names` : les noms déjà déclarés avant lui. */
function toolProblem(tool: unknown, names: ReadonlySet<string>): string | null {
  if (!isObject(tool)) return "must be an object."
  const { name, title, description, inputSchema, readOnly, openWorld, run } = tool
  if (typeof name !== "string" || name.length > NAME_MAX || !NAME.test(name)) {
    return `invalid name ${JSON.stringify(clip(String(name), MAX_NAME_CHARS))}: expected admin_<name> in lowercase ASCII letters, digits and _, ${NAME_MAX} characters at most.`
  }
  if (PACKAGE_TOOLS.includes(name)) return `${name} is a tool of the package (${PACKAGE_TOOLS.join(", ")}). Pick another name.`
  if (names.has(name)) return `${name} is declared twice.`
  if (title !== undefined && (typeof title !== "string" || !title.trim())) return `${name}: title must be a non-empty string.`
  if (typeof description !== "string" || !description.trim() || description.length > DESCRIPTION_MAX) {
    return `${name}: description must be 1 to ${DESCRIPTION_MAX} characters.`
  }
  // Ni `instanceof` : le Zod de l'hôte peut être un autre exemplaire que celui du paquet.
  if (!isObject(inputSchema) || !isObject(inputSchema.shape) || typeof inputSchema.safeParse !== "function") {
    return `${name}: inputSchema must be a Zod object (z.object).`
  }
  if (Object.hasOwn(inputSchema.shape, "ctx")) return `${name}: inputSchema must not declare ctx; the package adds and checks it.`
  if (readOnly !== undefined && typeof readOnly !== "boolean") return `${name}: readOnly must be true or false.`
  if (openWorld !== undefined && typeof openWorld !== "boolean") return `${name}: openWorld must be true or false.`
  if (typeof run !== "function") return `${name}: run must be a function.`
  return null
}

/**
 * Les outils d'hôte passés à `handleAdminMcp`, vérifiés avant toute requête : un défaut lève une `Error` qui le nomme,
 * et rien n'est servi, comme `registerHostSurface` refuse une déclaration entière.
 */
export function checkHostTools(tools: unknown): readonly AdminHostTool[] {
  if (!Array.isArray(tools)) throw new Error("handleAdminMcp: hostTools must be an array of admin tools.")
  const names = new Set<string>()
  for (const [index, tool] of tools.entries()) {
    const problem = toolProblem(tool, names)
    if (problem) throw new Error(`handleAdminMcp: hostTools[${index}] ${problem}`)
    names.add(String(tool.name))
  }
  return tools
}

/** Une exception de l'hôte, servie comme une panne sans son message (HN-E09S02-9, comme le point de création). */
function hostFailure(name: string): PlatformError {
  console.error(`[platform] mcp-admin: host tool ${name} failed`)
  return new PlatformError("internal", "Internal error.")
}

/** Les champs validés par le schéma de l'outil : un champ en trop nommé, comme pour une opération du paquet. */
function validated(tool: AdminHostTool, args: Record<string, unknown>): Record<string, unknown> {
  const fields = Object.keys(tool.inputSchema.shape)
  const values = Object.fromEntries(Object.entries(args).filter(([key]) => key !== "ctx"))
  const extra = Object.keys(values).find((key) => !fields.includes(key))
  if (extra !== undefined) {
    throw new PlatformError("invalid_arguments", `Field ${clip(extra, MAX_NAME_CHARS)} is not used by ${tool.name}. Fields: ${fields.join(", ") || "none"}.`)
  }
  const parsed = tool.inputSchema.safeParse(values)
  if (!parsed.success) throw new PlatformError("invalid_arguments", `Invalid arguments for ${tool.name}: ${issuesText(parsed.error.issues)}.`)
  return parsed.data
}

/** Le résultat de l'hôte en sortie d'outil ; une autre valeur, ou un objet qui ne se sérialise pas, est une panne. */
function outputOf(name: string, result: unknown): AdminOutput {
  if (typeof result === "string") return { text: result }
  if (!isObject(result)) throw hostFailure(name)
  try {
    return { text: JSON.stringify(result, null, 2), data: result }
  } catch {
    throw hostFailure(name)
  }
}

/**
 * Un appel d'outil d'hôte, après les gardes communes (forme, taille, `ctx`) : arguments validés, puis `run`. Un refus
 * `PlatformError` passe tel quel ; toute autre exception devient la panne sans message.
 */
export async function runHostTool(
  tool: AdminHostTool,
  args: Record<string, unknown>,
  context: { deps: AdminDeps; ctx: string; trace: OpTrace; begin?: Begin },
): Promise<AdminOutput> {
  const input = validated(tool, args)
  context.trace.admitted = true
  const { db, caller, origin } = context.deps
  const resolveOrg = async (slug: string): Promise<IdentityOrg> => {
    context.trace.target = `org:${clip(String(slug), MAX_NAME_CHARS)}`
    const identity = await resolveAdminOrg(db, caller, String(slug))
    context.trace.orgId = identity.org.id
    return identity.org
  }
  const staff: StaffCaller = { userId: caller.userId, email: caller.email }
  if (tool.readOnly !== true) await context.begin?.()
  let result: unknown
  try {
    result = await tool.run(input, { caller: staff, origin, session: context.ctx, resolveOrg })
  } catch (failure) {
    if (isPlatformError(failure)) throw failure
    throw hostFailure(tool.name)
  }
  return outputOf(tool.name, result)
}
