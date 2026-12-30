// @vitest-environment node
// Le texte de l'hôte et le partage d'un compte hébergé (`connecteurs-et-comptes.md` § Texte à accepter), sur une vraie base et
// par la vraie porte : sans l'accord de sa personne à la version courante, le compte ne s'ouvre pas davantage ; les partages
// en place servent, avec les fonctions sensibles que l'hôte leur garde ; la réponse d'un appel rappelle le texte à sa
// personne seule ; accepter ne reconnecte rien. Tiers faux, aucun réseau.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Agreement } from "../../packages/plateforme/server/connectors/agreement-declaration"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { accepted, AGREEMENT, agreementOf, fakeHostedLinks } from "../factories/described-connector"
import { sharedSendingConnector } from "../factories/sending-connector"
import { forgetAgreements, giveAgreement } from "../helpers/accords"
import { connectDeps } from "../helpers/mcp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229170900"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the text of the host before sharing a hosted account"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let account: string
  const sent: string[] = []

  const idOf = (caller: Caller) => door.o.people[caller].id
  const page = () => `${door.origin}/connect/${CONNECTOR}?space=me`
  const register = (terms: Partial<Agreement> = {}, keep?: string[]) =>
    registerConnectors([sharedSendingConnector(CONNECTOR)], {
      hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) },
      hostedLinks: { [CONNECTOR]: fakeHostedLinks().port },
      agreement: { ...AGREEMENT, ...terms },
      ...(keep ? { sharesKeep: { [CONNECTOR]: keep } } : {}),
      sendLimits: { [CONNECTOR]: { intervalMs: 0 } },
    })
  const person = (caller: Caller) => ({ kind: "user", id: idOf(caller) })
  const share = (subject: object, level = "read", more: object = {}) =>
    setAccountRule(door.people.lea.db, door.people.lea.identity, { accountId: account, subject, level, ...more }, { origin: door.origin })
  /** Un partage posé avant que le texte existe. */
  const inPlace = async (to: Caller, level: string) =>
    (await door.admin<{ id: string }[]>`insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${door.o.org.id}, ${account}, ${idOf(to)}, ${level}) returning id`)[0].id
  const rules = () => door.admin<{ level: string }[]>`select level from platform.access_rules where account_id = ${account} order by created_at`
  const run = (caller: Caller, fn: string, args: Record<string, unknown> = {}, more: object = {}) =>
    callFunction(door.people[caller].db, door.people[caller].identity, { function: fn, arguments: args, account, ...more }, { origin: door.origin })
  const reply = (caller: Caller) => run(caller, `${CONNECTOR}_act.reply`, { chat_id: "c-1", text: "Hello" }, { confirm: true })
  const start = (caller: Caller) => run(caller, `${CONNECTOR}_act.start`, { person_id: "p-1", text: "Hello" }, { confirm: true })
  /** L'accord, avec ou sans la case propre aux partages en place. */
  const accept = (confirm = true) => door.gate("lea", "hosted-link/terms", { connector: CONNECTOR, terms: accepted(CONNECTOR), ...(confirm ? { confirm_shares: true } : {}) })
  /** L'assistant de `caller`, par le MCP : le texte de chaque réponse. */
  const assistant = async (caller: Caller) => {
    const { db, identity } = door.people[caller]
    const connectors = () => loadOpenConnectors(db, door.o.org.id)
    const mcp = await connectDeps({ db, org: identity.org, caller: { kind: "member", identity }, userAgent: "unit-test", journal: [], activeConnectors: connectors, adoptedConnectors: connectors, origin: door.origin })
    const ctx = (await mcp.openContext("Réponds à Ada")).code
    return async (fn: string, args: Record<string, unknown> = {}) => {
      const answer = await mcp.call("call", { ctx, function: fn, account, arguments: args })
      return JSON.stringify(answer.result.content)
    }
  }

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    register()
    door = await connectorDoor(CONNECTOR, "Hosted Chat")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    vi.unstubAllEnvs()
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    register()
    sent.length = 0
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") sent.push(new URL(url).pathname)
      return new Response(JSON.stringify({ id: "m-1", items: [], has_more: false }), { headers: { "content-type": "application/json" } })
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.connector_sends where connector = ${CONNECTOR}`
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
    account = (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${idOf("lea")}, 'Compte de Léa', 'reel', ${`lea-${hex(4)}`}, now() - interval '3 days') returning id`)[0].id
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should refuse a new share without the agreement, to a person, a team or everyone, confirmed or not, with the page to accept on", async () => {
    for (const subject of [person("paul"), { kind: "team", id: door.o.teams.ventes }, { kind: "org" }]) {
      for (const more of [{}, { confirm: true }]) {
        const refused = await refusalOf(share(subject, "read", more))
        expect([refused.code, refused.details]).toEqual(["forbidden", { reason: "terms_required", refusal: "terms_required", version: agreementOf(CONNECTOR).version, url: page() }])
        expect(refused.message).toContain(page())
      }
    }
    const answer = await door.gate("lea", "admin/account-rules", { accountId: account, subject: person("paul"), level: "read" })
    expect([answer.status, answer.error?.details?.reason, answer.error?.details?.url]).toEqual([403, "terms_required", page()])
    expect(await rules()).toEqual([])
  })

  it("should ask for the current version, and share once it is accepted on the page, without connecting again", async () => {
    await giveAgreement(door.admin, account, { stale: true })
    expect((await refusalOf(share(person("paul")))).details?.reason).toBe("terms_required")
    const linked = () => door.admin`select linked_id, linked_at, status from platform.accounts where id = ${account}`
    const before = await linked()
    expect((await accept()).status).toBe(200)
    expect(await linked()).toEqual(before)
    await share(person("paul"), "sensitive")
    expect(await rules()).toMatchObject([{ level: "sensitive" }])
    register({ version: "test-2" })
    expect((await refusalOf(share({ kind: "org" }))).details).toMatchObject({ reason: "terms_required", version: agreementOf(CONNECTOR).version })
  })

  it("should not let a share in place grow, and let it be lowered or removed", async () => {
    const id = await inPlace("paul", "write")
    expect((await refusalOf(share(person("paul"), "sensitive"))).details?.reason).toBe("terms_required")
    await share(person("paul"), "write")
    // Sans l'adresse publique non plus : rien n'est à refuser.
    await setAccountRule(door.people.lea.db, door.people.lea.identity, { accountId: account, subject: person("paul"), level: "read" })
    expect(await rules()).toMatchObject([{ level: "read" }])
    expect((await refusalOf(share(person("paul"), "write"))).details?.reason).toBe("terms_required")
    await removeAccountRule(door.people.lea.db, door.people.lea.identity, id)
    expect(await rules()).toEqual([])
  })

  it("should say nothing of the text to a person who shares an account that is not theirs", async () => {
    await inPlace("ada", "manage")
    const { db, identity } = door.people.ada
    expect((await refusalOf(setAccountRule(db, identity, { accountId: account, subject: person("paul"), level: "read" }))).details?.reason).toBe("owner_only_share")
  })

  it("should keep a share in place serving, and remind the person of the account only, until they accept", async () => {
    await inPlace("claire", "sensitive")
    const [lea, claire] = [await assistant("lea"), await assistant("claire")]
    for (const [fn, args] of [[`${CONNECTOR}.list_contacts`, {}], [`${CONNECTOR}_act.reply`, { chat_id: "c-1", text: "Hello" }]] as const) {
      const said = await lea(fn, args)
      expect(said, fn).toContain(page())
      expect(said, fn).toContain("there is nothing to reconnect")
      expect(await claire(fn, args), fn).not.toContain("/connect/")
    }
    expect((await reply("claire")).status).toBe("done")
    await accept()
    expect(await lea(`${CONNECTOR}.list_contacts`)).not.toContain("/connect/")
  })

  it("should leave a borrower the sensitive functions the host names, and open the others once the person has accepted", async () => {
    register({}, ["reply"])
    await inPlace("claire", "sensitive")
    expect((await reply("claire")).status).toBe("done")
    expect((await run("claire", `${CONNECTOR}.list_contacts`)).status).toBe("done")
    const refused = await refusalOf(start("claire"))
    expect([refused.code, refused.details]).toEqual(["forbidden", { reason: "owner_terms_required" }])
    expect(refused.message).toContain(`Nothing was run. ${CONNECTOR}_act.start`)
    expect(refused.message).not.toContain("/connect/")
    // Avant le récapitulatif aussi : aucun accord ne se demande pour rien.
    expect(await (await assistant("claire"))(`${CONNECTOR}_act.start`, { person_id: "p-1", text: "Hello" })).toContain("Nothing was run.")
    expect(sent).toEqual([expect.stringMatching(/\/messages$/)])
    // Léa, elle, garde tout.
    expect((await start("lea")).status).toBe("done")
    // L'accord seul ne confirme pas les partages en place : ils restent retenus, et ne grandissent pas.
    expect((await accept(false)).status).toBe(200)
    expect((await refusalOf(start("claire"))).details).toEqual({ reason: "owner_terms_required" })
    expect((await reply("claire")).status).toBe("done")
    expect((await refusalOf(share(person("paul"), "read"))).details?.reason).toBe("terms_required")
    await accept()
    expect((await start("claire")).status).toBe("done")
    // Une version neuve ferme de nouveau ce que l'hôte ne garde pas ; une liste vide, toutes.
    register({ version: "test-2" }, [])
    expect((await refusalOf(reply("claire"))).details?.reason).toBe("owner_terms_required")
    expect((await run("claire", `${CONNECTOR}.list_contacts`)).status).toBe("done")
  })

  it("should tell the person, on the page of the text, that the account is shared, and not once nobody has it", async () => {
    const step = async () => {
      const { db, identity } = door.people.lea
      const { kind, ...rest } = await connectionStep(db, identity, { connector: CONNECTOR, space: "me" }, { origin: door.origin })
      return [kind, "connected" in rest, "shares" in rest ? rest.shares : null]
    }
    expect(await step()).toEqual(["authorize", true, null])
    const id = await inPlace("claire", "read")
    const shares = [{ account: "Compte de Léa", subject: "user", name: expect.stringContaining("Claire"), level: "read" }]
    expect(await step()).toEqual(["authorize", true, shares])
    // Accepté sans la case des partages : la page les montre encore.
    await accept(false)
    expect(await step()).toEqual(["authorize", true, shares])
    await share(person("claire"), "none")
    expect((await step())[2]).toBeNull()
    await door.admin`update platform.access_rules set level = 'read' where id = ${id}`
    await accept()
    expect(await step()).toEqual(["authorize", false, null])
  })

  it("should share as before an account whose connector has no text", async () => {
    registerConnectors([sharedSendingConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) } })
    expect((await share(person("paul"))).data.created).toBe(true)
  })
})
