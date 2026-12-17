// L'organisation d'une requête de la porte et l'origine de ses liens : l'organisation que l'hôte désigne (`servedOrg`),
// l'adresse qu'il choisit (`servedHost`) ou l'adresse appelée ; les liens qu'il donne (`links`) ou l'adresse qui a désigné
// l'organisation (`identityLinkOrigin`). Sans ce module, `handler.ts` passait le plafond de lignes.
import { PlatformError } from "../server/errors"
import { normalizeHost, orgLinkBase, servedHost, servedOrg, type IdentityOrg, type OrgKey, type OrgLinkBase, type OrgLinks, type ServedHost, type ServedOrg } from "../server/identity"
import { identityLinkOrigin } from "./session"

/** Ce que la porte lit des options de l'hôte pour l'organisation et ses liens (`PlatformRequestOptions`). */
type OrgOptions = { host: string | null; servedHost?: ServedHost; servedOrg?: ServedOrg; links?: OrgLinks }

/**
 * Ce qui désigne l'organisation : celle que l'hôte désigne (`servedOrg`), ou l'adresse qu'il choisit (`servedHost`), lues
 * à chaque requête, sinon l'adresse appelée, brute (port compris, que `linkOrigin` garde sur le poste local).
 */
export function orgKey(request: Request, options: OrgOptions): Promise<OrgKey> {
  const called = { host: normalizeHost(options.host), request }
  if (options.servedOrg) return servedOrg(options.servedOrg, called)
  if (!options.servedHost) return Promise.resolve(options.host)
  return servedHost(options.servedHost, called)
}

/**
 * Ce qui manque ou se contredit dans les options d'organisation : `servedOrg` sans `links` (aucune adresse d'où tirer les
 * liens), ou avec `servedHost` (deux sources de l'organisation). `null` : rien.
 */
export function orgOptionsProblem(options: Omit<OrgOptions, "host">): string | null {
  if (options.servedOrg && options.servedHost) return "Pass either the organisation the host designates (org) or the address it serves (host), not both."
  if (options.servedOrg && !options.links) return "An organisation designated by the host (org) needs the origin of its links (links)."
  return null
}

/** Des options d'organisation qui se contredisent : une panne de l'hôte (500), journalisée, avant toute lecture. */
export function requireOrgOptions(options: Omit<OrgOptions, "host">): void {
  const problem = orgOptionsProblem(options)
  if (!problem) return
  console.error(`[platform] api: ${problem}`)
  throw new PlatformError("internal", "Internal error.")
}

/**
 * Les liens de l'organisation de la requête : ceux que l'hôte donne (`links`), sinon l'adresse qui l'a désignée
 * (`identityLinkOrigin`). Une organisation que l'hôte désigne sans lui donner de liens est une panne (500), journalisée.
 */
export async function requestLinks(options: OrgOptions, key: OrgKey, org: IdentityOrg): Promise<OrgLinkBase> {
  if (!options.links) return { origin: identityLinkOrigin(typeof key === "string" ? key : null) }
  const base = await orgLinkBase(options.links, org)
  if (base) return base
  console.error("[platform] api: the host gives no links for the organisation it serves")
  throw new PlatformError("internal", "Internal error.")
}
