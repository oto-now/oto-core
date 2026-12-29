// @vitest-environment node
// La liste des envois d'un compte hébergé (`connecteurs-et-comptes.md` § Liste des envois), sur une vraie base et par la
// vraie route : ce qu'elle dit d'un envoi, jamais son texte, chiffré au repos ; l'API ne la rend
// qu'à la personne qui tient le compte ; les pages ; la garde, compte débranché compris, et la purge, sans perdre les vingt-quatre heures des plafonds. Tiers faux, aucun réseau.
import { randomBytes, randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { connectorSendsRoutes } from "../../packages/plateforme/api/connector-sends"
import type { Route } from "../../packages/plateforme/api/handler"
import { SENDS_KEPT_DAYS, type SendsPage } from "../../packages/plateforme/schemas"
import { listOrgAccounts, listOwnAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { disableAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { listSends } from "../../packages/plateforme/server/connectors/sends"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { sendingConnector } from "../factories/sending-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229143000"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the list of sends of a hosted account"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
const TEXT = `secret text ${hex(6)}`

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let account: string
  let answer: () => Response | Promise<Response>

  const send = (to: string) =>
    callFunction(door.people.lea.db, door.people.lea.identity, { function: `${CONNECTOR}_act.reply`, arguments: { chat_id: to, text: TEXT }, confirm: true }, { origin: door.origin })
  const listed = (caller: Caller, cursor?: string) => listSends(door.people[caller].db, door.people[caller].identity, CONNECTOR, cursor)
  /** `count` envois passés de Lea, le plus récent il y a `days` jours, à une microseconde l'un de l'autre. */
  const past = (count: number, days: number) =>
    door.admin`
      insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, state, reserved_at, settled_at)
      select gen_random_uuid(), ${door.o.org.id}, ${door.o.people.lea.id}, ${account}, ${CONNECTOR}, 'acc-lea', ${`${CONNECTOR}.reply`}, 'reply', 'x', 'sent', now() - make_interval(days => ${days}) - n * interval '1 microsecond', now()
        from generate_series(1, ${count}) n`

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    registerConnectors([sendingConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) }, sendLimits: { [CONNECTOR]: { intervalMs: 0 } } })
    door = await connectorDoor(CONNECTOR, "Hosted Chat")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    vi.unstubAllEnvs()
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    answer = () => new Response(JSON.stringify({ id: "m-1" }), { headers: { "content-type": "application/json" } })
    vi.stubGlobal("fetch", async () => answer())
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.connector_sends where connector = ${CONNECTOR}`
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    account = (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${door.o.people.lea.id}, 'Compte de Lea', 'reel', 'acc-lea', now() - interval '3 days') returning id`)[0].id
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should tell each send with its recipient, message id and outcome, the latest first, and keep neither the text nor a name in clear", async () => {
    await send("chat-ada")
    answer = () => new Response("{}", { status: 404, headers: { "content-type": "application/json" } })
    await refusalOf(send("chat-bob"))
    answer = () => Promise.reject(new TypeError("socket hang up"))
    await refusalOf(send("chat-carol"))
    const { sends, nextCursor } = await listed("lea")
    const common = { id: expect.any(String), at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/), account: { id: account, label: "Compte de Lea" }, function: `${CONNECTOR}.reply` }
    expect([sends, nextCursor]).toEqual([
      [
        { ...common, target: "chat-carol", messageId: null, result: "uncertain" },
        { ...common, target: "chat-bob", messageId: null, result: "refused" },
        { ...common, target: "chat-ada", messageId: "m-1", result: "sent" },
      ],
      null,
    ])
    const kept = JSON.stringify(await door.admin`select * from platform.connector_sends where connector = ${CONNECTOR}`)
    for (const clear of [TEXT, "chat-ada", "chat-bob", "chat-carol", "m-1"]) expect(kept).not.toContain(clear)
  })

  it("should show nothing to an administrator, a teammate or another organisation, and mark the account for its holder only", async () => {
    await send("chat-ada")
    for (const other of ["ada", "claire", "paul"] as const) expect(await listed(other), other).toEqual({ sends: [], nextCursor: null })
    const elsewhere = { ...door.people.lea.identity, org: { ...door.people.lea.identity.org, id: randomUUID() } }
    expect((await listSends(door.people.lea.db, elsewhere, CONNECTOR)).sends).toEqual([])
    // La base elle-même, au rôle du serveur, sans le filtre du service.
    expect(await door.people.ada.db.tx((sql) => sql`select id from platform.connector_sends`, "server")).toHaveLength(0)
    const code = await door.people.lea.db.tx((sql) => sql`select target_ciphertext from platform.connector_sends`).then(() => null, (error: { code?: string; cause?: { code?: string } }) => error.code ?? error.cause?.code)
    expect(code).toBe("42501")
    const marked = async (caller: Caller) => (await listOrgAccounts(door.people[caller].db, door.people[caller].identity)).filter((one) => one.id === account).map((one) => one.sends)
    expect(await marked("lea")).toEqual([true])
    expect((await marked("ada")).filter(Boolean)).toEqual([])
    expect((await listOwnAccounts(door.people.lea.db, door.people.lea.identity)).find((one) => one.id === account)?.sends).toBe(true)
  })

  it("should serve pages by the route, without a repeat nor a hole, and keep the sends of a deleted account", async () => {
    await past(120, 1)
    await door.admin`delete from platform.accounts where id = ${account}`
    const { db, identity } = door.people.lea
    const get = async (cursor?: string) => {
      const request = new Request(`${door.origin}/api/platform/connector-sends/${CONNECTOR}${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`)
      const { status, data } = await (connectorSendsRoutes.GET as Route).handle({ db, identity, params: [CONNECTOR], body: undefined, request, origin: door.origin, linkOrigin: door.origin })
      expect(status).toBe(200)
      return data as SendsPage
    }
    const pages = [await get()]
    for (let next = pages[0].nextCursor; next !== null; next = pages.at(-1)?.nextCursor ?? null) pages.push(await get(next))
    expect(pages.map((page) => page.sends.length)).toEqual([50, 50, 20])
    const all = pages.flatMap((page) => page.sends)
    expect(new Set(all.map((one) => one.id)).size).toBe(120)
    expect(all.map((one) => one.at)).toEqual(all.map((one) => one.at).sort().reverse())
    expect(all[0]).toMatchObject({ account: null, target: null, messageId: null })
    // Un curseur illisible : la première page.
    expect((await get("not-a-cursor")).sends[0].id).toBe(all[0].id)
  })

  it("should keep a send ninety days, the purge erasing it after", async () => {
    await past(1, SENDS_KEPT_DAYS - 1)
    await past(1, SENDS_KEPT_DAYS + 1)
    await past(1, 0)
    await door.admin`select platform.purge_connector_sends()`
    expect((await listed("lea")).sends).toHaveLength(2)
  })

  it("should keep the list of a disconnected account until its ninety days", async () => {
    await send("chat-ada")
    await past(1, SENDS_KEPT_DAYS - 1)
    const before = (await listed("lea")).sends
    await disableAccount(door.people.lea.db, door.people.lea.identity, { account_id: account })
    await door.admin`select platform.purge_connector_sends()`
    expect((await listed("lea")).sends).toEqual(before)
    expect(before).toHaveLength(2)
  })

  it("should erase the whole row of a send at ninety days, not only what it says", async () => {
    await send("chat-ada")
    const [{ id }] = (await listed("lea")).sends
    const age = (days: number) => door.admin`update platform.connector_sends set reserved_at = now() - make_interval(days => ${days}) where id = ${id}`
    const rows = () => door.admin`select 1 from platform.connector_sends where id = ${id}`
    await age(SENDS_KEPT_DAYS - 1)
    await door.admin`select platform.purge_connector_sends()`
    expect(await rows()).toHaveLength(1)
    await age(SENDS_KEPT_DAYS + 1)
    await door.admin`select platform.purge_connector_sends()`
    expect(await rows()).toHaveLength(0)
  })

  it("should note a send of the caller only, and never change what is noted", async () => {
    await send("chat-ada")
    const [{ id }] = (await listed("lea")).sends
    const note = (caller: Caller) => door.people[caller].db.tx((sql) => sql`select platform.note_send(${id}, 'x', 'y') as done`, "server")
    expect(await note("claire")).toMatchObject([{ done: false }])
    await note("lea")
    expect((await listed("lea")).sends[0]).toMatchObject({ target: "chat-ada", messageId: "m-1" })
  })
})
