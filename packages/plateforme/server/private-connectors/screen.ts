// Les gestes de l'écran qui crée et versionne un connecteur privé (`connecteurs-prives.md` § Création à l'écran), tous
// réservés à l'équipe plateforme, lectures et contrôle à blanc compris : le droit se décide ici, avant toute autre chose,
// avant même de juger la forme de ce qui est envoyé. Un enregistrement et un retour passent par `service.ts`, qui rejuge la
// définition entière et relit la version de départ sous le verrou de l'écriture ; leur auteur se lit au journal
// d'administration, sans la définition. Sans ce module, la porte déciderait des droits ou l'écran croirait un contrôle passé.
import type * as z from "zod/v4"
import {
  privateConnectorRestoreSchema,
  privateConnectorSourceSchema,
  privateConnectorWriteSchema,
  type PrivateConnectionMode,
  type PrivateConnectorChanges,
  type PrivateConnectorHost,
  type PrivateConnectorProposal,
  type PrivateConnectorSheet,
  type PrivateConnectorSummary,
  type PrivateConnectorVerdict,
  type PrivateConnectorWrite,
  type PrivateConnectorWritten,
} from "../../schemas/private-connectors"
import { journalStaffWrite } from "../admin/context"
import { connectorConsentRedirectUri } from "../connectors/consent-return"
import type { PlatformDb } from "../db"
import { PlatformError } from "../errors"
import type { Identity } from "../identity"
import { fingerprint } from "../journal"
import { isJsonObject } from "../json"
import { boundAddresses, isConsentBinding } from "./binding"
import { definitionOf } from "./draft"
import { openApiDocument } from "./openapi-source"
import { proposalOf, type ServedDefinition } from "./proposal"
import { secretOrigin } from "./served"
import {
  checkPrivateConnector,
  listPrivateConnectors,
  readPrivateConnector,
  requireBase,
  requireNotPurged,
  requirePlatformTeam,
  restorePrivateConnector,
  savePrivateConnector,
  type PrivateConnectorOutcome,
  type PrivateConnectorView,
} from "./service"
import { changesOf, targetOfView } from "./texts"

type Json = Record<string, unknown>
const TOOL = "private_connector_screen"

const asObject = (value: unknown): Json => (isJsonObject(value) ? value : {})
const textOf = (value: unknown): string => (typeof value === "string" ? value : "")
const functionsOf = (document: Json): Json[] => (Array.isArray(document.functions) ? document.functions.filter(isJsonObject) : [])

/** L'entrée jugée après le droit ; son refus nomme les champs, jamais leur valeur. */
function parsed<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  const fields = [...new Set(result.error.issues.map((issue) => String(issue.path[0] ?? "body")))]
  throw new PlatformError("invalid_arguments", `Invalid ${fields.join(", ")}.`)
}

function modeOf(document: Json): PrivateConnectionMode {
  const { kind } = asObject(asObject(document.connector).auth)
  return kind === "oauth2_user" ? "consent" : kind === "none" ? "none" : "key"
}

const hostsOf = (binding: string): PrivateConnectorHost[] => boundAddresses(binding).map(({ role, origin }) => ({ role, host: new URL(origin).host }))

const summaryOf = ({ key, namespace, label, version, savedAt, removedAt, functions }: PrivateConnectorView): PrivateConnectorSummary => ({ key, namespace, label, version, savedAt, removedAt, functions })

/** Les connecteurs privés de l'organisation, servis ou retirés, pour l'équipe plateforme ; `null` pour toute autre personne. */
export async function platformPrivateConnectors(db: PlatformDb, identity: Identity): Promise<PrivateConnectorSummary[] | null> {
  if (!identity.isStaff) return null
  return (await listPrivateConnectors(db, identity)).map(summaryOf)
}

/** La fiche d'un connecteur : ses fonctions servies et ses versions. */
export async function privateConnectorSheet(db: PlatformDb, identity: Identity, namespace: string): Promise<PrivateConnectorSheet> {
  requirePlatformTeam(identity)
  const detail = await readPrivateConnector(db, identity, namespace)
  const servedFunctions = functionsOf(detail.document).map((fn) => {
    const call = asObject(fn.call)
    return { name: textOf(fn.name), description: textOf(fn.description), class: textOf(fn.class), method: textOf(call.method), path: textOf(call.path) }
  })
  return { ...summaryOf(detail), baseUrl: textOf(asObject(detail.document.connector).base_url), servedFunctions, versions: detail.versions }
}

/** Lit un document et propose un connecteur, ou une nouvelle version de `namespace`. */
export async function proposePrivateConnector(db: PlatformDb, identity: Identity, input: unknown): Promise<PrivateConnectorProposal> {
  requirePlatformTeam(identity)
  const source = parsed(privateConnectorSourceSchema, input)
  const served = source.namespace === undefined ? null : await readPrivateConnector(db, identity, source.namespace)
  return proposalOf(await openApiDocument(source), served, "url" in source ? source.url : null)
}

