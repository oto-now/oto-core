// Le consentement d'une personne à un connecteur `oauth2_user` (`connecteurs-et-comptes.md` § Consentement d'une
// personne) : `POST connector-consent` démarre le consentement de la personne connectée et rend l'adresse
// d'autorisation du tiers (le bouton « Connecter mon compte » de l'écran Connecteurs, ou l'écran de l'hôte, y envoie
// le navigateur) ; `GET connector-consent/callback` est l'adresse de retour que l'hôte déclare chez le tiers : le
// navigateur y revient avec le code, la route le fait ranger puis renvoie à l'écran de départ, `?consent=connected`
// ou `?consent=failed&reason=<code>` (`deadlock` pour un interblocage, jamais « nom pris »). Quand l'hôte déclare une origine de retour commune (`consentReturnOrigin`),
// `GET connector-consent/return` est la seule adresse de retour qu'il déclare chez le tiers : servie sans session, elle
// renvoie le navigateur, avec la même query, à l'adresse de retour de l'organisation que retient la demande.
// Un connecteur privé a ses adresses de retour à lui, terminées par sa clé (`…/private-callback/<clé>`,
// `…/private-return/<clé>`), que le service exige égale à celle de la demande.
// Adaptateur mince : `startConnectorConsent`, `consentReturnTarget` et `completeConnectorConsent` décident.
// Le retour, un `GET`, laisse sa ligne de journal comme une mutation (il crée ou reconnecte un compte), sans arguments :
// ni code ni `state` n'y vont.
import { completeConnectorConsent, startConnectorConsent } from "../server/connectors/consent"
import { CONSENT_DEFAULT_RETURN } from "../server/connectors/return-address"
import { consentReturnTarget, PRIVATE_CALLBACK, PRIVATE_RETURN } from "../server/connectors/consent-return"
import { consentReturnOrigin } from "../server/catalog/connector-source"
import { returnAddress } from "../server/connectors/return-address"
import { isDeadlockConflict, isPlatformError, PlatformError } from "../server/errors"
import { connectorNamed } from "../server/journal-names"
import type { ResourceRoutes, Route } from "./handler"

/** L'écran de départ d'un refus, quand la demande l'a dit (`details.returnTo`) ; sinon l'écran Connecteurs. */
export function returnOf(error: PlatformError): string {
  const returnTo = error.details?.returnTo
  return typeof returnTo === "string" ? returnTo : CONSENT_DEFAULT_RETURN
}

/**
 * Les raisons propres au retour d'un connecteur privé, que l'écran dit au lieu du code : `conflict` y dirait qu'un autre
 * compte porte déjà ce nom. Et celles d'un tiers où chaque organisation a son hôte (`provider_host`,
 * `provider_organization`) : l'autorisation peut y rester active, la personne la retire elle-même.
 */
const SAID_REASONS: ReadonlySet<unknown> = new Set(["application_missing", "application_stale", "application_changed", "definition_changed", "terms_required", "provider_host", "provider_organization"])

/** Ce que l'écran de départ lit d'un refus (`reason`) : un interblocage, une raison d'un connecteur privé, un texte pas accepté au départ, sinon le code. */
function reasonOf(error: PlatformError): string {
  if (isDeadlockConflict(error)) return "deadlock"
  const reason = error.details?.reason
  return typeof reason === "string" && SAID_REASONS.has(reason) ? reason : error.code
}

/** Le retour du tiers, à l'adresse des connecteurs de l'instance (`callback`), ou à celle d'un connecteur privé, sa clé en second. */
const callbackRoute = (segment: "callback" | typeof PRIVATE_CALLBACK): Route => ({
  params: segment === PRIVATE_CALLBACK ? 2 : 1,
  fixed: { 0: segment },
  journaled: true,
  async handle({ db, identity, request, origin, params: [, privateKey = null] }) {
    const query = Object.fromEntries(new URL(request.url).searchParams)
    try {
      const { account, returnTo } = await completeConnectorConsent(db, identity, query, { origin, privateKey })
      return { status: 302, data: null, redirect: returnAddress(origin, returnTo, { consent: "connected", account: account.label }), journal: { target: account.label } }
    } catch (error) {
      if (!isPlatformError(error)) throw error
      return { status: 302, data: null, redirect: returnAddress(origin, returnOf(error), { consent: "failed", reason: reasonOf(error) }), journal: { error } }
    }
  },
})

export const connectorConsentRoutes: ResourceRoutes = {
  POST: {
    params: 0,
    target: ({ db, identity, body }) => connectorNamed(db, identity, body),
    webSession: true,
    async handle({ db, identity, body, origin, linkOrigin }) {
      const { url } = await startConnectorConsent(db, identity, body, { origin, linkOrigin })
      const connector = (body as { connector: string }).connector
      return { status: 200, data: { url }, journal: { target: connector } }
    },
  },
  GET: [callbackRoute("callback"), callbackRoute(PRIVATE_CALLBACK)],
}

/**
 * `GET connector-consent/return` et `GET connector-consent/private-return/<clé>`, servis par la porte sans session, avant
 * le jeton ; sans origine de retour commune déclarée, ils n'existent pas.
 */
export function isConsentReturnRoute(segments: readonly string[], method: string): boolean {
  if (consentReturnOrigin() === null || method.toUpperCase() !== "GET" || segments[0] !== "connector-consent") return false
  return segments[1] === PRIVATE_RETURN ? segments.length === 3 : segments[1] === "return" && segments.length === 2
}

/** Le refus d'un retour commun sans demande en cours : aucune adresse d'organisation où renvoyer. */
const UNKNOWN_RETURN = "This connection request is unknown, already used or expired. Go back to your organization and connect the account again."

/**
 * Le retour commun : 302 vers l'adresse de retour de l'organisation que retient la demande du `state`, la query du
 * tiers gardée telle quelle (code ou refus, `state`) ; jamais une adresse tirée de la requête. Sans demande en cours :
 * 400 en texte, sans redirection, l'origine commune ne servant pas forcément l'écran Connecteurs d'une organisation.
 * Sans journal : aucune identité, et la demande n'est pas consommée ici. `segments` : le chemin appelé, dont le troisième
 * est la clé d'un connecteur privé, exigée égale à celle de la demande et reportée dans l'adresse où renvoyer.
 */
export async function consentReturnResponse(request: Request, segments: readonly string[]): Promise<Response> {
  const url = new URL(request.url)
  const target = await consentReturnTarget(Object.fromEntries(url.searchParams), segments[2] ?? null)
  const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" }
  if (!target) return new Response(UNKNOWN_RETURN, { status: 400, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } })
  return new Response(null, { status: 302, headers: { ...headers, Location: `${target}${url.search}` } })
}
