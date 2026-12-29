import { afterEach, describe, expect, it } from "vitest"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { HostSendLimits } from "../../packages/plateforme/server/connectors/send-declaration"
import { sendDigests } from "../../packages/plateforme/server/connectors/vault"
import { asNeverShared, describedConnector, hostedConnector } from "../factories/described-connector"
import { DAY_MS, SEND_LIMITS, sendingConnector, sharedSendingConnector } from "../factories/sending-connector"

// Les plafonds d'envoi à la déclaration : ceux du connecteur, ce que l'hôte en change, et chaque écriture fautive refusée
// en la nommant ; rien n'est alors déclaré.

const limits = () => declaredConnector("messagerie")?.definition.sendLimits
const declare = (changes: Partial<ConnectorView> = {}, host?: Record<string, unknown>) =>
  registerConnectors([{ ...sendingConnector(), ...changes }, describedConnector("crm")], host ? { sendLimits: host as Record<string, HostSendLimits> } : {})
/** Le connecteur de test, `reply` telle que `change` la rend. */
const withReply = (change: object): Partial<ConnectorView> => ({
  functions: sendingConnector().functions.map((fn) => (fn.name === "messagerie.reply" ? ({ ...fn, ...change } as typeof fn) : fn)),
})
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
    ["accounts that are not hosted", { accountIdentity: undefined, auth: describedConnector().auth, baseUrl: describedConnector().baseUrl, modes: ["byo_user"] }, "messagerie: send needs accountIdentity: sends are counted per hosted account."],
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

  it("should require the recipient of a kind that has a limit per recipient, given by the connector or by the host, and only then", () => {
    const { perDay } = SEND_LIMITS.kinds.reply
    const loose = { sendLimits: { ...SEND_LIMITS, kinds: { ...SEND_LIMITS.kinds, reply: { perDay } } } }
    const missing = "messagerie.reply: send.target is missing: the kind reply has a limit per recipient (perTargetPerDay, in the connector or in the host's sendLimits), which needs the argument that names the recipient."
    declare({ ...loose, ...withSend({ kind: "reply" }) })
    expect(limits()?.kinds.reply).toEqual({ perDay })
    registerConnectors([])
    expect(() => declare(withSend({ kind: "reply" }))).toThrow(missing)
    expect(() => declare({ ...loose, ...withSend({ kind: "reply" }) }, { messagerie: { kinds: { reply: { perTargetPerDay: 5 } } } })).toThrow(missing)
    expect(declaredConnector("crm")).toBeNull()
    // Un autre plafond de l'hôte, ou un destinataire nommé : admis.
    declare({ ...loose, ...withSend({ kind: "reply" }) }, { messagerie: { kinds: { reply: { perDay: 5 } } } })
    declare(loose, { messagerie: { kinds: { reply: { perTargetPerDay: 5 } } } })
    // Un destinataire nommé se contrôle toujours, plafond par destinataire ou non.
    expect(() => declare({ ...loose, ...withSend({ kind: "reply", target: "person_id" }) })).toThrow('send.target "person_id" must be a required text argument.')
  })

  it("should find a recipient again after the key of the vault rotates", () => {
    const [first, second] = [Buffer.alloc(32, 1).toString("base64"), Buffer.alloc(32, 2).toString("base64")]
    const [before] = sendDigests("messagerie/c-1", { PLATFORM_VAULT_KEY: first })
    const after = sendDigests("messagerie/c-1", { PLATFORM_VAULT_KEY: second, PLATFORM_VAULT_KEY_PREVIOUS: first })
    expect([after.length, after[1], after[0] === before]).toEqual([2, before, false])
  })
})

