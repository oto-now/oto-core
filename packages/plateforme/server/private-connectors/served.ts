// Les connecteurs privés servis à une organisation (`connecteurs-prives-exposition.md` § Exposition) : la version servie de chacun,
// déclarée comme un connecteur de l'hôte (`declared`, son transport gardé), gardée en mémoire sous (id, version), et la
// vue de l'organisation (`ConnectorScope`) qui les ajoute à ceux de l'instance, construite par requête. Ses fonctions
// sont servies sous l'espace de l'organisation (`custom_erp.search_produits`) ; ses comptes, ses activations et ses
// refus nomment sa clé interne (`custom_<8 hex>`). Aucune organisation ne change la déclaration du processus. Sans ce
// module, une définition enregistrée ne serait ni trouvée ni appelée.
import { toDefinition } from "@otomata_tech/connectors/custom-api"
import { argumentsCompiler } from "../catalog/arguments"
import { declaredConnector, type ConnectorScope, type DeclaredConnector } from "../catalog/connector-source"
import type { CatalogFunction } from "../catalog/define"
import { catalogFunctions, instanceScope } from "../catalog/registry"
import { declared } from "../connectors/declaration"
import type { ConnectorDefinition } from "../connectors/definition"
import { isKeylessConnector } from "../connectors/keyless"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import type { Identity } from "../identity"
import { isJsonObject } from "../json"
import { addressesOf } from "./validation"

/** La clé interne d'un connecteur privé, celle que nomment ses comptes (`platform.private_connectors.name`). */
export const PRIVATE_KEY = /^custom_[0-9a-f]{8}$/

/**
 * Un connecteur privé servi : sa clé, son espace, sa version servie, l'origine à laquelle ses secrets sont liés
 * (`secretOrigin`) et le connecteur déclaré, dont les fonctions nomment la clé (`connector`) sous le nom servi.
 */
export type ServedPrivateConnector = { key: string; namespace: string; version: number; origin: string; connector: DeclaredConnector }

/** Une version gardée : son connecteur servi, ou `null` pour une version qui ne se déclare plus (écartée, dite une fois). */
type Kept = { version: number; served: ServedPrivateConnector | null }

/**
 * Les versions déclarées, par organisation puis par identifiant de connecteur privé. La liste d'une organisation est
 * refaite à chaque lecture : un connecteur retiré en sort.
 */
const kept = new Map<string, Map<string, Kept>>()

/** Aucun don de l'hôte (ni application OAuth, ni champ de l'hôte, ni branchement hébergé), et le transport gardé. */
const GUARDED = { application: null, hostCredentials: null, hostedLinks: null, guarded: true as const }

/**
 * Les adresses de `addressesOf` vers lesquelles un secret ne part jamais : le logo, lu sans secret (et jamais lu pour un
 * connecteur privé), et l'adresse d'autorisation, ouverte par le navigateur de la personne (`oauth2_user`, hors V1).
 */
const UNBOUND_PLACES = new Set(["connector.logo_domain", "connector.auth.authorize_url"])

/**
 * L'origine à laquelle un secret d'un connecteur privé est lié : les origines (`https://hôte`) des adresses fixes que la
 * validation contrôle (`addressesOf`), hors de celles où aucun secret ne part (`UNBOUND_PLACES`), triées, séparées par
 * une espace. Une adresse que la validation admettrait un jour entre ainsi d'elle-même dans l'origine.
 */
export function secretOrigin(document: unknown): string {
  const connector = isJsonObject(document) && isJsonObject(document.connector) ? document.connector : {}
  const bound = addressesOf(connector).filter(([place, address]) => !UNBOUND_PLACES.has(place) && URL.canParse(address))
  return [...new Set(bound.map(([, address]) => new URL(address).origin))].sort().join(" ")
}

export type ServedRow = { id: string; name: string; namespace: string; version: number }

/**
 * La version servie déclarée : la définition projetée par la lib (`toDefinition`), contrôlée et préparée comme un
 * connecteur de l'hôte, son transport gardé ; ses fonctions nomment la clé interne et portent ce que le registre ne
 * connaît pas d'elle (`privateConnector`). L'enregistrement l'a acceptée par le même contrôle : un refus ici vient du
 * paquet monté depuis ; la version est alors écartée (`null`) et une ligne part au log, comme pour une collision, plutôt
 * qu'une panne de tout le catalogue de l'organisation.
 */
