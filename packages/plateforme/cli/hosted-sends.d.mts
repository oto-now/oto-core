// Types de `hosted-sends.mjs`, que `/operator` et le serveur du paquet partagent : un hôte les compile sans `allowJs`.
import type { Sql } from "postgres"

/** Un connecteur à comptes hébergés que l'hôte a ouvert : son libellé, et s'il plafonne, donc liste, ses envois. */
export type HostedConnector = { label: string; listed: boolean }

/** La liste des envois d'une personne : une ligne JSON par envoi, et combien ont un destinataire gardé qui ne se déchiffre pas. */
export type SendsList = { lines: string[]; unreadable: number }

/** Ce que l'export d'une organisation demande au serveur du paquet, dans un processus qui déclare les connecteurs de l'hôte. */
export type HostedSends = {
  /** Ceux qui sont ouverts à cette organisation, lus sur la transaction de l'export : les autres ne se nomment pas. */
  connectors(sql: Sql, org: string): Promise<HostedConnector[]>
  /** La liste des envois d'une personne, lue sur la transaction de l'export ; `null` : aucune liste pour elle. */
  read(sql: Sql, who: { org: string; person: string }): Promise<SendsList | null>
}

export declare function holdsHosted(sql: Sql, who: { org: string; person: string | null }): Promise<boolean>
export declare function sendsOf(sql: Sql, hosted: HostedSends | null, who: { org: string; person: string }): Promise<SendsList | null>
export declare function personSendsNote(connectors: readonly HostedConnector[], contact: string): string
export declare function unreadableNote(unreadable: number): string
export declare function organisationHostedNote(connectors: readonly HostedConnector[]): string | null
export declare const HOSTED_UNKNOWN: string
