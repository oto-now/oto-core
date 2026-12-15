// Le consentement d'une personne à un connecteur `oauth2_user` (`connecteurs-et-comptes.md` § Consentement d'une
// personne) : `POST connector-consent` démarre le consentement de la personne connectée et rend l'adresse
// d'autorisation du tiers (le bouton « Connecter mon compte » de l'écran Connecteurs, ou l'écran de l'hôte, y envoie
// le navigateur) ; `GET connector-consent/callback` est l'adresse de retour que l'hôte déclare chez le tiers : le
// navigateur y revient avec le code, la route le fait ranger puis renvoie à l'écran de départ, `?consent=connected`
// ou `?consent=failed&reason=<code>` (`deadlock` pour un interblocage, jamais « nom pris »). Quand l'hôte déclare une origine de retour commune (`consentReturnOrigin`),
// `GET connector-consent/return` est la seule adresse de retour qu'il déclare chez le tiers : servie sans session, elle
// renvoie le navigateur, avec la même query, à l'adresse de retour de l'organisation que retient la demande.
// Adaptateur mince : `startConnectorConsent`, `consentReturnTarget` et `completeConnectorConsent` décident.
// Le retour, un `GET`, laisse sa ligne de journal comme une mutation (il crée ou reconnecte un compte), sans arguments :
// ni code ni `state` n'y vont.
import { CONSENT_DEFAULT_RETURN, completeConnectorConsent, consentReturnTarget, startConnectorConsent } from "../server/connectors/consent"
import { consentReturnOrigin } from "../server/catalog/connector-source"
import { returnAddress } from "../server/connectors/return-address"
import { isDeadlockConflict, isPlatformError, PlatformError } from "../server/errors"
import { clip, MAX_TARGET_CHARS } from "../server/journal"
import type { ResourceRoutes } from "./handler"

/** L'écran de départ d'un refus, quand la demande l'a dit (`details.returnTo`) ; sinon l'écran Connecteurs. */
export function returnOf(error: PlatformError): string {
  const returnTo = error.details?.returnTo
  return typeof returnTo === "string" ? returnTo : CONSENT_DEFAULT_RETURN
}

export const connectorConsentRoutes: ResourceRoutes = {
  POST: {
    params: 0,
    target: ({ body }) => (typeof body === "object" && body !== null && "connector" in body && typeof body.connector === "string" ? clip(body.connector, MAX_TARGET_CHARS) : null),
    async handle({ db, identity, body, origin, linkOrigin }) {
      const { url } = await startConnectorConsent(db, identity, body, { origin, linkOrigin })
      const connector = (body as { connector: string }).connector
      return { status: 200, data: { url }, journal: { target: connector } }
    },
  },
  GET: {
    params: 1,
    fixed: { 0: "callback" },
    journaled: true,
    async handle({ db, identity, request, origin }) {
      const query = Object.fromEntries(new URL(request.url).searchParams)
      try {
        const { account, returnTo } = await completeConnectorConsent(db, identity, query, { origin })
        return { status: 302, data: null, redirect: returnAddress(origin, returnTo, { consent: "connected", account: account.label }), journal: { target: account.label } }
      } catch (error) {
        if (!isPlatformError(error)) throw error
        return { status: 302, data: null, redirect: returnAddress(origin, returnOf(error), { consent: "failed", reason: isDeadlockConflict(error) ? "deadlock" : error.code }), journal: { error } }
      }
    },
  },
}

/** `GET connector-consent/return`, servi par la porte sans session, avant le jeton ; sans origine de retour commune déclarée, il n'existe pas. */
export function isConsentReturnRoute(segments: readonly string[], method: string): boolean {
  return consentReturnOrigin() !== null && method.toUpperCase() === "GET" && segments.length === 2 && segments[0] === "connector-consent" && segments[1] === "return"
}

/** Le refus d'un retour commun sans demande en cours : aucune adresse d'organisation où renvoyer. */
const UNKNOWN_RETURN = "This connection request is unknown, already used or expired. Go back to your organization and connect the account again."

/**
 * Le retour commun : 302 vers l'adresse de retour de l'organisation que retient la demande du `state`, la query du
 * tiers gardée telle quelle (code ou refus, `state`) ; jamais une adresse tirée de la requête. Sans demande en cours :
 * 400 en texte, sans redirection, l'origine commune ne servant pas forcément l'écran Connecteurs d'une organisation.
 * Sans journal : aucune identité, et la demande n'est pas consommée ici.
 */
export async function consentReturnResponse(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const target = await consentReturnTarget(Object.fromEntries(url.searchParams))
  const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" }
  if (!target) return new Response(UNKNOWN_RETURN, { status: 400, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } })
  return new Response(null, { status: 302, headers: { ...headers, Location: `${target}${url.search}` } })
}
