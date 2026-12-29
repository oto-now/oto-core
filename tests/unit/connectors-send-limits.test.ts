import { afterEach, describe, expect, it } from "vitest"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { HostSendLimits } from "../../packages/plateforme/server/connectors/send-declaration"
import { sendDigests } from "../../packages/plateforme/server/connectors/vault"
import { describedConnector } from "../factories/described-connector"
import { DAY_MS, SEND_LIMITS, sendingConnector } from "../factories/sending-connector"

// Les plafonds d'envoi à la déclaration : ceux du connecteur, ce que l'hôte en change, et chaque écriture fautive refusée
// en la nommant ; rien n'est alors déclaré.

const limits = () => declaredConnector("messagerie")?.definition.sendLimits
const declare = (changes: Partial<ConnectorView> = {}, host?: Record<string, unknown>) =>
  registerConnectors([{ ...sendingConnector(), ...changes }, describedConnector("crm")], host ? { sendLimits: host as Record<string, HostSendLimits> } : {})
const withSend = (send: unknown, extra: object = {}): Partial<ConnectorView> => ({
  functions: sendingConnector().functions.map((fn) => (fn.name === "messagerie.reply" ? ({ ...fn, send, ...extra } as typeof fn) : fn)),
})

afterEach(() => registerConnectors([]))

describe("registerConnectors, sendLimits", () => {
  it("should keep the limits of the connector, and replace only the values the host gives", () => {
    declare()
    expect(limits()).toEqual(SEND_LIMITS)
    declare({}, { messagerie: { kinds: { reply: { perDay: 10 }, new_conversation: { perDay: 0 } } } })
    expect(limits()).toEqual({ intervalMs: 20_000, kinds: { new_conversation: { perDay: 0, afterLinkMs: DAY_MS }, reply: { perDay: 10, perTargetPerDay: 20 } } })
    declare({}, { messagerie: { intervalMs: 5_000 } })
    expect(limits()).toEqual({ ...SEND_LIMITS, intervalMs: 5_000 })
    // Un connecteur qui n'en dit aucun : l'hôte les donne tous.
    declare({ sendLimits: undefined }, { messagerie: { kinds: { reply: { perDay: 5 }, new_conversation: { perDay: 1 } } } })
    expect(limits()).toEqual({ kinds: { reply: { perDay: 5 }, new_conversation: { perDay: 1 } } })
  })

  it.each([
    ["a kind without a limit", { sendLimits: { kinds: { reply: { perDay: 5 } } } }, "messagerie: sendLimits: the kind new_conversation has no limit: give its perDay, in the connector or in the host's sendLimits."],
    ["no limit at all", { sendLimits: undefined }, "messagerie: sendLimits: the kind reply has no limit"],
    ["a kind nothing sends", { sendLimits: { kinds: { ...SEND_LIMITS.kinds, poke: { perDay: 1 } } } }, 'messagerie: sendLimits: no function sends the kind "poke".'],
    ["a limit that is not a count", { sendLimits: { kinds: { ...SEND_LIMITS.kinds, reply: { perDay: 1.5 } } } }, "messagerie: sendLimits.kinds.reply: perDay must be an integer from 0 to 10000."],
    ["an unknown key", { sendLimits: { ...SEND_LIMITS, perHour: 3 } }, "messagerie: sendLimits: unknown key perHour."],
    ["accounts that can be shared", { accountsNeverShared: undefined }, "messagerie: send needs accountIdentity and accountsNeverShared: true"],
    ["limits without a send", { functions: sendingConnector().functions.filter((fn) => !fn.send) }, "messagerie: sendLimits needs at least one function with send."],
    ["a target the schema does not require", withSend({ kind: "reply", target: "person_id" }), 'messagerie.reply: send.target "person_id" must be a required text argument.'],
    ["a key of send this package does not read", withSend({ kind: "reply", target: "chat_id", batch: true }), "messagerie.reply: send must be {kind, target"],
    ["a message id that is no path", withSend({ kind: "reply", target: "chat_id", messageId: "data..id" }), "messagerie.reply: send.messageId must be a dotted path in the answer, like data.id."],
    ["a send that is not confirmed", withSend({ kind: "reply", target: "chat_id" }, { class: "write" }), "messagerie.reply: send needs a sensitive function: a send is confirmed."],
  ])("should refuse %s, and declare nothing", (_, changes, message) => {
    expect(() => declare(changes as Partial<ConnectorView>)).toThrow(message)
    expect(declaredConnector("crm")).toBeNull()
  })

  it.each([
    ["an unknown connector", { ailleurs: {} }, "Send limits for ailleurs: no connector of this name that sends is declared."],
    ["a connector that sends nothing", { crm: {} }, "Send limits for crm: no connector of this name that sends is declared."],
    ["an unknown kind", { messagerie: { kinds: { poke: { perDay: 1 } } } }, 'Send limits for messagerie: no function sends the kind "poke".'],
    ["an interval over an hour", { messagerie: { intervalMs: 3_600_001 } }, "Send limits for messagerie: intervalMs must be an integer from 0 to 3600000."],
    ["a removed value", { messagerie: { kinds: { reply: { perDay: null } } } }, "Send limits for messagerie.kinds.reply: perDay must be an integer from 0 to 10000."],
  ])("should refuse from the host %s", (_, host, message) => {
    expect(() => declare({}, host)).toThrow(message)
    expect(declaredConnector("crm")).toBeNull()
  })

  it("should find a recipient again after the key of the vault rotates", () => {
    const [first, second] = [Buffer.alloc(32, 1).toString("base64"), Buffer.alloc(32, 2).toString("base64")]
    const [before] = sendDigests("messagerie/c-1", { PLATFORM_VAULT_KEY: first })
    const after = sendDigests("messagerie/c-1", { PLATFORM_VAULT_KEY: second, PLATFORM_VAULT_KEY_PREVIOUS: first })
    expect([after.length, after[1], after[0] === before]).toEqual([2, before, false])
  })
})
