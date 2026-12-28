// Le refus d'entrer sans second facteur, à part de `second-factor.ts` : `identity.ts` le lève, et le réglage lit l'identité.
import type { PlatformDb } from "./db"
import { isPlatformError, PlatformError } from "./errors"

/** La personne est membre, et n'entre pas : son organisation exige un second facteur que cette connexion n'a pas prouvé. */
export function secondFactorRequired(org: { name: string }): PlatformError {
  return new PlatformError(
    "forbidden",
    `${org.name} requires two-factor authentication, and this sign-in did not use it. Turn it on in your account if you have not, sign in again with your code, then reconnect your assistants.`,
    { reason: "second_factor" },
  )
}

/** Réglage de l'instance : l'équipe plateforme n'entre nulle part sans second facteur. */
export const STAFF_SECOND_FACTOR_ENV = "PLATFORM_STAFF_SECOND_FACTOR"

/** Absente ou vide : éteinte. Toute autre valeur l'allume ; `checkStaffSecondFactor` refuse au démarrage celles qui ne sont pas « 1 ». */
export function staffSecondFactorRequired(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env[STAFF_SECOND_FACTOR_ENV]?.trim())
}

/** À appeler au démarrage de l'hôte : lève sur une valeur autre que « 1 », et sur un émetteur dont aucune preuve ne serait lue. */
export function checkStaffSecondFactor(env: Record<string, string | undefined> = process.env): void {
  const value = env[STAFF_SECOND_FACTOR_ENV]?.trim()
  if (!value) return
  if (value !== "1") throw new Error(`${STAFF_SECOND_FACTOR_ENV} accepts only "1", or nothing.`)
  if (!env.PLATFORM_OIDC_SECOND_FACTOR_CLAIM?.trim())
    throw new Error(`${STAFF_SECOND_FACTOR_ENV} needs PLATFORM_OIDC_SECOND_FACTOR_CLAIM: without it, nobody of the platform team could enter.`)
}

/**
 * Refuse une personne de l'équipe plateforme entrée sans second facteur, quand l'instance l'exige. La refuser partout, plutôt que
 * lui retirer son rôle : ce rôle porte aussi des interdits, qu'une identité sans lui ferait tomber.
 */
export function refuseStaffWithoutSecondFactor(db: PlatformDb, isStaff: boolean): void {
  if (!isStaff || db.secondFactor || !staffSecondFactorRequired()) return
  throw new PlatformError(
    "forbidden",
    "The platform team must sign in with two-factor authentication, and this sign-in did not use it. Turn it on in your account if you have not, sign in again with your code, then reconnect your assistants.",
    { reason: "second_factor", scope: "platform_team" },
  )
}

export function isSecondFactorRefusal(error: unknown): error is PlatformError {
  return isPlatformError(error) && error.code === "forbidden" && error.details?.reason === "second_factor"
}
