// Le domaine d'un compte, lu dans le jeton d'identité que le point de jeton rend avec le code échangé
// (`application-oauth-d-une-organisation.md` § Conception) : ce que le tiers affirme, reçu directement de lui en TLS (OpenID
// Connect Core, § 3.1.3.7), jamais une valeur de l'adresse de retour, qu'un navigateur porte. Jugé avant de ranger quoi que
// ce soit. Sans ce module, un compte d'un autre domaine se connecterait par l'application de l'organisation. Ni le jeton ni
// le domaine lu ne vont dans un refus ou un log.
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"

/** Ce que porte un jeton d'identité, ou `null` : absent, illisible, ou émis pour un autre client. */
function claimsOf(idToken: string | null, clientId: string): Record<string, unknown> | null {
  const [, payload, signature, ...rest] = idToken?.split(".") ?? []
  if (!payload || signature === undefined || rest.length > 0) return null
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
    if (!isJsonObject(claims)) return null
    return claims.aud === clientId || (Array.isArray(claims.aud) && claims.aud.includes(clientId)) ? claims : null
  } catch {
    return null
  }
}

/**
 * Refuse un compte dont le jeton d'identité ne dit pas un des domaines attendus (`forbidden`, `domain`) : domaine absent,
 * étranger, ou jeton absent. Comparé entier, sans casse ; un sous-domaine est un autre domaine. Le consentement donné, lui,
 * vit encore chez le tiers : le refus le dit, avec la page où le retirer (`manageUrl`), que l'hôte déclare.
 */
export function requireExpectedDomain(idToken: string | null, expected: { claim: string; allowed: readonly string[]; clientId: string }, { label, manageUrl }: { label: string; manageUrl: string | null }): void {
  const said = claimsOf(idToken, expected.clientId)?.[expected.claim]
  if (typeof said === "string" && expected.allowed.includes(said.toLowerCase())) return
  throw new PlatformError("forbidden", `This ${label} account is not in the domains expected for this organisation: nothing was kept here. The authorization you just gave may still be active at ${label}: ${manageUrl ? `withdraw it at ${manageUrl}` : "withdraw it in the settings of that account"}. Then connect again with your work account.`, { reason: "domain" })
}
