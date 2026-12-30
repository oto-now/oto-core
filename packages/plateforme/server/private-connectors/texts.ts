// Ce que les deux portes d'un connecteur privé disent de lui (`connecteurs-prives.md` § Administration et § Rédaction par
// l'assistant) : sa ligne, sa définition servie par parties, ses problèmes, ce qu'un enregistrement changerait et ce qu'il
// a fait. Lu par `admin_connector` (MCP d'administration) et par `private_api.*` (derrière `call`), qui rendent ainsi le
// même texte ; aucun droit ne se décide ici. Une définition va jusqu'à 256 Ko : elle se sert en JSON compact, entière si
// elle tient sous le plafond de 45 000 caractères, sinon par parties (le connecteur, puis chaque fonction).
import { isDeepStrictEqual } from "node:util"
import type { PlatformDb } from "../db"
import { boundedList, listLines, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { fitsPage, fittedPage, type PagePiece } from "../journal-model"
import { isJsonObject } from "../json"
import { MAX_RESULT_CHARS, serializedLength } from "../tool-output"
import { boundAddresses, isConsentBinding, type BoundRole } from "./binding"
import { secretOrigin } from "./served"
import { readPrivateConnector, type OriginChange, type PrivateConnectorCheck, type PrivateConnectorOutcome, type PrivateConnectorView } from "./service"
import type { PrivateConnectorProblem } from "./validation"

/** Un texte et ses données, tels qu'une porte les sert. */
export type ConnectorText = { text: string; data: Record<string, unknown> }

/** Au plus, les problèmes d'un refus montrés. */
const PROBLEMS_SHOWN = 50

const problemLine = (problem: PrivateConnectorProblem) =>
  `- ${problem.code}${problem.rule ? ` (${problem.rule})` : ""}${problem.path ? ` at ${problem.path}` : ""}: ${problem.message}`

const problemLines = (problems: readonly PrivateConnectorProblem[]) => listLines(problems, problemLine, { max: PROBLEMS_SHOWN })

/** La ligne d'un connecteur privé : espace, libellé, version servie, fonctions, ou retiré. */
function viewLine(view: PrivateConnectorView): string {
  const state = view.removedAt ? `removed on ${view.removedAt}` : `served since ${view.savedAt}`
  return `${view.namespace} (${view.label}): version ${view.version}, ${view.functions} function${view.functions === 1 ? "" : "s"}, ${state}`
}

/** Un connecteur privé dans les données d'une réponse, sans sa définition. */
export const summaryOf = (view: PrivateConnectorView) => ({ ...view, document: undefined })

/** La cible d'une écriture au journal : l'espace et la version servie après elle. */
export const targetOfView = (view: PrivateConnectorView) => `private_connector:${view.namespace} v${view.version}`

/** Les connecteurs privés d'une organisation, une ligne chacun. */
export function connectorsText(org: string, views: readonly PrivateConnectorView[]): ConnectorText {
  const text = views.length === 0 ? `${org} has no private connector.` : [`Private connectors of ${org}:`, ...listLines(views, viewLine)].join("\n")
  return { text, data: { private_connectors: views.map(summaryOf) } }
}

/** La suite d'une définition servie par parties : sa version, puis la partie d'où reprendre (0 : le connecteur). */
const CURSOR = /^v([1-9]\d{0,8}):([1-9]\d{0,3})$/

/** La version et la partie d'un curseur ; un curseur mal formé ou d'une autre version est refusé. */
function cursorOf(cursor: string, version: number | undefined, reader: string): { version: number; part: number } {
  const match = CURSOR.exec(cursor)
  if (!match) throw new PlatformError("invalid_arguments", `cursor is not a next_cursor of ${reader}: call again without it.`)
  const at = { version: Number(match[1]), part: Number(match[2]) }
  if (version !== undefined && version !== at.version) {
    throw new PlatformError("invalid_arguments", `cursor continues version ${at.version}, not ${version}: pass the cursor alone.`)
  }
  return at
}

/** Au plus, une partie servie sur une page, sérialisée comme le plafond se mesure : de quoi laisser la tête et la suite. */
const MAX_PART_CHARS = MAX_RESULT_CHARS - 5_000

const functionsOf = (document: Record<string, unknown>): unknown[] => (Array.isArray(document.functions) ? document.functions : [])
const functionName = (fn: unknown): string | null => (isJsonObject(fn) && typeof fn.name === "string" ? fn.name : null)

/** Les parties d'une définition, en JSON compact : le connecteur, puis chaque fonction. */
function partsOf(document: Record<string, unknown>, margin: number): PagePiece[] {
  const parts: [string, string | null, unknown][] = [
    ["connector", null, document.connector],
    ...functionsOf(document).map((fn, i): [string, string | null, unknown] => [`functions[${i}]`, functionName(fn), fn]),
  ]
  return parts.map(([part, name, value]) => {
    const json = JSON.stringify(value) ?? "null"
    // Une partie plus grande qu'une page ne se coupe pas en silence : sa taille est dite, sans son contenu.
    const line = serializedLength(json) > MAX_PART_CHARS - margin ? `${part}: ${json.length} characters, more than one page holds; not shown` : `${part}: ${json}`
    return { lines: [line], data: { part, ...(name ? { name } : {}) } }
  })
}

/**
 * Un connecteur privé, ses versions, et la définition servie ou d'une version : entière si elle tient, sinon par parties.
 * `reader` : le nom que la porte donne à cette lecture, cité pour lire la suite, et la marge qu'elle ajoute autour.
 */
export async function definitionText(
  db: PlatformDb,
  identity: Identity,
  asked: { namespace: string; version?: number; cursor?: string },
  reader: { name: string; margin?: number },
): Promise<ConnectorText> {
  const { namespace } = asked
  const at = asked.cursor === undefined ? null : cursorOf(asked.cursor, asked.version, reader.name)
  const version = at?.version ?? asked.version
  const detail = await readPrivateConnector(db, identity, namespace, version)
  const shown = version ?? detail.version
  const { document, ...summary } = detail
  const head = [
    viewLine(detail),
    "Versions:",
    ...listLines(detail.versions, (item) => `- ${item.version}, saved ${item.savedAt}${item.restoredFrom ? `, back to version ${item.restoredFrom}` : ""}${item.purgedAt ? `, purged on ${item.purgedAt}` : ""}`),
  ]
  if (!at) {
    // Entière si elle tient ; ses données gardent le document s'il y tient aussi.
    const text = [...head, `Definition of version ${shown} (compact JSON):`, JSON.stringify(document)].join("\n")
    const whole = [{ private_connector: detail }, { private_connector: summary }].find((data) => fitsPage({ text, data }, [], reader.margin))
    if (whole) return { text, data: whole }
  }
  const parts = partsOf(document, reader.margin ?? 0)
  const from = at?.part ?? 0
  if (from >= parts.length) throw new PlatformError("invalid_arguments", "cursor is past the end of the definition: call again without it.")
  const page = fittedPage(
    {
      head: from === 0 ? [...head, `Definition of version ${shown}, in ${parts.length} parts (the connector, then each function), compact JSON:`] : [`Definition of version ${shown} of ${namespace}, from part ${from + 1} of ${parts.length}:`],
      tail: [],
      data: { private_connector: summary },
      items: "parts",
      nextActions: [],
      cursorFor: (count) => (from + count < parts.length ? `v${shown}:${from + count}` : null),
      continueLine: (cursor) => `next_cursor: ${cursor} (call ${reader.name} again with cursor to read the next parts)`,
      margin: reader.margin,
    },
    parts.slice(from),
  )
  return { text: page.text, data: page.data }
}

/** Le refus d'une définition au contrôle à blanc : tous ses problèmes, rien d'enregistré. */
export function refusedCheckText(problems: readonly PrivateConnectorProblem[]): ConnectorText {
  const head = `The definition is refused (${problems.length} problem${problems.length === 1 ? "" : "s"}); nothing was saved. Fix them all, then call again.`
  return { text: [head, ...problemLines(problems)].join("\n"), data: { problems } }
}

const ROLE_WORDS: Record<BoundRole, string> = { token: "token endpoint", authorize: "sign-in page", api: "API", identity: "identity" }

/** Les adresses d'une liaison, en clair ; celles d'un consentement avec leur rôle, jamais la forme gardée en base. */
const addressWords = (binding: string): string => {
  const addresses = boundAddresses(binding)
  if (!isConsentBinding(binding)) return addresses.map(({ origin }) => origin).join(" ")
  return addresses.map(({ role, origin }) => `${role ? ROLE_WORDS[role] : "address"} ${origin}`).join(", ")
}

/**
 * L'étape qu'attend un connecteur privé à consentement dont l'application OAuth ne servira pas : un administrateur la pose
 * à l'écran seulement. Rien pour une application déjà posée pour ces adresses, ni pour un connecteur à clé (`null`).
 */
function applicationStep(application: PrivateConnectorCheck["application"]): string[] {
  if (application === null || application === "ready") return []
  const again = application === "stale" ? " again" : ""
  return [
    `Before anyone connects, an administrator of the organisation must register its OAuth application${again} in the Connectors screen, which shows the return address to declare; its client secret never goes in a definition nor in a conversation.`,
  ]
}

/**
 * Ce que change une nouvelle origine, avant l'accord : les comptes dont la clé, posée pour l'ancienne, sera refusée jusqu'à
 * sa nouvelle saisie ; pour un consentement, les comptes à reconnecter ; au passage d'un mode à l'autre, les comptes qui ne
 * serviront plus. L'application OAuth à enregistrer se dit à part (`applicationStep`).
 */
function originLine({ from, to, accounts, mode }: OriginChange): string {
  const count = `${accounts} account${accounts === 1 ? "" : "s"}`
  const [was, is] = [addressWords(from), addressWords(to)]
  if (mode?.to === "consent") {
    const kept = accounts === 0 ? "no account holds a key" : `${count} connected by a key will no longer serve (kept, they serve again if this version is taken back, except one its owner connects again under the same name: its key is replaced)`
    return `The connector changes from a key (${was}) to each person's own sign-in (${is}): ${kept}, and each person connects their own account.`
  }
  if (mode) return `The connector changes from each person's own sign-in (${was}) to a key (${is}): ${accounts === 0 ? "no account is connected" : `${count} connected by a sign-in will no longer serve`}, and a key must be set in the Connectors screen.`
  if (isConsentBinding(to)) {
    return `The addresses change from ${was} to ${is}: a sign-in only serves the addresses it was given for, so ${accounts === 0 ? "no account is touched" : `${count} must be connected again`}.`
  }
  const touched = accounts === 0 ? "no account holds a key set for it" : `${count} will be refused until their key is set again`
  return `The address changes from ${was} to ${is}: a key is only sent to the address it was set for, so ${touched}.`
}

/** L'adresse du jeton qui change sous le même hôte : rien n'est à ressaisir, donc rien d'autre ne la montrerait. */
const tokenAddressLine = ({ from, to }: NonNullable<PrivateConnectorCheck["tokenAddress"]>): string =>
  `The token address changes on the same host, from ${from} to ${to}: nothing is asked again, so the client secret and the refresh tokens go to the new address at once. Check it with whoever runs this service.`

/** Ce qu'une définition acceptée change aux comptes et à l'application, avant l'accord : ses lignes et ses données. */
const consequencesOf = ({ origin, application, tokenAddress }: PrivateConnectorCheck) => ({
  lines: [...(origin ? [originLine(origin)] : []), ...(tokenAddress ? [tokenAddressLine(tokenAddress)] : []), ...applicationStep(application)],
  data: { ...(origin ? { origin } : {}), ...(tokenAddress ? { token_address: tokenAddress } : {}), ...(application ? { application } : {}) },
})

/** Les fonctions ajoutées, retirées et changées d'une définition à l'autre, par leur nom, et les champs changés du connecteur. */
export function changesOf(served: Record<string, unknown>, next: Record<string, unknown>) {
  const byName = (document: Record<string, unknown>) => new Map(functionsOf(document).map((fn) => [functionName(fn) ?? "?", fn]))
  const [before, after] = [byName(served), byName(next)]
  const [was, is] = [served.connector, next.connector].map((part) => (isJsonObject(part) ? part : {}))
  return {
    added: [...after.keys()].filter((name) => !before.has(name)),
    removed: [...before.keys()].filter((name) => !after.has(name)),
    changed: [...after.keys()].filter((name) => before.has(name) && !isDeepStrictEqual(before.get(name), after.get(name))),
    connector: [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((key) => !isDeepStrictEqual(was[key], is[key])),
  }
}

/**
 * Ce qu'un enregistrement accepté changerait, avant l'accord : la version servie, puis les fonctions ajoutées, retirées et
 * changées. Une définition remplace la précédente en entier : une fonction oubliée se lit ici, avant de cesser d'être servie.
 */
export function aboutToSaveText(org: string, checked: PrivateConnectorCheck, document: Record<string, unknown>): ConnectorText {
  const { current } = checked
  const consequences = consequencesOf(checked)
  if (!current) {
    // L'adresse où partiront les clés se dit avant l'accord : à la création, rien d'autre ne la montrerait.
    const target = secretOrigin(document)
    const consent = isConsentBinding(target)
    const functions = functionsOf(document)
    const engaging = functions.filter((fn) => isJsonObject(fn) && fn.class === "sensitive")
    const named = (list: unknown[]) => boundedList(list.map((fn) => functionName(fn) ?? "?")) || "none"
    const text = [
      `The definition is valid. About to create the private connector ${checked.namespace} in ${org}, served at once; ${consent ? "each person then connects their own account" : "its members then set its keys in the Connectors screen"}.`,
      ...consequences.lines,
      `${consent ? "Its addresses:" : "Its keys will be sent to"} ${addressWords(target) || "no address"}. Functions (${functions.length}): ${named(functions)}. Asking for confirmation: ${named(engaging)}.`,
    ].join("\n")
    return { text, data: { problems: [], namespace: checked.namespace, address: addressWords(target), functions: functions.map(functionName), ...consequences.data } }
  }
  const changes = changesOf(current.document, document)
  const named = (names: string[]) => boundedList(names) || "none"
  const text = [
    `The definition is valid. About to save a new version of ${checked.namespace} (served: version ${current.version}${current.removedAt ? ", removed" : ""}); it will be served to ${org} at once.`,
    `Functions: ${current.functions} in version ${current.version}, ${functionsOf(document).length} in this definition. Added: ${named(changes.added)}. Removed: ${named(changes.removed)}. Changed: ${named(changes.changed)}. Changed in the connector itself: ${named(changes.connector)}.`,
    ...consequences.lines,
  ].join("\n")
  return { text, data: { problems: [], namespace: checked.namespace, changes, ...consequences.data } }
}

/** Ce que reprendre une version passée changerait, avant l'accord : la version servie, puis les comptes et l'application, comme un enregistrement. */
export function aboutToRestoreText(checked: PrivateConnectorCheck, served: PrivateConnectorView, version: number): ConnectorText {
  const { lines, data } = consequencesOf(checked)
  const head = `About to serve again version ${version} of ${served.namespace} as a new version (served: version ${served.version}${served.removedAt ? ", removed" : ""}); it is checked again first.`
  return { text: [head, ...lines].join("\n"), data: { namespace: served.namespace, version, ...data } }
}

/** Le texte d'une écriture faite, refusée, ou sans effet. */
export function outcomeText(org: string, outcome: PrivateConnectorOutcome, done: string): ConnectorText {
  if (outcome.kind === "refused") {
    const kept = outcome.current && !outcome.current.removedAt ? `version ${outcome.current.version} stays served` : "nothing is served under this namespace"
    const text = [`Refused: nothing was saved, ${kept}. Problems:`, ...problemLines(outcome.problems)].join("\n")
    return { text, data: { outcome: "refused", problems: outcome.problems } }
  }
  const text =
    outcome.kind === "saved"
      ? `${done}: ${outcome.view.namespace} of ${org} is served at version ${outcome.view.version}.`
      : `${outcome.view.namespace} of ${org} already serves this definition (version ${outcome.view.version}): nothing changed.`
  return { text, data: { outcome: outcome.kind, private_connector: summaryOf(outcome.view) } }
}
