// L'adresse de connexion d'un tiers à régions (`application-oauth-d-une-organisation.md` § Un tiers à régions) : un réglage
// `choice`, choisi avec l'application de l'organisation, dont chaque valeur a ses adresses, toutes écrites dans la
// description. Le secret, le code et le jeton de rafraîchissement ne vont qu'à un hôte par région, celui de la connexion ;
// le jeton d'accès, aussi à l'hôte d'API de la même région. Sans ce module, un tiers qui n'a pas ses API à l'hôte où l'on
// s'y connecte ne se décrirait pas, ou son secret partirait à un hôte par adresse.
import { isJsonObject } from "../json"
import type { ConnectorSetting, ConnectorUrlsBySetting, ConnectorView } from "./definition"
import { addressProblem, settingProblem, type AddressSpec } from "./settings"

/** Le réglage d'une région : une liste fermée, sans valeur par défaut. */
export type RegionSetting = Extract<ConnectorSetting, { type: "choice" }>

/** Où lire l'organisation du tiers quand l'identité ne la dit pas : une adresse par région, un chemin, et celui d'une suite. */
export type OrganizationReading = { address: AddressSpec; path: string; more: string | null }

/** Une adresse déclarée, seule (`url`) ou par région (`urls`) ; `null` : ni l'une ni l'autre, ou les deux. */
export function addressIn(url: unknown, urls: unknown): AddressSpec | null {
  if (urls === undefined) return typeof url === "string" ? { template: url } : null
  return url === undefined && isJsonObject(urls) && isJsonObject(urls.values) ? { bySetting: urls as ConnectorUrlsBySetting } : null
}

const ORGANIZATION_KEYS = ["urls", "path", "more"]

/** La lecture de l'organisation déclarée (`identity.organization` en objet), ou le problème. */
export function organizationReading(head: string, given: Record<string, unknown>, settings: readonly ConnectorSetting[]): OrganizationReading | string {
  const where = `${head}: identity organization`
  const unknown = Object.keys(given).find((key) => !ORGANIZATION_KEYS.includes(key))
  if (unknown !== undefined) return `${where} does not take ${unknown}.`
  const address = addressIn(undefined, given.urls)
  if (!address || typeof given.path !== "string" || !given.path) return `${where} needs urls, one address by region, and path.`
  if (given.more !== undefined && (typeof given.more !== "string" || !given.more)) return `${where}: more must be the path that says another page follows.`
  return addressProblem(`${where} urls`, address, settings) ?? { address, path: given.path, more: (given.more as string | undefined) ?? null }
}

const originIn = (address: string): string => new URL(address).origin

/**
 * La région d'où viennent les adresses d'un consentement, ou le problème : un seul réglage `choice`, sans défaut ;
 * l'autorisation, le jeton et la révocation données par région, sur un même hôte pour chacune ; l'identité et l'API aussi
 * par région ; l'identité dit `subject` et `organization`. Aucune adresse ne vient d'une réponse : pas de `fromToken`.
 */
export function regionOf(definition: ConnectorView, head: string, auth: Record<string, unknown>, setting: RegionSetting): { setting: RegionSetting } | string {
  const wrong = settingProblem(definition.name, setting)
  if (wrong) return wrong
  if (setting.default !== undefined) return `${head}: the region setting ${setting.name} takes no default: an administrator chooses it with the application.`
  if (auth.fromToken !== undefined) return `${head}: fromToken is not taken with a region: every address is in the description.`
  const identity = isJsonObject(auth.identity) ? auth.identity : {}
  const revoke = isJsonObject(auth.revoke) ? auth.revoke : {}
  const secretTo: [string, unknown, unknown][] = [
    ["authorizeUrls", auth.authorizeUrl, auth.authorizeUrls],
    ["tokenUrls", auth.tokenUrl, auth.tokenUrls],
    ["revoke urls", revoke.url, revoke.urls],
  ]
  const placed: { where: string; values: Readonly<Record<string, string>> }[] = []
  for (const [where, url, urls] of [...secretTo, ["identity urls", identity.url, identity.urls], ["baseUrls", definition.baseUrl, definition.baseUrls]] as [string, unknown, unknown][]) {
    const spec = addressIn(url, urls)
    if (!spec || "template" in spec) return `${head}: a region needs ${where}, one address for each choice of ${setting.name}.`
    const problem = addressProblem(`${definition.name}: ${where}`, spec, [setting])
    if (problem) return problem
    placed.push({ where, values: spec.bySetting.values })
  }
  for (const region of setting.choices) {
    const login = originIn(placed[0].values[region])
    const elsewhere = placed.slice(1, secretTo.length).find(({ values }) => originIn(values[region]) !== login)
    if (elsewhere) return `${head}: ${elsewhere.where} of ${region} must be on the host of authorizeUrls: the client secret, the code and the refresh token go to one host only.`
  }
  if (!identity.subject || !identity.organization) return `${head}: identity needs subject and organization, who consented and in which organization of the provider.`
  return { setting }
}
