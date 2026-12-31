// Opérations d'`admin_connector` sur les connecteurs privés d'une organisation (`connecteurs-prives.md` § Administration) :
// les lister, en lire un et ses versions, en enregistrer un (son premier temps est le contrôle à blanc), revenir à une
// version, le retirer ; les trois écritures en deux temps. Chaque écriture se lit au journal d'administration, sa cible
// nommant l'espace et la version. Aucun droit ne se décide ici : le service réserve l'écriture à l'équipe plateforme.
// Les textes sont ceux de `private_api.*` (`server/private-connectors/texts.ts`) : une définition longue s'y sert par
// parties, la suite par `next_cursor`.
import * as z from "zod/v4"
import { orgSlugSchema } from "../../../schemas"
import { PlatformError } from "../../../server/errors"
import { isJsonObject } from "../../../server/json"
import { PRIVATE_CONNECTOR_FORBIDDEN } from "../../../server/private-connectors/forbidden"
import {
  checkPrivateConnector,
  listPrivateConnectors,
  readPrivateConnector,
  removePrivateConnector,
  requireNotPurged,
  requirePlatformTeam,
  restorePrivateConnector,
  savePrivateConnector,
  type PrivateConnectorOutcome,
} from "../../../server/private-connectors/service"
import { aboutToRestoreText, aboutToSaveText, connectorsText, definitionText, outcomeText, refusedCheckText, summaryOf, targetOfView } from "../../../server/private-connectors/texts"
import { nothingWas, targetOf, type AdminOutput, type OpCall, type OpTable } from "../ops"

const AFTER_WRITE = ["admin_connector private_connector"]

const FORBIDDEN_REFUSAL = `forbidden: ${PRIVATE_CONNECTOR_FORBIDDEN}`

async function list(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const shown = connectorsText(identity.org.slug, await listPrivateConnectors(call.deps.db, identity))
  return { ...shown, target: "private_connectors", nextActions: AFTER_WRITE }
}

async function read(call: OpCall): Promise<AdminOutput> {
  const { version, cursor } = call.input
  const namespace = String(call.input.namespace)
  const asked = { namespace, version: typeof version === "number" ? version : undefined, cursor: typeof cursor === "string" ? cursor : undefined }
  const shown = await definitionText(call.deps.db, targetOf(call), asked, { name: "private_connector" })
  return { ...shown, target: `private_connector:${namespace}`, nextActions: [] }
}

/** Une écriture faite, refusée ou sans effet, et sa cible au journal. */
function outcomeOutput(org: string, outcome: PrivateConnectorOutcome, done: string): AdminOutput {
  const refused = outcome.kind === "refused"
  return { ...outcomeText(org, outcome, done), target: refused ? "private_connector" : targetOfView(outcome.view), nextActions: refused ? [] : AFTER_WRITE }
}

async function save(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const org = identity.org.slug
  const definition = parsedDefinition(String(call.input.definition))
  if (call.input.confirm !== true) {
    const checked = await checkPrivateConnector(db, identity, definition)
    if (checked.problems.length > 0 || !isJsonObject(definition)) return { ...refusedCheckText(checked.problems), target: "private_connector", nextActions: [] }
    const { text, data } = aboutToSaveText(org, checked, definition)
    return { text: [text, nothingWas("saved")].join("\n"), data, target: "private_connector", nextActions: [] }
  }
  return outcomeOutput(org, await savePrivateConnector(db, identity, definition), "Saved")
}

async function restore(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const namespace = String(call.input.namespace)
  const version = Number(call.input.version)
  if (call.input.confirm !== true) {
    requirePlatformTeam(identity)
    const detail = await readPrivateConnector(db, identity, namespace, version)
    requireNotPurged(detail, version)
    // Le contrôle que fera la confirmation : ses problèmes d'aujourd'hui, et ce que la version reprise change aux comptes.
    const checked = await checkPrivateConnector(db, identity, detail.document, { restoring: true })
    const target = `private_connector:${namespace}`
    if (checked.problems.length > 0) return { ...refusedCheckText(checked.problems), target, nextActions: [] }
    // La version servie elle-même : la confirmation ne ferait rien (`restorePrivateConnector`), l'aperçu le dit.
    if (version === detail.version && !detail.removedAt) return { ...outcomeText(identity.org.slug, { kind: "unchanged", view: detail }, ""), target, nextActions: [] }
    const { text, data } = aboutToRestoreText(checked, detail, version)
    return { text: [text, nothingWas("changed")].join("\n"), data, target, nextActions: [] }
  }
  return outcomeOutput(identity.org.slug, await restorePrivateConnector(db, identity, namespace, version), `Back to version ${version}`)
}

