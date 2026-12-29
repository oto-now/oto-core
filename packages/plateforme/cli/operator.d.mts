// Types de `operator.mjs`, l'entrée `/operator` du paquet : un hôte le compile sans `allowJs`.
import type { HostedSends } from "./hosted-sends.mjs"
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
export declare function exportOrganization(gesture: {
  /** Ce qui lit les comptes hébergés de l'hôte : `exportedSends`, de `/server`. */
  hosted: HostedSends
  org: string
  out?: string
  by?: string
  publicKey?: string
  contact?: string
  reason?: string
  request?: string
  /** L'adresse d'une personne : son archive, à elle seule. */
  privateSpace?: string
  dryRun?: boolean
  withoutStorage?: boolean
  print?: (line: string) => void
  printError?: (line: string) => void
}): Promise<number>
