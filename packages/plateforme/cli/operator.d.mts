// Types de `operator.mjs`, l'entrée `/operator` du paquet : un hôte le compile sans `allowJs`.
import type { Authorizations } from "./live-grants.mjs"

type Gesture = {
  /** Ce qui révoque chez le tiers : `revokingAuthorizations`, de `/server`. */
  authorizations: Authorizations
  /** Supprimer ; sans lui, compter seulement. */
  yes?: boolean
  /** Supprimer même si une autorisation ne peut pas être révoquée par ce processus, ou si le tiers ne la confirme pas. */
  acceptUnrevoked?: boolean
  print?: (line: string) => void
  printError?: (line: string) => void
}

export declare function deleteOrganization(gesture: Gesture & { org: string; by?: string; withoutStorage?: boolean }): Promise<number>
export declare function forgetPerson(gesture: Gesture & { person: string; by?: string }): Promise<number>
