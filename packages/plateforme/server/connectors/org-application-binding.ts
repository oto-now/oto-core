// Pour quelles adresses une application OAuth d'organisation a été saisie (`application-oauth-d-une-organisation.md`
// § Conception) : la seule comparaison de sa liaison gardée (`bound_to`) avec ce que l'hôte déclare de son tiers
// aujourd'hui. Chez un tiers où chaque organisation a son hôte, la liaison porte l'adresse saisie avec le secret. Sans ce
// module, chaque lecture jugerait à sa façon, et un secret partirait à une adresse pour laquelle personne ne l'a saisi.
import type { OrgApplicationFamily } from "../catalog/connector-source"
import type { ApplicationState } from "../private-connectors/application"
import { settingValueProblem } from "./settings"

/** Ce que la base garde de la liaison d'une application : les adresses résolues, et l'adresse saisie (`null` : adresses fixes). */
export type BoundApplication = { bound_to: string; address: string | null }

/**
 * Les adresses où part le secret d'une application de ce tiers saisie à `address` ; `null` : une adresse manque, est de trop,
 * ou n'est pas admise.
 */
export function boundFor(family: OrgApplicationFamily, address: string | null): string | null {
  const { login, boundTo } = family
  if (login === null) return address === null ? boundTo : null
  if (address === null || settingValueProblem(login, address) !== null) return null
  return boundTo.replaceAll(`{${login.name}}`, () => address)
}

/** L'état de l'application gardée : absente, saisie pour d'autres adresses, ou prête. */
export function boundState(row: BoundApplication | undefined, family: OrgApplicationFamily): ApplicationState {
  if (!row) return "missing"
  return row.bound_to === boundFor(family, row.address) ? "ready" : "stale"
}

/** Les hôtes que nomme une liaison : tous reçoivent le client, le point de jeton et la révocation le secret. */
export const hostsIn = (boundTo: string): string[] => [...new Set((boundTo.match(/https:\/\/[^/\s]+/g) ?? []).map((origin) => new URL(origin).host))]
