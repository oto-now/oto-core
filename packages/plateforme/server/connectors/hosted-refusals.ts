// Les refus nommés du branchement hébergé d'un compte (`connecteurs-et-comptes.md` § Compte de l'hôte et compte rattaché) :
// leur code du paquet et la phrase que lit la personne, au départ comme au retour (`hosted-link.ts`). Module à part, pour
// garder ce dernier à sa taille. Un refus ne dit jamais combien de comptes porte la clé ni à qui est un compte.
import { PlatformError, type PlatformErrorCode } from "../errors"

/** Les raisons d'un refus du branchement : le code du paquet, et le message que lit la personne. */
const REFUSALS = {
  not_found: "not_found",
  expired: "invalid_arguments",
  invalid_arguments: "invalid_arguments",
  no_candidate: "not_found",
  candidates_dead: "not_enabled",
  ambiguous_candidates: "conflict",
  forbidden: "forbidden",
  seat_required: "forbidden",
  terms_required: "forbidden",
} as const satisfies Record<string, PlatformErrorCode>

export type HostedRefusal = keyof typeof REFUSALS

function refusalMessage(refusal: HostedRefusal, label: string): string {
  switch (refusal) {
    case "not_found":
      return "This connection request is unknown or already used. Connect the account again."
    case "expired":
      return "This connection request has expired. Connect the account again."
    case "invalid_arguments":
      return `${label} came back with an account reference that is not valid. Connect the account again.`
    case "no_candidate":
      return `No ${label} account connected during this request was found. Connect the account again.`
    case "candidates_dead":
      return `The ${label} session of this account is disconnected. Connect the account again.`
    case "ambiguous_candidates":
      return `Several ${label} accounts could match this request. Nothing was saved; connect the account again in a few minutes.`
    case "forbidden":
      return `This ${label} account cannot be connected by you.`
    case "seat_required":
      return `You have no seat for ${label}: ask an administrator to assign you one.`
    case "terms_required":
      return `The text to accept before connecting a ${label} account was not accepted for this request. Connect the account again.`
  }
}

/** Le refus nommé d'un branchement : son code, et la raison en `details.refusal` quand elle n'est pas le code. */
export function hostedRefusal(refusal: HostedRefusal, label: string): PlatformError {
  const code = REFUSALS[refusal]
  const details = refusal === code ? undefined : { refusal }
  return new PlatformError(code, details ? `${refusalMessage(refusal, label)} (${refusal})` : refusalMessage(refusal, label), details)
}

/** Une raison rendue par la base (`link_hosted_account`) que ce module sait dire. */
export const isHostedRefusal = (reason: string): reason is HostedRefusal => Object.hasOwn(REFUSALS, reason)
