// Les conditions du service tiers d'un connecteur (`terms` de sa définition, `connecteurs-et-comptes.md` § Texte à accepter) :
// l'adresse que le texte de l'hôte cite et que l'écran ouvre dans un lien, ou pourquoi il n'y en a pas. Contrôlées à la
// déclaration ; le paquet n'ouvre jamais cette adresse. Sans ce contrôle, un lien pourrait mener ailleurs que là où il se lit.
import { isJsonObject } from "../json"

/**
 * Les conditions du service : leur adresse et le jour où elle a été relue (AAAA-MM-JJ), ou pourquoi il n'y en a pas (`open_data` : une
 * donnée ouverte ; `no_terms` : le service n'en publie pas ; `not_found` : la page n'a pas été trouvée, ce qui ne dit pas que
 * le service n'en a pas). La forme et les refus sont ceux de la bibliothèque des connecteurs partagés.
 */
export type ConnectorTerms =
  | { readonly url: string; readonly checkedOn: string; readonly none?: never }
  | { readonly none: "open_data" | "no_terms" | "not_found"; readonly url?: never; readonly checkedOn?: never }

/** Les raisons de n'avoir aucune adresse : l'écran montre alors le texte sans lien. */
const WITHOUT_ADDRESS = ["open_data", "no_terms", "not_found"] as const
const URL_MAX = 300
const HOST_MAX = 253
/** Les caractères d'une adresse, sans blanc, ni barre inverse, ni accent : un autre s'écrit `%XX`. Un fragment est exclu. */
const CHARACTERS = /^[A-Za-z0-9\-._~:/?[\]@!$&'()*+,;=%]+$/
/** `https`, puis un domaine en minuscules latines : ni identifiants, ni port, ni étiquette `xn--`, qui montrerait un autre nom que le sien. */
const PLAIN_ADDRESS = /^https:\/\/((?:(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})(?:[/?].*)?$/
const TRACKING = /^(?:utm_.*|gclid|fbclid|msclkid)$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/

const isDay = (value: unknown): boolean => typeof value === "string" && DATE.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value)

/** Le domaine d'une adresse admise ; `null` : elle ne l'est pas. */
export function termsDomain(url: unknown): string | null {
  if (typeof url !== "string" || url.length > URL_MAX || !CHARACTERS.test(url)) return null
  const domain = PLAIN_ADDRESS.exec(url)?.[1] ?? null
  if (domain === null || domain.length > HOST_MAX) return null
  return [...new URL(url).searchParams.keys()].some((name) => TRACKING.test(name)) ? null : domain
}

/** Le problème des conditions déclarées ; `null` : aucun, ou aucune condition. */
export function connectorTermsProblem({ name, terms }: { name: string; terms?: unknown }): string | null {
  if (terms === undefined) return null
  if (isJsonObject(terms)) {
    const keys = Object.keys(terms).sort().join(",")
    if (keys === "none" && (WITHOUT_ADDRESS as readonly unknown[]).includes(terms.none)) return null
    if (keys === "checkedOn,url") {
      if (termsDomain(terms.url) === null) return `${name}: terms.url must be an https address of 1 to ${URL_MAX} characters, on a domain in plain lowercase letters, without credentials, port, fragment or tracking parameter.`
      return isDay(terms.checkedOn) ? null : `${name}: terms.checkedOn must be a date (YYYY-MM-DD).`
    }
  }
  return `${name}: terms must be { url, checkedOn } or { none: "open_data" | "no_terms" | "not_found" }.`
}
