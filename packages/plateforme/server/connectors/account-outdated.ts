// Un compte d'un connecteur privé que sa version servie ne peut plus servir (`connecteurs-prives.md` § Passage d'une clé
// à un consentement) : rien n'est écrit ni détruit quand une version change de mode ou d'adresse ; l'état se calcule ici, à
// chaque lecture, depuis la liaison du secret du compte (`secret_origin`) et celle de la version servie. Les anciens
// comptes gardent leur secret, et un retour à la version précédente les refait servir sans geste. Lu par la résolution
// d'un compte, le classement des fonctions, l'administration et l'écran : sans ce module, chacun aurait sa règle, et une
// clé d'avant la bascule resterait choisie à côté du compte neuf. Pur.
import { isConsentBinding } from "../private-connectors/binding"

/**
 * Pourquoi un compte ne sert plus : `mode`, le connecteur se connecte autrement qu'à sa saisie (une clé, un
 * consentement) ; `origin`, même mode mais une adresse a changé.
 */
export type Outdated = "mode" | "origin"

/** La liaison d'un compte, telle que sa ligne la porte ; `null` : aucun secret posé, ou un connecteur de l'instance. */
type BoundRow = { secret_origin: string | null }

/**
 * Ce qui périme ce compte sous la version servie (`served`, sa liaison ; `null` : un connecteur de l'instance, jamais
 * périmé). Servi par consentement, un compte sans liaison l'est aussi : seul un consentement l'écrit, et un compte
 * d'équipe jamais rempli resterait sinon actif et choisi. Servi avec une clé, un compte sans secret attend le sien, il
 * n'est pas périmé.
 */
export function outdatedOf(row: BoundRow, served: string | null): Outdated | null {
  if (served === null || row.secret_origin === served) return null
  const consent = isConsentBinding(served)
  if (row.secret_origin === null) return consent ? "mode" : null
  return isConsentBinding(row.secret_origin) === consent ? "origin" : "mode"
}

/** La raison d'un compte périmé, en une phrase courte, telle qu'un refus la cite (`statusReason`). */
export function outdatedReason(outdated: Outdated, served: string): string {
  if (outdated === "origin") return "the addresses of the connector changed since"
  return isConsentBinding(served) ? "the connector now connects by each person's own sign-in, no longer by a key" : "the connector now takes a key, no longer a person's sign-in"
}

/**
 * L'état d'un compte sous la version servie : celui de sa ligne, sauf un compte périmé que la résolution ne doit jamais
 * retenir, rendu `error` avec sa raison. Un compte de l'ancien mode n'est jamais choisi, ni ambigu avec le nouveau ; un
 * consentement donné à une autre adresse est à reconnecter. Une clé posée pour une autre adresse garde son état : c'est
 * l'appel qui la refuse et mène à sa nouvelle saisie (`liveCredential`). Un compte désactivé le reste.
 */
export function effectiveStatus<S extends string>(
  row: BoundRow & { status: S; status_reason?: string | null },
  served: string | null,
): { status: S | "error"; statusReason: string | null; outdated: Outdated | null } {
  const outdated = outdatedOf(row, served)
  const kept = { status: row.status, statusReason: row.status_reason ?? null, outdated }
  if (served === null || outdated === null || row.status === "disabled") return kept
  if (outdated === "origin" && !isConsentBinding(served)) return kept
  return { status: "error", statusReason: outdatedReason(outdated, served), outdated }
}
