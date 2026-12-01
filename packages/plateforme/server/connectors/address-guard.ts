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
import { BlockList, isIP } from "node:net"
import { Readable } from "node:stream"
import { PlatformError } from "../errors"
import type { Fetch } from "./http"

/**
 * Plages jamais jointes depuis une adresse saisie : privées, bouclage, lien-local (métadonnées), réservées, site-local
 * (`fec0::/10`), et les formes IPv6 qui portent une IPv4 (compatible `::/96`, mappée `::ffff:0:0/96`, traduite SIIT
 * `::ffff:0:0:0/96`, 6to4, Teredo, et tout `64:ff9b::/32`). Seul le préfixe NAT64 bien connu `64:ff9b::/96` se juge
 * par l'IPv4 qu'il porte, avant la liste : un DNS64 y traduit les IPv4 publiques. Le reste du `/32` (NAT64 local
 * `64:ff9b:1::/48` et la part réservée) n'a aucun usage public et une passerelle peut le traduire vers n'importe quelle
 * IPv4 : refusé entier. Deux listes : une liste qui porte `::ffff:0:0/96` juge toute IPv4 comme mappée (`BlockList`),
 * donc interne.
 */
const INTERNAL = new BlockList()
const INTERNAL_V6 = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  INTERNAL.addSubnet(network, prefix, "ipv4")
}
for (const [network, prefix] of [
  ["::", 96],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 32],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  INTERNAL_V6.addSubnet(network, prefix, "ipv6")
}

/** Les huit groupes de 16 bits d'une IPv6 valide (`isIP`), quelle que soit son écriture (`::`, IPv4 finale). */
function ipv6Groups(address: string): number[] {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address)
  const text = dotted
    ? `${address.slice(0, dotted.index)}${((Number(dotted[1]) << 8) | Number(dotted[2])).toString(16)}:${((Number(dotted[3]) << 8) | Number(dotted[4])).toString(16)}`
    : address
  const [head, tail] = text.split("::")
  const left = head ? head.split(":") : []
  const right = tail === undefined ? [] : tail ? tail.split(":") : []
  const zeros = tail === undefined ? [] : Array.from({ length: 8 - left.length - right.length }, () => "0")
  return [...left, ...zeros, ...right].map((group) => parseInt(group, 16))
}

/** L'IPv4 que porte une adresse du préfixe NAT64 `64:ff9b::/96` (ses 32 derniers bits), quelle que soit son écriture. */
function nat64Ipv4(address: string): string | null {
  const groups = ipv6Groups(address)
  if (groups[0] !== 0x64 || groups[1] !== 0xff9b || groups.slice(2, 6).some((group) => group !== 0)) return null
  const [high, low] = [groups[6], groups[7]]
  return [high >> 8, high & 255, low >> 8, low & 255].join(".")
}

/** Vrai pour une adresse IP publique ; faux pour une adresse interne, ou pour ce qui n'est pas une adresse IP. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) return false
  if (family === 4) return !INTERNAL.check(address, "ipv4")
  const v4 = nat64Ipv4(address)
  if (v4 !== null) return !INTERNAL.check(v4, "ipv4")
  return !INTERNAL_V6.check(address, "ipv6")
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
