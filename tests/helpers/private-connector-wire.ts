// Le réseau simulé des connecteurs privés (`connecteurs-prives.md` § Garde de sortie) : la résolution de `node:dns`
// et la requête de `node:https`, que le transport gardé (`guardedFetch`) emploie, remplacées par les suites qui les
// moquent (`vi.mock`). La requête simulée résout son hôte par la résolution que le transport lui passe (`lookup`),
// comme la vraie à la connexion : un hôte que la garde refuse n'envoie rien. Rien ne part sur le réseau.
import { EventEmitter } from "node:events"
import { Readable } from "node:stream"

/** Une requête arrivée au tiers simulé. */
export type WireRequest = { method: string; url: string; headers: Record<string, string>; body: string | undefined }

/** L'état partagé d'une suite : les adresses rendues par hôte, les requêtes reçues, et la réponse du tiers. */
export type Wire = {
  /** L'adresse que rend la résolution d'un hôte ; `fallback` pour un hôte non nommé. */
  addresses: Record<string, string>
  fallback: string
  requests: WireRequest[]
  answer: (request: WireRequest) => { status: number; body: unknown; headers?: Record<string, string> }
  /** Attendu avant de répondre à une requête reçue : ce qui se passe pendant un appel ; absent, la réponse part aussitôt. */
  pause?: (request: WireRequest) => Promise<void>
}

/** Un état neuf : tout hôte public, une réponse vide. */
export function newWire(): Wire {
  return { addresses: {}, fallback: "93.184.216.34", requests: [], answer: () => ({ status: 200, body: {} }) }
}

type LookupDone = (error: Error | null, address: string | { address: string; family: number }[], family?: number) => void

/** La résolution simulée, à la forme de `dns.lookup` : l'adresse de l'hôte, seule ou en liste (`all`). */
export function fakeLookup(wire: Wire) {
  return (host: string, options: { all?: boolean } | LookupDone, maybeDone?: LookupDone) => {
    const done = (typeof options === "function" ? options : maybeDone) as LookupDone
    const all = typeof options === "object" && options.all === true
    const address = wire.addresses[host] ?? wire.fallback
    const family = address.includes(":") ? 6 : 4
    if (all) done(null, [{ address, family }])
    else done(null, address, family)
  }
}

type RequestOptions = { method?: string; headers?: Record<string, string>; lookup: (host: string, options: object, done: (error: Error | null) => void) => void }

/**
 * La requête simulée, à la forme de `https.request(url, options, onResponse)` : à l'envoi (`end`), l'hôte se résout par
 * la résolution du transport ; refusé, l'erreur part sur la requête et le tiers ne reçoit rien ; sinon il répond.
 */
export function fakeRequest(wire: Wire) {
  return (url: URL, options: RequestOptions, onResponse: (answer: Readable) => void) => {
    const sent = new EventEmitter() as EventEmitter & { end(payload?: string | Uint8Array): void }
    sent.end = (payload) => {
      options.lookup(url.hostname, {}, (error) => {
        if (error) {
          sent.emit("error", error)
          return
        }
        const request: WireRequest = {
          method: options.method ?? "GET",
          url: url.toString(),
          headers: Object.fromEntries(Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), String(value)])),
          body: payload === undefined ? undefined : typeof payload === "string" ? payload : Buffer.from(payload).toString("utf8"),
        }
        wire.requests.push(request)
        const respond = () => {
          const { status, body, headers } = wire.answer(request)
          onResponse(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { statusCode: status, headers: { "content-type": "application/json", ...headers } }))
        }
        if (wire.pause) void wire.pause(request).then(respond, (error: unknown) => sent.emit("error", error))
        else respond()
      })
    }
    return sent
  }
}
