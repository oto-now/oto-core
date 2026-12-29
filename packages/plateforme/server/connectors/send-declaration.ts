// La déclaration des plafonds d'envoi (`connecteurs-et-comptes.md` § Plafonds d'envoi) : ce que le connecteur en dit
// (`sendLimits`, `send` ou `sends` de chaque fonction sensible), ce que l'hôte en change au démarrage, et leurs contrôles. Lu par
// `declaration.ts` ; sans lui, un plafond mal écrit laisserait partir des envois sans borne.
import { CatalogRegistrationError } from "../catalog/erp"
import { isJsonObject } from "../json"
import type { ConnectorDefinition, ConnectorFunctionDefinition, ConnectorSendLimit, ConnectorSendLimits } from "./definition"

/** Ce que l'hôte change des plafonds d'un connecteur : chaque valeur donnée remplace la sienne. */
export type HostSendLimits = { readonly intervalMs?: number; readonly kinds?: { readonly [kind: string]: Partial<ConnectorSendLimit> } }

const KIND = /^[a-z][a-z0-9_]{0,39}$/
const MESSAGE_PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/
const COUNT_MAX = 10_000
const INTERVAL_MAX_MS = 3_600_000
const AFTER_LINK_MAX_MS = 30 * 24 * 3_600_000

const integerIn = (value: unknown, min: number, max: number): boolean => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
const unknownKey = (value: object, known: readonly string[]): string | undefined => Object.keys(value).find((key) => !known.includes(key))

/** Le problème des valeurs données pour une sorte ; `complete` : `perDay` est exigé. */
function limitProblem(head: string, limit: unknown, complete: boolean): string | null {
  if (!isJsonObject(limit)) return `${head} must be an object {perDay, perTargetPerDay?, afterLinkMs?}.`
  const unknown = unknownKey(limit, ["perDay", "perTargetPerDay", "afterLinkMs"])
  if (unknown !== undefined) return `${head}: unknown key ${unknown}.`
  if ((complete || limit.perDay !== undefined) && !integerIn(limit.perDay, 0, COUNT_MAX)) return `${head}: perDay must be an integer from 0 to ${COUNT_MAX}.`
  if (limit.perTargetPerDay !== undefined && !integerIn(limit.perTargetPerDay, 1, COUNT_MAX)) return `${head}: perTargetPerDay must be an integer from 1 to ${COUNT_MAX}.`
  if (limit.afterLinkMs !== undefined && !integerIn(limit.afterLinkMs, 0, AFTER_LINK_MAX_MS)) return `${head}: afterLinkMs must be an integer from 0 to ${AFTER_LINK_MAX_MS}.`
  return null
}

/** Le problème de plafonds, du connecteur (`complete`) ou de l'hôte ; `kinds` : les sortes que nomment ses fonctions. */
function limitsProblem(head: string, limits: unknown, kinds: ReadonlySet<string>, complete: boolean): string | null {
  if (!isJsonObject(limits)) return `${head} must be an object {intervalMs?, kinds}.`
  const unknown = unknownKey(limits, ["intervalMs", "kinds"])
  if (unknown !== undefined) return `${head}: unknown key ${unknown}.`
  if (limits.intervalMs !== undefined && !integerIn(limits.intervalMs, 0, INTERVAL_MAX_MS)) return `${head}: intervalMs must be an integer from 0 to ${INTERVAL_MAX_MS}.`
  const given = limits.kinds ?? {}
  if (!isJsonObject(given)) return `${head}: kinds must be an object, one entry per kind of send.`
  for (const [kind, limit] of Object.entries(given)) {
    const problem = kinds.has(kind) ? limitProblem(`${head}.kinds.${kind}`, limit, complete) : `${head}: no function sends the kind ${JSON.stringify(kind)}.`
    if (problem) return problem
  }
  const missing = complete ? [...kinds].find((kind) => !Object.hasOwn(given, kind)) : undefined
  return missing === undefined ? null : `${head}: the kind ${missing} has no limit: give its perDay, in the connector or in the host's sendLimits.`
}

/** Les sortes d'envoi que nomment les fonctions d'une définition que rien n'a encore contrôlée. */
const kindsOf = (definition: ConnectorDefinition): Set<string> =>
  new Set((Array.isArray(definition.functions) ? definition.functions : []).flatMap((fn: Partial<ConnectorFunctionDefinition> | null) => (typeof fn?.send?.kind === "string" ? [fn.send.kind] : [])))

/**
 * Le problème des plafonds d'un connecteur, l'hôte compris ; `null` : aucun. Ils vont avec un compte hébergé
 * (`accountIdentity`), partageable ou non : les envois se comptent au compte du tiers, quelle que soit la personne qui envoie.
 */
export function sendLimitsProblem(definition: ConnectorDefinition): string | null {
  const kinds = kindsOf(definition)
  const head = `${definition.name}: sendLimits`
  if (kinds.size === 0) return definition.sendLimits === undefined ? null : `${head} needs at least one function with send.`
  if (definition.accountIdentity === undefined) return `${definition.name}: send needs accountIdentity: sends are counted per hosted account.`
  return limitsProblem(head, definition.sendLimits ?? {}, kinds, true)
}