async function remove(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const namespace = String(call.input.namespace)
  if (call.input.confirm !== true) {
    requirePlatformTeam(identity)
    const detail = await readPrivateConnector(db, identity, namespace)
    if (detail.removedAt) throw new PlatformError("not_found", `No private connector ${namespace} served in this organisation.`)
    const head = `About to stop serving ${namespace} (version ${detail.version}) in ${identity.org.slug}; its versions are kept, and saving it again serves it back. Its OAuth application, if it has one, is deleted: an administrator would have to register it again in the Connectors screen.`
    return { text: [head, nothingWas("changed")].join("\n"), data: { namespace }, target: `private_connector:${namespace}`, nextActions: [] }
  }
  const view = await removePrivateConnector(db, identity, namespace)
  return { text: `${namespace} of ${identity.org.slug} is no longer served; its versions are kept.`, data: { private_connector: summaryOf(view) }, target: `${targetOfView(view)} removed`, nextActions: AFTER_WRITE }
}

/**
 * La définition passée en texte JSON : un schéma d'outil plat n'a ni objet ni liste (ADR-002 § 5). Un texte qui n'est
 * pas du JSON est refusé ici ; sa forme, par le contrôle du service, qui nomme chaque problème.
 */
function parsedDefinition(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new PlatformError("invalid_arguments", "definition is not JSON: pass the definition as JSON text, {\"connector\": {…}, \"functions\": […]}.")
  }
}

const namespace = z.string().trim().min(1).max(40)
const version = z.number().int().min(1)
/** Le plafond des arguments d'un appel MCP borne déjà le texte ; le profil, la définition (256 Ko). */
const definition = z.string().min(2)

export const PRIVATE_CONNECTOR_OPS: OpTable = {
  private_connectors: {
    schema: z.object({ org: orgSlugSchema }),
    org: "target",
    twoStep: false,
    reads: true,
    summary: "Lists the private connectors of the organisation: namespace, label, served version, number of functions, or removed.",
    example: { org: "acme" },
    refusals: [],
    run: list,
  },
  private_connector: {
    schema: z.object({ org: orgSlugSchema, namespace, version: version.optional(), cursor: z.string().max(40).optional() }),
    org: "target",
    twoStep: false,
    reads: true,
    summary:
      "Shows one private connector: its versions and the definition served (or of the version given), as compact JSON; a definition longer than a page comes in parts (the connector, then each function), the next ones by next_cursor.",
    example: { org: "acme", namespace: "custom_erp" },
    refusals: [
      "not_found: No private connector <namespace> in this organisation.",
      "not_found: <namespace> has no version <version>.",
      "invalid_arguments: cursor is not a next_cursor of private_connector: call again without it.",
    ],
    run: read,
  },
  save_private_connector: {
    schema: z.object({ org: orgSlugSchema, definition, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary:
      "Checks a private connector definition (a Custom API connector.yaml as JSON text, namespace custom_…) and names all its problems; with confirm: true, saves it as the served version of its namespace. A refused definition keeps the previous version served. With auth oauth2_user (each person connects their own account), the OAuth application is registered by an administrator of the organisation in the Connectors screen: never put a client id or secret in the definition, nor ask for one here.",
    example: { org: "acme", definition: '{"connector": {"name": "custom_erp", "namespace": "custom_erp", …}, "functions": […]}' },
    refusals: [FORBIDDEN_REFUSAL, "invalid_arguments: definition is not JSON: pass the definition as JSON text, {\"connector\": {…}, \"functions\": […]}."],
    run: save,
  },
  restore_private_connector: {
    schema: z.object({ org: orgSlugSchema, namespace, version, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary: "Serves a past version of a private connector again, checked again first, as a new version.",
    example: { org: "acme", namespace: "custom_erp", version: 2 },
    refusals: [
      FORBIDDEN_REFUSAL,
      "not_found: No private connector <namespace> in this organisation.",
      "not_found: <namespace> has no version <version>.",
      "conflict: Version <version> of <namespace> was purged: it cannot be served again.",
    ],
    run: restore,
  },
  remove_private_connector: {
    schema: z.object({ org: orgSlugSchema, namespace, confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary: "Stops serving a private connector and deletes its OAuth application; its versions are kept, and saving or restoring it serves it again.",
    example: { org: "acme", namespace: "custom_erp" },
    refusals: [FORBIDDEN_REFUSAL, "not_found: No private connector <namespace> served in this organisation."],
    run: remove,
  },
}
