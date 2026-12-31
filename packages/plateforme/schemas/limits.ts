// Capacités d'une organisation (E12-S02, ADR-022) : le registre fermé des limites que les services vérifient avant
// d'écrire et que les écrans lisent pour griser un geste. Les valeurs viennent de l'hôte (`registerOrgLimits`,
// `server/limits.ts`) ; une clé absente ne limite rien. Aucune clé n'est un nom d'offre. Sans lui, service, écran et
// hôte tiendraient chacun leur liste de limites.
import * as z from "zod/v4"
import { CONNECTOR_NAME_PATTERN } from "./connectors"

/** Les propriétaires d'un compte de connecteur (`accounts.owner_kind`). */
export const ACCOUNT_OWNER_KINDS = ["org", "team", "user"] as const

const count = (description: string) => z.number().int().min(0).max(1_000_000).describe(description)

/**
 * Le registre : chaque clé, son type et ce qu'elle limite, toutes facultatives. `strictObject` : une clé inconnue est
 * une erreur de l'hôte, jamais ignorée.
 */
export const orgLimitsSchema = z
  .strictObject({
    members_max: count("Members at most, pending invitations included; checked when inviting."),
    teams_max: count("Teams at most; 0 closes team creation."),
    // Gardée pour les hôtes qui la posent encore : plus lue, les connecteurs étant ouverts par défaut.
    connectors_max: count("Deprecated: connectors are open by default and their number is not limited; accepted with a named warning, refused in a later major version."),
    storage_bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).describe("Bytes of attached files at most; 10 GB when absent."),
    account_owner_kinds: z
      .array(z.enum(ACCOUNT_OWNER_KINDS))
      .max(ACCOUNT_OWNER_KINDS.length)
      .describe("Who may own a connector account; checked when creating or enabling an account (ADR-022 § 8)."),
    accounts_per_owner_max: count("Accounts of one connector per owner at most, disabled ones aside; checked when creating or enabling an account (ADR-022 § 8)."),
    host_seats_max: z
      .record(z.string().regex(CONNECTOR_NAME_PATTERN), count("Seats of this connector at most."))
      .describe(
        "Designated seats per connector paid by the host's key with linked accounts (accountIdentity and a host field), by connector name. Only a person designated among the first N designations connects, relinks or re-enables a linked account of it; checked when an administrator designates a person and when an account is linked or enabled. Give each such connector a value (0 closes it): one absent refuses designation, linking and re-enabling (internal).",
      ),
  })
  .partial()

export type OrgLimits = z.infer<typeof orgLimitsSchema>

/** Une limite comptée, telle qu'un écran la lit : le plafond et ce qui est déjà pris. */
export type LimitState = { max: number; used: number }

/**
 * Les sièges d'un connecteur à clé de l'hôte, tels qu'un écran et l'hôte les lisent : le plafond (`host_seats_max` ;
 * `null` quand la source enregistrée ne le donne pas), les personnes désignées (`used`) et les comptes de ce connecteur
 * branchés dans l'organisation (`linked` : actifs et reliés chez le tiers, ce que l'hôte paie et facture).
 */
export type HostSeatState = { max: number | null; used: number; linked: number }

/** Ce que les écrans lisent des capacités (`orgLimitsView`) ; `null` : pas de limite. `raiseUrl` : où un administrateur la relève. */
export type OrgLimitsView = {
  members: LimitState | null
  teams: LimitState | null
  /** Toujours `null` : le nombre de connecteurs n'est plus limité ; gardé pour les hôtes qui le lisent. */
  connectors: LimitState | null
  /** Par connecteur présent dans `host_seats_max`, et par connecteur à sièges que la source ne nomme pas (`max: null`) ; `{}` sans sièges. */
  hostSeats: Record<string, HostSeatState>
  /** Le plafond de comptes d'un même connecteur par propriétaire (`accounts_per_owner_max`), sans compte : l'écran Connecteurs compte ceux qu'il lit. Absent : pas de limite. */
  accountsPerOwnerMax?: number
  raiseUrl: string | null
}

/** Vrai quand un ajout de plus serait refusé. */
export function limitReached(state: LimitState | null | undefined): boolean {
  return state !== null && state !== undefined && state.used >= state.max
}
