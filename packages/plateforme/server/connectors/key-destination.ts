// Ce que porte la clé d'un compte, et où elle part : les origines (schéma, hôte, port) que ses réglages donnent aux adresses de son accès, celle
// des appels et celle du point de jeton. Une clé vaut pour les origines où elle a été posée : un réglage qui les change la
// redemande, un chemin ou un identifiant qui suit l'hôte la garde. Sans ce module, la saisie d'un compte ne dirait pas quels
// réglages choisissent l'hôte, et chaque lecteur en jugerait à sa façon.
import type { DeclaredAccess } from "../catalog/connector-source"
import { PlatformError } from "../errors"
import { requiredFields, type PreparedAuth } from "./auth"
import type { ConnectorSetting } from "./definition"
import { baseAddress, type AccountSettings, type AddressSpec } from "./settings"
import type { OpenedCredential } from "./vault"

const PLACEHOLDER = /\{([^{}]*)\}/g
/** La tête d'une adresse déclarée, jusqu'au premier `/` du chemin : son hôte, ou le réglage `url` qui en tient lieu. */
const HEAD = /^(?:https:\/\/)?[^/]*/

type Addressed = Pick<DeclaredAccess, "definition" | "auth">

/** Les champs d'un secret ouvert ; un secret v1 (un seul champ) se range sous le dernier champ qu'exige l'authentification. */
export function fieldsOf(declared: Addressed, opened: OpenedCredential): Record<string, string> {
  if ("fields" in opened) return opened.fields
  return { [requiredFields(declared.auth).at(-1) ?? declared.definition.credential[0].name]: opened.single }
}

const tokenAddress = (auth: PreparedAuth): AddressSpec | null => ("token" in auth && typeof auth.token === "object" ? auth.token : null)

/** Les adresses où part la clé d'un compte de cet accès : la racine des appels, puis le point de jeton. */
const addressesOf = ({ definition, auth }: Addressed): AddressSpec[] => [baseAddress(definition), tokenAddress(auth)].filter((spec) => spec !== null)

/** Les noms que cite la tête d'une adresse : ceux dont dépend son hôte. */
const namesInHead = (template: string): string[] => [...(HEAD.exec(template)?.[0] ?? "").matchAll(PLACEHOLDER)].map((match) => match[1])

/** Les réglages de l'accès qui choisissent l'hôte où part la clé. */
export function hostSettings(access: Addressed): string[] {
  const declared = new Set((access.definition.settings ?? []).map(({ name }) => name))
  const named = addressesOf(access).flatMap((spec) => ("bySetting" in spec ? [spec.bySetting.setting] : namesInHead(spec.template)))
  return [...new Set(named)].filter((name) => declared.has(name)).sort()
}

/** La valeur d'un réglage du compte, ou son défaut ; `undefined` : aucune. */
function valueOf(settings: readonly ConnectorSetting[], stored: AccountSettings, name: string): string | undefined {
  if (Object.hasOwn(stored, name)) return stored[name]
  const setting = settings.find((candidate) => candidate.name === name)
  return setting?.type === "choice" ? setting.default : undefined
}

/** L'origine d'une adresse sur ces réglages ; `null` : un réglage dont dépend l'hôte manque, ou ne donne pas une adresse. */
function originOf(spec: AddressSpec, settings: readonly ConnectorSetting[], stored: AccountSettings): string | null {
  const chosen = "bySetting" in spec ? valueOf(settings, stored, spec.bySetting.setting) : undefined
  const template = "bySetting" in spec ? (chosen === undefined ? undefined : spec.bySetting.values[chosen]) : spec.template
  if (template === undefined) return null
  const needed = "bySetting" in spec ? [] : namesInHead(template)
  if (needed.some((name) => valueOf(settings, stored, name) === undefined)) return null
  // Ce qui suit l'hôte (un chemin, l'identité d'un compte rattaché) ne compte pas : une valeur d'essai le remplace.
  const address = template.replace(PLACEHOLDER, (_whole, name: string) => (needed.includes(name) ? (valueOf(settings, stored, name) ?? "") : "x"))
  try {
    return new URL(address).origin
  } catch {
    return null
  }
}

/** Vrai si ces réglages envoient la clé ailleurs que les précédents : une origine change, apparaît ou disparaît. */
export function keyGoesElsewhere(access: Addressed, before: AccountSettings, after: AccountSettings): boolean {
  const settings = access.definition.settings ?? []
  return addressesOf(access).some((spec) => originOf(spec, settings, before) !== originOf(spec, settings, after))
}

/**
 * Ce qui reste de la clé posée quand elle part ailleurs : ses champs non secrets. Un champ secret posé que la saisie ne
 * dit pas (ni neuf, ni effacé) refuse la saisie (`invalid_arguments`, `key_for_new_address`, `fields`), avant toute écriture.
 */
export function keptElsewhere(access: Addressed, previous: Readonly<Record<string, string>>, entered: Readonly<Record<string, string | null>>): Record<string, string> {
  const { credential, label } = access.definition
  const open = new Set(credential.filter(({ secret }) => !secret).map(({ name }) => name))
  const missing = credential.filter(({ name }) => !open.has(name) && Object.hasOwn(previous, name) && !Object.hasOwn(entered, name))
  if (missing.length > 0) {
    const names = missing.map((field) => field.label).join(", ")
    throw new PlatformError("invalid_arguments", `These settings change the address of ${label}: enter ${names} again with them. Nothing was changed.`, {
      reason: "key_for_new_address",
      fields: missing.map(({ name }) => name),
    })
  }
  return Object.fromEntries(Object.entries(previous).filter(([name]) => open.has(name)))
}
