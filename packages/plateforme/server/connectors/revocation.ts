// La révocation d'un consentement chez le tiers (`connecteurs-et-comptes.md` § Déconnecter et supprimer ; RFC 7009) : la
// demande à l'adresse que déclare la description, et son issue. Elle ne lève jamais : l'effacement chez nous ne dépend pas
// du tiers. Sans ce module, un compte supprimé laisserait chez le tiers une autorisation vivante. Le jeton ne part que là,
// jamais dans un log.
import { PlatformError } from "../errors"
import type { ConsentApplication } from "./auth"
import { flowAddress } from "./consent-address"
import type { ConnectorView } from "./definition"
import { requestRevocation, type ApiRequest, type Fetch } from "./http"
import type { ConsentRevocation } from "./oauth-user"
import { clientPlacement } from "./token-endpoint"

/** Deux envois courts au plus : ce que la déconnexion attend du tiers, le verrou de l'autorisation tenu. */
const ATTEMPTS = 2
const ATTEMPT_TIMEOUT_MS = 4_000

/** De quoi révoquer : la définition, la révocation déclarée, l'application OAuth qui a obtenu le jeton. */
export type RevocationCall = { definition: ConnectorView; revoke: ConsentRevocation; application: ConsentApplication | null; accountId: string }

/** Vrai si rien ne se demande sans l'application : le tiers veut son client, ou l'adresse vient d'elle. */
export const needsApplication = ({ clientAuth, login }: ConsentRevocation): boolean => clientAuth !== "none" || login !== undefined

/** Un refus définitif : un second envoi du même jeton rendrait le même. */
const isFinal = (status: number) => status >= 400 && status < 500 && status !== 429

/**
 * Révoque le jeton chez le tiers ; vrai seulement s'il répond par un 2xx qui ne dit pas d'erreur. Un refus, une panne ou un délai dépassé : faux,
 * après un second essai si la panne peut passer. Un jeton que le tiers dit déjà mort est un refus : rien ne prouve que
 * l'autorisation entière l'est.
 */
export async function revokeAtProvider(call: RevocationCall, token: string, fetcher: Fetch): Promise<boolean> {
  try {
    return await revoked(call, token, fetcher)
  } catch (error) {
    // Une panne imprévue ne retient pas l'effacement ; son nom seul au log, jamais son message, qui pourrait citer l'envoi.
    console.error("[platform] revocation: unexpected failure", error instanceof Error ? error.name : "error")
    return false
  }
}

async function revoked({ definition, revoke, application, accountId }: RevocationCall, token: string, fetcher: Fetch): Promise<boolean> {
  if (needsApplication(revoke) && !application) return false
  const client = revoke.clientAuth === "none" || !application ? { pairs: [], headers: {} } : clientPlacement(revoke.clientAuth, application.clientId, application.clientSecret)
  const { url } = flowAddress(revoke.address, revoke, application)
  const request: ApiRequest = { method: "POST", path: "", headers: client.headers, form: [["token", token], ...client.pairs], pacingKey: `revoke:${accountId}` }
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const api = { label: definition.label, baseUrl: url, timeoutMs: Math.min(definition.timeoutMs, ATTEMPT_TIMEOUT_MS), errors: [] }
      const { status, refused } = await requestRevocation(api, request, fetcher)
      if (!refused) return true
      if (status < 300) return false
      if (isFinal(status)) return false
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error
    }
  }
  return false
}
