// Les réglages d'un compte et les adresses qui les citent (`connecteurs-et-comptes.md` § Comptes à plusieurs champs et
// réglages) : contrôle d'un réglage et d'un gabarit à la déclaration, d'une valeur à la saisie, puis résolution de
// l'adresse à chaque appel. Sans ce module, une adresse saisie (le serveur d'un standard, le sous-domaine d'un tenant,
// une région) ne se dirait pas, et une valeur libre se glisserait dans une adresse sans garde. Une adresse libre
// (réglage `url`, ou `text` dans un gabarit) est en plus gardée à chaque appel par `address-guard.ts`. L'identité d'un
// compte rattaché (`accountIdentity`) se cite comme un réglage, dans l'adresse de base seulement, après l'hôte. Un
// en-tête du connecteur (`headers`) cite un réglage `choice` ou `text` de la même façon, résolu à chaque appel ; un
// paramètre de query d'une fonction (`request.querySettings`) nomme un tel réglage et en prend la valeur.
import { isIP } from "node:net"
import { PathSegmentRefused, pathSegment } from "@otomata_tech/connectors/path-segment"
import type { ConnectorAccountForm } from "../../schemas"
import type { DeclaredAccess } from "../catalog/connector-source"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { ConnectorDefinition, ConnectorFunctionDefinition, ConnectorSetting, ConnectorUrlsBySetting } from "./definition"
import { isPublicAddress } from "./address-guard"
import { hostPatternProblem, settingHostProblem } from "./setting-host"

/** Ce qu'une valeur `text` ou `choice` peut porter pour entrer dans une adresse : lettres, chiffres, `-` et `_`. */
const SUBSTITUTABLE = /^[A-Za-z0-9_-]+$/
const SETTING_NAME = /^[a-z][a-z0-9_]{0,39}$/
const PLACEHOLDER = /\{([^{}]*)\}/g
/** Au plus, en caractères, une valeur de réglage : une adresse tient largement. */
export const SETTING_VALUE_MAX = 2000

/** Les réglages d'un compte, par nom, en clair. */
export type AccountSettings = Readonly<Record<string, string>>

/** Une adresse déclarée : un gabarit (adresse fixe comprise) ou une adresse par valeur d'un réglage `choice`. */
export type AddressSpec = { template: string } | { bySetting: ConnectorUrlsBySetting }

/** Une adresse résolue ; `guarded` : son hôte vient d'une saisie (réglage `url` ou `text`), gardé à chaque appel. */
export type ResolvedAddress = { url: string; guarded: boolean }

/** Une adresse `https://` sans `/` final, sans identifiants, sans query ni fragment ; `null` : bien formée. */
export function httpsAddressProblem(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return "is not an address"
  }
  if (url.protocol !== "https:") return "must start with https://"
  if (url.username || url.password || url.search || url.hash || value.endsWith("/")) return "must have no credentials, query, fragment nor trailing slash"
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (isIP(host) && !isPublicAddress(host)) return "must not be a private, loopback, link-local or metadata address"
  return null
}

/** Les clés que chaque sorte de réglage connaît : une autre est refusée à la déclaration, jamais ignorée (elle changerait en silence ce qui se saisit). */
const SETTING_KEYS: Readonly<Record<ConnectorSetting["type"], readonly string[]>> = {
  choice: ["choices", "default"],
  text: ["pattern", "readFrom"],
  url: ["host"],
}

