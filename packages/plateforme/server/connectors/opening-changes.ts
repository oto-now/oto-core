// L'ouverture d'un connecteur à une organisation, écrite par l'équipe plateforme seule
// (`application-oauth-d-une-organisation.md` § Conception) : la lire, l'ouvrir ou changer son application, la refermer.
// Refermer garde les comptes et leurs jetons : rouvrir les rend. La base refuse l'écriture à toute autre personne ; le droit
// se décide ici, avant la requête. Sans ce module, une organisation ne s'ouvrirait un connecteur qu'à la main en base.
import { connectorOpeningSchema } from "../../schemas/connector-opening"
import { connectorRefSchema } from "../../schemas/connectors"
import { applicationFamily, declaredConnector, declaredConnectors } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { ApplicationState } from "../private-connectors/application"
import type { Tx } from "../sql"
import { lockActivation } from "./adoption"
import { keepDeclaredConnector } from "./declaration"
import { isOnOpening, loadOpenings, openingIn, type Opening } from "./openings"
import { orgApplicationState } from "./org-application"

/** Le refus d'une ouverture à qui n'est pas de l'équipe plateforme. */
export const OPENING_FORBIDDEN = "Only the platform team opens or closes a connector to an organisation."

/**
 * Un connecteur qui s'ouvre organisation par organisation (`onOpening`), ou qu'une organisation peut connecter par sa propre
 * application : son ouverture (`null` : fermé s'il est sur ouverture, sinon ouvert par l'application de l'hôte), et l'état
 * de l'application de l'organisation chez son tiers (`null` : l'ouverture n'en demande pas).
 */
export type OpeningView = { connector: string; label: string; onOpening: boolean; opening: Opening | null; application: ApplicationState | null }

/** Ce qu'une fermeture arrête : les comptes connectés et, parmi eux, combien d'autorisations distinctes ils tiennent chez le tiers. */
export type OpeningImpact = { accounts: number; authorizations: number }

/** Refuse qui n'est pas de l'équipe plateforme. */
export function requireStaff(identity: Identity): void {
  if (!identity.isStaff) throw new PlatformError("forbidden", OPENING_FORBIDDEN)
}

/** Le connecteur nommé, s'il s'ouvre ; sinon le refus. */
function requireOpenable(connector: string): string {
  const declared = declaredConnector(connector)
  if (declared && (isOnOpening(connector) || applicationFamily(connector))) return declared.definition.label
  throw new PlatformError("not_found", `${connector} is not a connector that opens organisation by organisation in this application.`)
}

/** Les connecteurs qui s'ouvrent, et leur ouverture dans l'organisation, triés par nom. */
export async function listOpenings(db: PlatformDb, identity: Identity): Promise<OpeningView[]> {
  requireStaff(identity)
  const openings = await loadOpenings(db, identity.org.id)
  const views: OpeningView[] = []
  for (const { definition } of declaredConnectors()) {
    const { name, label } = definition
    if (!isOnOpening(name) && !applicationFamily(name)) continue
    const opening = openings.get(name) ?? null
    views.push({ connector: name, label, onOpening: isOnOpening(name), opening, application: opening?.application === "org" ? await orgApplicationState(db, identity, name) : null })
  }
  return views.sort((a, b) => a.connector.localeCompare(b.connector))
}

/**
 * Ce que tiennent aujourd'hui les comptes connectés de ce connecteur dans l'organisation : des nombres, aucun compte nommé.
 * `closing` : ceux qu'une fermeture concerne, donc d'un connecteur ouvert à tous les seuls connectés par l'application de
 * l'organisation.
 */
export async function openingImpact(db: PlatformDb, identity: Identity, connector: string, { closing } = { closing: false }): Promise<OpeningImpact> {
  requireStaff(identity)
  requireOpenable(connector)
  const rows = await inTransaction(db, "openingImpact: opened_accounts", (sql) => sql<{ provider_grant: string | null }[]>`
    select provider_grant from platform.opened_accounts(${identity.org.id}, ${connector}, false)
     where ${!closing || isOnOpening(connector)} or application_id is not null`, "server")
  return { accounts: rows.length, authorizations: new Set(rows.flatMap((row) => row.provider_grant ?? [])).size }
}

