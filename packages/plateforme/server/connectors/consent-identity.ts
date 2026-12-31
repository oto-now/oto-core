// Qui vient de consentir (`connecteurs-et-comptes.md` § Consentement d'une personne) : lu chez le tiers avec les jetons neufs, avant
// que rien ne soit rangé. Le parcours lui-même : `consent.ts`.
import { PlatformError } from "../errors"
import { unlockedExclusive, type AccountCredential, type ConsentApplication, type StoredToken } from "./auth"
import { loginSettings } from "./consent-address"
import { plainName } from "./consent-label"
import type { ConnectorView } from "./definition"
import { executeDescribed, valueAt, type PreparedFunction } from "./engine"
import type { ConsentTokens, UserConsentAuth } from "./oauth-user"

/** Le jeton tout neuf d'un consentement, gardé en mémoire le temps de lire l'identité : rien n'est écrit. */
function freshCredential(tokens: ConsentTokens, { auth, application, definition: { label } }: { definition: ConnectorView; auth: UserConsentAuth; application: ConsentApplication }): AccountCredential {
  let kept: StoredToken = { token: tokens.accessToken, expiresAt: tokens.expiresAt }
  const read = async () => kept
  return {
    fields: {},
    settings: loginSettings(auth, application),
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

/** Ce que la base garde d'un identifiant d'organisation du tiers. */
const ORGANIZATION = /^[\x21-\x7e]{1,200}$/

const organizationIn = (answer: unknown, path: string | undefined): string | null => {
  const given = path === undefined ? null : valueAt(answer, path)
  return typeof given === "string" && ORGANIZATION.test(given) ? given : null
}

/**
 * Qui a consenti : la valeur non vide au chemin `identity.path` de la réponse de la fonction d'identité, ou de l'adresse
 * d'identité (un `GET` avec le jeton neuf, préparé comme une fonction : `declaration.ts`) ; et, dans la même réponse,
 * l'identifiant stable de son compte s'il est déclaré (`identity.subject`), que le tiers doit alors rendre, et celui de
 * l'organisation du tiers (`identity.organization` ; `null` : non déclaré, ou non rendu, ce que juge qui range le compte).
 */
export async function consentingIdentity(
  connector: { definition: ConnectorView; auth: UserConsentAuth; application: ConsentApplication; identity: PreparedFunction },
  tokens: ConsentTokens,
  pacingKey: string,
): Promise<{ who: string; subject: string | null; organization: string | null }> {
  const { definition, auth } = connector
  const credential = freshCredential(tokens, connector)
  const { answers } = await executeDescribed(connector.identity, { credential, accountId: pacingKey }, {})
  const who = valueAt(answers[0], auth.identity.path)
  const said = typeof who === "string" || typeof who === "number" ? plainName(String(who)) : ""
  const given = auth.identity.subject === null ? null : valueAt(answers[0], auth.identity.subject)
  const subject = typeof given === "string" || typeof given === "number" ? String(given) : ""
  if (said && (subject || auth.identity.subject === null)) return { who: said, subject: subject || null, organization: organizationIn(answers[0], auth.identity.organization) }
  console.error(`[platform] connector ${definition.name}: identity answer without ${said ? auth.identity.subject : auth.identity.path}`)
  throw new PlatformError("upstream_error", `${definition.label} did not say who connected. Nothing was saved; retry later.`)
}
