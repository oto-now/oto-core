// L'ouverture d'un connecteur à une organisation (`application-oauth-d-une-organisation.md` § Conception), lue à chaque
// requête : un connecteur « sur ouverture » sans ligne n'existe pas pour elle, par aucune porte (`hiddenAmong`, la vue
// `openedScope`) ; une ligne dit aussi par quelle application OAuth elle s'y connecte, et les domaines de ses personnes.
// L'écriture est à l'équipe plateforme (`opening-changes.ts`). Un hôte qui ne déclare rien ne lit rien : ses requêtes
// restent celles d'avant. Sans ce module, chaque porte redirait la règle, et la première oubliée montrerait le connecteur.
import { applicationFamily, declaredOpenings, type ConnectorScope } from "../catalog/connector-source"
import type { CatalogFunction } from "../catalog/define"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { Tx } from "../sql"

/** Ce qu'une ouverture dit : l'application par laquelle on se connecte désormais, et les domaines des personnes de l'organisation. */
export type Opening = { application: "host" | "org"; domains: string[] }

export type Openings = ReadonlyMap<string, Opening>

const NONE: Openings = new Map()

/** Vrai pour un connecteur qui n'existe qu'ouvert. */
export const isOnOpening = (connector: string): boolean => declaredOpenings().onOpening.has(connector)

/** Vrai quand l'hôte ne déclare ni connecteur « sur ouverture » ni famille : rien n'est alors lu. */
const declaresNone = (): boolean => declaredOpenings().onOpening.size === 0 && declaredOpenings().families.size === 0

/** Les ouvertures de l'organisation, dans la transaction de l'appelant ; rien n'est lu quand l'hôte ne déclare rien. */
export async function openingsIn(sql: Tx, orgId: string): Promise<Openings> {
  if (declaresNone()) return NONE
  const rows = await sql<({ connector: string } & Opening)[]>`
    select connector, application, domains from platform.connector_openings where org_id = ${orgId}`
  return new Map(rows.map(({ connector, application, domains }) => [connector, { application, domains }]))
}

/** Les ouvertures de l'organisation, lues sous la session de la personne. */
export async function loadOpenings(db: PlatformDb, orgId: string): Promise<Openings> {
  if (declaresNone()) return NONE
  return inTransaction(db, "connector_openings", (sql) => openingsIn(sql, orgId))
}

/** L'ouverture d'un connecteur, dans la transaction de l'appelant, ou `null`. */
export const openingIn = async (sql: Tx, orgId: string, connector: string): Promise<Opening | null> => (await openingsIn(sql, orgId)).get(connector) ?? null

/** Les connecteurs « sur ouverture » que ces ouvertures ne portent pas : ils n'existent pas pour l'organisation. */
export const hiddenAmong = (openings: Openings): ReadonlySet<string> => new Set([...declaredOpenings().onOpening].filter((connector) => !openings.has(connector)))

/** Ces fonctions, sans celles d'un connecteur qui n'est pas ouvert à l'organisation. */
export async function openedFunctions(db: PlatformDb, orgId: string, functions: CatalogFunction[]): Promise<CatalogFunction[]> {
  if (declaredOpenings().onOpening.size === 0) return functions
  const hidden = hiddenAmong(await loadOpenings(db, orgId))
  return functions.filter((fn) => fn.origin !== "connecteur" || !hidden.has(fn.connector))
}

/** La vue `scope`, telle que l'organisation la voit : ce qui n'y est pas ouvert n'y est pas déclaré. */
export async function openedScope(db: PlatformDb, identity: Identity, scope: ConnectorScope): Promise<ConnectorScope> {
  if (declaresNone()) return scope
  const openings = await loadOpenings(db, identity.org.id)
  const hidden = hiddenAmong(openings)
  if (openings.size === 0 && hidden.size === 0) return scope
  return {
    declared: (name) => (hidden.has(name) ? null : scope.declared(name)),
    catalog: () => scope.catalog().filter((fn) => !hidden.has(fn.connector)),
    secretOrigin: (name) => scope.secretOrigin(name),
    byOrgApplication: (name) => applicationFamily(name) !== null && openings.get(name)?.application === "org",
  }
}

/** Le refus d'un connecteur qui n'est pas ouvert à l'organisation : celui d'un nom inconnu, il n'y existe pas. */
export const unknownConnector = (connector: string): PlatformError => new PlatformError("not_found", `Unknown connector ${connector}.`)
