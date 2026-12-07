// Le pont d'un serveur `node:http` vers un gestionnaire du standard Web (`createPlatformHandler`) : la requête de Node
// devient une `Request`, la `Response` s'écrit dans la réponse de Node, corps en flux dans les deux sens. C'est le code
// que l'exemple Fastify de `docs/exploitation/installer-un-hote.md` reprend (`request.raw`, `reply.raw`) ; le job
// `engine-without-next` le copie dans l'hôte nu, sous tsx. Outillage de test : jamais importé par le paquet.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

/** La requête de Node en `Request` : adresse sur l'hôte appelé, en-têtes répétés gardés, corps en flux hors GET et HEAD. */
export function toWebRequest(incoming: IncomingMessage): Request {
  const headers = new Headers()
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, item)
  }
  const method = incoming.method ?? "GET"
  const withBody = method !== "GET" && method !== "HEAD"
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers,
    ...(withBody ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
  }
  return new Request(new URL(incoming.url ?? "/", `http://${incoming.headers.host ?? "localhost"}`), init)
}

/** La `Response` écrite dans la réponse de Node : statut, en-têtes (`set-cookie` répétés compris), corps en flux. */
export async function sendWebResponse(outgoing: ServerResponse, response: Response): Promise<void> {
  outgoing.statusCode = response.status
  for (const [name, value] of response.headers) if (name !== "set-cookie") outgoing.setHeader(name, value)
  const cookies = response.headers.getSetCookie()
  if (cookies.length) outgoing.setHeader("set-cookie", cookies)
  if (!response.body) {
    outgoing.end()
    return
  }
  await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>), outgoing)
}

/** Un serveur `node:http` sur 127.0.0.1, port libre, qui sert `handler` ; son origine et sa fermeture. */
export async function serveOnNode(handler: (request: Request) => Promise<Response>): Promise<{ origin: string; server: Server; close: () => Promise<void> }> {
  const server = createServer((incoming, outgoing) => {
    handler(toWebRequest(incoming))
      .then((response) => sendWebResponse(outgoing, response))
      .catch((error: unknown) => {
        console.error("pont-node: request failed", error)
        if (!outgoing.headersSent) outgoing.statusCode = 500
        outgoing.end()
      })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  const close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
  return { origin: `http://127.0.0.1:${port}`, server, close }
}
