// La garde d'une adresse saisie (`connecteurs-et-comptes.md` § Comptes à plusieurs champs et réglages) : quand l'hôte
// d'une requête vient d'un réglage de compte (une adresse libre, un sous-domaine), la requête ne part qu'en `https`, vers
// un hôte qui ne résout jamais vers une adresse privée, de bouclage, lien-local ou de métadonnées, et aucune
// redirection n'est suivie. La résolution est contrôlée au moment même de la connexion (`lookup` de `node:https`), à
// chaque appel : une adresse vérifiée puis résolue autrement (DNS à durée nulle) ne passe pas. Sans ce module, un
// administrateur pourrait faire appeler par le serveur de l'hôte son réseau interne ou le service de métadonnées de
// son hébergeur. `fetch` ne laisse pas contrôler sa résolution sans dépendance (`undici`) : ce transport-ci la tient
// avec `node:https` seul, à la forme de `Fetch`.
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns"
import { request } from "node:https"
import { isIP } from "node:net"
import { Readable } from "node:stream"
import { isPublicIp } from "../address-ranges"
import { PlatformError } from "../errors"
import type { Fetch } from "./http"

/**
 * Vrai pour une adresse IP publique ; faux pour une adresse interne, ou pour ce qui n'est pas une adresse IP. La liste
 * partagée (`address-ranges.ts`) ; le préfixe NAT64 bien connu `64:ff9b::/96` se juge par l'IPv4 qu'il porte.
 */
export function isPublicAddress(address: string): boolean {
  return isPublicIp(address, "by_ipv4")
}

type Lookup = typeof dnsLookup
type LookupDone = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/** Le refus d'un hôte interne : nommé, jamais avec l'adresse demandée (elle peut porter une clé en query). */
const internalHost = (host: string) =>
  new PlatformError("not_enabled", `The address of this account resolves to a private or internal host (${host}): refused. Ask whoever manages the account to fix its settings.`)

/** La résolution de `node:https`, refusée dès qu'une adresse rendue est interne. */
function guardedLookup(resolve: Lookup) {
  return (hostname: string, options: LookupOptions, done: LookupDone) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error, [])
      if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) return done(internalHost(hostname) as unknown as NodeJS.ErrnoException, [])
      if (options.all) return done(null, addresses)
      done(null, addresses[0].address, addresses[0].family)
    })
  }
}

/** Au plus, la résolution d'une adresse jugée à l'écriture. */
const RESOLUTION_TIMEOUT_MS = 5_000

/** Le défaut d'une adresse par sa résolution : interne, ou qui ne se résout pas. */
export type ResolutionFault = "internal" | "unresolved"

/**
 * Le défaut d'une adresse `https` fixe par sa résolution, jugé à l'écriture d'une définition (un connecteur privé) : une
 * adresse IP interne, un nom dont l'une des adresses résolues est interne, ou un nom qui ne se résout pas (en 5 s) ;
 * `null` : toutes publiques. Le même jugement que le transport gardé à chaque connexion (`isPublicAddress`), qui reste
 * la garde : une résolution qui change ensuite est refusée à l'appel. `resolve` : la résolution, remplacée par les tests.
 * Une adresse illisible ou autre que `https` lève : elle ne se juge pas, quel que soit l'appelant.
 */
export async function resolutionFault(url: string, resolve: Lookup = dnsLookup): Promise<ResolutionFault | null> {
  if (!URL.canParse(url) || new URL(url).protocol !== "https:") {
    throw new Error("[platform] connectors: only a readable https address is judged by its resolution")
  }
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "")
  if (isIP(host)) return isPublicAddress(host) ? null : "internal"
  const addresses = await new Promise<LookupAddress[] | null>((settle) => {
    const timer = setTimeout(() => settle(null), RESOLUTION_TIMEOUT_MS)
    resolve(host, { all: true }, (error, found) => {
      clearTimeout(timer)
      settle(error || !Array.isArray(found) ? null : found)
    })
  })
  if (!addresses || addresses.length === 0) return "unresolved"
  return addresses.every((entry) => isPublicAddress(entry.address)) ? null : "internal"
}

/** En-têtes Node vers `Headers` ; un en-tête répété garde chaque valeur. */
function headersOf(raw: NodeJS.Dict<string | string[]>): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(raw)) {
    for (const item of [value ?? []].flat()) headers.append(name, item)
  }
  return headers
}

/**
 * Le corps qu'envoie le transport gardé : un texte (JSON, formulaire) ou des octets (corps multipart déjà encodé). Une
 * autre forme (flux, `FormData`) ne part jamais en silence sans son contenu : elle lève.
 */
function sentBody(body: RequestInit["body"]): string | Uint8Array | undefined {
  if (body === undefined || body === null) return undefined
  if (typeof body === "string" || body instanceof Uint8Array) return body
  throw new Error("[platform] connectors: the guarded transport sends a text or bytes body only")
}

/**
 * Un `fetch` gardé pour une adresse saisie : `https` seul, hôte en adresse IP ou résolu contrôlé à la connexion, aucune
 * redirection suivie (une réponse 3xx est rendue telle quelle, le client la refuse comme tout statut hors 2xx).
 * `resolve` : la résolution, remplacée par les tests.
 */
export function guardedFetch(resolve: Lookup = dnsLookup): Fetch {
  return (input, init) =>
    new Promise<Response>((settle, fail) => {
      const url = new URL(input)
      const host = url.hostname.replace(/^\[|\]$/g, "")
      if (url.protocol !== "https:") return fail(new PlatformError("not_enabled", "The address of this account must use https: refused."))
      if (isIP(host) && !isPublicAddress(host)) return fail(internalHost(host))
      const headers = Object.fromEntries(new Headers(init.headers))
      // Avant toute connexion : un corps d'une autre forme rejette l'appel sans rien ouvrir.
      const payload = sentBody(init.body)
      // Sans agent (`agent: false`) : une connexion neuve à chaque appel, jamais une connexion du pool global gardée
      // ouverte par une requête non gardée vers le même hôte, que la clé du pool (sans `lookup`) laisserait reprendre.
      const options = { method: init.method, headers, signal: init.signal ?? undefined, lookup: guardedLookup(resolve), agent: false as const }
      const sent = request(url, options, (answer) => {
        const status = answer.statusCode ?? 502
        const body = status === 204 || status === 304 ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>)
        settle(new Response(body, { status, headers: headersOf(answer.headers) }))
      })
      // Un délai dépassé se dit comme `fetch` le dit (`TimeoutError`), pour le message du client.
      sent.on("error", (error) => fail(init.signal?.aborted ? init.signal.reason : error))
      sent.end(payload)
    })
}
