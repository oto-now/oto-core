// Les connecteurs privés servis à une organisation (`connecteurs-prives.md` § Exposition) : la version servie de chacun,
// déclarée comme un connecteur de l'hôte (`declared`, son transport gardé), gardée en mémoire sous (id, version), et la
// vue de l'organisation (`ConnectorScope`) qui les ajoute à ceux de l'instance, construite par requête. Ses fonctions
// sont servies sous l'espace de l'organisation (`custom_erp.search_produits`) ; ses comptes, ses activations et ses
// refus nomment sa clé interne (`custom_<8 hex>`). Aucune organisation ne change la déclaration du processus. Sans ce
// module, une définition enregistrée ne serait ni trouvée ni appelée.
import { toDefinition } from "@otomata_tech/connectors/custom-api"
import { declaredConnector, type ConnectorScope, type DeclaredConnector } from "../catalog/connector-source"
import type { CatalogFunction } from "../catalog/define"
import { catalogFunctions } from "../catalog/registry"
import { declared } from "../connectors/declaration"
import type { ConnectorDefinition } from "../connectors/definition"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { isJsonObject } from "../json"

/** La clé interne d'un connecteur privé, celle que nomment ses comptes (`platform.private_connectors.name`). */
export const PRIVATE_KEY = /^custom_[0-9a-f]{8}$/

/**
 * Un connecteur privé servi : sa clé, son espace, sa version servie, l'origine à laquelle ses secrets sont liés
 * (`secretOrigin`) et le connecteur déclaré, dont les fonctions nomment la clé (`connector`) sous le nom servi.
 */
export type ServedPrivateConnector = { key: string; namespace: string; version: number; origin: string; connector: DeclaredConnector }

/** Les connecteurs déclarés, par identifiant de connecteur privé, sous la version servie qui les a produits. */
const kept = new Map<string, ServedPrivateConnector>()

/** Vide les connecteurs gardés ; les tests seuls. */
export function forgetServedPrivateConnectors(): void {
  kept.clear()
}

/** Aucun don de l'hôte (ni application OAuth, ni champ de l'hôte, ni branchement hébergé), et le transport gardé. */
const GUARDED = { application: null, hostCredentials: null, hostedLinks: null, guarded: true as const }

/**
 * L'origine à laquelle un secret d'un connecteur privé est lié : les origines (`https://hôte`) des adresses fixes vers
 * lesquelles il part (l'API, le jeton, l'identité), triées, séparées par une espace. Le logo, lu sans secret, n'y est
 * pas. Une définition enregistrée les a toutes en `https`, sans port ni identifiants.
 */
export function secretOrigin(document: unknown): string {
  const connector = isJsonObject(document) && isJsonObject(document.connector) ? document.connector : {}
  const auth = isJsonObject(connector.auth) ? connector.auth : {}
  const identity = isJsonObject(auth.identity) ? auth.identity : {}
  const addresses = [connector.base_url, auth.token_url, identity.url].filter((value): value is string => typeof value === "string" && URL.canParse(value))
  return [...new Set(addresses.map((address) => new URL(address).origin))].sort().join(" ")
}

export type ServedRow = { id: string; name: string; namespace: string; version: number }

/**
 * La version servie déclarée : la définition projetée par la lib (`toDefinition`), contrôlée et préparée comme un
 * connecteur de l'hôte, son transport gardé ; ses fonctions nomment la clé interne. L'enregistrement l'a acceptée par le
 * même contrôle : un refus ici vient du paquet monté depuis, une panne (`internal`, journalisée), jamais un connecteur
 * amputé en silence.
 */
export function declaredVersion(row: ServedRow, document: unknown): ServedPrivateConnector {
  let connector: DeclaredConnector
  try {
    // La forme de la lib et `ConnectorDefinition` sont la même structure, sans lien de types entre les deux paquets.
    connector = declared(toDefinition(document) as unknown as ConnectorDefinition, new Set(), new Set(), GUARDED)
  } catch (error) {
    console.error(`[platform] private connector ${row.name} v${row.version} no longer declares (${error instanceof Error ? error.message : String(error)})`)
    throw new PlatformError("internal", "Internal error.")
  }
  const functions = connector.functions.map((fn): CatalogFunction => ({ ...fn, connector: row.name }))
  return { key: row.name, namespace: row.namespace, version: row.version, origin: secretOrigin(document), connector: { ...connector, functions } }
}