/** Le problème d'un réglage déclaré ; `null` : aucun. */
export function settingProblem(connector: string, setting: ConnectorSetting): string | null {
  const head = `${connector}: setting ${JSON.stringify(String(setting?.name))}`
  if (typeof setting?.name !== "string" || !SETTING_NAME.test(setting.name)) return `${head} needs a name in lowercase ASCII letters, digits and _.`
  if (typeof setting.label !== "string" || !setting.label.trim() || setting.label.length > 80) return `${head} needs a label of 1 to 80 characters.`
  const known = Object.hasOwn(SETTING_KEYS, setting.type) ? SETTING_KEYS[setting.type] : null
  const unknown = known && Object.entries(setting).find(([key, value]) => value !== undefined && !["name", "label", "type", ...known].includes(key))
  if (unknown) return `${head} does not take ${unknown[0]}; the package would ignore it.`
  if (setting.type === "url") {
    const wrong = setting.host === undefined ? null : hostPatternProblem(setting.host)
    return wrong && `${head}: ${wrong}.`
  }
  if (setting.type === "choice") {
    const { choices } = setting
    if (!Array.isArray(choices) || choices.length < 2 || new Set(choices).size !== choices.length || !choices.every((choice) => typeof choice === "string" && SUBSTITUTABLE.test(choice))) {
      return `${head}: choices must list at least two distinct values of letters, digits, - and _.`
    }
    if (setting.default !== undefined && !choices.includes(setting.default)) return `${head}: default must be one of its choices.`
    return null
  }
  if (setting.type === "text") {
    if (typeof setting.pattern !== "string" || !setting.pattern.startsWith("^") || !setting.pattern.endsWith("$")) return `${head}: pattern must be anchored (^…$).`
    try {
      new RegExp(setting.pattern)
    } catch {
      return `${head}: pattern is not a valid regular expression.`
    }
    return null
  }
  return `${head}: type must be choice, text or url.`
}

/** L'hôte d'une adresse d'essai, `null` si elle ne se lit pas. */
function hostOf(address: string): string | null {
  try {
    return new URL(address).host
  } catch {
    return null
  }
}

/**
 * Le problème d'une adresse où l'identité du compte (`{identity}`) remplace l'une ou l'autre valeur d'essai : elle ne se
 * cite qu'après l'hôte, qui ne doit pas changer avec elle ; `null` : aucun.
 */
function identityPlaceProblem(where: string, sampleWith: (value: string) => string, identity: string): string | null {
  const [left, right] = [hostOf(sampleWith("x")), hostOf(sampleWith("y"))]
  return left !== null && left === right ? null : `${where}: the account identity {${identity}} may only follow the host.`
}

/**
 * Le problème d'une adresse déclarée (`baseUrl`, `tokenUrl`, ou leur forme par réglage) ; `null` : aucun. Un réglage
 * `url` ne se cite qu'en tête, à la place du schéma et de l'hôte ; un autre réglage, qu'après `https://`. `identity` :
 * le nom de l'identité d'un compte rattaché, que l'adresse de base seule peut citer, après l'hôte.
 */
export function addressProblem(where: string, spec: AddressSpec, settings: readonly ConnectorSetting[], identity?: string): string | null {
  const byName = new Map(settings.map((setting) => [setting.name, setting]))
  if ("bySetting" in spec) {
    const setting = byName.get(spec.bySetting.setting)
    if (setting?.type !== "choice") return `${where} must name a choice setting.`
    const values = spec.bySetting.values ?? {}
    const keys = Object.keys(values).sort()
    if (keys.join(",") !== [...setting.choices].sort().join(",")) return `${where} must give one address to each choice of ${setting.name}.`
    for (const value of Object.values(values)) {
      const named = typeof value === "string" ? [...value.matchAll(PLACEHOLDER)].map((match) => match[1]) : []
      const other = named.find((name) => name !== identity)
      if (other !== undefined) return `${where} cites {${other}}, which only the account identity may be in an address by setting.`
      const sampleWith = (sample: string) => String(value).replace(PLACEHOLDER, sample)
      if (typeof value !== "string" || httpsAddressProblem(sampleWith("x")) !== null) {
        return `${where}: ${JSON.stringify(String(value))} must be an https:// address without a trailing slash.`
      }
      const misplaced = named.length > 0 && identity !== undefined ? identityPlaceProblem(where, sampleWith, identity) : null
      if (misplaced) return misplaced
    }
    return null
  }
  const { template } = spec
  if (typeof template !== "string") return `${where} must be an https:// address.`
  const names = [...template.matchAll(PLACEHOLDER)].map((match) => match[1])
  const unknown = names.find((name) => !byName.has(name) && name !== identity)
  if (unknown !== undefined) return `${where} cites {${unknown}}, which is not a setting.`
  const fromSettings = names.filter((name) => name !== identity)
  const url = fromSettings.find((name) => byName.get(name)?.type === "url")
  if (url !== undefined && (!template.startsWith(`{${url}}`) || fromSettings.length > 1)) return `${where}: url setting {${url}} must open the address, alone.`
  if (url === undefined && !template.startsWith("https://")) return `${where} must start with https:// or with a url setting.`
  if (template.endsWith("/")) return `${where} must have no trailing slash.`
  // Valeurs d'essai, au motif de chaque réglage : la forme de l'adresse se contrôle comme une adresse fixe.
  const sampleWith = (forIdentity: string) =>
    template.replace(PLACEHOLDER, (_whole, name: string) => (name === identity ? forIdentity : byName.get(name)?.type === "url" ? "https://example.com" : "x"))
  if (httpsAddressProblem(sampleWith("x")) !== null) return `${where} must be an https:// address without a trailing slash.`
  return identity !== undefined && names.includes(identity) ? identityPlaceProblem(where, sampleWith, identity) : null
}

