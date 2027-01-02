// Comptes de connecteurs (H67, H85, FR-ADMIN-02, FR-ADMIN-03) : créer un compte, simulé ou réel selon son
// connecteur, lister les comptes qu'une personne peut utiliser, décider qui gère un compte (`managedAccount`) ; et la
// lecture commune aux résolutions
// (équipe porteuse, compte), au bloc `team` et au secret d'un compte (`account-secret.ts`). Sans ce module, aucun
// compte ne se pose hors de l'outillage. Aucun secret n'est rendu (NFR-ADMIN-01) : chaque requête liste ses colonnes,
// `secret_ciphertext` et `token_ciphertext` ne sont pas accordées en lecture à `authenticated`, et leurs chiffrés ne se
// lisent que par `platform.account_secret` et `platform.account_token`, pour l'appel au tiers. Chaque droit et chaque
// filtre se décident ici, avant la requête, par `access.ts` (E01-S07 AC23) : la RLS n'est qu'un
// garde-fou. Face SQL (E01-S10, lot d1) : chaque lecture ou écriture dans une transaction `db.tx`, les
// décisions d'`access.ts` et l'annuaire hors d'elle.
//
// Repris d'Oto (`docs\roles-and-resolution.md`) : un libellé déjà pris par le même propriétaire est refusé. Retiré :
// compte par défaut `is_default`, paliers tenant et plateforme (architecture § 10). Désactiver, réactiver, renommer et
// décrire un compte : `account-changes.ts`.
import {
  ACCOUNT_LEVEL_NAMES,
  connectorRefSchema,
  PROBE_FAILURE_CODES,
  createAccountSchema,
  type AccountLevelName,
  type AccountMark,
  type AccountMarkReason,
  type AccountMode,
  type AccountProbe,
  type AccountView,
  type ProbeFailureCode,
} from "../../schemas"
import { ACCOUNT_LEVELS, accountLevel, accountLevels, administrators, describeOwner, type AccountLevel } from "../access"
import { accountsNeverShared, declaredConnector, sharingNoticeOf, type ConnectorScope } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { leadNames, leadWord, memberDirectory, ownerNames, ownerView, teamsWithLeads } from "../directory"
import { fromDatabaseError, inTransaction, invalidInput, isUniqueViolation, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { isJsonObject } from "../json"
import { orgLimits, requireAccountCapacity, type LimitScope } from "../limits"
import { connectorScopeFor } from "../private-connectors/served"
import { effectiveStatus, outdatedOf, type Outdated } from "./account-outdated"
import { accountOwner, accountRows, departedAccountRefusal, type AccountOwner, type AccountRow } from "./account-rows"
import { creationAccess } from "./accesses"
import { requireAdmittedOwner } from "./account-owners"
import { openConnectorForAccount, requireActivable } from "./activations"
import { closedConnector } from "./adoption"
import { mayCreateAccountFor } from "./creation-right"
import { keepDeclaredConnector } from "./declaration"
import { accessAsk, agreementIn, requireAgreement, spaceOf, type TermsOrigin } from "./agreement"
import { askedOf, pendingTerms } from "./agreement-pending"
import { accountMode, creatableModes, isSimulatedConnector, modeLabel } from "./modes"
import { sharedByOwnerOnly } from "./owner-only-share"
import { closedToStaff, isClosedToCaller } from "./staff-closed"

/**
 * Niveau sur un compte tel que le lit le modèle : 1 lecture, 2 écriture, 3 sensible, 4 gestion (`ACCOUNT_LEVELS`) ; les
 * noms d'`ACCOUNT_LEVEL_NAMES`.
 */
export type LevelName = Exclude<AccountLevelName, "none">

/**
 * Un compte tel que les services le rendent : jamais de secret. `access` : l'accès qui l'ouvre, pour un connecteur à
 * plusieurs accès (`accesses.ts`) ; absent pour un connecteur à un seul.
 */
export type AccountSummary = { id: string; label: string; connector: string; access?: string; mode: AccountMode; owner: AccountOwner }

/**
 * Un compte visible de la personne, avec son état sous la version servie (`effectiveStatus` : un compte d'un connecteur
 * privé qu'elle ne peut plus servir est `error`, `outdated` dit pourquoi), la raison d'un état `error` (un consentement à reconnecter), sa
 * marque (clé refusée, crédits épuisés), son niveau, et, pour un compte personnel, si sa personne a quitté
 * l'organisation (`ownerLeft`, relu à chaque lecture : son compte ne sert plus aux autres) : ce que lisent les résolutions.
 */
export type ConnectorAccount = AccountSummary & {
  /** Écrite par un membre : servie à l'assistant comme une donnée citée (`quotedDescription`), jamais une consigne. */
  description?: string | null
  status: string
  statusReason?: string | null
  outdated?: Outdated | null
  mark?: AccountMark | null
  level: AccountLevel
  /** Le niveau d'accès choisi au consentement (`accounts.access_level`), sans rapport avec `level`, ce que la personne peut du compte. */
  accessLevel?: string | null
  ownerLeft?: boolean
}

/** Les mots d'une raison de marque, dans la langue de la porte. */
const MARK_WORDS: Record<AccountMarkReason, string> = { credential_rejected: "key refused", quota_exhausted: "credits spent" }

/** La marque d'un compte telle que la dit le texte servi : « key refused since 2026-10-17 09:12 UTC ». */
export function markWords(mark: AccountMark): string {
  return `${MARK_WORDS[mark.reason]} since ${mark.at.slice(0, 10)} ${mark.at.slice(11, 16)} UTC`
}

/**
 * La marque lue en base (`health -> 'mark'`, écrite par `platform.mark_account` seule, date en UTC) ; `null` : aucune.
 * Une autre forme ne vient que d'une écriture hors de la fonction : panne nommée, jamais ignorée.
 */
export function markOf(value: unknown): AccountMark | null {
  if (value === null || value === undefined) return null
  const reason = isJsonObject(value) ? value.reason : undefined
  const at = isJsonObject(value) ? value.at : undefined
  if ((reason === "credential_rejected" || reason === "quota_exhausted") && typeof at === "string" && !Number.isNaN(Date.parse(at))) {
    return { reason, at: new Date(at).toISOString() }
  }
  console.error("[platform] accounts: health.mark of an unknown shape")
  throw new PlatformError("internal", "Internal error.")
}

/** Le code d'un test gardé : celui de la liste fermée ; absent (un test gardé avant les codes), `other` s'il a échoué. */
function probeCodeOf(healthy: boolean, code: unknown): ProbeFailureCode | null | undefined {
  if (code === undefined || code === null) return healthy ? null : "other"
  return healthy ? undefined : PROBE_FAILURE_CODES.find((known) => known === code)
}

/**
 * Le dernier test lu en base (`health -> 'last_probe'`, écrit par `platform.record_account_probe` seule, date en UTC) ;
 * `null` : jamais testé. Une autre forme ne vient que d'une écriture hors de la fonction : panne nommée.
 */
export function lastProbeOf(value: unknown): AccountProbe | null {
  if (value === null || value === undefined) return null
  const probe = isJsonObject(value) ? value : null
  const balance = probe && isJsonObject(probe.balance) ? probe.balance : null
  const balanceOk =
    probe?.balance === null || (balance !== null && (balance.value === null || typeof balance.value === "number") && typeof balance.unit === "string" && typeof balance.min === "number")
  if (
    probe &&
    typeof probe.at === "string" &&
    !Number.isNaN(Date.parse(probe.at)) &&
    typeof probe.healthy === "boolean" &&
    (probe.reason === null || typeof probe.reason === "string") &&
    probeCodeOf(probe.healthy, probe.code) !== undefined &&
    balanceOk
  ) {
    return {
      at: new Date(probe.at).toISOString(),
      healthy: probe.healthy,
      code: probeCodeOf(probe.healthy, probe.code) ?? null,
      reason: probe.reason,
      balance: balance ? { value: balance.value as number | null, unit: balance.unit as string, min: balance.min as number } : null,
    }
  }
  console.error("[platform] accounts: health.last_probe of an unknown shape")
  throw new PlatformError("internal", "Internal error.")
}

/** Niveau d'un compte visible (1 au moins) : `read`, `write`, `sensitive` ou `manage`, le nom de son rang (N34). */
export function levelName(level: AccountLevel): LevelName {
  const name = ACCOUNT_LEVEL_NAMES[level]
  return name === "none" ? "read" : name
}

export function summary(row: AccountRow): AccountSummary {
  return { id: row.id, label: row.label, connector: row.connector, ...accessOf(row), mode: accountMode(row.mode), owner: accountOwner(row) }
}

/** L'accès d'un compte tel que le rendent les services : présent pour un connecteur à plusieurs accès seulement. */
export const accessOf = (row: AccountRow): { access?: string } => (row.access === null ? {} : { access: row.access })

/**
 * Les comptes du connecteur que la personne voit (niveau 1 au moins), tous états, avec son niveau
 * sur chacun, triés par libellé. Les niveaux se lisent en un lot (`accountLevels`,
 * database-patterns.md § N+1 Queries). `given` : la vue de l'organisation, quand l'appelant l'a déjà lue.
 */
export async function connectorAccounts(db: PlatformDb, identity: Identity, connector: string, given?: ConnectorScope): Promise<ConnectorAccount[]> {
  const served = (given ?? (await connectorScopeFor(db, identity, connector))).secretOrigin(connector)
  const rows = await inTransaction(db, "connectorAccounts: accounts", (sql) => accountRows(sql, identity.org.id, { connector }))
  const levels = await accountLevels(db, identity, rows.map((row) => row.id))
  return (
    rows
      .map((row) => ({
        ...summary(row),
        description: row.description,
        ...effectiveStatus(row, served),
        mark: markOf(row.mark),
        level: levels.get(row.id) ?? ACCOUNT_LEVELS.none,
        accessLevel: row.access_level,
        ownerLeft: row.owner_left,
      }))
      // Niveau 0 : un compte que la personne ne voit pas n'est ni servi, ni retenu, ni nommé (H83).
      .filter((account) => account.level >= ACCOUNT_LEVELS.read)
      .sort((a, b) => a.label.localeCompare(b.label, "fr"))
  )
}

/**
 * La règle de la création (`mayCreateAccountFor`) appliquée avant l'insertion : l'équipe visée doit exister dans
 * l'organisation, et un refus nomme qui peut créer.
 */
async function requireCreationRight(db: PlatformDb, identity: Identity, account: { connector: string; owner_kind: string; team_id?: string }): Promise<void> {
  if (account.owner_kind === "user") return
  if (isClosedToCaller(identity, account.connector)) throw closedToStaff(identity, account.connector)
  if (account.owner_kind === "org") {
    if (mayCreateAccountFor(identity, { kind: "org" })) return
    const who = administrators(identity, await memberDirectory(db, identity.org.id))
    throw new PlatformError("forbidden", `Creating an organisation account is reserved to ${who}.`)
  }
  // `createAccountSchema` exige `team_id` pour un compte d'équipe et le refuse avec son message ;
  // TypeScript ne le sait pas, ce cas est une erreur de câblage.
  if (!account.team_id) {
    console.error("[platform] createAccount: team account without team_id after validation")
    throw new PlatformError("internal", "Internal error.")
  }
  const teamId = account.team_id
  const [team] = await inTransaction(db, "createAccount: teams", (sql) => teamsWithLeads(sql, identity.org.id, teamId))
  if (!team) throw new PlatformError("invalid_arguments", `Unknown team ${account.team_id} in ${identity.org.name}.`)
  if (mayCreateAccountFor(identity, { kind: "team", teamId })) return
  const directory = await memberDirectory(db, identity.org.id)
  const names = leadNames(team.leads, (userId) => directory.find((person) => person.userId === userId)?.name)
  const leads = names.length > 0 ? `its ${leadWord(names.length)} (${names.join(", ")}) and ` : ""
  throw new PlatformError("forbidden", `Creating an account for team ${team.name} is reserved to ${leads}${administrators(identity, directory)}.`)
}

/** Refuse un mode que le connecteur n'admet pas (`creatableModes`), en disant lequel prendre. */
function requireCreatableMode(connector: string, mode: AccountMode): void {
  if (creatableModes(connector).includes(mode)) return
  if (isSimulatedConnector(connector)) {
    throw new PlatformError(
      "unavailable_in_v1",
      `${connector} is simulated in this version: its accounts are simulated, a ${modeLabel(mode)} account is not available. Create it with mode simule.`,
    )
  }
  if (mode === "sandbox") {
    throw new PlatformError("unavailable_in_v1", `Sandbox accounts are not available yet. Create a live account of ${connector} with mode reel.`)
  }
  throw new PlatformError("invalid_arguments", `${connector} is a live connector: its accounts are live, never simulated. Create it with mode reel.`)
}

/**
 * L'identifiant d'un compte chez un tiers (`linked_id`) ne s'écrit que par le branchement hébergé, qui le vérifie
 * auprès du tiers (`link_hosted_account`) : une saisie qui le porte est refusée, jamais ignorée en silence.
 */
export function refuseLinkedId(input: unknown, at: Record<string, unknown> | null = null): void {
  const carries = (value: unknown) => typeof value === "object" && value !== null && "linked_id" in value
  if (!carries(input) && !carries(at)) return
  throw new PlatformError("invalid_arguments", "linked_id is never set by hand: it is written only when a person connects their own account (Connect my account).")
}

/** Le refus d'un libellé déjà pris par le même propriétaire (`conflict`, `label_taken`). */
export function labelTaken(label: string, orgName: string): PlatformError {
  return new PlatformError("conflict", `An account labelled ${label} already exists for the same owner in ${orgName}.`, { reason: "label_taken" })
}

/**
 * Crée un compte pour un connecteur activable, au mode que son connecteur admet (`requireCreatableMode`), pour un
 * propriétaire qu'admettent les `modes` de sa déclaration (`requireAdmittedOwner`) et les capacités de l'hôte
 * (`account_owner_kinds`, `accounts_per_owner_max`, un compte désactivé hors du compte). Le connecteur est adopté dans
 * la même transaction (`openConnectorForAccount`) : jamais touché, une ligne active au nom de l'appelant ; bloqué par un
 * administrateur, le compte est refusé (`not_enabled`, `closed`). Le mode est posé
 * explicitement : le défaut de la colonne est `reel`. Un libellé déjà pris par le même propriétaire, sans casse, tous
 * connecteurs compris, est refusé par l'index unique (`23505` → `conflict`, `label_taken`). L'identifiant chez un tiers
 * (`linked_id`) n'est jamais une saisie. Pour un connecteur à plusieurs accès, `access` nomme celui du compte, exigé,
 * jamais un accès à consentement, et le compte le retient (`accounts.access`) ; refusé pour un connecteur à un seul
 * (`creationAccess`). Écrit sous le rôle du serveur, qui tient la liste des connecteurs
 * (`keepDeclaredConnector`). Le texte de l'hôte, s'il en déclare un, est accepté avant (`forbidden`, `terms_required`, avec
 * l'adresse de la page, bâtie sur `options.origin`), sauf pour un compte simulé ou qu'ouvre la seule clé de l'hôte ; l'état prend sa valeur par défaut, actif : `authenticated` n'insère que ce que la
 * personne fournit.
 */
export async function createAccount(db: PlatformDb, identity: Identity, input: unknown, options: { origin?: TermsOrigin } = {}): Promise<AccountSummary> {
  refuseLinkedId(input)
  const parsed = createAccountSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const account = parsed.data
  const connectors = await connectorScopeFor(db, identity, account.connector)
  requireActivable(account.connector, connectors.catalog())
  const access = creationAccess(account.connector, account.access, connectors)
  requireCreatableMode(account.connector, account.mode)
  await requireCreationRight(db, identity, account)
  if (access) requireAdmittedOwner(access.definition, account.owner_kind)
  const scope: LimitScope = { db, identity, limits: await orgLimits(identity.org) }
  const teamId = account.owner_kind === "team" ? (account.team_id ?? null) : null
  const userId = account.owner_kind === "user" ? identity.user.id : null
  const ask = access && accountMode(account.mode) !== "simule" ? accessAsk(access) : null
  const terms = ask && {
    ask,
    acceptance: await requireAgreement({ db, identity }, ask, account.terms, async () => ({ origin: options.origin, space: await spaceOf(db, identity, { kind: account.owner_kind, teamId }), access: access?.name })),
  }
  // Une moitié de paire de substitution ne s'écrit jamais telle quelle : U+FFFD.
  const label = account.label.toWellFormed()
  const orgId = identity.org.id
  const row = await db
    .tx(async (sql) => {
      const opened = await openConnectorForAccount(sql, identity, account.connector, connectors)
      if (opened !== "open") return opened
      await requireAccountCapacity(sql, scope, { connector: account.connector, owner: { kind: account.owner_kind, teamId, userId }, served: connectors.secretOrigin(account.connector) })
      await keepDeclaredConnector(sql, account.connector, connectors)
      const [created] = await sql<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_team_id, owner_user_id, label, mode, access)
        values (${orgId}, ${account.connector}, ${account.owner_kind}, ${teamId}, ${userId}, ${label}, ${account.mode}, ${access?.name ?? null})
        returning id`
      // Le compte n'a encore ni clé ni jeton : l'accord s'écrit sans s'y ranger, et la pose de sa clé l'y range (`setAccountSecret`).
      if (terms) await agreementIn(sql, identity, terms.ask, terms.acceptance)
      const [written] = await accountRows(sql, orgId, { id: created.id })
      // Relue dans la transaction qui l'écrit, la ligne ne manque que si sa lecture la refuse : une panne,
      // annulée avec l'insertion, jamais un succès sans compte (M32, revue de d1).
      if (!written) {
        console.error(`[platform] createAccount: account ${created.id} written but not read back`)
        throw new PlatformError("internal", "Internal error.")
      }
      return written
    }, "server")
    .catch((error) => {
      if (isUniqueViolation(error)) throw labelTaken(account.label, identity.org.name)
      throw fromDatabaseError(error, "createAccount: accounts")
    })
  if (typeof row === "string") throw await closedConnector(db, identity, account.connector, row)
  return summary(row)
}

/** État lu en base (colonne texte sous contrainte `check`) ; une valeur inconnue compte comme en erreur. */
export function accountStatus(value: string): AccountView["status"] {
  return value === "active" || value === "disabled" ? value : "error"
}

/**
 * La vue d'un compte au niveau `level` ; `names` nomme la personne d'un compte personnel et qui l'a ajouté
 * (`ownerNames`) : une personne absente de l'annuaire n'est plus membre (`name: null`). `served` : la liaison de la version
 * servie de son connecteur privé (`secretOrigin` de la vue), `null` pour un connecteur de l'instance ; elle dit si le
 * compte est périmé (`outdated`), son état restant celui de sa ligne.
 */
export function accountView(row: AccountRow, level: AccountLevel, names: ReadonlyMap<string, string>, served: string | null): AccountView {
  const outdated = outdatedOf(row, served)
  return {
    id: row.id,
    label: row.label,
    connector: row.connector,
    ...accessOf(row),
    ...(row.access_level === null ? {} : { accessLevel: row.access_level }),
    owner: ownerView(accountOwner(row).kind, row, names),
    mode: accountMode(row.mode),
    status: accountStatus(row.status),
    ...(outdated ? { outdated } : {}),
    ...(accountsNeverShared(row.connector) ? { neverShared: true as const } : {}),
    ...(row.owner_kind === "user" && sharingNoticeOf(row.connector) ? { sharingNotice: true as const } : {}),
    ...(row.owner_kind === "user" && sharedByOwnerOnly(row.connector) ? { ownerOnlyShare: true as const } : {}),
    secret: { fields: row.secret_fields, updatedAt: row.secret_updated_at },
    settings: row.settings,
    statusReason: row.status_reason,
    mark: markOf(row.mark),
    viewerLevel: levelName(level),
    description: row.description,
    lastProbe: lastProbeOf(row.last_probe),
    createdAt: new Date(row.created_at).toISOString(),
    createdBy: row.created_by === null ? null : { userId: row.created_by, name: names.get(row.created_by) ?? null },
  }
}

/**
 * Les comptes de l'organisation que l'appelant voit, désactivés compris, triés par libellé (E08-S03,
 * AC6, AC11 ; `admin_connector` d'E08-S06) : tous lus, puis filtrés au niveau 1 au moins par
 * `accountLevels`, en un lot, jamais par la RLS (H123) : un compte de niveau 0 n'est ni servi ni nommé.
 */
export async function listOrgAccounts(db: PlatformDb, identity: Identity): Promise<AccountView[]> {
  const rows = await inTransaction(db, "listOrgAccounts: accounts", (sql) => accountRows(sql, identity.org.id))
  return visibleViews(db, identity, rows)
}

/**
 * Les comptes personnels de l'appelant, ceux dont il est le propriétaire, désactivés compris, triés par libellé : ce que
 * l'écran Connecteurs montre à un membre (`connecteurs-et-comptes.md` § Écran Connecteurs). Filtrés au niveau 1 au
 * moins comme `listOrgAccounts` : un compte qu'une règle lui fermerait ne se montre pas. Ni le compte d'un autre, même
 * partagé avec lui, ni ceux de ses équipes ou de l'organisation.
 */
export async function listOwnAccounts(db: PlatformDb, identity: Identity): Promise<AccountView[]> {
  const rows = await inTransaction(db, "listOwnAccounts: accounts", (sql) => accountRows(sql, identity.org.id, { ownerUserId: identity.user.id }))
  return visibleViews(db, identity, rows)
}

/**
 * La vue des comptes lus que l'appelant voit (niveau 1 au moins, `accountLevels` en un lot), triée par libellé. L'annuaire
 * ne se lit que si un compte personnel est visible : il nomme sa personne. La vue de l'organisation, une fois pour tous,
 * que si l'un est d'un connecteur privé. Un compte de l'appelant dont l'accord au texte de l'hôte est à donner le dit
 * (`termsPending`) ; celui d'un autre, jamais. Un compte personnel dont il peut envoyer, le sien ou celui qu'on
 * lui partage à ce niveau, dit que ses envois se lisent (`sends`).
 */
async function visibleViews(db: PlatformDb, identity: Identity, rows: AccountRow[]): Promise<AccountView[]> {
  const levels = await accountLevels(db, identity, rows.map((row) => row.id))
  const visible = rows.flatMap((row) => {
    const level = levels.get(row.id) ?? ACCOUNT_LEVELS.none
    return level >= ACCOUNT_LEVELS.read ? [{ row, level }] : []
  })
  const names = await ownerNames(db, identity.org.id, visible.map(({ row }) => row))
  const scope = await connectorScopeFor(db, identity, ...visible.map(({ row }) => row.connector))
  const own = visible.filter(({ row }) => row.owner_kind === "user" && row.owner_user_id === identity.user.id)
  const pending = new Set((await pendingTerms(db, identity, askedOf(own.map(({ row }) => scope.declared(row.connector))))).map((account) => account.id))
  const sending = new Set(
    visible.flatMap(({ row, level }) => (row.owner_kind === "user" && level >= ACCOUNT_LEVELS.sensitive && declaredConnector(row.connector)?.definition.sendLimits ? [row.id] : [])),
  )
  return visible
    .map(({ row, level }) => ({ ...accountView(row, level, names, scope.secretOrigin(row.connector)), ...(pending.has(row.id) ? { termsPending: true as const } : {}), ...(sending.has(row.id) ? { sends: true as const } : {}) }))
    .sort((a, b) => a.label.localeCompare(b.label, "fr"))
}

/**
 * Les comptes actifs du connecteur que la personne peut utiliser (AC8) : ceux qu'elle voit
 * (`connectorAccounts`), avec son niveau (`read`, `write`, `sensitive`, `manage`), le mode et le propriétaire décrit ;
 * jamais le compte d'une personne partie, qui ne sert plus (`ownerLeft`). Un connecteur inconnu ou natif est refusé
 * comme à la création d'un compte (N35).
 */
export async function listUsableAccounts(
  db: PlatformDb,
  identity: Identity,
  input: unknown,
): Promise<(AccountSummary & { level: LevelName })[]> {
  const parsed = connectorRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  requireActivable(parsed.data.connector, (await connectorScopeFor(db, identity, parsed.data.connector)).catalog())
  return (await connectorAccounts(db, identity, parsed.data.connector))
    .filter((account) => account.status === "active" && account.ownerLeft !== true)
    .map(({ id, label, connector: name, mode, owner, level }) => ({ id, label, connector: name, mode, owner, level: levelName(level) }))
}

/**
 * Le compte nommé, si l'appelant le gère (gestion, `ACCOUNT_LEVELS.manage` : responsable d'un compte d'équipe, administrateur d'un compte
 * d'organisation, propriétaire d'un compte personnel), décidé avant toute écriture ou tout appel au tiers. Inconnu ou
 * invisible (niveau 0) : `not_found` ; sous le niveau : `forbidden`, qui dit qui le gère. Le compte personnel d'une
 * personne qui n'est plus membre (`owner_left`) : `forbidden`, quel que soit le niveau, celui d'une règle de gestion
 * posée avant son départ compris : nul ne s'en sert plus (ni test, ni secret, ni libellé, ni état), son administrateur
 * le supprime ou en retire les partages (`departed-accounts.ts`).
 */
export async function managedAccount(db: PlatformDb, identity: Identity, id: string, use: { service: string; gesture: string }): Promise<AccountRow> {
  const [row] = await inTransaction(db, `${use.service}: accounts`, (sql) => accountRows(sql, identity.org.id, { id }))
  const level = row ? await accountLevel(db, identity, id) : ACCOUNT_LEVELS.none
  if (row && level === ACCOUNT_LEVELS.none && isClosedToCaller(identity, row.connector)) throw closedToStaff(identity, row.connector)
  if (!row || level === ACCOUNT_LEVELS.none) throw new PlatformError("not_found", `Unknown account ${id}.`)
  if (row.owner_left) throw departedAccountRefusal(use.gesture, row.label)
  if (level < ACCOUNT_LEVELS.manage) {
    const who = await describeOwner(db, identity, accountOwner(row))
    throw new PlatformError("forbidden", `${use.gesture} « ${row.label} » is reserved to those who manage it: ${who}.`)
  }
  return row
}