/**
 * Les connecteurs privés servis à l'organisation de `identity`, lus sous sa session, par espace ; un retiré n'y est pas.
 * Seule la version servie d'un connecteur que la mémoire n'a pas encore se relit et se déclare.
 */
export async function servedPrivateConnectors(db: PlatformDb, identity: Identity): Promise<ServedPrivateConnector[]> {
  const orgId = identity.org.id
  const rows = await inTransaction(db, "servedPrivateConnectors", (sql) => sql<ServedRow[]>`
    select id, name, namespace, version from platform.private_connectors where org_id = ${orgId} and removed_at is null order by namespace`)
  const missing = rows.filter((row) => kept.get(row.id)?.version !== row.version)
  if (missing.length > 0) {
    // La version relue avec son document : celle qui a pu monter depuis la première lecture.
    const documents = await inTransaction(db, "servedPrivateConnectors: documents", (sql) => sql<(ServedRow & { document: unknown })[]>`
      select c.id, c.name, c.namespace, c.version, v.document
        from platform.private_connectors c
        join platform.private_connector_versions v on v.private_connector_id = c.id and v.version = c.version
       where c.org_id = ${orgId} and c.id = any(${missing.map((row) => row.id)}::uuid[])`)
    for (const row of documents) kept.set(row.id, declaredVersion(row, row.document))
  }
  return rows.flatMap((row) => {
    const served = kept.get(row.id)
    return served ? [served] : []
  })
}

/**
 * Les espaces des connecteurs privés de l'organisation, servis ou retirés (un retiré se rouvre sous le même), lus sous
 * la session de qui appelle : l'API de l'hôte de l'organisation ne les reprend pas.
 */
export async function privateNamespaces(db: PlatformDb, identity: Identity): Promise<string[]> {
  const rows = await inTransaction(db, "privateNamespaces", (sql) => sql<{ namespace: string }[]>`
    select namespace from platform.private_connectors where org_id = ${identity.org.id}`)
  return rows.map((row) => row.namespace)
}

/** La vue d'une organisation sur des connecteurs privés servis : ceux de l'instance, puis les siens sous leur clé. */
function scopeOf(served: readonly ServedPrivateConnector[]): ConnectorScope {
  const byKey = new Map(served.map((item) => [item.key, item]))
  return {
    declared: (name) => declaredConnector(name) ?? byKey.get(name)?.connector ?? null,
    catalog: () => [...catalogFunctions(), ...served.flatMap((item) => item.connector.functions)],
    secretOrigin: (name) => byKey.get(name)?.origin ?? null,
  }
}

/** La vue de l'organisation de `identity` : les connecteurs de l'instance et ses connecteurs privés servis. */
export async function orgConnectorScope(db: PlatformDb, identity: Identity): Promise<ConnectorScope> {
  return scopeOf(await servedPrivateConnectors(db, identity))
}

/**
 * La vue qu'il faut pour ces connecteurs : celle de l'organisation dès que l'un d'eux est une clé de connecteur privé,
 * sinon celle de l'instance, sans lecture.
 */
export async function connectorScopeFor(db: PlatformDb, identity: Identity, ...names: string[]): Promise<ConnectorScope> {
  return names.some((name) => PRIVATE_KEY.test(name)) ? orgConnectorScope(db, identity) : scopeOf([])
}

/**
 * Les fonctions des connecteurs privés servis à l'organisation, à ajouter à `taken` (les fonctions de l'instance et de
 * l'API de l'hôte) : une fonction dont le nom est déjà servi n'y entre pas (l'enregistrement et le rafraîchissement de
 * l'API de l'hôte refusent l'espace d'un autre ; un écart se voit au log, jamais par une fonction qui en cache une autre).
 */
export async function privateCatalogFunctions(db: PlatformDb, identity: Identity, taken: readonly CatalogFunction[]): Promise<CatalogFunction[]> {
  const served = await servedPrivateConnectors(db, identity)
  const names = new Set(taken.map((fn) => fn.name))
  return served.flatMap(({ key, connector }) =>
    connector.functions.filter((fn) => {
      if (!names.has(fn.name)) return true
      console.error(`[platform] private connector ${key}: ${fn.name} is already served by another source`)
      return false
    }),
  )
}
