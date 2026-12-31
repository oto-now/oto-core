// Ouverture des connecteurs par organisation (H81, FR-ADMIN-02) : lister, bloquer, débloquer, et l'ensemble des
// connecteurs ouverts, lu à chaque appel, sans cache (effet immédiat, N9). Tout connecteur déclaré est ouvert par défaut :
// sans ligne, il se trouve et s'appelle ; une ligne `inactive`, posée et levée par un administrateur seul, le bloque ;
// une ligne `active` dit qu'il a été adopté (débloqué par un administrateur, ou ouvert par un premier compte), ce que
// lisent les exemples de `tools/list` et les lignes connecteurs de `context`.
// Face SQL (E01-S10, lot d1) : chaque opération dans une transaction `db.tx`, sous l'appelant ; les
// lectures d'`access.ts` et de l'annuaire se font hors d'elle.
//
// Repris d'Oto : rien. Retiré : l'activation « prochaine session », les kits (architecture § 10) et le plafond
// `connectors_max` (connecteurs ouverts par défaut).
import { connectorRefSchema, type DeactivationImpact, type OrgConnector } from "../../schemas"
import { activateConnectorSchema } from "../../schemas/connectors"
import { ACCESS_LEVELS, accountLevels, administratorNames, isOrgAdmin, nodeLevels, type AccessLevel, type AccountLevel } from "../access"
import type { CatalogFunction } from "../catalog/define"
import { accountsNeverShared, declaredConnector, providerOf, type ConnectorScope } from "../catalog/connector-source"
import { ACT_SUFFIX, catalogFunctions, instanceScope, NATIVE_CONNECTOR } from "../catalog/registry"
import type { PlatformDb } from "../db"
import { memberDirectory, type DirectoryEntry } from "../directory"
import { boundedList, inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { isJsonObject } from "../json"
import { connectorScopeFor, orgConnectorScope } from "../private-connectors/served"
import type { Tx } from "../sql"
import { webSessionRequired, type TokenHolder } from "../web-session"
import { barrierIn, lockActivation, paidByHostKey, type ConnectorBarrier } from "./adoption"
import { keepDeclaredConnector } from "./declaration"
import { creatableModes } from "./modes"
import { hiddenAmong, openingsIn } from "./openings"
import { keepProviderAuthorization, providerRefusal, requireProviderAdministrator } from "./provider-notice"

/** Une ligne d'activation ; `updated_at` lu par `to_json`, en texte ISO comme PostgREST le rendait (AC-x2). */
type ActivationRow = { connector: string; state: string; activated_by: string | null; closed_by: string | null; updated_at: string }

/**
 * Les connecteurs qui demandent une activation (origine `connecteur`, H81), triés par nom,
 * avec leurs fonctions. `table` et les fonctions ERP n'y sont jamais : ils sont toujours actifs.
 */
export function activableConnectors(functions: readonly CatalogFunction[]): Map<string, CatalogFunction[]> {
  const byConnector = new Map<string, CatalogFunction[]>()
  for (const fn of functions) {
    if (fn.origin === "connecteur") byConnector.set(fn.connector, [...(byConnector.get(fn.connector) ?? []), fn])
  }
  return new Map([...byConnector.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * Les fonctions du connecteur nommé s'il s'active ; sinon `invalid_arguments` pour un connecteur
 * natif ou ERP, `not_found` pour un nom inconnu, qui liste les connecteurs activables, 20 au plus
 * (AC2, N32).
 */
export function requireActivable(connector: string, functions: readonly CatalogFunction[]): CatalogFunction[] {
  const activable = activableConnectors(functions)
  const found = activable.get(connector)
  if (found) return found
  if (connector === NATIVE_CONNECTOR || functions.some((fn) => fn.connector === connector)) {
    throw new PlatformError("invalid_arguments", `${connector} is built in: it is always active and has no accounts.`)
  }
  const names = boundedList([...activable.keys()]) || "none"
  throw new PlatformError("not_found", `Unknown connector ${connector}. Connectors you can activate: ${names}.`)
}

/**
 * Les connecteurs ouverts de l'organisation, relus à chaque appel (N9) : chaque connecteur activable déclaré, et chaque
 * connecteur privé servi à l'organisation (sa clé), sauf ceux qu'un administrateur a bloqués (une ligne `inactive`), lus
 * en une requête ; sans ceux que l'hôte marque « sur ouverture » et que l'équipe plateforme n'a pas ouverts à
 * l'organisation (`openings.ts`). Ce que voient `find`, `read`, `call`, les pistes de `context` et le contrôle des procédures (`isActive`).
 */
export async function loadOpenConnectors(db: PlatformDb, orgId: string): Promise<Set<string>> {
  const { rows, hidden } = await inTransaction(db, "loadOpenConnectors: connector_activations, private_connectors", async (sql) => ({
    hidden: hiddenAmong(await openingsIn(sql, orgId)),
    rows: await sql<{ connector: string; closed: boolean }[]>`
      select connector, true as closed from platform.connector_activations where org_id = ${orgId} and state = 'inactive'
      union all
      select name, false from platform.private_connectors where org_id = ${orgId} and removed_at is null`,
  }))
  const closed = new Set(rows.filter((row) => row.closed).map((row) => row.connector))
  const own = rows.filter((row) => !row.closed).map((row) => row.connector)
  return new Set([...activableConnectors(catalogFunctions()).keys(), ...own].filter((connector) => !closed.has(connector) && !hidden.has(connector)))
}

/**
 * Les connecteurs adoptés de l'organisation, relus à chaque appel (N9) : débloqués par un administrateur ou ouverts par
 * un premier compte (une ligne `active`), ou qui ont un compte que l'appelant voit (un consentement, un branchement),
 * jamais un connecteur bloqué. Seuls eux sont cités par les exemples de `tools/list` et ont leur ligne dans `context` :
 * tout le catalogue ouvert n'y entre jamais.
 */
export async function loadActiveConnectors(db: PlatformDb, orgId: string): Promise<Set<string>> {
  const { rows, hidden } = await inTransaction(db, "loadActiveConnectors: connector_activations, accounts", async (sql) => ({
    hidden: hiddenAmong(await openingsIn(sql, orgId)),
    rows: await sql<{ connector: string }[]>`
      select connector from platform.connector_activations where org_id = ${orgId} and state = 'active'
      union
      select a.connector from platform.accounts a
       where a.org_id = ${orgId}
         and not exists (select 1 from platform.connector_activations c where c.org_id = a.org_id and c.connector = a.connector and c.state = 'inactive')`,
  }))
  return new Set(rows.map((row) => row.connector).filter((connector) => !hidden.has(connector)))
}

/** La ligne d'activation du connecteur dans l'organisation (clé `org_id, connector`), ou `null`. */
async function activationRow(sql: Tx, orgId: string, connector: string): Promise<ActivationRow | null> {
  const [row] = await sql<ActivationRow[]>`
    select connector, state, activated_by, closed_by, to_json(updated_at) as updated_at
      from platform.connector_activations
     where org_id = ${orgId} and connector = ${connector}`
  return row ?? null
}

/**
 * La ligne d'un connecteur. `activated_by` nomme qui l'a activé (`activatedBy`, la ligne active) ; `closed_by`, qui l'a
 * fermé (`closedBy`, la ligne inactive) : hors de l'annuaire, ou fermé avant que la fermeture ne garde son auteur
 * (`closed_by` nul), un auteur inconnu, `{ userId: null, name: null }`, jamais `null`, qui dit « jamais fermé ».
 */
function connectorView(
  connector: string,
  functions: readonly CatalogFunction[],
  row: ActivationRow | null,
  { directory, scope }: { directory: DirectoryEntry[]; scope: ConnectorScope },
): OrgConnector {
  const active = row?.state === "active"
  // Payé par la clé de l'hôte et jamais adopté : arrêté (`inactive`) sans auteur de fermeture (`closedBy` nul).
  const closed = row !== null ? !active : paidByHostKey(connector)
  const person = (userId: string | null) => (userId ? { userId, name: directory.find((entry) => entry.userId === userId)?.name ?? null } : null)
  const closer = (userId: string | null): NonNullable<OrgConnector["closedBy"]> => {
    const entry = userId ? directory.find((candidate) => candidate.userId === userId) : undefined
    return entry ? { userId: entry.userId, name: entry.name } : { userId: null, name: null }
  }
  const definition = scope.declared(connector)?.definition
  // Le logo d'un connecteur privé n'est pas lu : seul celui d'un connecteur de l'instance a son domaine.
  const instance = declaredConnector(connector)?.definition
  const logoDomain = instance?.logoDomain
  const provider = providerOf(connector)
  return {
    connector,
    label: definition?.label ?? connector,
    ...(definition?.description !== undefined ? { description: definition.description } : {}),
    ...(logoDomain !== undefined ? { logoDomain } : {}),
    // Ce que sert `connectorLogo` : l'image déclarée, sinon le favicon du domaine.
    ...(instance?.logo !== undefined || logoDomain !== undefined ? { hasLogo: true as const } : {}),
    // Ouvert par défaut : `inactive` dit un connecteur bloqué, ou payé par l'hôte et à adopter ; `activatedAt` et `activatedBy`, une adoption.
    state: closed ? "inactive" : "active",
    activatedAt: active ? row.updated_at : null,
    activatedBy: active ? person(row.activated_by) : null,
    functions: functions.map((fn) => ({ name: fn.name, class: fn.class })).sort((a, b) => a.name.localeCompare(b.name)),
    closedBy: closed && row !== null ? closer(row.closed_by) : null,
    accountModes: creatableModes(connector),
    ...(accountsNeverShared(connector) ? { accountsNeverShared: true as const } : {}),
    ...(provider ? { provider } : {}),
  }
}

/**
 * Chaque connecteur activable du catalogue avec son état (ouvert sans ligne, `inactive` bloqué), qui l'a adopté et
 * quand, et ses fonctions (AC3), les connecteurs privés de l'organisation compris (sous leur clé, leurs fonctions sous
 * leur nom servi). Catalogue sans connecteur activable : liste vide, sans lecture des activations.
 */
export async function listConnectorsForOrg(db: PlatformDb, identity: Identity): Promise<OrgConnector[]> {
  const scope = await orgConnectorScope(db, identity)
  const activable = activableConnectors(scope.catalog())
  if (activable.size === 0) return []
  const [rows, directory] = await Promise.all([
    inTransaction(db, "listConnectorsForOrg: connector_activations", (sql) => sql<ActivationRow[]>`
        select connector, state, activated_by, closed_by, to_json(updated_at) as updated_at
          from platform.connector_activations
         where org_id = ${identity.org.id}`),
    memberDirectory(db, identity.org.id),
  ])
  return [...activable.entries()].map(([connector, functions]) =>
    connectorView(connector, functions, rows.find((row) => row.connector === connector) ?? null, { directory, scope }),
  )
}

/** Refus d'activer ou de désactiver (AC2), qui nomme les administrateurs. */
async function reservedToAdministrators(db: PlatformDb, identity: Identity): Promise<PlatformError> {
  const names = administratorNames(await memberDirectory(db, identity.org.id))
  const who = names ? `its administrators (${names})` : "its administrators"
  return new PlatformError("forbidden", `Activating or deactivating connectors at ${identity.org.name} is reserved to ${who}.`)
}

/**
 * Connecteur visé et droit de l'appelant, dans l'ordre : Zod, catalogue, administrateur (AC2 ;
 * `isOrgAdmin`, décidé avant toute écriture, E01-S07 AC23).
 */
async function checkedConnector(db: PlatformDb, identity: Identity, input: unknown) {
  const parsed = connectorRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector } = parsed.data
  const scope = await connectorScopeFor(db, identity, connector)
  const functions = requireActivable(connector, scope.catalog())
  if (!isOrgAdmin(identity)) throw await reservedToAdministrators(db, identity)
  return { connector, functions, scope }
}

/**
 * Débloque ou adopte un connecteur (administrateur). Déjà actif : rien n'est écrit, la date d'activation reste ;
 * sinon la ligne est créée ou repassée à `active`, au nom de l'appelant (AC1). Aucun plafond : le nombre de connecteurs
 * d'une organisation n'est plus limité. Un connecteur dont l'hôte nomme le prestataire (`providers`) ne s'ouvre que
 * depuis une session web (`door.holder`), par un administrateur de l'organisation (`requireProviderAdministrator`), avec
 * l'empreinte du texte en vigueur (`providerDigest`) : absente ou autre, `needs_confirmation` (raison `provider_notice`), le
 * texte à montrer, et rien n'est écrit ; ouvert, la trace s'écrit avec la ligne. Déjà actif, rien n'est demandé ni gardé.
 */
export async function activateConnector(db: PlatformDb, identity: Identity, input: unknown, door: ActivationDoor = {}): Promise<OrgConnector> {
  return (await activateConnectorGesture(db, identity, input, door)).connector
}

/**
 * Ce qu'a fait une activation : adopter un connecteur jamais touché (aucune ligne), débloquer un connecteur bloqué (une
 * ligne `inactive`), ou rien (déjà actif). Le journal de la route les distingue.
 */
export type ActivationGesture = "adopted" | "unblocked" | "unchanged"

/**
 * D'où vient l'activation, lu pour un connecteur à prestataire seulement. `holder` : à qui le jeton a été émis ; absent,
 * inconnu, donc refusé. `page` : l'adresse que le refus donne à remettre à la personne.
 */
export type ActivationDoor = { holder?: TokenHolder; page?: () => Promise<string> }

/** Le refus d'ouvrir un connecteur à prestataire hors d'une session web, avec la page à remettre à la personne. */
async function webOnly(identity: Identity, holder: Exclude<TokenHolder, "web">, page: ActivationDoor["page"]): Promise<PlatformError> {
  const url = await page?.()
  const said = `Only an administrator of ${identity.org.name} opens this connector, from their own web session. Nothing was opened.`
  return webSessionRequired(holder, url ? `${said} Give them the address of the page: ${url}` : said, url ? { url } : {})
}

/** `activateConnector`, avec ce qu'il a fait (`ActivationGesture`), décidé sur la ligne lue sous le verrou exclusif. */
export async function activateConnectorGesture(db: PlatformDb, identity: Identity, input: unknown, { holder = "unknown", page }: ActivationDoor = {}): Promise<{ connector: OrgConnector; gesture: ActivationGesture }> {
  const parsed = activateConnectorSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector, functions, scope } = await checkedConnector(db, identity, parsed.data)
  const orgId = identity.org.id
  const provider = providerOf(connector)
  // La ligne lue, puis écrite si elle n'est pas active, dans la même transaction, sous le verrou de l'activation.
  const done = await inTransaction(db, "activateConnector: connector_activations", async (sql) => {
    await lockActivation(sql, orgId, connector, "exclusive")
    const current = await activationRow(sql, orgId, connector)
    if (current?.state === "active") return { row: current, gesture: "unchanged" as const }
    if (provider) {
      if (holder !== "web") return { refused: holder }
      await requireProviderAdministrator(sql, identity)
      if (parsed.data.providerDigest !== provider.digest) throw providerRefusal(provider)
    }
    await keepDeclaredConnector(sql, connector, scope)
    const [written] = await sql<ActivationRow[]>`
      insert into platform.connector_activations (org_id, connector, state, activated_by)
      values (${orgId}, ${connector}, 'active', ${identity.user.id})
      on conflict (org_id, connector) do update set state = excluded.state, activated_by = excluded.activated_by, closed_by = null
      returning connector, state, activated_by, closed_by, to_json(updated_at) as updated_at`
    const gesture = current ? ("unblocked" as const) : ("adopted" as const)
    if (provider) await keepProviderAuthorization(sql, identity, { connector, gesture }, provider)
    return { row: written, gesture }
  }, "server")
  // Hors de la transaction : bâtir l'adresse de la page relit la base.
  if (done.refused) throw await webOnly(identity, done.refused, page)
  const { row, gesture } = done
  return { connector: connectorView(connector, functions, row, { directory: await memberDirectory(db, orgId), scope }), gesture }
}

/**
 * Bloque un connecteur (administrateur) : ses fonctions cessent aussitôt d'être trouvées, lues et appelées ; ses comptes
 * restent, ils reviennent au déblocage (N13). Jamais touché (ouvert par défaut), il se bloque de même : une ligne
 * inactive, que l'ajout d'un compte ne rouvre pas. Déjà fermé : rien à écrire. La ligne fermée nomme qui
 * l'a fermée (`closed_by`, lu en `closedBy`) ; `activated_by` reste qui l'avait activé, ou, fermé d'avance, l'appelant
 * (la policy d'insertion l'exige). Sous le rôle du serveur, qui tient la liste des connecteurs
 * (`keepDeclaredConnector`), comme `activateConnector`.
 */
export async function deactivateConnector(db: PlatformDb, identity: Identity, input: unknown): Promise<OrgConnector> {
  const { connector, functions, scope } = await checkedConnector(db, identity, input)
  const orgId = identity.org.id
  const userId = identity.user.id
  const { stillActive, closed } = await inTransaction(db, "deactivateConnector: connector_activations", async (sql) => {
    // Exclusif : un compte en cours d'écriture finit d'abord, une écriture qui suit lit le blocage (`barrierIn`).
    await lockActivation(sql, orgId, connector, "exclusive")
    const before = await activationRow(sql, orgId, connector)
    if (before?.state === "inactive") return { stillActive: false, closed: before }
    if (!before) {
      await keepDeclaredConnector(sql, connector, scope)
      const [inserted] = await sql<ActivationRow[]>`
        insert into platform.connector_activations (org_id, connector, state, activated_by, closed_by)
        values (${orgId}, ${connector}, 'inactive', ${userId}, ${userId})
        on conflict (org_id, connector) do nothing
        returning connector, state, activated_by, closed_by, to_json(updated_at) as updated_at`
      // Une ligne posée entre-temps (une activation implicite) : elle se ferme comme une ligne active.
      if (inserted) return { stillActive: false, closed: inserted }
    }
    const changed = await sql<ActivationRow[]>`
      update platform.connector_activations set state = 'inactive', closed_by = ${userId}
       where org_id = ${orgId} and connector = ${connector} and state = 'active'
      returning connector, state, activated_by, closed_by, to_json(updated_at) as updated_at`
    // Aucune ligne changée : déjà inactive, rien à écrire ; encore active, l'écriture n'a pas eu lieu après la décision
    // (course, ou garde-fou de la base) : un conflit (HN-E01S07-6).
    const current = changed[0] ?? (await activationRow(sql, orgId, connector))
    return { stillActive: changed.length === 0 && current?.state === "active", closed: current }
  }, "server")
  if (stillActive) {
    console.error(`[platform] deactivateConnector: ${connector} still active after the update`)
    throw new PlatformError("conflict", `Connector ${connector} at ${identity.org.name} changed meanwhile. Reload it and retry.`)
  }
  return connectorView(connector, functions, closed, { directory: closed ? await memberDirectory(db, orgId) : [], scope })
}

/**
 * Adopte le connecteur d'un compte qui s'ajoute ou se réactive, dans la transaction qui l'écrit
 * (`connecteurs-et-comptes.md` § Écran Connecteurs) : actif, rien ; jamais touché, une ligne `active` au nom de
 * l'appelant, sans plafond ; bloqué par un administrateur (une ligne `inactive`, `closed`) ou payé par la clé de l'hôte
 * sans adoption (`not_adopted`, que seul `activateConnector` lève) : rien n'est écrit, et l'appelant refuse par
 * `closedConnector`, hors de la transaction. Deux comptes ajoutés en même temps sur un connecteur jamais touché lisent
 * tous deux « aucune ligne » sous le verrou partagé : la seconde écriture de la ligne `active` ne fait rien
 * (`on conflict do nothing`), et les deux comptes s'ajoutent. Seul l'ouvreur peut l'avoir posée entre-temps : un
 * blocage prend le verrou exclusif, qui attend la fin de cette transaction. `scope` : la vue qui connaît le connecteur
 * (un connecteur privé, `keepDeclaredConnector`).
 */
export async function openConnectorForAccount(sql: Tx, identity: Identity, connector: string, scope: ConnectorScope = instanceScope): Promise<"open" | ConnectorBarrier> {
  const barrier = await barrierIn(sql, identity.org.id, connector)
  if (barrier) return barrier
  const current = await activationRow(sql, identity.org.id, connector)
  if (current) return "open"
  await keepDeclaredConnector(sql, connector, scope)
  await sql`
    insert into platform.connector_activations (org_id, connector, state, activated_by)
    values (${identity.org.id}, ${connector}, 'active', ${identity.user.id})
    on conflict (org_id, connector) do nothing`
  return "open"
}

/**
 * Un bloc `call` qui appelle une fonction du connecteur : le préfixe `<espace>.` ou `<espace>_act.` comparé tel quel,
 * jamais par `like`, dont `_` est un joker. Les espaces : le nom du connecteur, et celui de ses fonctions (l'espace
 * servi d'un connecteur privé, dont le nom est la clé interne).
 */
function callsConnector(data: unknown, spaces: ReadonlySet<string>): boolean {
  if (!isJsonObject(data) || typeof data.function !== "string") return false
  const space = data.function.split(".")[0]
  return spaces.has(space) || (space.endsWith(ACT_SUFFIX) && spaces.has(space.slice(0, -ACT_SUFFIX.length)))
}

/** Les espaces d'un connecteur : son nom, et l'espace de chacune de ses fonctions, sans `_act`. */
function spacesOf(connector: string, functions: readonly CatalogFunction[]): Set<string> {
  return new Set([connector, ...functions.map((fn) => fn.name.split(".")[0].replace(/_act$/, ""))])
}

/** Lu au niveau 1 au moins : la lecture a le même rang sur l'échelle des nœuds et sur celle des comptes. */
const readable = (level: AccessLevel | AccountLevel | undefined) => (level ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read

/**
 * Ce que coûte la désactivation d'un connecteur activable (E08-S03, AC5, AC11 ; `admin_connector`
 * d'E08-S06) : ses fonctions ; les procédures publiées dont un bloc `call` publié appelle l'une d'elles
 * (les blocs d'un brouillon sont exclus par la requête), avec leur chemin ; le nombre de ses comptes.
 * Un connecteur inconnu ou natif est refusé comme à l'activation. Une lecture de `deactivationImpacts`.
 */
export async function deactivationImpact(db: PlatformDb, identity: Identity, connector: string): Promise<DeactivationImpact> {
  const impacts = await deactivationImpacts(db, identity, [connector])
  return impacts[connector]
}

/**
 * Ce que coûte la fermeture de chacun des connecteurs nommés, en une seule lecture quel que soit leur nombre (l'îlot
 * des outils la lit pour tout connecteur ouvert, ouvert par défaut compris) : blocs et comptes dans une transaction,
 * toutes leurs lignes, les comptes de tous les connecteurs nommés ensemble ; puis les niveaux de l'appelant, en un lot
 * pour les procédures et un pour les comptes. Une procédure ou un compte de niveau 0 pour l'appelant est retiré par le
 * service (`nodeLevels`, `accountLevels`), jamais par la RLS (H123) : ni nommé, ni compté. Chaque connecteur inconnu ou
 * natif est refusé comme à l'activation, avant toute lecture ; aucun connecteur : rien n'est lu.
 */
export async function deactivationImpacts(db: PlatformDb, identity: Identity, connectors: readonly string[]): Promise<Record<string, DeactivationImpact>> {
  const catalog = (await connectorScopeFor(db, identity, ...connectors)).catalog()
  const functions = new Map(connectors.map((connector) => [connector, requireActivable(connector, catalog)]))
  if (functions.size === 0) return {}
  const orgId = identity.org.id
  const names = [...functions.keys()]
  const { blocks, accounts } = await inTransaction(db, "deactivationImpacts: blocks, accounts", async (sql) => ({
    blocks: await sql<{ data: unknown; node_id: string; path: string }[]>`
      select b.data, n.id as node_id, n.path
        from platform.blocks b join platform.nodes n on n.id = b.node_id
       where b.org_id = ${orgId} and b.state = 'published' and b.type = 'call'
         and n.kind = 'procedure' and n.status = 'published'`,
    accounts: await sql<{ id: string; connector: string }[]>`
      select id, connector from platform.accounts where org_id = ${orgId} and connector = any(${names}::text[])`,
  }))
  const calling = new Map(
    names.map((connector) => {
      const spaces = spacesOf(connector, functions.get(connector) ?? [])
      return [connector, new Map(blocks.filter((block) => callsConnector(block.data, spaces)).map((block) => [block.node_id, block.path]))]
    }),
  )
  const [nodeLevel, accountLevel] = await Promise.all([
    nodeLevels(db, identity, [...new Set([...calling.values()].flatMap((nodes) => [...nodes.keys()]))]),
    accountLevels(db, identity, accounts.map((account) => account.id)),
  ])
  return Object.fromEntries(
    names.map((connector) => [
      connector,
      {
        functions: (functions.get(connector) ?? []).map((fn) => fn.name).sort(),
        procedures: [...(calling.get(connector) ?? [])].flatMap(([id, path]) => (readable(nodeLevel.get(id)) ? [path] : [])).sort(),
        accounts: accounts.filter((account) => account.connector === connector && readable(accountLevel.get(account.id))).length,
      },
    ]),
  )
}