/** Vrai si l'adresse déclarée cite l'identité `name` (dans chaque adresse, pour une adresse par réglage). */
export function citesIdentity(spec: AddressSpec, name: string): boolean {
  const cites = (address: string) => [...address.matchAll(PLACEHOLDER)].some((match) => match[1] === name)
  return "bySetting" in spec ? Object.values(spec.bySetting.values).every(cites) : cites(spec.template)
}

/** Le problème d'une valeur saisie pour un réglage ; `null` : aucun. */
export function settingValueProblem(setting: ConnectorSetting, value: string): string | null {
  if (value.length > SETTING_VALUE_MAX) return `is longer than ${SETTING_VALUE_MAX} characters`
  if (setting.type === "url") return setting.host === undefined ? httpsAddressProblem(value) : settingHostProblem(setting.host, value)
  if (!SUBSTITUTABLE.test(value)) return "may only hold letters, digits, - and _"
  if (setting.type === "choice") return setting.choices.includes(value) ? null : `must be one of ${setting.choices.join(", ")}`
  if (setting.type === "text") return new RegExp(setting.pattern).test(value) ? null : `must match ${setting.pattern}`
  return "is not a known kind of setting"
}

/**
 * Les réglages d'un compte tels que l'appel les lit : chaque réglage déclaré, sa valeur gardée ou son défaut. Rend le
 * premier réglage manquant ou devenu invalide (la déclaration a pu changer depuis la saisie), avec la raison.
 */
export function accountSettings(definition: ConnectorDefinition, stored: AccountSettings): { settings: AccountSettings } | { problem: { label: string; reason: string } } {
  const settings: Record<string, string> = {}
  for (const setting of definition.settings ?? []) {
    const value = Object.hasOwn(stored, setting.name) ? stored[setting.name] : setting.type === "choice" ? setting.default : undefined
    if (value === undefined) return { problem: { label: setting.label, reason: "is not set" } }
    const problem = settingValueProblem(setting, value)
    if (problem !== null) return { problem: { label: setting.label, reason: problem } }
    settings[setting.name] = value
  }
  return { settings }
}

/** L'adresse déclarée d'un connecteur : `baseUrl` ou `baseUrls`. */
export function baseAddress(definition: ConnectorDefinition): AddressSpec | null {
  if (definition.baseUrls !== undefined) return definition.baseUrl === undefined ? { bySetting: definition.baseUrls } : null
  return typeof definition.baseUrl === "string" ? { template: definition.baseUrl } : null
}

/** L'identité d'un compte rattaché, telle que l'adresse de base la cite : son nom et la valeur du compte (`linked_id`). */
export type AddressIdentity = { name: string; value: string }

/** La valeur de l'identité, encodée ; absente alors que l'adresse la cite : le compte n'a pas été ouvert pour elle. */
function identityValue(name: string, identity: AddressIdentity | undefined): string {
  if (identity?.name === name) {
    try {
      return pathSegment(identity.value, name)
    } catch (error) {
      if (!(error instanceof PathSegmentRefused)) throw error
      console.error(`[platform] connector address: account identity ${error.message}`)
      throw new PlatformError("internal", "Internal error.")
    }
  }
  console.error(`[platform] connector address cites {${name}} without the account identity`)
  throw new PlatformError("internal", "Internal error.")
}

/**
 * L'adresse résolue sur les réglages du compte (déjà contrôlés par `accountSettings`) et sur l'identité d'un compte
 * rattaché (déjà contrôlée contre son motif). Gardée (`guarded`) dès qu'un réglage `url` ou `text` y entre : son hôte
 * vient d'une saisie ; l'identité, citée après l'hôte, ne le change pas.
 */
