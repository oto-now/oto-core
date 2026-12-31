// @vitest-environment node
// Un compte personnel hébergé ne se partage que par sa personne (`droits-d-acces.md` § Partage d'un compte de connecteur), sur
// une vraie base : une personne qui le gère par une règle n'en pose aucune, et peut en retirer ; un compte d'un autre
// connecteur se partage comme avant. Aucun réseau.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { accountRuleSettingRoute } from "../../packages/plateforme/api/admin/accounts"
import { listOrgAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { listAccountRules, removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { describedConnector, hostedConnector } from "../factories/described-connector"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { codeOf, SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const CONNECTOR = `t${hex(4)}`

describe.skipIf(!sqlConfigured)(sqlConfigured ? "who shares a personal hosted account" : `who shares a personal hosted account (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let account: string

  const set = (caller: Caller, to: Caller, level: string) =>
    setAccountRule(door.people[caller].db, door.people[caller].identity, { accountId: account, subject: { kind: "user", id: door.o.people[to].id }, level })

  beforeAll(async () => {
    registerConnectors([hostedConnector(CONNECTOR)])
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    registerConnectors([hostedConnector(CONNECTOR)])
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    // Ada administre : elle seule peut donner la gestion de son compte.
    account = (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${door.o.people.ada.id}, 'Compte d''Ada', 'reel', ${hex(6)}, now()) returning id`)[0].id
    await set("ada", "claire", "manage")
  })

  it("should refuse a share, or another level, to a person who manages the account by a rule, and let them withdraw one", async () => {
    for (const level of ["read", "sensitive", "none"]) {
      const refused = await refusalOf(set("claire", "paul", level))
      expect([refused.code, refused.message, refused.details]).toEqual([
        "forbidden",
        "Only the person of account « Compte d'Ada » can share it: it is their own account at Hosted Crm.",
        { reason: "owner_only_share" },
      ])
    }
    const { data } = await set("ada", "paul", "read")
    expect((await refusalOf(set("claire", "paul", "sensitive"))).details?.reason).toBe("owner_only_share")
    const { db, identity } = door.people.claire
    await removeAccountRule(db, identity, data.id)
    expect((await listAccountRules(db, identity, account)).rules.map((rule) => rule.subject.id)).toEqual([door.o.people.claire.id])
  })

  it("should refuse by the route, for oneself, a team or everyone, at every level of the caller below the owner", async () => {
    const { db, identity } = door.people.claire
    const post = (subject: object, level = "read") =>
      accountRuleSettingRoute.handle({ db, identity, params: ["account-rules"], body: { accountId: account, subject, level }, request: new Request(door.origin), origin: door.origin, holder: "web", linkOrigin: door.origin })
    for (const subject of [{ kind: "org" }, { kind: "team", id: door.o.teams.ventes }, { kind: "user", id: door.o.people.claire.id }]) {
      expect((await refusalOf(post(subject))).details?.reason, subject.kind).toBe("owner_only_share")
    }
    // Sans la gestion, le refus du niveau, comme avant.
    await set("ada", "claire", "sensitive")
    const below = await refusalOf(post({ kind: "org" }))
    expect([below.code, below.details?.reason]).not.toContain("owner_only_share")
    expect((await listAccountRules(door.people.ada.db, door.people.ada.identity, account)).rules.map((rule) => rule.level)).toEqual(["sensitive"])
  })

  it("should let a member managing it through the whole organisation remove a share, never add one, and mark the account so that the screen says it", async () => {
    const { db, identity } = door.people.ada
    const marked = async () => (await listOrgAccounts(db, identity)).find((one) => one.id === account)?.ownerOnlyShare
    await setAccountRule(db, identity, { accountId: account, subject: { kind: "org" }, level: "manage" })
    expect(await marked()).toBe(true)
    expect((await refusalOf(set("paul", "lea", "read"))).details?.reason).toBe("owner_only_share")
    const { data } = await set("ada", "lea", "read")
    await removeAccountRule(door.people.paul.db, door.people.paul.identity, data.id)
    expect((await listAccountRules(db, identity, account)).rules.map((rule) => rule.subject.id)).toEqual([door.o.people.claire.id])
    // Un autre connecteur : un membre partage, le compte n'est pas marqué.
    registerConnectors([describedConnector(CONNECTOR)])
    expect(await marked()).toBeUndefined()
    expect((await set("paul", "lea", "read")).data.level).toBe("read")
  })

  it("should let nobody give the account another owner", async () => {
    for (const role of [undefined, "server"] as const) {
      const change = door.people.claire.db.tx((sql) => sql`update platform.accounts set owner_user_id = ${door.o.people.claire.id} where id = ${account}`, role)
      expect(await codeOf(change)).toBe("42501")
    }
  })

  it("should tell a person without the account nothing, and leave the accounts of another connector as they were", async () => {
    expect((await refusalOf(set("lea", "paul", "read"))).code).toBe("not_found")
    registerConnectors([describedConnector(CONNECTOR)])
    expect((await set("claire", "paul", "read")).data.level).toBe("read")
  })
})
