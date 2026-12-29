// Un connecteur hébergé de test qui envoie (`send`, `sendLimits`) : `reply` dans une conversation, `start` vers une
// personne. Trois premiers messages par jour, fermés vingt-quatre heures après le branchement ; cinquante réponses, vingt
// par conversation ; vingt secondes entre deux envois.
import type { ConnectorFunctionDefinition, ConnectorSendLimits, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { asNeverShared, hostedConnector } from "./described-connector"

export const DAY_MS = 86_400_000
export const SEND_LIMITS: ConnectorSendLimits = { intervalMs: 20_000, kinds: { new_conversation: { perDay: 3, afterLinkMs: DAY_MS }, reply: { perDay: 50, perTargetPerDay: 20 } } }

/** Le même, dont les comptes se partagent : `accountsNeverShared` absent. */
export function sharedSendingConnector(name = "messagerie"): ConnectorView {
  return { ...sendingConnector(name), accountsNeverShared: undefined }
}

export function sendingConnector(name = "messagerie"): ConnectorView {
  const base = hostedConnector(name)
  const text = { type: "string", minLength: 1 }
  const sending = (short: string, kind: string, target: string, path: string): ConnectorFunctionDefinition => ({
    name: `${name}.${short}`,
    connector: name,
    class: "sensitive",
    act: true,
    description: "Send one message to one person.",
    schema: { type: "object", additionalProperties: false, required: [target, "text"], properties: { [target]: { ...text, personal: true }, text: { ...text, personal: true } } },
    examples: [{ title: "One message", input: { [target]: "c-1", text: "Hello" } }],
    refusals: [{ code: "unknown_target", when: 404, message: "No such conversation or person." }],
    send: { kind, target, messageId: "id" },
    request: { method: "POST", path, pathParams: [], query: {}, body: { to: target, text: "text" }, headers: {} },
    confirm: { summary: `Send "{text}" to {${target}}.` },
  })
  return asNeverShared({
    ...base,
    label: "Hosted Chat",
    sendLimits: SEND_LIMITS,
    functions: [...base.functions, sending("reply", "reply", "chat_id", "/messages"), sending("start", "new_conversation", "person_id", "/chats")],
  })
}
