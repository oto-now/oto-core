// @vitest-environment node
// Le texte de l'hôte avant de brancher un connecteur à clé (`connecteurs-et-comptes.md` § Texte à accepter), sur une vraie
// base et par la vraie porte : exigé pour créer un compte, poser une valeur ou réactiver, jamais pour retirer ni à un appel ;
// donné par la personne depuis sa session web seule, une fois par connecteur ; détaché quand une autre remplace sa clé ; un
// accord d'avant jugé sur ses mots. Aucun réseau.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { orgConnectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { listOwnAccounts } from "../../packages/plateforme/server/connectors/accounts"
import type { Agreement } from "../../packages/plateforme/server/connectors/agreement-declaration"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { accepted, AGREEMENT, agreementOf, describedConnector, TERMS } from "../factories/described-connector"
import { forgetAgreements } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type Answer, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"
import "../helpers/mail-simule"

const VERSION = "20261230233100"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the text of the host before a key"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
const KEY = { api_key: "k-1" }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const definition = (more: Partial<ConnectorDefinition> = {}): ConnectorDefinition => ({ ...describedConnector(CONNECTOR), settings: [{ name: "region", label: "Region", type: "choice", choices: ["eu", "us"], default: "eu" }], terms: TERMS, ...more }) as ConnectorDefinition
  const register = (agreement: Partial<Agreement> | null = {}, more: Partial<ConnectorDefinition> = {}) => registerConnectors([definition(more)], agreement ? { agreement: { ...AGREEMENT, ...agreement } } : {})
  const idOf = (caller: Caller) => door.o.people[caller].id
  const create = (caller: Caller, more: object = {}) => door.gate(caller, "admin/accounts", { connector: CONNECTOR, owner_kind: "user", label: `Compte ${hex(3)}`, mode: "reel", ...more })
  const secret = (caller: Caller, id: string, body: object) => door.gate(caller, `admin/accounts/${id}/secret`, body)
  const gesture = (caller: Caller, id: string, name: "enable" | "disable") => door.gate(caller, `admin/accounts/${id}/${name}`, {})
  const accept = (caller: Caller, more: object = {}) => door.gate(caller, "hosted-link/terms", { connector: CONNECTOR, terms: accepted(CONNECTOR), ...more })
  const idIn = (answer: Answer) => (answer.data?.account as { id: string }).id
  const said = ({ status, error }: Answer) => [status, error?.details?.reason ?? null]
  const lines = () => door.admin<{ id: string; user_id: string; version: string; disconnected_at: Date | null }[]>`select id, user_id, version, disconnected_at from platform.terms_agreements where connector = ${CONNECTOR} order by accepted_at, id`
  const account = async (id: string) => (await door.admin<{ status: string; terms_agreements: string[]; terms_version: string | null; secret_ciphertext: string | null; settings: object }[]>`select status, terms_agreements, terms_version, secret_ciphertext, settings from platform.accounts where id = ${id}`)[0]
  /** Un compte posé avant que l'hôte déclare un texte : sa clé, et aucun accord. */
  async function before(caller: Caller, owner: "user" | "org" = "user"): Promise<string> {
    register(null)
    const id = idIn(await create(caller, { owner_kind: owner }))
    expect((await secret(caller, id, { secret: KEY })).status).toBe(200)
    register()
    return id
  }
  const manages = (caller: Caller, id: string) => door.admin`insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${door.o.org.id}, ${id}, ${idOf(caller)}, 'manage')`
  const run = async (caller: Caller, id: string) => {
    const { db, identity } = door.people[caller]
    return (await callFunction(db, identity, { function: `${CONNECTOR}.list_contacts`, account: id }, { origin: door.origin })).status
  }
  const step = (caller: Caller, input: object) => connectionStep(door.people[caller].db, door.people[caller].identity, { connector: CONNECTOR, ...input }, { origin: door.origin })

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    register()
    door = await connectorDoor(CONNECTOR, "Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    register()
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ items: [], has_more: false }), { headers: { "content-type": "application/json" } }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should create no account without the agreement, then ask nothing more of the person for this connector", async () => {
    const refused = await create("lea")
    expect(refused.error).toMatchObject({ code: "forbidden", details: { reason: "terms_required", version: agreementOf(CONNECTOR).version, url: `${door.origin}/connect/${CONNECTOR}?space=me` } })
    expect(await door.admin`select 1 from platform.accounts where connector = ${CONNECTOR}`).toHaveLength(0)
    const id = idIn(await create("lea", { terms: accepted(CONNECTOR) }))
    // Sans clé, le compte ne porte encore rien : l'accord garde son terme de trente jours.
    expect([(await account(id)).terms_agreements, (await lines()).map((line) => line.user_id)]).toEqual([[], [idOf("lea")]])
    expect((await secret("lea", id, { secret: KEY })).status).toBe(200)
    const [line] = await lines()
    expect(await account(id)).toMatchObject({ terms_agreements: [line.id], terms_version: agreementOf(CONNECTOR).version })
    // Un second compte, et une clé remplacée : le même accord, aucune ligne de plus.
    const second = idIn(await create("lea"))
    for (const account of [id, second]) expect((await secret("lea", account, { secret: { api_key: "k-2" } })).status).toBe(200)
    expect([await lines(), (await account(second)).terms_agreements]).toEqual([[line], [line.id]])
    // L'accord d'une personne ne vaut pour aucune autre.
    expect(said(await create("claire"))).toEqual([403, "terms_required"])
  })

  it("should take the version shown and no other, and never record the current one in its place", async () => {
    const shown = accepted(CONNECTOR)
    register({ text: { fr: "Autre. {terms}", en: "Other. {terms}" } })
    const stale = [shown, { ...shown, version: "test-1" }, { ...shown, version: shown.version.toUpperCase() }, { ...accepted(CONNECTOR), checks: [] }, { ...accepted(CONNECTOR), checks: ["other"] }]
    for (const terms of stale) expect(said(await create("lea", { terms }))).toEqual([403, "terms_required"])
    expect(await lines()).toEqual([])
    // Une version périmée se refuse même à qui a déjà accepté la courante : l'écran qu'elle a lu n'est plus le bon.
    expect((await create("lea", { terms: accepted(CONNECTOR) })).status).toBe(200)
    expect(said(await create("lea", { terms: shown }))).toEqual([403, "terms_required"])
  })

  it.each<[string, (id: string) => [string, object]]>([
    ["creating an account", () => ["admin/accounts", { connector: CONNECTOR, owner_kind: "user", label: "Par l'assistant", mode: "reel", terms: accepted(CONNECTOR) }]],
    ["setting a key", (id) => [`admin/accounts/${id}/secret`, { secret: KEY, terms: accepted(CONNECTOR) }]],
    ["enabling an account", (id) => [`admin/accounts/${id}/enable`, {}]],
    ["accepting without connecting", () => ["hosted-link/terms", { connector: CONNECTOR, terms: accepted(CONNECTOR) }]],
    ["leaving for a consent", () => ["connector-consent", { connector: CONNECTOR, terms: accepted(CONNECTOR) }]],
    ["leaving for a hosted link", () => ["hosted-link", { connector: CONNECTOR, terms: accepted(CONNECTOR) }]],
  ])("should refuse %s to the token of an assistant, and write nothing", async (_, request) => {
    const id = await before("lea")
    const kept = await account(id)
    const [path, body] = request(id)
    const refused = await door.asAssistant("lea", path, body)
    expect([refused.error?.code, ...said(refused)]).toEqual(["forbidden", 403, "web_session_required"])
    expect([await lines(), await account(id), await door.admin`select count(*)::int as n from platform.accounts where connector = ${CONNECTOR}`]).toEqual([[], kept, [{ n: 1 }]])
  })

  it("should leave a connected account serving as before, its answers unchanged, and only remind its person on the screen", async () => {
    const id = await before("lea")
    const { db, identity } = door.people.lea
    const answer = await callFunction(db, identity, { function: `${CONNECTOR}.list_contacts`, account: id }, { origin: door.origin })
    expect(answer.status).toBe("done")
    expect(JSON.stringify(answer)).not.toMatch(/\/connect\/|terms|accept/i)
    const reminded = async () => (await listOwnAccounts(db, identity)).filter((view) => view.termsPending).map((view) => view.id)
    expect(await reminded()).toEqual([id])
    expect(await step("lea", { account_id: id })).toMatchObject({ kind: "account_key", connected: true, terms: { version: agreementOf(CONNECTOR).version, terms: { url: TERMS.url, domain: "crm.example.test" } } })
    expect((await accept("lea", { account_id: id })).status).toBe(200)
    expect([await reminded(), (await account(id)).terms_agreements]).toEqual([[], [(await lines())[0].id]])
    expect(await step("lea", { account_id: id })).not.toHaveProperty("terms")
  })

  it("should ask for the agreement to set a value, a setting included, and never to take one away", async () => {
    const id = await before("lea")
    for (const body of [{ secret: KEY }, { settings: { region: "eu" } }, { secret: { api_key: null }, settings: { region: "eu" } }]) {
      expect((await secret("lea", id, body)).error?.details).toMatchObject({ reason: "terms_required", url: `${door.origin}/connect/${CONNECTOR}?space=me&account_id=${id}` })
    }
    expect((await account(id)).settings).toEqual({})
    expect((await secret("lea", id, { settings: { region: null } })).status).toBe(200)
    expect((await secret("lea", id, { secret: { api_key: null } })).status).toBe(200)
    expect((await gesture("lea", id, "disable")).status).toBe(200)
    expect(await lines()).toEqual([])
  })

  it("should lower and remove a share without the agreement", async () => {
    const id = await before("lea")
    const share = (level: string) => door.gate("lea", "admin/account-rules", { accountId: id, subject: { kind: "user", id: idOf("claire") }, level, confirm: true })
    for (const level of ["write", "read", "none"]) expect((await share(level)).error, level).toBeUndefined()
  })

  it("should ask again to enable, for an account without a key too, and count the agreement as given again from there", async () => {
    const id = await before("lea")
    const bare = await (async () => {
      register(null)
      const made = idIn(await create("lea"))
      register()
      return made
    })()
    for (const one of [id, bare]) {
      expect((await gesture("lea", one, "disable")).status).toBe(200)
      expect(said(await gesture("lea", one, "enable"))).toEqual([403, "terms_required"])
      expect((await account(one)).status).toBe("disabled")
    }
    expect((await accept("lea")).status).toBe(200)
    const [line] = await lines()
    for (const one of [id, bare]) expect((await gesture("lea", one, "enable")).status).toBe(200)
    expect([(await account(id)).terms_agreements, (await account(bare)).terms_agreements]).toEqual([[line.id], []])
  })

  it("should detach and date the agreement of the person whose key another one replaces, in the same write", async () => {
    const id = idIn(await create("ada", { owner_kind: "org", terms: accepted(CONNECTOR) }))
    await secret("ada", id, { secret: KEY })
    await manages("claire", id)
    // Un réglage changé ne remplace pas la clé : l'accord d'Ada reste.
    expect(said(await secret("claire", id, { settings: { region: "eu" } }))).toEqual([403, "terms_required"])
    expect((await secret("claire", id, { settings: { region: "eu" }, terms: accepted(CONNECTOR) })).status).toBe(200)
    const [ada, claire] = await lines()
    expect([(await account(id)).terms_agreements, ada.disconnected_at, claire.user_id]).toEqual([[ada.id], null, idOf("claire")])
    expect((await secret("claire", id, { secret: { api_key: "k-2" } })).status).toBe(200)
    expect([(await account(id)).terms_agreements, (await lines()).map((line) => line.disconnected_at !== null)]).toEqual([[claire.id], [true, false]])
  })

  it("should keep on a connected account the agreement given with a setting, when it holds none of the current text", async () => {
    const id = await before("lea")
    const change = (caller: Caller, body: object) => secret(caller, id, { ...body, terms: accepted(CONNECTOR) })
    expect((await change("lea", { settings: { region: "eu" } })).status).toBe(200)
    const [line] = await lines()
    expect([(await account(id)).terms_agreements, line.disconnected_at]).toEqual([[line.id], null])
    expect(await step("lea", { account_id: id })).not.toHaveProperty("terms")
    // Un compte qui perd sa clé dans le même geste n'est plus branché : rien ne s'y range.
    const emptied = await before("claire")
    expect((await secret("claire", emptied, { secret: { api_key: null }, settings: { region: "eu" }, terms: accepted(CONNECTOR) })).status).toBe(200)
    expect((await account(emptied)).terms_agreements).toEqual([])
  })

  it("should add the agreement given with a setting to the older one of another person, and detach neither", async () => {
    const id = idIn(await create("ada", { owner_kind: "org", terms: accepted(CONNECTOR) }))
    await secret("ada", id, { secret: KEY })
    await manages("claire", id)
    register({ version: "test-2" })
    expect((await secret("claire", id, { settings: { region: "eu" }, terms: accepted(CONNECTOR) })).status).toBe(200)
    const [ada, claire] = await lines()
    expect(await account(id)).toMatchObject({ terms_agreements: [ada.id, claire.id], terms_version: agreementOf(CONNECTOR).version })
    expect([ada.disconnected_at, claire.disconnected_at]).toEqual([null, null])
  })

  it("should ask the person of a personal account that someone else manages, and let nobody accept for them", async () => {
    const id = await before("lea")
    await manages("ada", id)
    for (const refused of [await secret("ada", id, { secret: KEY }), await secret("ada", id, { secret: KEY, terms: accepted(CONNECTOR) }), await accept("ada", { account_id: id })]) expect(said(refused)).toEqual([403, "owner_terms_required"])
    expect(await lines()).toEqual([])
    await gesture("ada", id, "disable")
    expect(said(await gesture("ada", id, "enable"))).toEqual([403, "owner_terms_required"])
    // Léa accepte et rebranche : son accord vaut alors pour une clé posée par qui gère son compte, sans autre ligne.
    await accept("lea")
    expect((await gesture("lea", id, "enable")).status).toBe(200)
    expect((await secret("ada", id, { secret: { api_key: "k-2" } })).status).toBe(200)
    expect([(await lines()).map((line) => line.user_id), (await account(id)).terms_agreements]).toEqual([[idOf("lea")], [(await lines())[0].id]])
  })

  it("should ask again for another wording, a new version or another name of the service, not for a corrected address", async () => {
    await create("lea", { terms: accepted(CONNECTOR) })
    register({}, { terms: { url: "https://crm.example.test/legal", checkedOn: "2026-12-15" } })
    expect((await create("lea")).status).toBe(200)
    for (const [agreement, more] of [[{ text: { fr: "Autre. {terms}", en: AGREEMENT.text.en } }, {}], [{ version: "test-2" }, {}], [{}, { label: "Crm Pro" }]] as const) {
      register(agreement, more)
      expect(said(await create("lea"))).toEqual([403, "terms_required"])
    }
    expect(await lines()).toHaveLength(1)
  })

  describe("an agreement given before the digest", () => {
    const words = (text: { fr: string; en: string }) => ({ title: { fr: "Relier Crm", en: "Connect Crm" }, text, checks: AGREEMENT.checks, button: AGREEMENT.button })
    const old = async (content: object, version: string = AGREEMENT.version) => {
      await door.admin`insert into platform.terms_texts (connector, version, content) values (${CONNECTOR}, ${version}, ${door.admin.json(content as never)})`
      await door.admin`insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale) values (${idOf("lea")}, 'l@example.invalid', ${door.o.org.id}, ${CONNECTOR}, ${version}, '{read}', 'fr')`
    }
    const TEXT = { fr: "Texte. Conditions : https://crm.example.test/old", en: "Text. Terms: https://crm.example.test/old" }

    it("should serve when its version and its archived text are the current ones, the address apart", async () => {
      await old(words(TEXT))
      expect((await create("lea")).status).toBe(200)
    })

    it("should not serve under another version of the host, the same words included", async () => {
      await old(words(TEXT), "v-old")
      expect(said(await create("lea"))).toEqual([403, "terms_required"])
    })

    it.each<[string, object]>([
      ["another word", words({ ...TEXT, en: "Text! Terms: https://crm.example.test/old" })],
      ["more after the address", words({ ...TEXT, fr: `${TEXT.fr} et plus` })],
      ["no address", words({ ...TEXT, fr: "Texte. Conditions : " })],
      ["something else than an address", words({ ...TEXT, fr: "Texte. Conditions : aucune" })],
      ["another box", { ...words(TEXT), checks: [{ id: "read", label: { fr: "Lu", en: "I have read" } }] }],
      ["no title", { text: TEXT, checks: AGREEMENT.checks, button: AGREEMENT.button }],
    ])("should not serve with %s", async (_, content) => {
      await old(content)
      expect(said(await create("lea"))).toEqual([403, "terms_required"])
    })
  })

  it("should ask for nothing without a text, for a simulated account, or when the host's key alone opens the connector", async () => {
    expect((await create("ada", { connector: "mail", owner_kind: "org", mode: "simule" })).status).toBe(200)
    registerConnectors([definition({ credential: [{ name: "api_key", label: "API key", secret: true, holder: "host" }], modes: ["platform"], terms: undefined })], { agreement: AGREEMENT, hostCredentials: { [CONNECTOR]: () => KEY } })
    expect((await create("ada", { owner_kind: "org" })).status).toBe(200)
    register(null)
    expect((await create("lea")).status).toBe(200)
    expect(await lines()).toEqual([])
  })

  it("should say in the forms of the screen that the text remains to accept, to the person who has not, and to them alone", async () => {
    const asks = async (caller: Caller) => (await orgConnectorAccountForms(door.people[caller].db, door.people[caller].identity)).filter((form) => form.connector === CONNECTOR).map((form) => form.agreement ?? false)
    await create("lea", { terms: accepted(CONNECTOR) })
    expect([await asks("lea"), await asks("claire")]).toEqual([[false], [true]])
    expect([await step("lea", { space: "me" }), await step("claire", { space: "me" })]).toEqual([expect.not.objectContaining({ terms: expect.anything() }), expect.objectContaining({ kind: "key", terms: expect.objectContaining({ title: "Relier Crm" }) })])
    expect(await run("lea", await before("lea"))).toBe("done")
  })
})
