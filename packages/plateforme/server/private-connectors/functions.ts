// Les fonctions qui rédigent un connecteur privé derrière `call` (`connecteurs-prives.md` § Rédaction par l'assistant) :
// `private_api.read` montre les connecteurs privés de l'organisation et la définition servie ; `private_api.save` en
// enregistre une, en deux temps, son récapitulatif étant le contrôle à blanc. Réservées à l'équipe plateforme, et servies à
// elle seule (`staffOnly`) : un autre membre ne les trouve pas, et le service refuse de toute façon. Sans elles, rédiger un
// connecteur privé demandait le MCP d'administration, ouvert sur toutes les organisations ; ici, l'organisation est celle
// de l'adresse appelée, jamais un argument.
//
// Les services se chargent à l'appel (`import()`) : ils lisent le registre du catalogue, qui inscrit ces fonctions ; importés
// ici, ils le feraient entrer dans un cycle (`coding-standards.md § Imports`).
import { privateApiReadArgsSchema, privateApiSaveArgsSchema, type PrivateApiReadArgs, type PrivateApiSaveArgs } from "../../schemas/private-api"
import { defineFunction, type FunctionContext, type FunctionOutput, type FunctionSummary } from "../catalog/define"
import { PRIVATE_CONNECTOR_FORBIDDEN } from "./forbidden"

const CONNECTOR = "private_api"
const READ = `${CONNECTOR}.read`
const SAVE = `${CONNECTOR}.save`

/** Ce que `call` ajoute autour d'une page (la fonction, l'équipe, le nouveau `ctx`), laissé libre sous le plafond. */
const CALL_MARGIN = 2_000

const service = () => import("./service")
const texts = () => import("./texts")

async function read({ db, identity }: FunctionContext, args: PrivateApiReadArgs): Promise<FunctionOutput> {
  const [{ listPrivateConnectors, requirePlatformTeam }, { connectorsText, definitionText }] = await Promise.all([service(), texts()])
  requirePlatformTeam(identity)
  const { namespace, version, cursor } = args
  if (namespace === undefined) return connectorsText(identity.org.slug, await listPrivateConnectors(db, identity))
  return definitionText(db, identity, { namespace, version, cursor }, { name: READ, margin: CALL_MARGIN })
}

/** Le contrôle à blanc : refusée, la définition n'a rien à confirmer (`settled`) ; acceptée, ce qu'elle changerait. */
async function summarizeSave({ db, identity }: FunctionContext, { definition, base_version }: PrivateApiSaveArgs): Promise<FunctionSummary> {
  const [{ checkPrivateConnector, requireBase }, { aboutToSaveText, refusedCheckText }] = await Promise.all([service(), texts()])
  const checked = await checkPrivateConnector(db, identity, definition)
  if (checked.problems.length > 0) return { ...refusedCheckText(checked.problems), settled: true }
  requireBase(checked.namespace ?? "", checked.current?.version ?? null, base_version ?? null)
  return aboutToSaveText(identity.org.slug, checked, definition)
}

/** L'enregistrement, et sa ligne au journal d'administration, où se lit l'auteur de chaque version. */
async function save({ db, identity, ctx, host }: FunctionContext, { definition, base_version }: PrivateApiSaveArgs): Promise<FunctionOutput> {
  const [{ savePrivateConnector }, { outcomeText, targetOfView }] = await Promise.all([service(), texts()])
  const outcome = await savePrivateConnector(db, identity, definition, base_version ?? null)
  if (outcome.kind === "saved") {
    const [{ journalStaffWrite }, { fingerprint }] = await Promise.all([import("../admin/context"), import("../journal")])
    await journalStaffWrite(db, identity, { tool: CONNECTOR, op: "save", target: targetOfView(outcome.view), args: { definition: fingerprint(definition) }, ctx: ctx ?? null, host: host ?? null })
  }
  return outcomeText(identity.org.slug, outcome, "Saved")
}

export const privateApiRead = defineFunction({
  name: READ,
  connector: CONNECTOR,
  class: "read",
  origin: "paquet",
  staffOnly: true,
  description:
    "Lists the private connectors of this organisation (the Custom API connectors written for it alone), or shows one: its versions and its whole definition as JSON, the one served or a past version, in parts when it is long. Use it before private_api.save, which replaces the whole definition. Reserved to the platform team. In French: connecteur privé, définition, Custom API, versions.",
  schema: privateApiReadArgsSchema,
  examples: [{}, { namespace: "custom_erp" }],
  refusals: [
    `forbidden: ${PRIVATE_CONNECTOR_FORBIDDEN}`,
    "not_found: No private connector <namespace> in this organisation.",
    "not_found: <namespace> has no version <version>.",
    `invalid_arguments: cursor is not a next_cursor of ${READ}: call again without it.`,
  ],
  run: read,
})

export const privateApiSave = defineFunction({
  name: SAVE,
  connector: CONNECTOR,
  class: "sensitive",
  origin: "paquet",
  staffOnly: true,
  description:
    "Creates a private connector of this organisation, or saves a new version of it, from its whole definition (a Custom API connector: {connector, functions}, namespace custom_…), served to the members at once. Use it to add, change or remove functions of a private connector: read the served definition with private_api.read first, change it, and pass it whole with its version as base_version. Two steps: every problem of the definition, or the functions added, removed and changed; then confirm set to its confirm_token after the user agreed. A refused definition keeps the previous version served. connector.terms: the web address of the terms of service, or why there is none. Never a secret in it, nor in this conversation: the keys are set in the Connectors screen, and so is the OAuth application (client id and secret) of a connector where each person connects their own account (auth oauth2_user, modes [\"byo_user\"]), registered there by an administrator of the organisation. Reserved to the platform team. In French: enregistrer, publier un connecteur privé, ajouter une fonction, Custom API.",
  schema: privateApiSaveArgsSchema,
  examples: [{ definition: { connector: { name: "custom_erp", namespace: "custom_erp" }, functions: [] }, base_version: 3 }],
  refusals: [
    `forbidden: ${PRIVATE_CONNECTOR_FORBIDDEN}`,
    "A definition with problems is not an error: they are all listed, nothing is saved and there is nothing to confirm.",
    "conflict: the connector is no longer at base_version, or base_version is missing while it exists: read it again and carry the changes over.",
  ],
  next: [READ],
  summarize: summarizeSave,
  run: save,
})
