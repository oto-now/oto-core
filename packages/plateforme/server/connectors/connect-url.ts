// L'adresse stable de la connexion d'un connecteur (`connexion-par-l-agent.md`) : `<origine>/connect/<connecteur>?space=…`.
// À part de `connect-link.ts`, qui lit le catalogue : `rules.ts` cite cette adresse, et le catalogue lit `rules.ts`.
import { PlatformError } from "../errors"

/** Le chemin de la page de connexion d'un connecteur, sous l'adresse de l'organisation. */
export const CONNECT_PATH = "/connect"

/** L'espace où le compte se connecte : celui de la personne, celui de l'organisation, celui d'une équipe (par slug). */
export type ConnectSpace = { kind: "user" } | { kind: "org" } | { kind: "team"; slug: string }

/** L'espace tel que l'adresse le dit : `me`, `org`, `team:<slug>`. */
export function spaceParam(space: ConnectSpace): string {
  if (space.kind === "user") return "me"
  return space.kind === "org" ? "org" : `team:${space.slug}`
}

/** L'espace d'une adresse, déjà validé par son schéma (`connectSpaceSchema` : `me`, `org`, `team:<slug>`). */
export function parseSpace(text: string): ConnectSpace {
  if (text === "me") return { kind: "user" }
  if (text === "org") return { kind: "org" }
  return { kind: "team", slug: text.slice("team:".length) }
}

/**
 * L'origine de l'organisation appelée, telle qu'une adresse la prend : `https://acme.example.test`, sans chemin. Absente
 * ou malformée, c'est une erreur de configuration de l'hôte (son adresse publique), dite et journalisée, jamais une
 * adresse devinée.
 */
export function checkedOrigin(origin: string | null | undefined): string {
  if (origin) {
    try {
      const url = new URL(origin)
      if ((url.protocol === "https:" || url.protocol === "http:") && url.origin === origin) return origin
    } catch {
      // Malformée : refusée plus bas, comme absente.
    }
  }
  console.error(`[platform] connect link: no public address to build it from (${JSON.stringify(origin ?? null)})`)
  throw new PlatformError(
    "internal",
    "The public address of this organisation is not known, so the connection link cannot be built. Ask whoever runs this application to set its public address.",
  )
}

/**
 * L'adresse stable de la connexion d'un connecteur, dans un espace ; `activate` : celle qu'un administrateur ouvre pour
 * l'activer ; `account` : celle de la clé d'un compte existant (son identifiant, qui n'est pas un secret).
 */
export function connectionUrl(
  origin: string | null | undefined,
  connector: string,
  space: ConnectSpace,
  options: { access?: string | null; activate?: boolean; account?: string } = {},
): string {
  const url = new URL(`${CONNECT_PATH}/${encodeURIComponent(connector)}`, checkedOrigin(origin))
  url.searchParams.set("space", spaceParam(space))
  if (options.access) url.searchParams.set("access", options.access)
  if (options.activate) url.searchParams.set("activate", "1")
  if (options.account) url.searchParams.set("account_id", options.account)
  return url.toString()
}
