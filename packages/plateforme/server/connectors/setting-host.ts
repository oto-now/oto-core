// L'hôte d'un réglage `url` qui déclare `host` (`application-oauth-d-une-organisation.md` § L'adresse de connexion) : la
// seule règle qui dit quelles adresses il admet, et si l'adresse qu'un tiers rend avec un jeton est sur le même hôte. La
// base porte la même en contrainte (`org_oauth_applications_address_check`). Sans ce module, un secret ou un jeton partirait
// à une adresse que la description n'admet pas. Aucun refus ne cite la valeur reçue.

const SCHEME = "https://"
/** Ce que porte un hôte ici, quoi que dise le motif : de l'ASCII minuscule. Ni identifiants, ni port, ni chemin, ni point final. */
const HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/

/** Le problème du motif `host` déclaré ; `null` : aucun. */
export function hostPatternProblem(host: unknown): string | null {
  if (typeof host !== "string" || !host.startsWith("^") || !host.endsWith("$")) return "host must be an anchored pattern (^…$)"
  try {
    new RegExp(host)
  } catch {
    return "host is not a valid regular expression"
  }
  return null
}

/** Pourquoi cette adresse est refusée, ou `null` : `https://` et un hôte que le motif satisfait en entier, rien d'autre. */
export function settingHostProblem(pattern: string, value: string): string | null {
  if (!value.startsWith(SCHEME)) return "must start with https://"
  const host = value.slice(SCHEME.length)
  if (!HOST.test(host)) return "must be https:// and a host in lowercase ASCII, without credentials, port, path, query, fragment nor trailing slash"
  // Entier même si le motif porte une alternative : ses propres ancres n'en tiendraient qu'une branche.
  return new RegExp(`^(?:${pattern})$`).test(host) ? null : `must be on a host that matches ${pattern}`
}

/** Vrai si `given`, une adresse rendue avec un jeton, est l'adresse de connexion, une barre oblique finale près. Comparée, jamais suivie. */
export const sameHost = (login: string, given: unknown): boolean => given === login || given === `${login}/`
