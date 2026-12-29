// Le sélecteur de fichiers d'un tiers que l'hôte ouvre pour un connecteur (`connecteurs-et-comptes.md` § Fichiers choisis
// par la personne) : ce que l'hôte passe à `registerConnectors` (`filePickers`) et son contrôle. Le moteur ne connaît
// aucun tiers : l'hôte nomme les deux lectures du connecteur qui listent les fichiers ouverts et en relisent un. Sans ce
// module, une configuration à moitié posée se verrait à l'écran d'une personne, pas au démarrage.
import { checkArguments } from "../catalog/arguments"
import type { DeclaredConnector } from "../catalog/connector-source"
import { CatalogRegistrationError } from "../catalog/erp"
import { isJsonObject } from "../json"
import type { ConnectorFunctionDefinition } from "./definition"

/** Où se lit chaque champ d'un fichier dans un élément de la liste du tiers (des clés séparées par des points). */
export type PickedFileFields = { id: string; name: string; mimeType: string; modifiedAt: string }

/**
 * Le sélecteur d'un connecteur. `clientId`, `apiKey` et `appId` vont au navigateur : publics par nature, la clé d'API se
 * restreint chez le tiers aux adresses de l'hôte ; jamais le secret du client. `list` : la lecture paginée du connecteur
 * qui rend les fichiers ouverts, ses arguments constants et la place de chaque champ. `check` : la lecture d'un fichier et
 * l'argument qui porte son identifiant ; un 404 y dit « pas ouvert à l'application ».
 *
 * `scopes` : les droits que le connecteur demande à la personne, hors ceux de son identité. Le moteur ne sait pas ce qu'un
 * droit ouvre : l'hôte écrit ce qu'il attend, et un connecteur qui en demanderait un autre, à n'importe quel niveau
 * d'accès, est refusé. Un sélecteur branché sur tout l'espace de la personne montrerait des fichiers jamais choisis.
 */
export type FilePicker = {
  clientId: string
  apiKey: string
  appId: string
  scopes: readonly string[]
  list: { function: string; input?: Readonly<Record<string, unknown>>; fields: PickedFileFields }
  check: { function: string; argument: string }
}

export type FilePickersOption = Readonly<Record<string, FilePicker>>

const PUBLIC_KEYS = ["clientId", "apiKey", "appId"] as const
const FIELD_KEYS = ["id", "name", "mimeType", "modifiedAt"] as const

const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

/** Les clés de `value` hors de `known`. */
const extra = (value: object, known: readonly string[]) => Object.keys(value).find((key) => !known.includes(key))

/** La lecture nommée du connecteur, ou le problème. */
function readNamed(connector: DeclaredConnector, name: unknown): ConnectorFunctionDefinition | string {
  const fn = connector.definition.functions.find((candidate) => candidate.name === name)
  if (!fn) return `${JSON.stringify(name)} is not one of its functions.`
  return fn.class === "read" && !fn.output?.file && !fn.background ? fn : `${fn.name} is not a plain read function.`
}

/** Le problème des arguments constants d'une lecture contre son schéma ; `null` : aucun. */
function inputProblem(connector: DeclaredConnector, name: string, input: Record<string, unknown>): string | null {
  const served = connector.functions.find((fn) => fn.name === name)
  if (!served) return `${name} is not served.`
  const checked = checkArguments(served.schema, input)
  return checked.success ? null : `${name} refuses its arguments (${checked.issues[0]?.message ?? "invalid"}).`
}