/** L'ouverture demandée, contrôlée ; ne lit ni n'écrit rien. */
export function checkedOpening(identity: Identity, input: unknown): { connector: string; label: string; application: Opening["application"]; domains: string[] | null } {
  requireStaff(identity)
  const parsed = connectorOpeningSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector, application, domains } = parsed.data
  const label = requireOpenable(connector)
  if (!applicationFamily(connector) && (application === "org" || domains)) {
    throw new PlatformError("invalid_arguments", `${label} connects only through the OAuth application of this application: open it with application host, without domains.`, { reason: "application" })
  }
  if (applicationFamily(connector)?.login && application === "host") {
    throw new PlatformError("invalid_arguments", `${label} connects only through the organisation's own OAuth application: open it with application org, and the domains of its people.`, { reason: "application" })
  }
  return { connector, label, application, domains: domains ? [...new Set(domains)].sort() : null }
}

/**
 * Ouvre un connecteur à l'organisation, ou change par quelle application on s'y connecte (`{ connector, application,
 * domains }`). Les comptes déjà connectés gardent l'application qui les a connectés. Sous le verrou exclusif de
 * l'activation : une connexion en cours finit d'abord, ou lit la nouvelle ouverture.
 */
export async function openConnector(db: PlatformDb, identity: Identity, input: unknown): Promise<Opening> {
  const { connector, application, domains } = checkedOpening(identity, input)
  const orgId = identity.org.id
  return inTransaction(db, "openConnector: connector_openings", async (sql) => {
    await lockActivation(sql, orgId, connector, "exclusive")
    await keepDeclaredConnector(sql, connector)
    const current = await openingIn(sql, orgId, connector)
    // Revenir à l'application de l'hôte garde les domaines : les comptes de l'autre application se jugent encore sur eux.
    const kept = domains ?? current?.domains ?? []
    const written = await writeOpening(sql, { orgId, connector }, { application, domains: kept }, current !== null)
    if (!written) {
      console.error(`[platform] openConnector: no row written for ${connector}`)
      throw new PlatformError("conflict", `The opening of ${connector} to ${identity.org.name} changed meanwhile. Reload it and retry.`)
    }
    return { application, domains: kept }
  }, "server")
}

async function writeOpening(sql: Tx, { orgId, connector }: { orgId: string; connector: string }, { application, domains }: Opening, exists: boolean): Promise<boolean> {
  const rows = exists
    ? await sql`
        update platform.connector_openings set application = ${application}, domains = ${domains}::text[]
         where org_id = ${orgId} and connector = ${connector} returning connector`
    : await sql`
        insert into platform.connector_openings (org_id, connector, application, domains)
        values (${orgId}, ${connector}, ${application}, ${domains}::text[]) returning connector`
  return rows.length > 0
}

/**
 * Referme un connecteur à l'organisation : il n'y existe plus, par aucune porte, dès la requête suivante ; ses comptes et
 * leurs jetons restent, une réouverture les rend. Un connecteur qui n'est pas « sur ouverture » revient à l'application de
 * l'hôte. Rend faux s'il n'était pas ouvert.
 */
export async function closeConnector(db: PlatformDb, identity: Identity, input: unknown): Promise<boolean> {
  requireStaff(identity)
  const parsed = connectorRefSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { connector } = parsed.data
  requireOpenable(connector)
  const orgId = identity.org.id
  const closed = await inTransaction(db, "closeConnector: connector_openings", async (sql) => {
    await lockActivation(sql, orgId, connector, "exclusive")
    return sql`delete from platform.connector_openings where org_id = ${orgId} and connector = ${connector} returning connector`
  }, "server")
  return closed.length > 0
}
