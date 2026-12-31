// Les fichiers qu'une personne a ouverts à l'application dans le sélecteur du tiers (`connecteurs-et-comptes.md`
// § Fichiers choisis par la personne) : ce que sa page affiche (`filePickerStep`), les fichiers déjà ouverts
// (`listPickedFiles`) et le contrôle final d'un choix (`checkPickedFiles`), au serveur, avec le jeton du compte, qui n'en
// sort jamais. Réservé au titulaire du compte : celui d'un autre, partagé compris, répond comme un compte inconnu. Un nom
// de fichier va à la seule réponse de la liste, jamais à un journal ni à une erreur. Sans ce module, la page croirait le
// navigateur sur parole, ou sortirait un jeton du coffre.
import {
  filePickerStepSchema,
  pickedFilesCheckSchema,
  pickedFilesQuerySchema,
  type FilePickerAccount,
  type FilePickerStepView,
  type PickedFile,
  type PickedFilesCheck,
  type PickedFilesPage,
} from "../../schemas/picked-files"
import type { AccountView } from "../../schemas/connectors"
import { checkArguments } from "../catalog/arguments"
import { declaredAccess, type ConnectorScope, type DeclaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, isPlatformError, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { isJsonObject } from "../json"
import { connectorScopeFor } from "../private-connectors/served"
import { accountRows, type AccountOwner } from "./account-rows"
import { liveCredential, type CallAccount } from "./account-secret"
import { listOwnAccounts } from "./accounts"
import { requireUsableConnector } from "./adoption"
import type { AccountCredential } from "./auth"
import { reconnectRefuser, reconnectSaid } from "./consent-accounts"
import { consentedAs } from "./consent-label"
import { valueAt } from "./engine"
import type { FilePicker } from "./file-picker"

/** Les contrôles d'un même choix envoyés au tiers à la fois. */
const CHECKS_AT_ONCE = 5

type PickerConnector = DeclaredConnector & { filePicker: FilePicker }

/** Le connecteur qui ouvre un sélecteur, dans la vue de l'organisation, ou `null` : sans configuration de l'hôte, ou sans ouverture, rien ne se sert. */
function pickerConnector(scope: ConnectorScope, name: string): PickerConnector | null {
  const connector = scope.declared(name)
  return connector?.filePicker ? { ...connector, filePicker: connector.filePicker } : null
}

/** Un compte réel ouvert par le consentement de la personne, le seul dont le sélecteur choisit les fichiers. */
function opensPicker(connector: DeclaredConnector, account: AccountView): boolean {
  return account.connector === connector.definition.name && account.mode === "reel" && declaredAccess(connector, account.access ?? null)?.auth.kind === "user_consent"
}

/** Les comptes de la personne connectés par l'application OAuth de l'organisation : le sélecteur, configuré pour celle de l'hôte, n'y ouvre rien. */
async function byOwnApplication(db: PlatformDb, identity: Identity): Promise<ReadonlySet<string>> {
  const rows = await inTransaction(db, "byOwnApplication: accounts", (sql) => accountRows(sql, identity.org.id, { ownerUserId: identity.user.id }))
  return new Set(rows.flatMap((row) => (row.application_id === null ? [] : [row.id])))
}

/** Le refus d'un compte sans sélecteur : jamais celui de l'hôte à sa place. `again` : une reconnexion passerait par celle de l'hôte. */
const noPicker = (label: string, again: boolean) =>
  new PlatformError(
    "not_enabled",
    `An account of ${label} connected through the organisation's own OAuth application has no file picker.${again ? " Connect it again first." : ""}`,
    { reason: "organisation_application" },
  )

/** L'état du compte pour la page : `reconnect` aussi pour une autorisation que le tiers vient de refuser. */
function stateOf(account: AccountView): FilePickerAccount["state"] {
  if (account.status === "disabled") return "disabled"
  return account.status === "error" || account.mark?.reason === "credential_rejected" ? "reconnect" : "active"
}

/**
 * Ce que montre la page du choix des fichiers d'un connecteur : les comptes de la personne connectée, les siens seuls, et la
 * configuration publique du sélecteur. Lecture seule : rien ne part chez le tiers. `email` : l'adresse sous laquelle elle
 * a consenti, lue dans le libellé du compte ; `null` si le libellé a été changé. Refus : un connecteur inconnu ou sans
 * sélecteur, de la même réponse ; un connecteur bloqué (`not_enabled`) ; aucun compte de l'application de l'hôte, quand les
 * siens ou les prochains tiennent à celle de l'organisation (`not_enabled`, `organisation_application`).
 */
export async function filePickerStep(db: PlatformDb, identity: Identity, input: unknown): Promise<FilePickerStepView> {
  const parsed = filePickerStepSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const scope = await connectorScopeFor(db, identity, parsed.data.connector)
  const connector = pickerConnector(scope, parsed.data.connector)
  if (!connector) throw new PlatformError("not_found", `No file picker for ${parsed.data.connector}.`)
  const { name, label } = connector.definition
  await requireUsableConnector(db, identity, name)
  const mine = (await listOwnAccounts(db, identity)).filter((account) => opensPicker(connector, account))
  const byOwn = await byOwnApplication(db, identity)
  const accounts = mine.filter((account) => !byOwn.has(account.id))
  const ownNow = scope.byOrgApplication?.(name) ?? false
  if (accounts.length === 0 && (ownNow || mine.length > 0)) throw noPicker(label, !ownNow)
  const { clientId, apiKey, appId } = connector.filePicker
  return {
    connector: name,
    label,
    accounts: accounts.map((account) => ({ id: account.id, label: account.label, email: consentedAs(account.label, name), state: stateOf(account) })),
    picker: { clientId, apiKey, appId },
  }
}

/** Un compte de la personne, ouvert pour courir les lectures du sélecteur de son connecteur. */
type OpenAccount = {
  connector: PickerConnector
  /** Court la lecture `name` du connecteur avec le jeton du compte ; `null` : le tiers ne connaît pas l'objet (`isUnknownObject`). */
  read(name: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null>
}

/**
 * Ouvre le compte `id` de la personne. Refus, avant tout appel au tiers : inconnu, d'un autre ou d'un connecteur sans
 * sélecteur, du même `not_found` ; connecteur bloqué ; compte désactivé (`not_enabled`) ; à reconnecter (`reason:
 * reconnect`, avec l'adresse de la connexion) ; connecté par l'application de l'organisation (`organisation_application`).
 */
async function openOwnAccount(db: PlatformDb, identity: Identity, id: string, origin: string): Promise<OpenAccount> {
  const account = (await listOwnAccounts(db, identity)).find((candidate) => candidate.id === id)
  const scope = account ? await connectorScopeFor(db, identity, account.connector) : null
  const connector = account && scope ? pickerConnector(scope, account.connector) : null
  if (!account || !connector || !opensPicker(connector, account)) throw new PlatformError("not_found", `Unknown account ${id}.`)
  const { name, label } = connector.definition
  await requireUsableConnector(db, identity, name)
  if ((await byOwnApplication(db, identity)).has(id)) throw noPicker(label, !(scope?.byOrgApplication?.(name) ?? false))
  if (account.status === "disabled") throw new PlatformError("not_enabled", `Account « ${account.label} » is disabled: enable it first.`, { reason: "disabled" })
  const where = { db, identity, origin }
  const owner: AccountOwner = { kind: "user", teamId: null, userId: identity.user.id, description: "personal" }
  const called: CallAccount = { id, label: account.label, mode: account.mode, owner, ...(account.access !== undefined ? { access: account.access } : {}) }
  if (account.status === "error") {
    throw await reconnectRefuser(where, name, called, true)(reconnectSaid(name, account.label, account.statusReason ?? null))
  }
  const credential = await (await liveCredential(where, called, { connector: name, origin: null }, "call"))()
  return { connector, read: (fn, args) => pickerRead({ db, identity, account: called, credential }, connector, fn, args) }
}

type ReadContext = { db: PlatformDb; identity: Identity; account: CallAccount; credential: AccountCredential }

/** Le tiers ne connaît pas l'objet : un 404, ou, sous un autre statut, la ligne `not_found` de la table du connecteur. */
const isUnknownObject = (error: unknown) => isPlatformError(error) && (error.code === "not_found" || error.details?.refusal === "not_found")

/** Une lecture du catalogue sous le compte ouvert, ses arguments validés contre son schéma, hors du journal des appels. */
async function pickerRead({ db, identity, account, credential }: ReadContext, connector: PickerConnector, name: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const fn = connector.functions.find((candidate) => candidate.name === name)
  if (!fn) {
    console.error(`[platform] file picker: ${name} is not served`)
    throw new PlatformError("internal", "Internal error.")
  }
  const checked = checkArguments(fn.schema, args)
  if (!checked.success) throw invalidInput({ issues: checked.issues })
  try {
    const { data } = await fn.run({ db, identity, account: { ...account, connector: connector.definition.name, level: "manage", source: "named" }, credential }, checked.data as never)
    return data ?? {}
  } catch (error) {
    if (isUnknownObject(error)) return null
    throw error
  }
}

/** Un élément de la liste du tiers, aux champs de la page ; sans identifiant ou sans nom, une réponse inattendue. */
function pickedFile(item: unknown, connector: PickerConnector): PickedFile {
  const { fields } = connector.filePicker.list
  const text = (path: string) => {
    const value = valueAt(item, path)
    return typeof value === "string" && value !== "" ? value : null
  }
  const [id, name] = [text(fields.id), text(fields.name)]
  if (id === null || name === null) throw unexpectedAnswer(connector, "a file without its id or its name")
  return { id, name, mimeType: text(fields.mimeType), modifiedAt: text(fields.modifiedAt) }
}

function unexpectedAnswer(connector: PickerConnector, what: string): PlatformError {
  console.error(`[platform] file picker: ${connector.definition.name} answered ${what}`)
  return new PlatformError("upstream_error", `${connector.definition.label} sent an unexpected answer. Retry later.`)
}

/**
 * Une page des fichiers déjà ouverts à l'application par ce compte, et le curseur de la suite (`next`, `null` : la fin). Une
 * page vide peut avoir une suite. Un curseur que le tiers refuse rend son refus nommé.
 */
export async function listPickedFiles(db: PlatformDb, identity: Identity, input: unknown, options: { origin: string }): Promise<PickedFilesPage> {
  const parsed = pickedFilesQuerySchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { account, cursor } = parsed.data
  const { connector, read } = await openOwnAccount(db, identity, account, options.origin)
  const { list } = connector.filePicker
  const cursorArgument = connector.definition.functions.find((fn) => fn.name === list.function)?.pagination?.requestParam
  const page = await read(list.function, { ...list.input, ...(cursor !== undefined && cursorArgument !== undefined ? { [cursorArgument]: cursor } : {}) })
  if (!isJsonObject(page) || !Array.isArray(page.items)) throw unexpectedAnswer(connector, "no list of files")
  return { files: page.items.map((item) => pickedFile(item, connector)), next: typeof page.next_cursor === "string" ? page.next_cursor : null }
}

/**
 * Le contrôle final d'un choix : parmi `ids`, ceux que le compte ouvre vraiment, relus un à un chez le tiers. Un 404, ou le refus
 * `not_found` du connecteur, vaut « pas ouvert » ; tout autre refus (débit, autorisation, panne) fait échouer le contrôle entier, jamais une absence.
 */
export async function checkPickedFiles(db: PlatformDb, identity: Identity, input: unknown, options: { origin: string }): Promise<PickedFilesCheck> {
  const parsed = pickedFilesCheckSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector, read } = await openOwnAccount(db, identity, parsed.data.account, options.origin)
  const { check } = connector.filePicker
  const ids = [...new Set(parsed.data.ids)]
  const accessible: string[] = []
  for (let start = 0; start < ids.length; start += CHECKS_AT_ONCE) {
    const batch = ids.slice(start, start + CHECKS_AT_ONCE)
    const found = await Promise.all(batch.map((id) => read(check.function, { [check.argument]: id })))
    accessible.push(...batch.filter((_, index) => found[index] !== null))
  }
  return { accessible }
}
