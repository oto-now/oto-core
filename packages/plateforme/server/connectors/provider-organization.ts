// L'organisation d'un tiers à laquelle tient une application OAuth d'organisation (`application-oauth-d-une-organisation.md`
// § L'adresse de connexion) : retenue au premier compte rangé, exigée ensuite, effacée avec l'application ou son adresse. Le
// nom d'un hôte ne dit pas à lui seul de quelle organisation il est. Sans ce module, un compte d'une autre organisation s'y
// rangerait. L'identifiant lu ne va ni dans un refus, ni dans un log.
import { PlatformError } from "../errors"
import type { Tx } from "../sql"
import { stillActiveAt } from "./consent-address"

/**
 * Retient cette organisation du tiers sur l'application si elle n'en tient aucune, sinon exige la même : un autre
 * identifiant, ou aucun (`null`), est refusé (`forbidden`, `provider_organization`). Dans la transaction qui range le compte, après son
 * écriture : la base ne l'écrit que pour qui tient un compte de cette application, et le refus annule tout.
 */
export async function requireSameOrganization(sql: Tx, applicationId: string, organization: string | null, { label, manageUrl }: { label: string; manageUrl: string | null }): Promise<void> {
  if (organization !== null) {
    const [{ kept }] = await sql<{ kept: string | null }[]>`select platform.keep_provider_organization(${applicationId}, ${organization}) as kept`
    if (kept === organization) return
  }
  const said = organization === null ? `${label} did not say which of its organizations this account belongs to` : `This account belongs to another ${label} organization than the one this organisation is connected to`
  throw new PlatformError("forbidden", `${said}: nothing was kept here. ${stillActiveAt(label, manageUrl)} Then connect again with an account of the right organization.`, { reason: "provider_organization" })
}