describe("registerConnectors, sends", () => {
  const post = (connector: ConnectorView, change: object, name = "post_entry"): ConnectorView => ({ ...connector, functions: connector.functions.map((fn) => (fn.name === `${connector.name}.${name}` ? ({ ...fn, ...change } as typeof fn) : fn)) })
  const register = (connector: ConnectorView) => registerConnectors([connector])
  const personal = asNeverShared({ ...describedConnector(), modes: ["byo_user"] })
  const hosted = asNeverShared(hostedConnector())
  const HEAD = "crm.post_entry: the accounts of crm are never shared, so each sensitive function says whether it sends: "

  it("should refuse a connector whose accounts are never shared when a sensitive function does not say whether it sends, and tell what to write", () => {
    expect(() => register(post(hosted, { sends: undefined }))).toThrow(`${HEAD}send: {kind, target} with its limits if it sends something to someone, or sends: false if it sends nothing to anyone.`)
    // Sans compte hébergé, aucun plafond ne se tient : la marque seule.
    expect(() => register(post(personal, { sends: undefined }))).toThrow(`${HEAD}sends: true if it sends something to someone, or sends: false if it sends nothing to anyone.`)
    expect(declaredConnector("crm")).toBeNull()
    for (const good of [hosted, personal, post(personal, { sends: true }), sendingConnector("crm")]) expect(() => register(good)).not.toThrow()
  })

  it("should take a hosted connector with sendLimits whose accounts can be shared, and ask the same marks of its sensitive functions", () => {
    const shared = sharedSendingConnector("crm")
    expect(() => register(shared)).not.toThrow()
    expect(declaredConnector("crm")?.definition).toMatchObject({ sendLimits: SEND_LIMITS })
    expect(declaredConnector("crm")?.definition.accountsNeverShared).toBeUndefined()
    registerConnectors([])
    const asked = "crm.post_entry: crm has sendLimits, so each sensitive function says whether it sends: send: {kind, target} with its limits if it sends something to someone, or sends: false if it sends nothing to anyone."
    expect(() => register(post(shared, { sends: undefined }))).toThrow(asked)
    expect(() => register(post(shared, { sends: true }))).toThrow("crm.post_entry: sends: true has no limits: a hosted account with sendLimits needs send: {kind, target} with its limits.")
    // Les plafonds que donne l'hôte seul demandent la même chose.
    const bare = { ...post(shared, { sends: undefined }), sendLimits: undefined }
    expect(() => registerConnectors([bare], { sendLimits: { crm: SEND_LIMITS } })).toThrow(asked)
    expect(declaredConnector("crm")).toBeNull()
  })

  it("should ask nothing of a function that is not sensitive, nor of a connector without sendLimits whose accounts can be shared", () => {
    expect(hosted.functions.filter((fn) => fn.class !== "sensitive").every((fn) => fn.sends === undefined)).toBe(true)
    for (const sends of [undefined, true, false]) {
      expect(() => register(post(describedConnector(), { sends }))).not.toThrow()
      expect(() => register(post(hostedConnector(), { sends }))).not.toThrow()
    }
  })

  it.each([
    ["a mark that is no boolean", post(describedConnector(), { sends: "no" }), "crm.post_entry: sends is true or false."],
    ["a mark on a function that is not confirmed", post(describedConnector(), { sends: true }, "get_company"), "crm.get_company: sends is for a sensitive function: a send is confirmed, and any other function sends nothing."],
    ["a mark that says nothing", post(describedConnector(), { sends: false }, "get_company"), "crm.get_company: sends is for a sensitive function"],
    ["a send without limits from a hosted account that is never shared", post(hosted, { sends: true }), "crm.post_entry: sends: true has no limits: a hosted account that is never shared needs send: {kind, target} with its limits."],
    ["both marks", { ...sendingConnector(), ...withReply({ sends: true }) }, "messagerie.reply: sends does not go with send, which already says that the function sends: drop sends."],
    ["marks that contradict each other", { ...sendingConnector(), ...withReply({ sends: false }) }, "messagerie.reply: sends does not go with send"],
  ])("should refuse %s", (_, connector, message) => {
    expect(() => register(connector)).toThrow(message)
    expect(declaredConnector(connector.name)).toBeNull()
  })
})
