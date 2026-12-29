// Qui vient de consentir (`connecteurs-et-comptes.md` § Consentement d'une personne) : lu chez le tiers avec les jetons neufs, avant
// que rien ne soit rangé. Le parcours lui-même : `consent.ts`.
import { PlatformError } from "../errors"
import { unlockedExclusive, type AccountCredential, type ConsentApplication, type StoredToken } from "./auth"
import { plainName } from "./consent-label"
import type { ConnectorView } from "./definition"
import { executeDescribed, valueAt, type PreparedFunction } from "./engine"
import type { ConsentTokens, UserConsentAuth } from "./oauth-user"

/** Le jeton tout neuf d'un consentement, gardé en mémoire le temps de lire l'identité : rien n'est écrit. */
function freshCredential(tokens: ConsentTokens, application: ConsentApplication, label: string): AccountCredential {
  let kept: StoredToken = { token: tokens.accessToken, expiresAt: tokens.expiresAt }
  const read = async () => kept
  return {
    fields: {},
    settings: {},
    tokens: {
      read,
      write: async (token) => {
        kept = token
        return true
      },
      exclusive: unlockedExclusive(read),
    },
    consent: {
      application,
      refreshToken: tokens.refreshToken,
      renewed: async (token) => {
        kept = token
      },
      revoked: async () => new PlatformError("upstream_error", `${label} refused the authorization it had just given. Connect the account again.`),
    },
  }
}

/**
 * Qui a consenti : la valeur non vide au chemin `identity.path` de la réponse de la fonction d'identité, ou de l'adresse
 * d'identité (un `GET` avec le jeton neuf, préparé comme une fonction : `declaration.ts`) ; et, dans la même réponse,
 * l'identifiant stable de son compte s'il est déclaré (`identity.subject`), que le tiers doit alors rendre.
 */
export async function consentingIdentity(
  connector: { definition: ConnectorView; auth: UserConsentAuth; application: ConsentApplication; identity: PreparedFunction },
  tokens: ConsentTokens,
  pacingKey: string,
): Promise<{ who: string; subject: string | null }> {
  const { definition, auth } = connector
  const credential = freshCredential(tokens, connector.application, definition.label)
  const { answers } = await executeDescribed(connector.identity, { credential, accountId: pacingKey }, {})
  const who = valueAt(answers[0], auth.identity.path)
  const said = typeof who === "string" || typeof who === "number" ? plainName(String(who)) : ""
  const given = auth.identity.subject === null ? null : valueAt(answers[0], auth.identity.subject)
  const subject = typeof given === "string" || typeof given === "number" ? String(given) : ""
  if (said && (subject || auth.identity.subject === null)) return { who: said, subject: subject || null }
  console.error(`[platform] connector ${definition.name}: identity answer without ${said ? auth.identity.subject : auth.identity.path}`)
  throw new PlatformError("upstream_error", `${definition.label} did not say who connected. Nothing was saved; retry later.`)
}
