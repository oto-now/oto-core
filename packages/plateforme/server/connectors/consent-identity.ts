// Qui vient de consentir (`connecteurs-et-comptes.md` § Consentement d'une personne) : lu chez le tiers avec les jetons neufs, avant
// que rien ne soit rangé. Le parcours lui-même : `consent.ts`.
import { PlatformError } from "../errors"
import { unlockedExclusive, type AccountCredential, type ConsentApplication, type StoredToken } from "./auth"
import { loginSettings } from "./consent-address"
import { plainName } from "./consent-label"
import type { ConnectorView } from "./definition"
import { executeDescribed, valueAt, type PreparedFunction } from "./engine"
import type { OrganizationReading } from "./login-region"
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
      identifying: true,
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

/** Un identifiant d'organisation : un texte, ou un entier que JSON rend sans perte ; sinon `null`. */
function organizationId(given: unknown): string | null {
  if (typeof given === "number") return Number.isSafeInteger(given) && given > 0 ? String(given) : null
  return typeof given === "string" && ORGANIZATION.test(given) ? given : null
}

/** Les valeurs à ce chemin, celles de chaque élément d'une liste rencontrée en route. */
function valuesAt(value: unknown, [segment, ...rest]: string[]): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => valuesAt(item, segment === undefined ? [] : [segment, ...rest]))
  return segment === undefined ? [value] : valuesAt(valueAt(value, segment), rest)
}

/** Les organisations que dit une réponse, sans doublon ; une seule illisible, ou une page de plus annoncée : aucune. */
function organizationsIn(answer: unknown, path: string, more: string | null): string[] {
  const following = more === null ? undefined : valueAt(answer, more)
  if (following !== undefined && following !== null && following !== false) return []
  const given = valuesAt(answer, path.split(".")).map(organizationId)
  return given.includes(null) ? [] : [...new Set(given as string[])]
}

/** La lecture de l'organisation : celle de l'identité, avec sa garde d'adresse, à une autre adresse et sans ses paramètres fixes. */
const organizationCall = ({ fn, ...identity }: PreparedFunction, address: OrganizationReading["address"]): PreparedFunction =>
  ({ ...identity, address, fn: { ...fn, request: { ...fn.request, constants: undefined } } })

/**
 * Qui a consenti : la valeur non vide au chemin `identity.path` de la réponse de la fonction d'identité, ou de l'adresse
 * d'identité (un `GET` avec le jeton neuf, préparé comme une fonction : `declaration.ts`) ; et, dans la même réponse,
 * l'identifiant stable de son compte s'il est déclaré (`identity.subject`), que le tiers doit alors rendre, et celui de
 * l'organisation du tiers (`identity.organization`), dans la même réponse ou par sa propre lecture, avec le même jeton ; aucune :
 * non déclarée, ou non rendue, ce que juge qui range le compte (`provider-organization.ts`).
 */
export async function consentingIdentity(
  connector: { definition: ConnectorView; auth: UserConsentAuth; application: ConsentApplication; identity: PreparedFunction },
  tokens: ConsentTokens,
  pacingKey: string,
): Promise<{ who: string; subject: string | null; organizations: string[] }> {
  const { definition, auth } = connector
  const credential = freshCredential(tokens, connector)
  const { answers } = await executeDescribed(connector.identity, { credential, accountId: pacingKey }, {})
  const who = valueAt(answers[0], auth.identity.path)
  const said = typeof who === "string" || typeof who === "number" ? plainName(String(who)) : ""
  const given = auth.identity.subject === null ? null : valueAt(answers[0], auth.identity.subject)
  const subject = typeof given === "string" || typeof given === "number" ? String(given) : ""
  if (said && (subject || auth.identity.subject === null)) {
    const { organization } = auth.identity
    const read = async ({ address, path, more }: OrganizationReading) =>
      organizationsIn((await executeDescribed(organizationCall(connector.identity, address), { credential, accountId: pacingKey }, {})).answers[0], path, more)
    const organizations = organization === undefined ? [] : typeof organization === "string" ? organizationsIn(answers[0], organization, null) : await read(organization)
    return { who: said, subject: subject || null, organizations }
  }
  console.error(`[platform] connector ${definition.name}: identity answer without ${said ? auth.identity.subject : auth.identity.path}`)
  throw new PlatformError("upstream_error", `${definition.label} did not say who connected. Nothing was saved; retry later.`)
}