/** La définition entière d'un brouillon, sur la version servie dont il part ; `conflict` si elle n'est plus la dernière. */
async function draftedDefinition(db: PlatformDb, identity: Identity, { draft, base }: PrivateConnectorWrite): Promise<Json> {
  let served: ServedDefinition | null = null
  if (base !== null) {
    served = await readPrivateConnector(db, identity, draft.namespace)
    requireBase(draft.namespace, served.version, base)
  }
  return definitionOf(draft, served?.document ?? null)
}

/** Le contrôle à blanc d'une définition, dit comme l'écran le montre. */
async function verdictOf(db: PlatformDb, identity: Identity, { document, base, restoring }: { document: Json; base: number | null; restoring: boolean }): Promise<PrivateConnectorVerdict> {
  const { namespace, problems, current, origin, application, tokenAddress } = await checkPrivateConnector(db, identity, document, { restoring })
  if (namespace !== null) requireBase(namespace, current?.version ?? null, base)
  if (problems.length > 0) return { problems, changes: null }
  const functions = functionsOf(document)
  const changes: PrivateConnectorChanges = {
    ...changesOf(current?.document ?? { connector: document.connector, functions: [] }, document),
    functions: functions.length,
    writes: functions.filter((fn) => fn.class !== "read").map((fn) => textOf(fn.name)),
    reads: functions.filter((fn) => fn.class === "read").length,
    mode: modeOf(document),
    hosts: hostsOf(secretOrigin(document)),
    origin: origin && { from: hostsOf(origin.from), to: hostsOf(origin.to), accounts: origin.accounts, modeChanged: origin.mode !== null },
    tokenAddress,
    application,
  }
  return { problems, changes }
}

/** Contrôle un brouillon : tous ses problèmes, ou ce que son enregistrement changerait ; rien n'est écrit. */
export async function checkDraft(db: PlatformDb, identity: Identity, input: unknown): Promise<PrivateConnectorVerdict> {
  requirePlatformTeam(identity)
  const write = parsed(privateConnectorWriteSchema, input)
  return verdictOf(db, identity, { document: await draftedDefinition(db, identity, write), base: write.base, restoring: false })
}

/** Contrôle le retour à une version passée : ce qu'il changerait ; rien n'est écrit. */
export async function checkRestoration(db: PlatformDb, identity: Identity, namespace: string, input: unknown): Promise<PrivateConnectorVerdict> {
  requirePlatformTeam(identity)
  const { version, base } = parsed(privateConnectorRestoreSchema, input)
  const detail = await readPrivateConnector(db, identity, namespace, version)
  requireNotPurged(detail, version)
  return verdictOf(db, identity, { document: detail.document, base, restoring: true })
}

type Written = { op: "save" | "restore"; outcome: PrivateConnectorOutcome; origin: string }

/** Le journal d'une version neuve, puis ce que l'écran dit ensuite : la version servie et comment s'y connecter. */
async function writtenAs(db: PlatformDb, identity: Identity, { op, outcome, origin }: Written): Promise<PrivateConnectorWritten> {
  if (outcome.kind === "refused") return { kind: "refused", problems: outcome.problems }
  const { kind, view } = outcome
  if (kind === "saved") {
    await journalStaffWrite(db, identity, { tool: TOOL, op, target: targetOfView(view), args: { definition: fingerprint(view.document) }, ctx: null, host: new URL(origin).host })
  }
  const binding = secretOrigin(view.document)
  return {
    kind,
    connector: summaryOf(view),
    mode: modeOf(view.document),
    hosts: hostsOf(binding),
    redirectUri: isConsentBinding(binding) ? connectorConsentRedirectUri(origin, view.key) : null,
  }
}

/** Enregistre un brouillon (`origin` : l'adresse appelée, dont dépend l'adresse de retour d'un consentement) : la définition recomposée et rejugée en entier, rien d'un contrôle passé n'est repris. */
export async function saveDraft(db: PlatformDb, identity: Identity, input: unknown, origin: string): Promise<PrivateConnectorWritten> {
  requirePlatformTeam(identity)
  const write = parsed(privateConnectorWriteSchema, input)
  const outcome = await savePrivateConnector(db, identity, await draftedDefinition(db, identity, write), write.base)
  return writtenAs(db, identity, { op: "save", outcome, origin })
}

/** Revient à une version passée, enregistrée comme une version neuve. */
export async function restoreVersion(db: PlatformDb, identity: Identity, asked: { namespace: string; input: unknown }, origin: string): Promise<PrivateConnectorWritten> {
  requirePlatformTeam(identity)
  const outcome = await restorePrivateConnector(db, identity, asked.namespace, parsed(privateConnectorRestoreSchema, asked.input))
  return writtenAs(db, identity, { op: "restore", outcome, origin })
}
