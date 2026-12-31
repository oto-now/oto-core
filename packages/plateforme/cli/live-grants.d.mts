// Types de `live-grants.mjs`, que le serveur du paquet importe : un hôte compile le paquet sans `allowJs`.
import type { Fragment, Sql, TransactionSql } from "postgres"

export type Doomed = { orgId: string } | { personId: string }
export type GrantSurvey = { held: number; blocked: number; reasons: string[]; unmarked: number | null }
export type GrantOutcome = { confirmed: number; kept: number; left: number }
export type Authorizations = { survey(sql: Sql, doomed: Doomed): Promise<GrantSurvey>; revoke(sql: Sql, doomed: Doomed, accepted: boolean): Promise<GrantOutcome> }

export declare const WITHOUT_CONNECTORS: Authorizations
export declare function doomedAccounts(sql: Sql | TransactionSql, doomed: Doomed): Fragment
export declare function doomedRevocations(sql: Sql | TransactionSql, doomed: Doomed): Fragment
export declare function heldByOthers(sql: Sql | TransactionSql, doomed: Doomed, grant: Fragment): Fragment
