// L'adresse de connexion d'un consentement quand elle vient de l'application OAuth de l'organisation
// (`application-oauth-d-une-organisation.md` § L'adresse de connexion) : un tiers dont chaque organisation a son propre hôte.
// Ce que la description en dit, contrôlé à la déclaration ; puis la seule résolution des adresses du parcours
// (autorisation, jeton, identité, révocation, appels), toutes sur l'adresse de l'application. L'adresse que le tiers rend
// avec un jeton (`fromToken`) se compare à elle à chaque réponse, et n'est jamais suivie. Sans ce module, le secret, le code
// ou un jeton partirait à un hôte que personne n'a saisi.
import { PlatformError } from "../errors"
import type { ConsentApplication } from "./auth"
import type { ConnectorSetting, ConnectorView } from "./definition"
import { regionOf, type RegionSetting } from "./login-region"
import { sameHost } from "./setting-host"
import { resolveAddress, settingProblem, settingValueProblem, type AccountSettings, type AddressSpec, type ResolvedAddress } from "./settings"

/** Le réglage `url` d'où vient l'adresse de connexion, ses hôtes admis dits par `host`. */
export type LoginSetting = (Extract<ConnectorSetting, { type: "url" }> & { readonly host: string }) | RegionSetting

/** L'adresse de connexion d'un parcours : son réglage, et le champ de la réponse de jeton qui doit porter le même hôte (`null` : aucun). */
export type ConsentLogin = { setting: LoginSetting; instance: string | null }

/** Ce qu'il faut d'un parcours pour résoudre ses adresses ; sans `login`, elles sont fixes. */
type Flow = { login?: ConsentLogin }

const HEAD = /^\{([a-z][a-z0-9_]*)\}/
/** Le réglage ou le champ de la réponse de jeton qu'une adresse cite en tête ; `null` : aucun. */
export const headOf = (address: unknown): string | null => (typeof address === "string" ? (HEAD.exec(address)?.[1] ?? null) : null)

/**
 * L'adresse de connexion que déclare un `oauth2_user` ; `null` : ses adresses sont fixes ; un texte : le problème. Un seul
 * réglage, `url`, qui dit `host` ; l'autorisation, le jeton, l'identité et la révocation commencent toutes par lui, et
 * `baseUrl` par lui ou par le champ de `fromToken`, qu'il borne ; l'identité dit `subject` et `organization`.
 */
export function loginOf(definition: ConnectorView, head: string, auth: Record<string, unknown>): ConsentLogin | null | string {
  const settings = definition.settings ?? []
  const { fromToken } = auth
  if (settings.length === 0) return fromToken === undefined ? null : `${head}: fromToken needs a url setting that the login address comes from.`
  const [setting] = settings
  if (settings.length === 1 && setting.type === "choice") {
    const region = regionOf(definition, head, auth, setting)
    return typeof region === "string" ? region : { ...region, instance: null }
  }
  if (settings.length > 1 || setting.type !== "url" || setting.host === undefined) return `${head} takes a single setting, the url its login address comes from, with the host it admits.`
  const wrong = settingProblem(definition.name, setting)
  if (wrong) return wrong
  if (fromToken !== undefined && (!Array.isArray(fromToken) || fromToken.length !== 1 || typeof fromToken[0] !== "string" || fromToken[0] === setting.name)) {
    return `${head}: fromToken takes one field, the address of the API.`
  }
  const instance = (fromToken as [string] | undefined)?.[0] ?? null
  const identity = auth.identity as { url?: unknown; subject?: unknown; organization?: unknown } | undefined
  const revoke = auth.revoke as { url?: unknown } | undefined
  const elsewhere = Object.entries({ authorizeUrl: auth.authorizeUrl, tokenUrl: auth.tokenUrl, "identity url": identity?.url, "revoke url": revoke?.url }).find(([, address]) => headOf(address) !== setting.name)
  if (elsewhere) return `${head}: ${elsewhere[0]} must start with {${setting.name}}: the client secret, the code and the tokens go to one host only.`
  const base = headOf(definition.baseUrl)
  if (base === null || (base !== setting.name && base !== instance)) return `${head}: baseUrl must start with {${setting.name}} or with the field of fromToken.`
  if (instance !== null && base !== instance) return `${head}: fromToken names a field that baseUrl does not start with.`
  if (!identity?.subject || !identity.organization) return `${head}: identity needs subject and organization, who consented and in which organization of the provider.`
  return { setting: setting as LoginSetting, instance }
}

/** Les réglages qu'un parcours résout : l'adresse de l'application, contrôlée à chaque lecture ; aucun sans adresse de connexion. */
export function loginSettings({ login }: Flow, application: Pick<ConsentApplication, "address"> | null): AccountSettings {
  if (!login) return {}
  const address = application?.address
  const problem = address === undefined ? "is not set" : settingValueProblem(login.setting, address)
  if (address !== undefined && problem === null) return { [login.setting.name]: address }
  console.error(`[platform] consent: the login address of an application ${problem}, nothing sent`)
  throw new PlatformError("internal", "Internal error.")
}

/** Une adresse du parcours, résolue sur l'application ; `guarded` dès qu'elle vient d'une saisie. */
export const flowAddress = (spec: AddressSpec, flow: Flow, application: Pick<ConsentApplication, "address"> | null): ResolvedAddress =>
  resolveAddress(spec, loginSettings(flow, application), flow.login ? [flow.login.setting] : [])

/**
 * Vrai si la réponse de jeton porte l'hôte de l'application : le champ `fromToken` déclaré, le même hôte entier. Absent, il
 * est refusé comme un autre : le tiers le documente à chaque réponse, renouvellement compris. Sans champ déclaré, vrai.
 */
export function onApplicationHost({ login }: Flow, application: Pick<ConsentApplication, "address">, answer: Record<string, unknown>): boolean {
  if (!login || login.instance === null) return true
  return application.address !== undefined && sameHost(application.address, answer[login.instance])
}

/** Où la personne retire elle-même l'autorisation qu'elle vient de donner, et qu'un refus laisse chez le tiers. */
export const stillActiveAt = (label: string, manageUrl: string | null): string =>
  `The authorization you just gave may still be active at ${label}: ${manageUrl ? `withdraw it at ${manageUrl}` : "withdraw it in the settings of that account"}.`
