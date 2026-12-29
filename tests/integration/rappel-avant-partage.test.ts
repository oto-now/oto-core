// @vitest-environment node
// Le rappel de l'hôte avant de partager un compte personnel (`droits-d-acces.md` § Rappel avant un partage), et ce que
// devient un partage, sur une vraie base et par la vraie porte : rien n'est posé sans confirmation, par le service, l'API ou
// le MCP d'administration ; qui rejoint une équipe ou l'organisation bénéficie de son partage ; un partage retiré ne sert
// plus dès l'appel suivant. Tiers faux, aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { listOrgAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { SharingNotice } from "../../packages/plateforme/server/connectors/sharing-notice"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { hostedConnector } from "../factories/described-connector"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const CONNECTOR = `t${hex(4)}`
const NOTICE: SharingNotice = {
  person: { fr: "{name} pourra tout lire et écrire en votre nom.", en: "{name} will be able to read everything and write on your behalf." },
  group: { fr: "{name} pourra tout lire. Les personnes qui la rejoindront plus tard aussi.", en: "{name} will be able to read everything. So will people who join later." },
}

describe.skipIf(!sqlConfigured)(sqlConfigured ? "the notice before sharing a personal account" : `the notice before sharing (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let account: string

  const idOf = (caller: Caller) => door.o.people[caller].id
  const register = (notice?: SharingNotice) =>
    registerConnectors([hostedConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) }, ...(notice ? { sharingNotices: { [CONNECTOR]: notice } } : {}) })
  const share = (caller: Caller, subject: object, level = "read", confirm?: boolean) =>
    setAccountRule(door.people[caller].db, door.people[caller].identity, { accountId: account, subject, level, ...(confirm === undefined ? {} : { confirm }) })
  const rules = () => door.admin<{ level: string }[]>`select level from platform.access_rules where account_id = ${account} order by created_at`
  /** Un appel comme une requête neuve : l'identité, équipes comprises, se relit. */
  const read = async (caller: Caller) =>
    callFunction(door.people[caller].db, await resolveIdentity(door.people[caller].db, door.o.host, { userId: idOf(caller), email: door.o.people[caller].email }), { function: `${CONNECTOR}.list_contacts`, account }, { origin: door.origin })

  beforeAll(async () => {
    register(NOTICE)
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    register(NOTICE)
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ items: [{ id: "c-1" }], has_more: false }), { headers: { "content-type": "application/json" } }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    account = (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${idOf("lea")}, 'Compte de Léa', 'reel', ${`lea-${hex(4)}`}, now()) returning id`)[0].id
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should set nothing before the notice is confirmed, naming who receives the share in both languages", async () => {
    const paul = { kind: "user", id: idOf("paul") }
    const name = door.people.paul.identity.user.name
    const [{ name: team }] = await door.admin<{ name: string }[]>`select name from platform.teams where id = ${door.o.teams.ventes}`
    for (const [subject, fr, en] of [
      [paul, `${name} pourra tout lire et écrire en votre nom.`, `${name} will be able to read everything and write on your behalf.`],
      [{ kind: "team", id: door.o.teams.ventes }, `L'équipe ${team} pourra tout lire. Les personnes qui la rejoindront plus tard aussi.`, `Team ${team} will be able to read everything. So will people who join later.`],
      [{ kind: "org" }, "Toute l'organisation pourra tout lire. Les personnes qui la rejoindront plus tard aussi.", "The whole organisation will be able to read everything. So will people who join later."],
    ] as const) {
      const asked = await refusalOf(share("lea", subject))
      expect([asked.code, asked.message, asked.details]).toEqual(["needs_confirmation", en, { reason: "sharing_notice", notice: { fr, en } }])
      expect((await refusalOf(share("lea", subject, "read", false))).code).toBe("needs_confirmation")
    }
    const answer = await door.gate("lea", "admin/account-rules", { accountId: account, subject: paul, level: "read" })
    expect([answer.status, answer.error?.code, answer.error?.details?.reason]).toEqual([409, "needs_confirmation", "sharing_notice"])
    expect(await rules()).toEqual([])
    expect((await door.gate("lea", "admin/account-rules", { accountId: account, subject: paul, level: "read", confirm: true })).status).toBe(201)
    expect(await rules()).toMatchObject([{ level: "read" }])
  })

  it("should ask again to open the account further, not to close it, nor for a connector without a notice", async () => {
    const paul = { kind: "user", id: idOf("paul") }
    await share("lea", paul, "write", true)
    expect((await refusalOf(share("lea", paul, "sensitive"))).code).toBe("needs_confirmation")
    await share("lea", paul, "read")
    await share("lea", paul, "none")
    expect(await rules()).toMatchObject([{ level: "none" }])
    expect((await listOrgAccounts(door.people.lea.db, door.people.lea.identity)).find((one) => one.id === account)?.sharingNotice).toBe(true)
    register()
    expect((await listOrgAccounts(door.people.lea.db, door.people.lea.identity)).find((one) => one.id === account)?.sharingNotice).toBeUndefined()
    await share("lea", paul, "sensitive")
    expect(await rules()).toMatchObject([{ level: "sensitive" }])
  })

  it("should serve a person who joins the team or the organisation after the share", async () => {
    const { admin, o, fx } = door
    await share("lea", { kind: "team", id: o.teams.ventes }, "read", true)
    await admin`delete from platform.team_members where team_id = ${o.teams.ventes} and user_id = ${idOf("paul")}`
    await refusalOf(read("paul"))
    await admin`insert into platform.team_members (team_id, user_id) values (${o.teams.ventes}, ${idOf("paul")})`
    expect((await read("paul")).status).toBe("done")
    await share("lea", { kind: "org" }, "read", true)
    const late = await fx.createUser({ fullName: "Arrivée Tard" })
    const levelOf = async () => (await admin<{ level: number }[]>`select platform.account_level_of(${late.id}, ${account}) as level`)[0].level
    expect(await levelOf()).toBe(0)
    await admin`insert into platform.members (org_id, user_id, role) values (${o.org.id}, ${late.id}, 'member')`
    expect(await levelOf()).toBe(1)
  })

  it("should stop serving at the very next call once the share is withdrawn", async () => {
    const { data } = await share("lea", { kind: "user", id: idOf("claire") }, "read", true)
    expect((await read("claire")).status).toBe("done")
    await removeAccountRule(door.people.lea.db, door.people.lea.identity, data.id)
    expect((await refusalOf(read("claire"))).code).not.toBe("internal")
    expect((await listOrgAccounts(door.people.claire.db, door.people.claire.identity)).some((one) => one.id === account)).toBe(false)
  })
})