export function declaredVersion(row: ServedRow, document: unknown): ServedPrivateConnector | null {
  let connector: DeclaredConnector
  try {
    // La forme de la lib et `ConnectorDefinition` sont la même structure, sans lien de types entre les deux paquets.
    connector = declared(toDefinition(document) as unknown as ConnectorDefinition, new Set(), new Set(), { ...GUARDED, compile: argumentsCompiler() })
  } catch (error) {
    console.error(`[platform] private connector ${row.name} v${row.version} no longer declares, not served (${error instanceof Error ? error.message : String(error)})`)
    return null
  }
  const privateConnector = { keyless: isKeylessConnector(row.name, { declared: () => connector }), description: connector.definition.description ?? null }
  const functions = connector.functions.map((fn): CatalogFunction => ({ ...fn, connector: row.name, privateConnector }))
  return { key: row.name, namespace: row.namespace, version: row.version, origin: secretOrigin(document), connector: { ...connector, functions } }
}

/**
 * Les connecteurs privés servis à l'organisation de `identity`, lus sous sa session, par espace ; un retiré n'y est pas,
 * ni une version qui ne se déclare plus. Seule la version servie d'un connecteur que la mémoire n'a pas encore se relit
 * et se déclare, dans la même transaction que la liste.
 */
export async function servedPrivateConnectors(db: PlatformDb, identity: Identity): Promise<ServedPrivateConnector[]> {
  const orgId = identity.org.id
  const known = kept.get(orgId) ?? new Map<string, Kept>()
  const { rows, documents } = await inTransaction(db, "servedPrivateConnectors", async (sql) => {
    const rows = await sql<ServedRow[]>`
      select id, name, namespace, version from platform.private_connectors where org_id = ${orgId} and removed_at is null order by namespace`
    const missing = rows.filter((row) => known.get(row.id)?.version !== row.version).map((row) => row.id)
    if (missing.length === 0) return { rows, documents: [] }
    // La version relue avec son document : celle qui a pu monter depuis la première lecture.
    const documents = await sql<(ServedRow & { document: unknown })[]>`
      select c.id, c.name, c.namespace, c.version, v.document
        from platform.private_connectors c
        join platform.private_connector_versions v on v.private_connector_id = c.id and v.version = c.version
       where c.org_id = ${orgId} and c.id = any(${missing}::uuid[])`
    return { rows, documents }
  })
  const fresh = new Map(documents.map((row) => [row.id, row]))
  const next = new Map<string, Kept>()
  for (const row of rows) {
    const document = fresh.get(row.id)
    const entry = document ? { version: document.version, served: declaredVersion(document, document.document) } : known.get(row.id)
    if (entry) next.set(row.id, entry)
  }
  if (next.size > 0) kept.set(orgId, next)
  else kept.delete(orgId)
  return [...next.values()].flatMap((entry) => (entry.served ? [entry.served] : []))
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

/** La vue de l'organisation de `identity` : les connecteurs de l'instance, puis ses connecteurs privés servis, sous leur clé. */
export async function orgConnectorScope(db: PlatformDb, identity: Identity): Promise<ConnectorScope> {
  const served = await servedPrivateConnectors(db, identity)
  const byKey = new Map(served.map((item) => [item.key, item]))
  return {
    declared: (name) => declaredConnector(name) ?? byKey.get(name)?.connector ?? null,
    catalog: () => [...catalogFunctions(), ...served.flatMap((item) => item.connector.functions)],
    secretOrigin: (name) => byKey.get(name)?.origin ?? null,
  }
}

/**
 * La vue qu'il faut pour ces connecteurs : celle de l'organisation dès que l'un d'eux est une clé de connecteur privé,
 * sinon celle de l'instance (`instanceScope`), sans lecture.
 */
export async function connectorScopeFor(db: PlatformDb, identity: Identity, ...names: string[]): Promise<ConnectorScope> {
  return names.some((name) => PRIVATE_KEY.test(name)) ? orgConnectorScope(db, identity) : instanceScope
}

/**
 * Les fonctions des connecteurs privés servis (`servedPrivateConnectors`), à ajouter à `taken` (les fonctions de
 * l'instance et de l'API de l'hôte) : une fonction dont le nom est déjà servi n'y entre pas (l'enregistrement et le
 * rafraîchissement de l'API de l'hôte refusent l'espace d'un autre ; un écart se voit au log, jamais par une fonction
 * qui en cache une autre).
 */
export function privateCatalogFunctions(served: readonly ServedPrivateConnector[], taken: readonly CatalogFunction[]): CatalogFunction[] {
  const names = new Set(taken.map((fn) => fn.name))
  return served.flatMap(({ key, connector }) =>
    connector.functions.filter((fn) => {
      if (!names.has(fn.name)) return true
      console.error(`[platform] private connector ${key}: ${fn.name} is already served by another source`)
      return false
    }),
  )
}
