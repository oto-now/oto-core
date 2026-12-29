// @vitest-environment node
// Un connecteur dont les comptes ne se partagent jamais (`accountsNeverShared`, `droits-d-acces.md` § Compte jamais
// partagé), sur une vraie base et par la vraie porte : ni compte d'organisation ni d'équipe ; aucune règle posée ni
// changée, à sa personne comme à l'administrateur ; une règle ou un compte d'organisation déjà en base n'ouvre plus
// rien ; l'administrateur voit le compte et le débranche, sans le lire, le tester ni appeler par lui ; seule sa personne
// le réactive ; ce que devient le compte quand elle part puis revient. `fetch` remplacé : aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { accountLevel } from "../../packages/plateforme/server/access"
import { disableAccount, updateAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { createAccount, listOrgAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { listDepartedAccounts } from "../../packages/plateforme/server/connectors/departed-accounts"
import { probeAccount } from "../../packages/plateforme/server/connectors/probe"
import { listUnsharedAccounts } from "../../packages/plateforme/server/connectors/unshared-accounts"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { removeMember } from "../../packages/plateforme/server/members"
import { listAccountRules, removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { asNeverShared, fakeHostedLinks, HOSTED_TERMS, hostedConnector } from "../factories/described-connector"
import { giveAgreement } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { codeOf, SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229134000"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const NEVER = (label: string) =>
  `Account « ${label} » cannot be shared: accounts of Hosted Crm are personal, and only their owner uses them. No access rule can be set on it; each person connects their own account.`

const suite = !sqlConfigured ? `accounts never shared (${SQL_SKIP_REASON})` : pending ? `accounts never shared (${pendingReason([VERSION])})` : "accounts that are never shared"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let fake: ReturnType<typeof fakeHostedLinks>
  let called: string[]

  /** `marked` : la description déclare que ses comptes ne se partagent jamais ; sans elle, le partage d'aujourd'hui. */
  const register = (marked: boolean) =>
    registerConnectors([marked ? asNeverShared(hostedConnector(CONNECTOR)) : hostedConnector(CONNECTOR)], {
      hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) },
      hostedLinks: { [CONNECTOR]: fake.port },
      hostedTerms: { [CONNECTOR]: HOSTED_TERMS },
    })

  /** Le compte de la personne, relié chez le tiers, tel que la liaison l'écrit. */
  async function linked(caller: Caller, label = `Compte de ${caller} ${hex(2)}`) {
    const linkedId = `${caller}-${hex(4)}`
    const [{ id }] = await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${door.o.people[caller].id}, ${label}, 'reel', ${linkedId}, now()) returning id`
    await giveAgreement(door.admin, id)
    return { id, label, linkedId }
  }
  const statusOf = async (id: string) => (await door.admin<{ status: string }[]>`select status from platform.accounts where id = ${id}`)[0]?.status
  const rulesOf = (id: string) => door.admin`select 1 from platform.access_rules where account_id = ${id}`
  const list = (caller: Caller, account?: string) => {
    const { db, identity } = door.people[caller]
    return callFunction(db, identity, { function: `${CONNECTOR}.list_contacts`, ...(account ? { account } : {}) }, { origin: door.origin })
  }

  beforeAll(async () => {
    fake = fakeHostedLinks()
    register(true)
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    fake = fakeHostedLinks()
    register(true)
    called = []
    vi.stubGlobal("fetch", async (url: string) => {
      called.push(String(url))
      return new Response(JSON.stringify({ items: [{ id: "c-1" }], has_more: false }), { headers: { "content-type": "application/json" } })
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should refuse an organisation or team account, by the service and by the API", async () => {
    const { db, identity } = door.people.ada
    for (const [owner, word] of [
      [{ owner_kind: "org" }, "organisation"],
      [{ owner_kind: "team", team_id: door.o.teams.ventes }, "team"],
    ] as const) {
      const input = { connector: CONNECTOR, label: `Commun ${hex(2)}`, mode: "reel", ...owner }
      const refused = await refusalOf(createAccount(db, identity, input))
      expect([refused.code, refused.message]).toEqual(["invalid_arguments", `Accounts of Hosted Crm are personal and never shared: a ${word} account is not available. Each person connects their own.`])
      expect((await door.gate("ada", "admin/accounts", input)).error?.code).toBe("invalid_arguments")
    }
    expect(await door.admin`select 1 from platform.accounts where connector = ${CONNECTOR}`).toHaveLength(0)
  })

  it("should refuse any rule on such an account to its owner and to an administrator, by the service and by the API, writing nothing", async () => {
    const account = await linked("lea")
    const subjects = [{ kind: "org" }, { kind: "team", id: door.o.teams.ventes }, { kind: "user", id: door.o.people.paul.id }] as const
    for (const caller of ["lea", "ada"] as const) {
      const { db, identity } = door.people[caller]
      for (const subject of subjects) {
        const refused = await refusalOf(setAccountRule(db, identity, { accountId: account.id, subject, level: "read" }))
        expect([refused.code, refused.message, refused.details]).toEqual(["forbidden", NEVER(account.label), { reason: "never_shared" }])
      }
      const answer = await door.gate(caller, "admin/account-rules", { accountId: account.id, subject: { kind: "org" }, level: "read" })
      expect([answer.status, answer.error?.code, answer.error?.details?.reason]).toEqual([403, "forbidden", "never_shared"])
    }
    // Un autre membre n'apprend pas que le compte existe.
    const { db, identity } = door.people.paul
    const unknown = await refusalOf(setAccountRule(db, identity, { accountId: account.id, subject: { kind: "org" }, level: "read" }))
    expect([unknown.code, unknown.message]).toEqual(["not_found", `Unknown account ${account.id}.`])
    expect(await rulesOf(account.id)).toHaveLength(0)
  })

  it("should let only its owner call by it, whatever rule is already in the base, and refuse to change that rule", async () => {
    const account = await linked("lea")
    register(false)
    const lea = door.people.lea
    const org = await setAccountRule(lea.db, lea.identity, { accountId: account.id, subject: { kind: "org" }, level: "sensitive" })
    await setAccountRule(lea.db, lea.identity, { accountId: account.id, subject: { kind: "user", id: door.o.people.paul.id }, level: "write" })
    // Sans la marque, la règle sert : le témoin de ce que la marque retire.
    expect((await list("paul", account.label)).status).toBe("done")
    register(true)
    called = []
    for (const caller of ["paul", "claire", "ada"] as const) {
      const { db, identity } = door.people[caller]
      expect(await accountLevel(db, identity, account.id)).toBe(0)
      const refused = await refusalOf(list(caller, account.label))
      expect(refused.message).not.toContain(door.o.people.lea.email)
      expect((await listOrgAccounts(db, identity)).some((seen) => seen.id === account.id)).toBe(false)
    }
    expect(called).toEqual([])
    const own = await list("lea")
    expect([own.status, own.account?.label]).toEqual(["done", account.label])
    // Changer le niveau d'une règle ancienne est refusé ; la retirer ne l'est pas.
    expect((await refusalOf(setAccountRule(lea.db, lea.identity, { accountId: account.id, subject: { kind: "org" }, level: "read" }))).details?.reason).toBe("never_shared")
    await removeAccountRule(lea.db, lea.identity, org.data.id)
    expect((await listAccountRules(lea.db, lea.identity, account.id)).general).toBeNull()
  })

  it("should serve no one by an organisation account older than the mark, which an administrator still disables", async () => {
    const [{ id }] = await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'org', 'Compte commun', 'reel', ${`o-${hex(4)}`}, now()) returning id`
    for (const caller of ["ada", "lea"] as const) await refusalOf(list(caller, "Compte commun"))
    expect(called).toEqual([])
    const { db, identity } = door.people.ada
    expect((await listUnsharedAccounts(db, identity)).map((account) => [account.id, account.owner])).toEqual([[id, { kind: "org", name: null }]])
    expect((await door.gate("ada", `admin/accounts/${id}/disable`, {})).status).toBe(200)
    expect(await statusOf(id)).toBe("disabled")
  })

  it("should show an administrator that the account exists and let them disable it, never read, test, rename, enable or use it", async () => {
    const account = await linked("lea")
    const ada = door.people.ada
    const listed = await door.gate("ada", "admin/accounts/unshared")
    expect(listed.data?.accounts).toEqual([
      { id: account.id, label: account.label, connector: CONNECTOR, status: "active", owner: { kind: "user", name: door.people.lea.identity.user.name }, createdAt: expect.any(String) },
    ])
    expect(JSON.stringify(listed)).not.toContain(account.linkedId)
    expect((await door.gate("paul", "admin/accounts/unshared")).status).toBe(403)

    expect((await refusalOf(probeAccount(ada.db, ada.identity, { account_id: account.id }, { origin: door.origin }))).code).toBe("not_found")
    expect((await refusalOf(updateAccount(ada.db, ada.identity, { account_id: account.id, input: { label: "Autre" } }))).code).toBe("not_found")
    expect((await refusalOf(listAccountRules(ada.db, ada.identity, account.id))).code).toBe("not_found")
    expect((await door.gate("paul", `admin/accounts/${account.id}/disable`, {})).status).toBe(404)
    expect(await statusOf(account.id)).toBe("active")

    expect((await door.gate("ada", `admin/accounts/${account.id}/disable`, {})).status).toBe(200)
    expect(await statusOf(account.id)).toBe("disabled")
    await refusalOf(list("lea"))
    expect(called).toEqual([])
    expect((await door.gate("ada", `admin/accounts/${account.id}/enable`, {})).status).toBe(404)
    // L'identifiant chez le tiers est gardé : sa personne seule le réactive.
    expect((await door.gate("lea", `admin/accounts/${account.id}/enable`, {})).status).toBe(200)
    expect((await list("lea")).status).toBe("done")
  })

  it("should neither show nor let disable the account to a member of the platform team its connector is closed to", async () => {
    const account = await linked("lea")
    const { db, identity } = door.people.ada
    const staff = { ...identity, closedConnectors: [CONNECTOR] }
    expect(await listUnsharedAccounts(db, staff)).toEqual([])
    expect((await refusalOf(disableAccount(db, staff, { account_id: account.id }))).details?.reason).toBe("closed_to_platform_team")
    const sharing = await refusalOf(setAccountRule(db, staff, { accountId: account.id, subject: { kind: "org" }, level: "read" }))
    expect([sharing.code, sharing.message.includes(account.label)]).toEqual(["not_found", false])
    expect(await statusOf(account.id)).toBe("active")
  })

  it("should let the base disable an account for an administrator of its organisation only, under the server role only", async () => {
    const account = await linked("lea")
    const disconnect = (caller: Caller, role?: "server") => door.people[caller].db.tx((sql) => sql<{ done: boolean }[]>`select platform.disconnect_account(${account.id}) as done`, role)
    expect(await codeOf(disconnect("ada"))).toBe("42501")
    expect((await disconnect("paul", "server"))[0].done).toBe(false)
    expect(await statusOf(account.id)).toBe("active")
    expect((await disconnect("ada", "server"))[0].done).toBe(true)
  })

  it("should keep the account of a person who leaves out of everyone's reach, disabled, and give it back to them alone", async () => {
    const account = await linked("claire")
    const ada = door.people.ada
    const claire = door.o.people.claire
    await removeMember(ada.db, ada.identity, claire.id)
    try {
      expect(await statusOf(account.id)).toBe("disabled")
      expect((await listUnsharedAccounts(ada.db, ada.identity)).some((seen) => seen.id === account.id)).toBe(false)
      expect((await listDepartedAccounts(ada.db, ada.identity)).map((seen) => seen.id)).toContain(account.id)
      expect(await accountLevel(ada.db, ada.identity, account.id)).toBe(0)
      expect((await refusalOf(setAccountRule(ada.db, ada.identity, { accountId: account.id, subject: { kind: "org" }, level: "read" }))).details?.reason).toBe("never_shared")
    } finally {
      await door.fx.addMember(door.o.org.id, claire.id, { role: "member" })
    }
    expect((await door.gate("claire", `admin/accounts/${account.id}/enable`, {})).status).toBe(200)
    expect((await list("claire")).account?.label).toBe(account.label)
    await refusalOf(list("ada", account.label))
  })

  it("should leave the accounts of a connector without the mark shareable, and out of the list", async () => {
    register(false)
    const account = await linked("lea")
    const { db, identity } = door.people.lea
    await setAccountRule(db, identity, { accountId: account.id, subject: { kind: "org" }, level: "read" })
    expect((await list("paul", account.label)).status).toBe("done")
    expect(await listUnsharedAccounts(door.people.ada.db, door.people.ada.identity)).toEqual([])
    expect((await door.gate("ada", `admin/accounts/${account.id}/disable`, {})).error?.code).toBe("forbidden")
  })
})
