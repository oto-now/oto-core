// `DELETE admin/accounts/<id>/disconnection` : déconnecter et supprimer un compte à consentement, pour qui le gère ; `POST
// admin/accounts/<id>/provider-revocation` : son titulaire retire toute l'autorisation chez le tiers
// (`connecteurs-et-comptes.md` § Déconnecter et supprimer). Adaptateur mince : droits, révocation et effacement sont dans
// `disconnectAccount` et `withdrawAuthorization`.
import { disconnectAccount, withdrawAuthorization } from "../../server/connectors/disconnect"
import type { Route } from "../handler"
import { idOrNull } from "../ids"

/**
 * Déconnecte et supprime un compte à consentement : `{ provider, application, manageUrl? }`. La ligne de journal dit qui et
 * quand ; l'issue chez le tiers n'y est pas, elle laisserait deviner un autre compte.
 */
export const accountDisconnectionRoute: Route = {
  params: 3,
  fixed: { 0: "accounts", 2: "disconnection" },
  target: ({ params }) => idOrNull(params[1]),
  // Un refus cite le libellé du compte : la ligne n'en garde que le code.
  journalArgs: () => null,
  async handle({ db, identity, params }) {
    const data = await disconnectAccount(db, identity, params[1])
    return { status: 200, data, journal: { target: params[1] } }
  },
}

/** Le titulaire retire chez le tiers toute l'autorisation de son compte : `{ provider, confirmed, manageUrl? }`. */
export const authorizationWithdrawalRoute: Route = {
  params: 3,
  fixed: { 0: "accounts", 2: "provider-revocation" },
  target: ({ params }) => idOrNull(params[1]),
  journalArgs: () => null,
  async handle({ db, identity, params }) {
    const data = await withdrawAuthorization(db, identity, params[1])
    return { status: 200, data, journal: { target: params[1] } }
  },
}
