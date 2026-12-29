// Les refus nommés du branchement hébergé d'un compte (`connecteurs-et-comptes.md` § Compte de l'hôte et compte rattaché) :
// leur code du paquet et la phrase que lit la personne, au départ comme au retour (`hosted-link.ts`). Module à part, pour
// garder ce dernier à sa taille. Un refus ne dit jamais combien de comptes porte la clé ni à qui est un compte.
// Ce qu'ils comptent aussi sur leur demande, qui échoit à son cinquième retour refusé : la base tient le compte
// (`take_hosted_return`, `settle_hosted_return`, réservées au rôle du serveur), ce module dit quels refus comptent.
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError, type PlatformErrorCode } from "../errors"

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

/** Le nom des refus rendus par `hostedRefusal`, pour savoir au retour s'ils comptent sur la demande. */
const refusalOf = new WeakMap<object, HostedRefusal>()

/** Le refus nommé d'un branchement : son code, et la raison en `details.refusal` quand elle n'est pas le code. */
export function hostedRefusal(refusal: HostedRefusal, label: string): PlatformError {
  const code = REFUSALS[refusal]
  const details = refusal === code ? undefined : { refusal }
  const error = new PlatformError(code, details ? `${refusalMessage(refusal, label)} (${refusal})` : refusalMessage(refusal, label), details)
  refusalOf.set(error, refusal)
  return error
}

/** Une raison rendue par la base (`link_hosted_account`) que ce module sait dire. */
export const isHostedRefusal = (reason: string): reason is HostedRefusal => Object.hasOwn(REFUSALS, reason)

/**
 * Les refus d'un retour qui comptent sur sa demande : ceux qui jugent le compte nommé. Une panne du tiers, un connecteur
 * fermé, un siège absent, un texte pas encore accepté ou une limite n'en sont pas.
 */
const COUNTED_REFUSALS: ReadonlySet<HostedRefusal | undefined> = new Set<HostedRefusal>(["invalid_arguments", "no_candidate", "candidates_dead", "ambiguous_candidates", "forbidden"])

/** Compte un retour sur sa demande, avant tout appel au tiers ; sinon le refus nommé (consommée entre-temps, ou close). */
export async function takeHostedReturn(db: PlatformDb, requestId: string, label: string): Promise<void> {
  const [row] = await inTransaction(db, "linkHostedAccount: take_hosted_return", (sql) => sql<{ refusal: string | null }[]>`
    select platform.take_hosted_return(${requestId}::uuid) as refusal`, "server")
  if (row?.refusal === null) return
  throw hostedRefusal(row?.refusal === "expired" ? "expired" : "not_found", label)
}

/**
 * Après un échec : un refus qui compte ferme la demande au cinquième ; tout autre échec rend le retour pris. Son propre
 * échec va au journal du serveur et ne remplace pas celui que la personne doit lire ; le retour reste alors compté.
 */
export async function settleHostedReturn(db: PlatformDb, requestId: string, error: unknown): Promise<void> {
  const refused = error instanceof PlatformError && COUNTED_REFUSALS.has(refusalOf.get(error))
  try {
    await inTransaction(db, "linkHostedAccount: settle_hosted_return", (sql) => sql`select platform.settle_hosted_return(${requestId}::uuid, ${refused})`, "server")
  } catch (failure) {
    console.error(`[platform] settle_hosted_return failed (${failure instanceof Error ? failure.name : typeof failure})`)
  }
}
