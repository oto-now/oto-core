// Un connecteur de test qui transfère un message (`request.message.forward`), et le faux service qui lui rend l'original en
// arbre de parties, puis ses pièces : `fetch` y est remplacé, aucun réseau. `sent` garde le message brut de chaque brouillon.
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import { describedConnector } from "./described-connector"

export type Part = { mimeType: string; filename?: string; headers?: { name: string; value: string }[]; body?: Record<string, unknown>; parts?: Part[] }

const ID = { type: "string", pattern: "^[A-Za-z0-9_-]+$" }
const LIST = { type: "array", maxItems: 10, items: { type: "string" } }
const url64 = (value: string | Uint8Array): string => Buffer.from(value).toString("base64url")

export const MAX_BYTES = 1_000_000

/** Les fonctions du connecteur : les deux lectures, et le brouillon qui transfère. */
export function forwardingConnector(name = "fw"): ConnectorDefinition {
  const functions: Omit<ConnectorFunctionDefinition, "connector">[] = [
    {
      name: `${name}.get_message`, class: "read", act: false, description: "Read a message.", refusals: [], examples: [{ title: "One", input: { message_id: "m-1" } }],
      schema: { type: "object", additionalProperties: false, required: ["message_id"], properties: { message_id: ID, format: { enum: ["full", "metadata"], default: "full" } } },
      request: { method: "GET", path: "/messages/{message_id}", pathParams: ["message_id"], query: { format: "format" }, body: {}, headers: {} },
    },
    {
      name: `${name}.get_attachment`, class: "read", act: false, description: "Read a file.", refusals: [], examples: [{ title: "One", input: { message_id: "m-1", attachment_id: "a-1", file_name: "a.pdf" } }],
      schema: { type: "object", additionalProperties: false, required: ["message_id", "attachment_id", "file_name"], properties: { message_id: ID, attachment_id: ID, file_name: { type: "string", minLength: 1, maxLength: 255 } } },
      request: { method: "GET", path: "/messages/{message_id}/attachments/{attachment_id}", pathParams: ["message_id", "attachment_id"], query: {}, body: {}, headers: {} },
      output: { file: { from: "base64url", path: "data", types: { pdf: ["application/pdf"] }, name: { template: "{file_name}" } } },
    },
    {
      name: `${name}.forward_draft`, class: "write", act: false, description: "Forward in a draft.", refusals: [], examples: [{ title: "One", input: { message_id: "m-1", to: ["jane@example.test"] } }],
      schema: { type: "object", additionalProperties: false, required: ["message_id", "to"], properties: { message_id: ID, to: LIST, cc: LIST, subject: { type: "string" }, text: { type: "string" }, html: { type: "string" }, attachments: LIST } },
      request: {
        method: "POST", path: "/drafts", pathParams: [], query: {}, body: {}, headers: {},
        message: {
          at: "message.raw", to: "to", cc: "cc", subject: "subject", text: "text", html: "html", attachments: "attachments", maxBytes: MAX_BYTES,
          forward: {
            message: { function: `${name}.get_message`, arguments: { message_id: { argument: "message_id" }, format: { value: "full" } }, mail: "payload" },
            files: { function: `${name}.get_attachment`, arguments: { message_id: { argument: "message_id" }, attachment_id: { part: "body.attachmentId" }, file_name: { value: "file.pdf" } }, max: 20 },
          },
        },
      },
    },
  ]
  return { ...describedConnector(name), probe: undefined, functions: functions.map((fn) => ({ ...fn, connector: name })) }
}

export const text = (mimeType: string, value: string, headers: Part["headers"] = []): Part => ({ mimeType, filename: "", headers, body: { size: Buffer.byteLength(value), data: url64(value) } })
/** Une pièce rendue à part, sous `id` ; `size` : sa taille annoncée. */
export const file = (id: string, size: number, given: Partial<Part> = {}): Part => ({ mimeType: "application/pdf", filename: `${id}.pdf`, headers: [], body: { attachmentId: id, size }, ...given })
export const HEADERS = [
  { name: "From", value: "Ada <ada@example.test>" }, { name: "Date", value: "Mon, 28 Dec 2026 09:00:00 +0100" }, { name: "Subject", value: "Quote" },
  { name: "To", value: "me@example.test" }, { name: "Cc", value: "bob@example.test" }, { name: "Bcc", value: "hidden@example.test" }, { name: "Message-ID", value: "<orig@example.test>" }, { name: "Reply-To", value: "reply@example.test" },
]
export const multipart = (kind: string, ...parts: Part[]): Part => ({ mimeType: `multipart/${kind}`, filename: "", headers: [], body: { size: 0 }, parts })
export const original = (part: Part, headers = HEADERS): Part => ({ ...part, headers: [...headers, ...(part.headers ?? [])] })

/** Le faux service : l'original, ses pièces par identifiant (un statut pour un refus) ; garde chaque adresse et chaque brouillon. */
export function mailService(payload: unknown, files: Record<string, string | Uint8Array | number> = {}) {
  const asked: string[] = []
  const sent: string[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetcher = async (input: unknown, init?: { method?: string; body?: unknown }) => {
    const { pathname } = new URL(String(input))
    asked.push(`${init?.method ?? "GET"} ${pathname.slice(pathname.search(/\/(?:messages|drafts)/))}`)
    if (init?.method === "POST") {
      sent.push(Buffer.from((JSON.parse(String(init.body)) as { message: { raw: string } }).message.raw, "base64url").toString("utf8"))
      return json({ id: "d-1" })
    }
    const id = /\/attachments\/(.+)$/.exec(pathname)?.[1]
    if (id === undefined) return json({ id: "m-1", payload })
    const found = files[id]
    if (found === undefined || typeof found === "number") return json({}, found ?? 404)
    return json({ size: found.length, data: url64(found) })
  }
  return { asked, sent, fetcher }
}

/** Les parties d'un message brut, à plat : en-têtes et contenu décodé. */
export function partsOf(raw: string): { headers: string; content: string }[] {
  const boundaries = [...raw.matchAll(/boundary="([^"]+)"/g)].map((match) => `--${match[1]}`)
  let sections = [raw]
  for (const boundary of boundaries) sections = sections.flatMap((section) => section.split(boundary))
  return sections.flatMap((section) => {
    const cut = section.indexOf("\r\n\r\n")
    const headers = section.slice(0, cut)
    return cut < 0 || !/transfer-encoding: base64/i.test(headers) ? [] : [{ headers: headers.trim(), content: Buffer.from(section.slice(cut).replace(/\s|--$/g, ""), "base64").toString("utf8") }]
  })
}