/**
 * Le problème de la marque `sends`, ou de son absence ; `null` : aucun. Sur un connecteur hébergé qui porte `sendLimits`, ou
 * dont les comptes ne se partagent jamais, une fonction sensible sans marque est refusée : un envoi oublié partirait sans
 * plafond. Avec un compte hébergé, un envoi s'y déclare par `send`, plafonné ; `sends: true` y contournerait les plafonds.
 */
function sendsProblem(definition: ConnectorDefinition, fn: ConnectorFunctionDefinition): string | null {
  const sends: unknown = fn.sends
  const neverShared = definition.accountsNeverShared === true
  const limited = definition.accountIdentity !== undefined && (neverShared || definition.sendLimits !== undefined)
  const asked = limited ? "send: {kind, target} with its limits" : "sends: true"
  if (sends === undefined) {
    if (!(neverShared || limited) || fn.class !== "sensitive" || fn.send !== undefined) return null
    return `${fn.name}: ${neverShared ? `the accounts of ${definition.name} are never shared` : `${definition.name} has sendLimits`}, so each sensitive function says whether it sends: ${asked} if it sends something to someone, or sends: false if it sends nothing to anyone.`
  }
  if (typeof sends !== "boolean") return `${fn.name}: sends is true or false.`
  if (fn.send !== undefined) return `${fn.name}: sends does not go with send, which already says that the function sends: drop sends.`
  if (fn.class !== "sensitive") return `${fn.name}: sends is for a sensitive function: a send is confirmed, and any other function sends nothing.`
  return sends && limited ? `${fn.name}: sends: true has no limits: a hosted account ${neverShared ? "that is never shared" : "with sendLimits"} needs ${asked}.` : null
}

/** Le problème de l'envoi d'une fonction ; `null` : aucun, ou une fonction qui n'envoie pas. */
export function functionSendProblem(definition: ConnectorDefinition, fn: ConnectorFunctionDefinition): string | null {
  const marked = sendsProblem(definition, fn)
  if (marked) return marked
  const send: unknown = fn.send
  if (send === undefined) return null
  const head = `${fn.name}: send`
  if (!isJsonObject(send) || unknownKey(send, ["kind", "target", "messageId"]) !== undefined) return `${head} must be {kind, target?, messageId?}.`
  if (typeof send.kind !== "string" || !KIND.test(send.kind)) return `${head}.kind must be lowercase ASCII letters, digits and _, starting with a letter, 40 characters at most.`
  if (send.messageId !== undefined && (typeof send.messageId !== "string" || !MESSAGE_PATH.test(send.messageId))) return `${head}.messageId must be a dotted path in the answer, like data.id.`
  if (fn.class !== "sensitive") return `${head} needs a sensitive function: a send is confirmed.`
  if (fn.pagination !== undefined || fn.background !== undefined) return `${head} does not go with pagination nor background: one call is one send.`
  if (send.target === undefined) {
    const perTarget = definition.sendLimits?.kinds[send.kind]?.perTargetPerDay
    return perTarget === undefined ? null : `${head}.target is missing: the kind ${send.kind} has a limit per recipient (perTargetPerDay, in the connector or in the host's sendLimits), which needs the argument that names the recipient.`
  }
  const properties = isJsonObject(fn.schema.properties) ? fn.schema.properties : {}
  const target = typeof send.target === "string" && Object.hasOwn(properties, send.target) ? properties[send.target] : undefined
  const required = Array.isArray(fn.schema.required) && fn.schema.required.includes(send.target)
  return isJsonObject(target) && target.type === "string" && required ? null : `${head}.target ${JSON.stringify(send.target)} must be a required text argument.`
}

/** Les définitions, chacune avec les plafonds que l'hôte change ; le tout se contrôle ensuite (`sendLimitsProblem`). */
export function withHostSendLimits(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, HostSendLimits>> = {}): readonly ConnectorDefinition[] {
  for (const [name, limits] of Object.entries(given)) {
    const kinds = kindsOf(definitions.find((candidate) => candidate.name === name) ?? ({} as ConnectorDefinition))
    const problem = kinds.size === 0 ? `Send limits for ${name}: no connector of this name that sends is declared.` : limitsProblem(`Send limits for ${name}`, limits, kinds, false)
    if (problem) throw new CatalogRegistrationError(problem)
  }
  return definitions.map((definition) => (Object.hasOwn(given, definition.name) ? { ...definition, sendLimits: merged(definition.sendLimits, given[definition.name]) } : definition))
}

function merged(own: ConnectorSendLimits | undefined, host: HostSendLimits): ConnectorSendLimits {
  const kinds = Object.entries(host.kinds ?? {}).map(([kind, limit]) => [kind, { ...own?.kinds?.[kind], ...limit }])
  return { ...own, ...(host.intervalMs === undefined ? {} : { intervalMs: host.intervalMs }), kinds: { ...own?.kinds, ...Object.fromEntries(kinds) } }
}
