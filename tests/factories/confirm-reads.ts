// Un connecteur de test qui lit avant de demander l'accord (`confirm.reads`), et le faux service qui lui répond : un
// brouillon de courrier à envoyer, un message à une conversation (son nom, puis la personne), un premier message à une
// personne. Le service écoute en local ; `fetch` y est redirigé, aucun réseau.
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import { describedConnector } from "./described-connector"

const ID = { type: "string", minLength: 1 }
const strict = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties })
const read = (name: string, path: string, arg: string, query: Record<string, string> = {}): Omit<ConnectorFunctionDefinition, "connector"> => ({
  name, class: "read", act: false, description: `Read ${path}.`, schema: strict({ [arg]: ID, ...Object.fromEntries(Object.values(query).map((one) => [one, ID])) }),
  examples: [{ title: "One", input: { [arg]: "x-1", ...Object.fromEntries(Object.values(query).map((one) => [one, "full"])) } }], refusals: [],
  request: { method: "GET", path, pathParams: [arg], query, body: {}, headers: {} },
})

/** Le brouillon entier : l'exemple de la forme déclarée (`connecteurs-et-comptes.md` § Lire avant de demander l'accord). */
export const DRAFT_READS = (connector: string): NonNullable<NonNullable<ConnectorFunctionDefinition["confirm"]>["reads"]> => [
  {
    function: `${connector}.get_draft`,
    arguments: { draft_id: { argument: "draft_id" }, format: { value: "full" } },
    show: { draft: { kind: "mail", path: "message.payload", label: "Draft" } },
  },
]

export function readingConnector(name: string): ConnectorDefinition {
  const functions: Omit<ConnectorFunctionDefinition, "connector">[] = [
    {
      name: `${name}.send_draft`, class: "sensitive", act: true, description: "Send a draft.", schema: strict({ draft_id: ID }), examples: [{ title: "One", input: { draft_id: "d-1" } }], refusals: [],
      request: { method: "POST", path: "/drafts/send", pathParams: [], query: {}, body: { id: "draft_id" }, headers: {} },
      confirm: { summary: "Send draft {draft_id}.", reads: DRAFT_READS(name) },
    },
    {
      name: `${name}.send_message`, class: "sensitive", act: true, description: "Send a message to one person.", schema: strict({ chat_id: ID, text: ID }), examples: [{ title: "One", input: { chat_id: "c-1", text: "Hello" } }], refusals: [],
      request: { method: "POST", path: "/chats/{chat_id}/messages", pathParams: ["chat_id"], query: {}, body: { text: "text" }, headers: {} },
      confirm: {
        summary: "Send in conversation {chat_id}:\n{text}",
        reads: [
          {
            function: `${name}.get_chat`, arguments: { chat_id: { argument: "chat_id" } },
            require: [{ path: "is_group", equals: false, message: "this conversation is a group, and this function writes to one person only." }],
            show: { chat: { kind: "value", path: "name", label: "Conversation", optional: true }, user: { kind: "value", path: "user_id", label: "Contact id" } },
          },
          {
            function: `${name}.get_user`, arguments: { user_id: { field: "user" } },
            show: { person: { kind: "value", path: "display_name", label: "Contact" }, handle: { kind: "value", path: "public_identifier", label: "Public identifier", optional: true } },
          },
          {
            function: `${name}.find_chat`, arguments: { user_id: { field: "user" } },
            show: { history: { kind: "list", path: "data", label: "Earlier conversation", empty: "none, this is the first message to this contact", filled: "yes", optional: true } },
            notFound: "empty",
          },
        ],
      },
    },
    read(`${name}.get_draft`, "/drafts/{draft_id}", "draft_id", { format: "format" }),
    read(`${name}.get_chat`, "/chats/{chat_id}", "chat_id"),
    read(`${name}.get_user`, "/users/{user_id}", "user_id"),
    read(`${name}.find_chat`, "/users/{user_id}/chat", "user_id"),
    {
      name: `${name}.send_to_number`, class: "sensitive", act: true, description: "Answer in a conversation, to the number it is with.", schema: strict({ chat_id: ID, to: ID, text: ID }), examples: [{ title: "One", input: { chat_id: "c-1", to: "+33612345678", text: "Hello" } }], refusals: [],
      request: { method: "POST", path: "/chats/{chat_id}/messages", pathParams: ["chat_id"], query: {}, body: { to: "to", text: "text" }, headers: {} },
      confirm: {
        summary: "Send to {to}:\n{text}",
        reads: [
          {
            function: `${name}.get_chat`, arguments: { chat_id: { argument: "chat_id" } },
            require: [{ path: "contact", sameNumberAs: "to", message: "this conversation is with another number than the one given." }],
            show: { chat: { kind: "value", path: "name", label: "Conversation", optional: true } },
          },
        ],
      },
    },
  ]
  return { ...describedConnector(name), probe: undefined, functions: functions.map((fn) => ({ ...fn, connector: name })) }
}