export function resolveAddress(spec: AddressSpec, settings: AccountSettings, declared: readonly ConnectorSetting[], identity?: AddressIdentity): ResolvedAddress {
  if ("bySetting" in spec) {
    const url = spec.bySetting.values[settings[spec.bySetting.setting]].replace(PLACEHOLDER, (_whole, name: string) => identityValue(name, identity))
    return { url, guarded: false }
  }
  let guarded = false
  const url = spec.template.replace(PLACEHOLDER, (_whole, name: string) => {
    const type = declared.find((setting) => setting.name === name)?.type
    // Un nom qui n'est pas un réglage est l'identité du compte (la déclaration n'en admet pas d'autre).
    if (type === undefined) return identityValue(name, identity)
    if (type !== "choice") guarded = true
    return settings[name]
  })
  return { url, guarded }
}

/**
 * Le problème des en-têtes du connecteur (`headers`) ; `null` : aucun. Une valeur ne cite, en `{nom}`, qu'un réglage
 * `choice` ou `text` déclaré, jamais un réglage `url` (une adresse n'a pas sa place dans un en-tête), et ne porte aucune
 * accolade hors d'une citation (règle 6 de la lib de connecteurs).
 */
export function headersProblem(definition: ConnectorDefinition): string | null {
  const byName = new Map((definition.settings ?? []).map((setting) => [setting.name, setting]))
  for (const [header, value] of Object.entries(definition.headers ?? {})) {
    const where = `${definition.name}: header ${header}`
    if (/[{}]/.test(value.replace(PLACEHOLDER, ""))) return `${where} has a brace outside a {setting} citation.`
    for (const [, name] of value.matchAll(PLACEHOLDER)) {
      const type = byName.get(name)?.type
      if (type === undefined) return `${where} cites {${name}}, which is not a setting.`
      if (type === "url") return `${where} cites {${name}}, a url setting: a header cites a choice or text setting only.`
    }
  }
  return null
}

/** Deux paramètres de query qu'une API peut lire comme un seul : la casse et un `[]` final ne les distinguent pas. */
function sameQueryName(one: string, other: string): boolean {
  const bare = (name: string) => name.replace(/\[\]$/, "").toLowerCase()
  return bare(one) === bare(other)
}

/**
 * Le problème des réglages qu'une fonction envoie en query (`request.querySettings`) ; `null` : aucun. Chaque paramètre
 * nomme un réglage déclaré, `choice` ou `text`, et n'est ni un argument, ni une constante, ni le paramètre de
 * l'authentification (`authParam`), ni un autre de ces paramètres, à la casse et à un `[]` final près ; le code est celui de la règle 39 de la fabrique de `connectors`.
 */
export function querySettingsProblem(definition: Pick<ConnectorDefinition, "settings">, fn: ConnectorFunctionDefinition, authParam: string | null): string | null {
  const placed: unknown = fn.request.querySettings
  if (placed === undefined) return null
  const where = `${fn.name}: request.querySettings`
  if (!isJsonObject(placed) || Object.keys(placed).length === 0) return `${where} must map at least one query parameter to a setting.`
  const byName = new Map((definition.settings ?? []).map((setting) => [setting.name, setting]))
  const entries = Object.entries(placed)
  for (const [param, name] of entries) {
    if (typeof name !== "string" || !byName.has(name)) return `${where} ${param} names ${JSON.stringify(name)}, which is not a setting (query_setting_undeclared).`
  }
  for (const [param, name] of entries) {
    if (byName.get(String(name))?.type === "url") return `${where} ${param} names ${JSON.stringify(name)}, a url setting: a query takes a choice or text setting only (query_setting_url).`
  }
  const others: [string, readonly string[]][] = [
    ["an argument", Object.keys(fn.request.query)],
    ["a constant", Object.keys(fn.request.constants?.query ?? {})],
    ["the authentication parameter", authParam === null ? [] : [authParam]],
  ]
  for (const [index, [param]] of entries.entries()) {
    const other = [...others, ["another setting", entries.slice(0, index).map(([name]) => name)] as const].find(([, names]) => names.some((taken) => sameQueryName(taken, param)))
    if (other) return `${where} ${param} is also ${other[0]} (query_setting_twice).`
  }
  return null
}

