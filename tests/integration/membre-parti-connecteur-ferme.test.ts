// @vitest-environment node
// Le compte d'un membre parti, pour un connecteur fermé à l'équipe plateforme (`acces-de-l-equipe-plateforme.md` § Les
// connecteurs fermés ; migration 20261229153000), sur une vraie base et par chaque porte (services, API, `admin_connector`,
// session en base) : ni listé, ni supprimé, ni départagé par l'équipe plateforme, sous un accès ou à une place
// d'administrateur ; la liste dit qu'il en existe, sans rien nommer. Contre-épreuves : l'administrateur de l'organisation
// garde tout ; l'équipe garde les autres connecteurs, et son propre compte.
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { CONNECTOR_OPS } from "../../packages/plateforme/mcp/admin/tools/connector"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { deleteAccount, departedAccountsView } from "../../packages/plateforme/server/connectors/departed-accounts"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { listAccountRules, removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { hostedConnector } from "../factories/described-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { refusalOf } from "../helpers/porte-d-un-connecteur"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const VERSION = "20261229153000"
const pending = (await pendingMigrations()).includes(VERSION)
const [CLOSED, OPEN] = ["gmail", "mail"]
/** Un connecteur ouvert à l'équipe, aux comptes hébergés. */
const HOSTED = "crm"
const WITHHELD =
  "Some accounts of former members are not shown: their connector is closed to the platform team. An administrator of the organisation sees and manages them from their own session."

type Person = { user: SqlUser; db: PlatformDb; identity: Identity }
type Left = { id: string; label: string; ruleId: string }

const suite = !sqlConfigured ? `closed connector of a former member (${SQL_SKIP_REASON})` : pending ? `closed connector of a former member (${pendingReason([VERSION])})` : "the account of a former member on a connector closed to the platform team"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 60_000 }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let ada: Person
  /** L'équipe plateforme : `guest` sous un accès, sans place ; `seated`, administrateur de l'organisation. */
  let guest: Person
  let seated: Person
  let closed: Left
  let open: Left

  const personOf = async (user: SqlUser): Promise<Person> => {
    const db = fx.as(user)
    return { user, db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) }
  }

  /** Le compte d'une personne (`gone` : elle n'est membre de rien), partagé en lecture à l'équipe support. */
  async function left(connector: string, owner?: string): Promise<Left> {
    const label = `Boîte ${hex(4)}`
    const [{ id }] = await fx.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
      values (${o.org.id}, ${connector}, 'user', ${owner ?? fx.admin`gen_random_uuid()`}, ${label}, 'simule') returning id`
    const [rule] = await fx.admin<{ id: string }[]>`
      insert into platform.access_rules (org_id, account_id, subject_team_id, level) values (${o.org.id}, ${id}, ${o.teams.support}, 'read') returning id`
    return { id, label, ruleId: rule.id }
  }

  const listed = async ({ db, identity }: Person) => {
    const { accounts, withheld } = await departedAccountsView(db, identity)
    return { ids: accounts.map((account) => account.id).sort(), withheld }
  }
  const op = ({ db, identity }: Person, name: keyof typeof CONNECTOR_OPS, input: Record<string, unknown> = {}) =>
    CONNECTOR_OPS[name].run({ deps: { db } as AdminDeps, identity, input: { org: identity.org.slug, ...input }, ctx: "" })
  async function api({ user }: Person, method: "GET" | "DELETE", path: string) {
    const { accessToken } = await fx.sessionFor(user)
    const origin = `https://${o.host}`
    const request = new Request(`${origin}/api/platform/admin/${path}`, { method, headers: { origin, "x-forwarded-proto": "https", "user-agent": "departed-closed-test" } })
    const response = await handlePlateforme(request, { accessToken, host: o.host, verifyToken: fx.verifyToken, defer: () => {} })
    return { status: response.status, text: await response.text() }
  }
  const exists = async (table: "accounts" | "access_rules", id: string) => (await fx.admin`select 1 from ${fx.admin(`platform.${table}`)} where id = ${id}`).length === 1
  const untouched = async () => expect([await exists("accounts", closed.id), await exists("access_rules", closed.ruleId)]).toEqual([true, true])
  /** Rien de ce compte dans un texte servi : ni connecteur, ni libellé, ni identifiant, ni nombre. */
  const silent = (text: string) => {
    for (const word of [CLOSED, closed.label, closed.id, closed.ruleId]) expect(text).not.toContain(word)
  }

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    fx = createLocalFixtures()
    await fx.admin`insert into platform.connectors (name, label) values ('gmail', 'Gmail'), ('mail', 'Mail'), ('crm', 'Hosted Crm') on conflict do nothing`
    o = await fx.buildReferenceOrg()
    const [one, two] = [await fx.createUser({ fullName: "Sam Staff" }), await fx.createUser({ fullName: "Tom Staff" })]
    for (const user of [one, two]) await fx.makeStaff(user.id)
    await fx.grantPlatformAccess(o.org.id, one.id, null)
    await fx.addMember(o.org.id, two.id, { role: "admin" })
    ;[ada, guest, seated] = [await personOf(o.people.ada), await personOf(one), await personOf(two)]
  }, 180_000)
  afterAll(async () => fx?.cleanup(), 180_000)
  beforeEach(async () => {
    await fx.admin`delete from platform.accounts where org_id = ${o.org.id} and connector in ('gmail', 'mail')`
    ;[closed, open] = [await left(CLOSED), await left(OPEN)]
  })

  it("should not list it to the platform team, only say that some are not shown, and list everything to the administrator", async () => {
    for (const staff of [guest, seated]) expect(await listed(staff)).toEqual({ ids: [open.id], withheld: true })
    expect(await listed(ada)).toEqual({ ids: [closed.id, open.id].sort(), withheld: undefined })
    // Rien de fermé : rien à dire.
    await fx.admin`delete from platform.accounts where id = ${closed.id}`
    expect(await listed(guest)).toEqual({ ids: [open.id], withheld: undefined })
  })

  it("should list it the same way over the API, naming neither the connector, the account nor how many", async () => {
    const staff = await api(guest, "GET", "accounts/departed")
    expect([staff.status, JSON.parse(staff.text).data]).toMatchObject([200, { accounts: [{ id: open.id }], withheld: true }])
    silent(staff.text)
    const admin = JSON.parse((await api(ada, "GET", "accounts/departed")).text).data
    expect([admin.accounts.length, "withheld" in admin]).toEqual([2, false])
  })

  it("should say it in admin_connector departed_accounts, alone when nothing else is left", async () => {
    const some = await op(guest, "departed_accounts")
    expect(some.text.split("\n").slice(1)).toEqual([`- ${open.label} · mail · active · shared with team Support (read)`, WITHHELD])
    await fx.admin`delete from platform.accounts where id = ${open.id}`
    const none = await op(guest, "departed_accounts")
    expect(none).toMatchObject({ text: WITHHELD, data: { accounts: [], withheld: true } })
    for (const said of [some, none]) silent(JSON.stringify(said))
    expect((await op(ada, "departed_accounts")).text).not.toContain(WITHHELD)
  })

  it("should refuse its deletion to the platform team by every door, and leave it whole", async () => {
    for (const { db, identity } of [guest, seated]) {
      expect(await refusalOf(deleteAccount(db, identity, closed.id))).toMatchObject({ code: "forbidden", details: { reason: "closed_to_platform_team" } })
      // La base, seconde barrière.
      const [base] = await db.tx((sql) => sql`select platform.may_clean_departed_account(${closed.id}) as may, platform.delete_departed_account(${closed.id}) as deleted`)
      expect(base).toEqual({ may: false, deleted: false })
      const read = await db.tx((sql) => sql`select 1 from platform.account_disconnection(${closed.id})`, "server")
      expect(read).toHaveLength(0)
    }
    expect((await api(guest, "DELETE", `accounts/${closed.id}`)).status).toBe(403)
    for (const account of [closed.id, closed.label]) {
      const refused = await refusalOf(op(guest, "delete_account", { account, confirm: true }))
      expect([refused.code, refused.message.includes(CLOSED)]).toEqual(["not_found", false])
      expect(refused.message).toContain("those of a connector closed to the platform team left out")
    }
    await untouched()
  })

  it("should refuse the platform team its shares, to read, remove or set, by every door", async () => {
    for (const { db, identity } of [guest, seated]) {
      expect((await refusalOf(listAccountRules(db, identity, closed.id))).code).toBe("not_found")
      expect((await refusalOf(removeAccountRule(db, identity, closed.ruleId))).code).toBe("not_found")
      expect((await refusalOf(setAccountRule(db, identity, { accountId: closed.id, subject: { kind: "org" }, level: "read" }))).code).toBe("not_found")
      expect(await db.tx((sql) => sql`delete from platform.access_rules where id = ${closed.ruleId} returning id`)).toHaveLength(0)
    }
    expect((await api(guest, "DELETE", `account-rules/${closed.ruleId}`)).status).toBe(404)
    expect((await refusalOf(op(guest, "remove_account_rule", { account: closed.id, subject: "team:support" }))).code).toBe("not_found")
    await untouched()
  })

  it("should leave the administrator of the organisation every gesture on it", async () => {
    const { db, identity } = ada
    expect((await listAccountRules(db, identity, closed.id)).rules).toHaveLength(1)
    expect((await api(ada, "DELETE", `account-rules/${closed.ruleId}`)).status).toBe(200)
    expect((await api(ada, "DELETE", `accounts/${closed.id}`)).status).toBe(200)
    const other = await left(CLOSED)
    await op(ada, "remove_account_rule", { account: other.id, subject: "team:support" })
    await op(ada, "delete_account", { account: other.label, confirm: true })
    const third = await left(CLOSED)
    expect(await db.tx((sql) => sql`select platform.delete_departed_account(${third.id}) as deleted`)).toEqual([{ deleted: true }])
    expect(await Promise.all([closed, other, third].map(({ id }) => exists("accounts", id)))).toEqual([false, false, false])
  })

  it("should leave the platform team the account of a former member on an open connector", async () => {
    await removeAccountRule(guest.db, guest.identity, open.ruleId)
    expect((await api(guest, "DELETE", `accounts/${open.id}`)).status).toBe(200)
    const other = await left(OPEN)
    await op(seated, "remove_account_rule", { account: other.id, subject: "team:support" })
    await op(seated, "delete_account", { account: other.label, confirm: true })
    expect([await exists("accounts", open.id), await exists("accounts", other.id)]).toEqual([false, false])
  })

  it("should leave a member of the platform team their own account, once their seat is gone", async () => {
    const own = await left(CLOSED, guest.user.id)
    expect((await listed(guest)).ids).toEqual([open.id, own.id].sort())
    expect(await deleteAccount(guest.db, guest.identity, own.id)).toEqual({ id: own.id, label: own.label })
  })

  it("should tell the platform team nothing of the hosted account of a member, whose person alone shares it, even with a rule that manages it", async () => {
    try {
      registerConnectors([hostedConnector(CLOSED), hostedConnector(HOSTED)])
      for (const [connector, code, reason] of [[CLOSED, "not_found", undefined], [HOSTED, "forbidden", "owner_only_share"]] as const) {
        const { id, label } = await left(connector, ada.user.id)
        await fx.admin`insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${o.org.id}, ${id}, ${seated.user.id}, 'manage')`
        const refused = await refusalOf(setAccountRule(seated.db, seated.identity, { accountId: id, subject: { kind: "org" }, level: "read" }))
        expect([refused.code, refused.details?.reason, refused.message.includes(label)]).toEqual([code, reason, connector === HOSTED])
      }
    } finally {
      registerConnectors([])
    }
  })
})