type Show = NonNullable<NonNullable<ConnectorFunctionDefinition["confirm"]>["reads"]>[number]["show"]
const PEOPLE = ["emailAddress.name", "emailAddress.address"]

/** Ce qui se montre d'un message, d'un événement et de pièces jointes rendus en listes d'objets. */
export const LISTED_SHOWS = {
  message: {
    to: { kind: "rows", path: "toRecipients", label: "To", fields: PEOPLE },
    cc: { kind: "rows", path: "ccRecipients", label: "Cc", fields: PEOPLE },
    bcc: { kind: "rows", path: "bccRecipients", label: "Bcc", fields: PEOPLE, optional: true },
    body: { kind: "text", path: "body.content", html: true, label: "Text" },
  },
  event: { guests: { kind: "rows", path: "attendees", label: "Guests", fields: [...PEOPLE, "type"] }, note: { kind: "text", path: "note", label: "Note", optional: true } },
  attachments: { files: { kind: "rows", path: "value", label: "Attachments", fields: ["name", "contentType", "size", "isInline"], more: "@odata.nextLink" } },
} as const satisfies Record<string, Show>

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url")
type Header = { name: string; value: string }
export type MailPart = { mimeType: string; filename?: string; headers?: Header[]; body?: Record<string, unknown>; parts?: MailPart[] }

export const textPart = (type: string, text: string, headers: Header[] = []): MailPart => ({ mimeType: type, filename: "", headers, body: { size: Buffer.byteLength(text), data: b64(text) } })

/** Un brouillon : copie et copie cachée, texte et HTML dans des parties imbriquées, deux pièces jointes. */
export function draftPayload(text: string, html = `<p>${text}</p>`): MailPart {
  return {
    mimeType: "multipart/mixed",
    filename: "",
    headers: [
      { name: "From", value: "me@example.invalid" },
      { name: "To", value: '"Ada, L." <ada@example.invalid>' },
      { name: "Cc", value: "bob@example.invalid" },
      { name: "Bcc", value: "carol@example.invalid" },
      { name: "Subject", value: "Quote 42" },
    ],
    body: { size: 0 },
    parts: [
      { mimeType: "multipart/related", filename: "", headers: [], body: { size: 0 }, parts: [{ mimeType: "multipart/alternative", filename: "", headers: [], body: { size: 0 }, parts: [textPart("text/plain", text), textPart("text/html", html)] }] },
      { mimeType: "application/pdf", filename: "quote.pdf", headers: [], body: { size: 12345, attachmentId: "a-1" } },
      { mimeType: "text/csv", filename: "lines.csv", headers: [], body: { size: 12, attachmentId: "a-2" } },
    ],
  }
}

export type Answer = { status?: number; body: unknown; headers?: Record<string, string> }

/** Le faux service : les réponses des `GET` par chemin, les requêtes reçues (méthode et adresse), et ce qui a été envoyé. */
export async function fakeService() {
  const answers = new Map<string, Answer>()
  const requests: string[] = []
  const server: Server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    const path = (request.url ?? "").replace(/^\/v2/, "").split("?")[0]
    const { status = 200, body, headers } = request.method === "GET" ? (answers.get(path) ?? { status: 404, body: {} }) : ({ body: { id: "sent-1" } } as Answer)
    request.resume().on("end", () => response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body)))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const real = globalThis.fetch
  return {
    answers,
    requests,
    writes: () => requests.filter((line) => !line.startsWith("GET ")),
    fetch: (input: string | URL | Request, init?: RequestInit) => real(String(input).replace("https://crm.example.test", local), init),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
