// L'autorisation qu'une personne a donnée chez un tiers (`connecteurs-et-comptes.md` § Déconnecter et supprimer), que
// peuvent partager plusieurs comptes : son empreinte (`accounts.provider_grant`), et le verrou qui range l'un après l'autre
// un consentement et une déconnexion de la même autorisation. Sans ce module, déconnecter un compte révoquerait chez le
// tiers l'autorisation dont un autre vit encore. L'empreinte ne sort ni vers un client, ni par un refus, ni par un log.
import { createHash } from "node:crypto"
import type { Tx } from "../sql"
import type { ConsentApplication } from "./auth"
import type { ConsentRevocation } from "./oauth-user"

/** La classe du verrou consultatif d'une autorisation, clé son empreinte (`database-patterns.md`). */
export const PROVIDER_GRANT_LOCK = 7702

/**
 * L'empreinte de l'autorisation : l'adresse de révocation, ce que le tiers révoque d'un coup (`revocationGroup`, jamais le
 * client : plusieurs clients d'un même groupe tombent ensemble) et l'identifiant stable du compte chez le tiers.
 * Sans la clé du coffre : elle doit rester la même après une rotation, sinon deux comptes d'une même autorisation ne se
 * reconnaîtraient plus. `null` : la description ne dit pas comment révoquer.
 */
export function providerGrant(revoke: ConsentRevocation | null, application: ConsentApplication, subject: string | null): string | null {
  if (revoke === null || subject === null) return null
  // Exigé à la déclaration : sans lui, deux comptes d'une même autorisation ne se reconnaîtraient pas.
  if (application.revocationGroup === undefined) throw new Error("providerGrant: an application that revokes has no revocationGroup.")
  return createHash("sha256").update(JSON.stringify([revoke.address, application.revocationGroup, subject]), "utf8").digest("base64url")
}

/** Prend le verrou de l'autorisation, en l'attendant : une déconnexion le tient le temps d'une demande bornée au tiers. */
export async function waitProviderGrant(sql: Tx, grant: string): Promise<void> {
  await sql`select pg_catalog.pg_advisory_xact_lock(${PROVIDER_GRANT_LOCK}, pg_catalog.hashtext(${grant}::text))`
}

/** Prend le verrou de l'autorisation sans l'attendre ; `false` : un autre geste le tient. */
export async function lockProviderGrant(sql: Tx, grant: string): Promise<boolean> {
  const [{ locked }] = await sql<{ locked: boolean }[]>`
    select pg_catalog.pg_try_advisory_xact_lock(${PROVIDER_GRANT_LOCK}, pg_catalog.hashtext(${grant}::text)) as locked`
  return locked
}
