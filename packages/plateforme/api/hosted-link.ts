// Le branchement hébergé d'un compte à un connecteur à `accountIdentity` (`connecteurs-et-comptes.md` § Compte de
// l'hôte et compte rattaché) : `POST hosted-link` démarre le branchement de la personne connectée et rend l'adresse où
// envoyer le navigateur (le lien d'authentification hébergée du tiers, ou l'écran de retour quand un identifiant déjà
// à elle se relie sans lui) ; `GET hosted-link/callback?request=<demande>` est l'adresse de retour que le paquet donne
// au tiers : la route fait lier le compte puis renvoie à l'écran de départ, `?hosted=connected&account=<libellé>` ou
// `?hosted=failed&reason=<raison>` (`deadlock` pour un interblocage, la raison du refus, `details.refusal`, sinon son
// code) ; `POST hosted-link/terms` prend l'accord au texte de l'hôte, pour un compte de tout connecteur, sans rien rebrancher.
// Adaptateur mince : `startHostedLink`, `linkHostedAccount` et `acceptAgreement` décident. Le retour, un `GET`, laisse sa ligne de
// journal comme une mutation (il crée ou relie un compte), sans arguments : l'indice du tiers n'y va pas.
import { acceptAgreement } from "../server/connectors/agreement-acceptance"
import { linkHostedAccount, startHostedLink } from "../server/connectors/hosted-link"
import { returnAddress } from "../server/connectors/return-address"
import { isDeadlockConflict, isPlatformError } from "../server/errors"
import { connectorNamed } from "../server/journal-names"
import { returnOf } from "./connector-consent"
import type { ResourceRoutes } from "./handler"

export const hostedLinkRoutes: ResourceRoutes = {
  POST: [
    {
      params: 0,
      target: ({ db, identity, body }) => connectorNamed(db, identity, body),
      webSession: true,
      async handle({ db, identity, body, origin }) {
        const { url } = await startHostedLink(db, identity, body, { origin })
        const connector = (body as { connector: string }).connector
        return { status: 200, data: { url }, journal: { target: connector } }
      },
    },
    {
      params: 1,
      fixed: { 0: "terms" },
      target: ({ db, identity, body }) => connectorNamed(db, identity, body),
      webSession: true,
      async handle({ db, identity, body, origin }) {
        const data = await acceptAgreement(db, identity, body, { origin })
        return { status: 200, data, journal: { target: (body as { connector: string }).connector } }
      },
    },
  ],
  GET: {
    params: 1,
    fixed: { 0: "callback" },
    journaled: true,
    async handle({ db, identity, request, origin }) {
      const query = Object.fromEntries(new URL(request.url).searchParams)
      try {
        const { account, returnTo } = await linkHostedAccount(db, identity, query)
        return { status: 302, data: null, redirect: returnAddress(origin, returnTo, { hosted: "connected", account: account.label }), journal: { target: account.label } }
      } catch (error) {
        if (!isPlatformError(error)) throw error
        const refusal = error.details?.refusal
        const reason = isDeadlockConflict(error) ? "deadlock" : typeof refusal === "string" ? refusal : error.code
        return { status: 302, data: null, redirect: returnAddress(origin, returnOf(error), { hosted: "failed", reason }), journal: { error } }
      }
    },
  },
}