/** La valeur d'un réglage `choice` ou `text` du compte, que cite `where` ; sans valeur, ou hors de ses caractères, l'appel est refusé avant tout envoi. */
function citedValue(definition: ConnectorDefinition, setting: ConnectorSetting, settings: AccountSettings, where: string): string {
  const value = Object.hasOwn(settings, setting.name) ? settings[setting.name] : undefined
  if (value === undefined || !SUBSTITUTABLE.test(value)) {
    throw new PlatformError("not_enabled", `The ${setting.label} setting of this account ${value === undefined ? "is not set" : "may only hold letters, digits, - and _"}: a ${definition.label} ${where} cites it. Ask whoever manages the account to set it.`)
  }
  return value
}

/**
 * Les paires de query qu'une fonction prend des réglages du compte (`request.querySettings`), dans l'ordre déclaré. Un
 * nom qui n'est pas un réglage `choice` ou `text` a été refusé à la déclaration (`querySettingsProblem`) : ici, un
 * câblage fautif, jamais envoyé.
 */
export function querySettingPairs(definition: ConnectorDefinition, fn: ConnectorFunctionDefinition, settings: AccountSettings): [string, string][] {
  return Object.entries(fn.request.querySettings ?? {}).map(([param, name]) => {
    const setting = (definition.settings ?? []).find((one) => one.name === name)
    if (setting === undefined || setting.type === "url") {
      console.error(`[platform] connector ${definition.name}: ${fn.name} sends ${name} in the query, which is not a choice or text setting`)
      throw new PlatformError("internal", "Internal error.")
    }
    return [param, citedValue(definition, setting, settings, "query parameter")]
  })
}

/**
 * Les en-têtes du connecteur, résolus sur les réglages du compte : chaque `{nom}` d'un réglage `choice` ou `text`
 * déclaré prend la valeur du compte, qui ne porte que lettres, chiffres, `-` et `_` (elle ne casse jamais un en-tête).
 * Un réglage sans valeur, ou une valeur hors de ces caractères, refuse l'appel avant tout envoi. `headersProblem` a
 * refusé à la déclaration toute autre citation ; un texte entre accolades qui ne nomme aucun réglage déclaré ne vient que
 * d'un en-tête que l'hôte ajoute à l'appel (`host-api/functions.ts`), et part tel quel.
 */
export function connectorHeaders(definition: ConnectorDefinition, settings: AccountSettings): Record<string, string> {
  const declared = new Map((definition.settings ?? []).filter((setting) => setting.type !== "url").map((setting) => [setting.name, setting]))
  const resolved: Record<string, string> = {}
  for (const [header, template] of Object.entries(definition.headers ?? {})) {
    resolved[header] = template.replace(PLACEHOLDER, (whole, name: string) => {
      const setting = declared.get(name)
      if (setting === undefined) return whole
      return citedValue(definition, setting, settings, "header")
    })
  }
  return resolved
}

/** Les réglages saisis, contrôlés contre la déclaration ; une adresse perd son `/` final. Un réglage lu avec la clé (`readFrom`) ne se saisit ni ne s'efface. */
export function checkedSettings(declared: DeclaredAccess, given: Record<string, string | null>): Record<string, string | null> {
  const settings = declared.definition.settings ?? []
  const checked: Record<string, string | null> = {}
  for (const [name, raw] of Object.entries(given)) {
    const setting = settings.find((candidate) => candidate.name === name)
    if (!setting) throw new PlatformError("invalid_arguments", `Unknown setting ${name} of ${declared.definition.name}: its settings are ${settings.map((item) => item.name).join(", ") || "none"}.`)
    if (setting.type === "text" && setting.readFrom) throw new PlatformError("invalid_arguments", `Setting ${setting.label} of ${declared.definition.name} is read with the key when it is entered, never set by hand.`)
    const value = raw === null || raw === "" ? null : setting.type === "url" ? raw.replace(/\/+$/, "") : raw
    const problem = value === null ? null : settingValueProblem(setting, value)
    if (problem) throw new PlatformError("invalid_arguments", `Setting ${setting.label} ${problem}.`)
    checked[name] = value
  }
  return checked
}

/** Un réglage tel que l'écran le montre ; lu avec la clé (`read`), sans dire où. */
export function settingOnForm(setting: ConnectorSetting): ConnectorAccountForm["settings"][number] {
  if (setting.type === "choice") return { ...setting, choices: [...setting.choices] }
  if (setting.type === "url") return { ...setting }
  const { readFrom, ...shown } = setting
  return readFrom ? { ...shown, read: true } : shown
}