function listProblem(connector: DeclaredConnector, list: unknown): string | null {
  if (!isJsonObject(list) || extra(list, ["function", "input", "fields"])) return "list needs function, fields and, if any, input."
  const fn = readNamed(connector, list.function)
  if (typeof fn === "string") return `list: ${fn}`
  if (fn.pagination?.kind !== "cursor" || fn.output?.items === undefined) return `list: ${fn.name} must be paginated by cursor and declare output.items.`
  const { fields, input = {} } = list
  if (!isJsonObject(fields) || extra(fields, FIELD_KEYS) || FIELD_KEYS.some((key) => !filled(fields[key]))) return `list: fields needs the path of ${FIELD_KEYS.join(", ")}.`
  if (!isJsonObject(input)) return "list: input must be an object."
  if (Object.hasOwn(input, fn.pagination.requestParam)) return `list: input must not set ${fn.pagination.requestParam}, the cursor.`
  const problem = inputProblem(connector, fn.name, input)
  return problem ? `list: ${problem}` : null
}

function checkProblem(connector: DeclaredConnector, check: unknown): string | null {
  if (!isJsonObject(check) || extra(check, ["function", "argument"])) return "check needs function and argument."
  const fn = readNamed(connector, check.function)
  if (typeof fn === "string") return `check: ${fn}`
  if (!filled(check.argument) || !fn.request.pathParams.includes(check.argument)) return `check: argument must be a path argument of ${fn.name}.`
  const problem = inputProblem(connector, fn.name, { [check.argument]: "a" })
  return problem ? `check: ${problem}` : null
}

/** Le problème des droits attendus contre ceux que le connecteur peut demander, par chacun de ses consentements ; `null` : aucun. */
function scopesProblem(connector: DeclaredConnector, scopes: unknown): string | null {
  if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every(filled)) return "scopes must list the rights the connector asks for, those of the identity left out."
  for (const { auth } of connector.accesses) {
    if (auth.kind !== "user_consent") continue
    const identity: readonly string[] = "scopes" in auth.identity ? auth.identity.scopes : []
    const asked = new Set([...auth.scopes, ...Object.values(auth.accessLevels ?? {}).flat()])
    const other = [...asked].find((scope) => !scopes.includes(scope) && !identity.includes(scope))
    if (other) return `the connector also asks for ${other}, which scopes does not expect.`
    const missing = scopes.find((scope) => !asked.has(scope))
    if (missing) return `the connector does not ask for ${missing}, which scopes expects.`
  }
  return null
}

/** Le problème du sélecteur d'un connecteur déclaré ; `null` : aucun. */
function pickerProblem(connector: DeclaredConnector, picker: unknown): string | null {
  const consent = connector.accesses.find((access) => access.auth.kind === "user_consent")
  if (!consent) return "only a connector a person consents to (oauth2_user) opens a file picker."
  if (!consent.application) return "the OAuth application of the connector is needed too (oauthApplications)."
  if (!isJsonObject(picker) || PUBLIC_KEYS.some((key) => !filled(picker[key]))) return "needs a non-empty clientId, apiKey and appId."
  // Une clé de trop (un secret passé par mégarde) est refusée, jamais ignorée ; aucune valeur n'est citée.
  const unknown = extra(picker, [...PUBLIC_KEYS, "scopes", "list", "check"])
  if (unknown) return `unknown key ${unknown}.`
  const secret = consent.application.clientSecret
  if (PUBLIC_KEYS.some((key) => picker[key] === secret)) return "clientId, apiKey and appId go to the browser: never the client secret."
  return scopesProblem(connector, picker.scopes) ?? listProblem(connector, picker.list) ?? checkProblem(connector, picker.check)
}

/** Les connecteurs déclarés, chacun avec le sélecteur que l'hôte lui donne ; un connecteur inconnu est refusé. */
export function withFilePickers(connectors: readonly DeclaredConnector[], option: FilePickersOption | undefined): DeclaredConnector[] {
  const pickers = option ?? {}
  for (const [name, picker] of Object.entries(pickers)) {
    const connector = connectors.find((candidate) => candidate.definition.name === name)
    const problem = connector ? pickerProblem(connector, picker) : "no connector of this name is declared."
    if (problem) throw new CatalogRegistrationError(`File picker for ${name}: ${problem}`)
  }
  return connectors.map((connector) => {
    const { name } = connector.definition
    return Object.hasOwn(pickers, name) ? { ...connector, filePicker: pickers[name] } : connector
  })
}
