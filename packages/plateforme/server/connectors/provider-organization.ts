// L'organisation d'un tiers à laquelle tient une application OAuth d'organisation (`application-oauth-d-une-organisation.md`
// § L'adresse de connexion) : retenue au premier compte rangé, exigée ensuite, effacée avec l'application ou son adresse. Le
// nom d'un hôte ne dit pas à lui seul de quelle organisation il est. Sans ce module, un compte d'une autre organisation s'y
// rangerait. L'identifiant lu ne va ni dans un refus, ni dans un log.
import { PlatformError } from "../errors"
import type { Tx } from "../sql"
import { stillActiveAt } from "./consent-address"
import type { ConnectorView } from "./definition"
import type { ConsentFlow } from "./oauth-user"

/** Écrit sur le compte l'organisation du tiers sous laquelle il vient d'être rangé. */
async function keepOnAccount(sql: Tx, accountId: string, organization: string): Promise<void> {
  await sql`update platform.accounts set provider_org_id = ${organization} where id = ${accountId}`
}

/**
 * Retient cette organisation du tiers sur l'application si elle n'en tient aucune, sinon exige la même : un autre
 * identifiant, ou aucun, est refusé (`forbidden`, `provider_organization`). Plusieurs (`organizations`) ne se retiennent jamais : on ne
 * saurait laquelle ; elles passent seulement si l'une est déjà retenue et que chaque appel la porte (`named`). Dans la
 * transaction qui range le compte, après son écriture : la base ne l'écrit que pour qui tient un compte de cette application, et le
 * refus annule tout. Le compte garde l'organisation sous laquelle il est rangé : il ne sert que tant que l'application tient la même
 * (`accountApplication`).
 */
export async function requireSameOrganization(sql: Tx, { accountId, applicationId }: { accountId: string; applicationId: string }, organizations: readonly string[], { label, manageUrl, named }: { label: string; manageUrl: string | null; named: boolean }): Promise<void> {
  const [only] = organizations
  if (organizations.length === 1) {
    const [{ kept }] = await sql<{ kept: string | null }[]>`select platform.keep_provider_organization(${applicationId}, ${only}) as kept`
    if (kept === only) return keepOnAccount(sql, accountId, kept)
  }
  if (organizations.length > 1) {
    const [{ kept }] = await sql<{ kept: string | null }[]>`select provider_org_id as kept from platform.org_oauth_applications where id = ${applicationId}`
    if (named && kept !== null && organizations.includes(kept)) return keepOnAccount(sql, accountId, kept)
    if (kept === null || !named) {
      throw new PlatformError("forbidden", `This account belongs to several ${label} organizations, and nothing says which one is meant: nothing was kept here. ${stillActiveAt(label, manageUrl)} Then connect again with an account of one organization only.`, { reason: "provider_organizations" })
    }
  }
  const said = organizations.length === 0 ? `${label} did not say which of its organizations this account belongs to` : `This account belongs to another ${label} organization than the one this organisation is connected to`
  throw new PlatformError("forbidden", `${said}: nothing was kept here. ${stillActiveAt(label, manageUrl)} Then connect again with an account of the right organization.`, { reason: "provider_organization" })
}

/**
 * Chez un tiers à régions, exige que le tiers ait accordé tous les droits demandés, s'il dit lesquels (RFC 6749 § 5.1 : sans rien
 * dire, ce sont ceux demandés) : un droit de moins ferait échouer plus tard, sans que le refus le nomme. Rien n'est rangé.
 */
export function requireGrantedScopes({ auth, definition: { label } }: { auth: ConsentFlow; definition: ConnectorView }, granted: readonly string[] | null): void {
  if (auth.login?.setting.type !== "choice" || granted === null || auth.scopes.every((scope) => granted.includes(scope))) return
  throw new PlatformError("forbidden", `${label} granted fewer rights than asked: nothing was kept here. ${stillActiveAt(label, auth.revoke?.manageUrl ?? null)} Then connect again and accept them all, or ask an administrator of ${label} to allow them.`, { reason: "granted_scopes" })
}
