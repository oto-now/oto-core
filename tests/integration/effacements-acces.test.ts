// @vitest-environment node
// Les retraits d'accès inscrits par `20261231201500` (base et portabilité, § Effacements gardés hors de la base), sur une vraie
// base : chaque nature s'inscrit dans la transaction du geste, sans nom, adresse, domaine ni secret ; `erasures replay` refait ce
// qui ferme un accès, une fois, sans rien ouvrir, et dit le reste à revoir jusqu'à ce que les gestes du README l'aient réglé.
// Les autres natures : `effacements-{inscrits,refaits,revus}.test.ts`. Suite portable : le job `bare-postgres` la joue.
import { randomUUID } from "crypto"
import { readFileSync } from "fs"
import path from "path"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ACCESS_KINDS } from "../../packages/plateforme/cli/erasures-kinds-access.mjs"
import { hasFields } from "../../packages/plateforme/cli/erasures-list.mjs"
import { erasuresReplayCommand } from "../../packages/plateforme/cli/erasures-replay.mjs"
import { erasuresSendCommand } from "../../packages/plateforme/cli/erasures-send.mjs"
import { forgetOrigins } from "../../packages/plateforme/cli/origins-forget.mjs"
import { AT, DAY_AGO, HOUR, KEY, LOSS, memoryList, replayOf } from "../helpers/erasures"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const SUITE = "withdrawals of access recorded, redone and reviewed"
const README = readFileSync(path.resolve(__dirname, "../../packages/plateforme/README.md"), "utf8")
const ORIGIN = "oauth2_user token=https://t.example.invalid/x authorize=https://t.example.invalid/a api=https://t.example.invalid/v1"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let staff: SqlUser
  let { replay, redo, lost } = replayOf("", "")
  const closedToStaff: string[] = []

  beforeAll(async () => {
    fx = createSqlFixtures()
    staff = await fx.createUser({ fullName: "Sol Équipe" })
    await fx.makeStaff(staff.id)
    o = await fx.buildReferenceOrg()
    const [{ id }] = await fx.admin<{ id: string }[]>`select id from platform.erasures_origin`
    ;({ replay, redo, lost } = replayOf(id, staff.email))
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    if (closedToStaff.length > 0) await fx.admin`delete from platform.staff_closed_connectors where connector in ${fx.admin(closedToStaff)}`
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  const later = (seconds: number) => new Date(Date.parse(AT) + seconds * 1000).toISOString()
  const reviews = (lines: string[]) => lines.filter((line) => line.startsWith("  à revoir à la main : "))
  const kindsOf = (lines: string[]) => reviews(lines).map((line) => line.match(/main : (\w+)/)?.[1] ?? "").sort()
  const numbersOf = (lines: string[]) => reviews(lines).map((line) => line.match(/\[n° (\S+)\]$/)?.[1] ?? "")
  const exists = async (rows: PromiseLike<{ readonly length: number }>) => (await rows).length > 0

  /** Les effacements inscrits dont un champ vaut `value`, dans l'ordre. */
  const recorded = async (value: string) =>
    (await fx.admin<{ kind: string; subject: Record<string, unknown> }[]>`
      select kind, subject from platform.erasures where kind in ${fx.admin(Object.keys(ACCESS_KINDS))}
         and exists (select 1 from jsonb_each_text(subject) f where f.value = ${value}) order by at, kind`).map(({ kind, subject }) => [kind, subject])

  /** Un geste joué puis annulé : il ne doit laisser aucune ligne. */
  const undone = async (act: (tx: postgres.TransactionSql) => Promise<unknown>) => {
    const count = async () => (await fx.admin<{ n: number }[]>`select count(*)::int as n from platform.erasures where kind in ${fx.admin(Object.keys(ACCESS_KINDS))}`)[0].n
    const before = await count()
    let within = 0
    await fx.admin.begin(async (tx) => {
      await act(tx)
      within = (await tx<{ n: number }[]>`select count(*)::int as n from platform.erasures where at = now()`)[0].n
      throw new Error("undone")
    }).catch((error: Error) => expect(error.message).toBe("undone"))
    expect([within > 0, (await count()) - before]).toEqual([true, 0])
  }

  /** Un geste du README, ses noms à remplir remplis, dans une transaction. */
  async function gesture(kind: string, values: Record<string, string>) {
    const block = README.match(new RegExp(`\`\`\`sql\n-- ${kind}\n([^]*?)\`\`\``))?.[1] ?? ""
    const text = Object.entries(values).reduce((said, [name, value]) => said.replaceAll(`<${name}>`, value), block)
    expect(text).not.toMatch(/^$|<[a-z_ ]+>/)
    await fx.admin.begin((sql) => sql.unsafe(text))
  }

  async function connector(name = `test_${hex(4)}`) {
    await fx.admin`insert into platform.connectors (name) values (${name}) on conflict do nothing`
    return name
  }

  /** Une ouverture d'hier. */
  async function opening(application: "host" | "org", domains: string[] = [], orgId = o.org.id, at = DAY_AGO) {
    const name = await connector()
    await fx.admin`insert into platform.connector_openings (org_id, connector, application, domains, updated_at) values (${orgId}, ${name}, ${application}, ${domains}, ${at})`
    return name
  }
  const isOpen = (name: string) => exists(fx.admin`select 1 from platform.connector_openings where connector = ${name}`)

  /** L'application d'hier d'un connecteur privé. */
  async function privateApplication(orgId = o.org.id, at = DAY_AGO) {
    const [{ id }] = await fx.admin<{ id: string }[]>`
      with c as (insert into platform.private_connectors (org_id, name, namespace, version) values (${orgId}, ${`custom_${hex(4)}`}, ${`custom_${hex(4)}`}, 1) returning id, org_id)
      insert into platform.private_connector_versions (private_connector_id, org_id, version, document) select id, org_id, 1, '{}'::jsonb from c returning private_connector_id as id`
    await fx.admin`insert into platform.private_connector_applications (private_connector_id, org_id, client_id, client_secret_ciphertext, secret_origin, updated_at) values (${id}, ${orgId}, 'client', 'v2:a', ${ORIGIN}, ${at})`
    return id
  }
  const hasPrivate = (id: string) => exists(fx.admin`select 1 from platform.private_connector_applications where private_connector_id = ${id}`)

  /** L'application d'hier d'une organisation chez un tiers. */
  async function orgApplication(orgId = o.org.id, at = DAY_AGO) {
    const [{ id }] = await fx.admin<{ id: string }[]>`
      insert into platform.org_oauth_applications (org_id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to, updated_at)
      values (${orgId}, ${`tiers_${hex(4)}`}, 'client', 'v2:a', 'groupe', 'https://t.example.invalid', ${at}) returning id`
    return id
  }
  const hasApplication = (id: string) => exists(fx.admin`select 1 from platform.org_oauth_applications where id = ${id}`)

  async function address(orgId: string, at = DAY_AGO.toISOString()) {
    const host = `reconnaissable-${hex(4)}.example.invalid`
    const [{ created }] = await fx.admin<{ created: string }[]>`insert into platform.org_domains (host, org_id, created_at) values (${host}, ${orgId}, ${at}::text::timestamptz) returning to_json(created_at) #>> '{}' as created`
    return { host, created }
  }
  const isServed = (host: string) => exists(fx.admin`select 1 from platform.org_domains where host = ${host}`)

  async function revocation(name: string, person = o.people.lea.id, orgId = o.org.id) {
    const id = randomUUID()
    await fx.admin`insert into platform.pending_revocations (id, org_id, user_id, connector, provider_grant, token_ciphertext) values (${id}, ${orgId}, ${person}, ${name}, ${`empreinte-${id}`}, 'v2:t')`
    return id
  }

  describe("recorded in the transaction of the gesture", () => {
    it("should record an opening made, changed and closed, not one touched without change, nor gone with its organisation", async () => {
      const { admin } = fx
      const org = await fx.createOrg()
      const name = await opening("org", ["a.example.invalid"], org.id)
      const ids = { org_id: org.id, connector: name }
      await admin`update platform.connector_openings set domains = '{a.example.invalid}' where connector = ${name}`
      expect(await recorded(name)).toEqual([["connector_opening_changed", ids]])
      await undone((tx) => tx`delete from platform.connector_openings where connector = ${name}`)
      await admin`update platform.connector_openings set domains = '{b.example.invalid}' where connector = ${name}`
      await admin`delete from platform.connector_openings where connector = ${name}`
      expect(await recorded(name)).toEqual([["connector_opening_changed", ids], ["connector_opening_changed", ids], ["connector_opening_closed", ids]])
      const other = await opening("host", [], org.id)
      await admin`delete from platform.orgs where id = ${org.id}`
      expect((await recorded(other)).map(([kind]) => kind)).toEqual(["connector_opening_changed"])
    }, SETUP_TIMEOUT)

    it("should record a connector closed to the platform team, not its return", async () => {
      const name = await connector()
      closedToStaff.push(name)
      await undone((tx) => tx`insert into platform.staff_closed_connectors (connector) values (${name})`)
      await fx.admin`insert into platform.staff_closed_connectors (connector) values (${name})`
      await fx.admin`insert into platform.staff_closed_connectors (connector) values (${name}) on conflict do nothing`
      await fx.admin`delete from platform.staff_closed_connectors where connector = ${name}`
      expect(await recorded(name)).toEqual([["staff_connector_closed", { connector: name }]])
    })

    it("should record an OAuth application entered again or removed, not its secret sealed with another key", async () => {
      const { admin } = fx
      const org = await fx.createOrg()
      const [mine, theirs, gone] = [await privateApplication(org.id), await orgApplication(org.id), await privateApplication(org.id)]
      await admin`update platform.private_connector_applications set client_secret_ciphertext = 'v2:b' where private_connector_id = ${mine}`
      await admin`update platform.org_oauth_applications set client_secret_ciphertext = 'v2:b' where id = ${theirs}`
      await admin`update platform.org_oauth_applications set revocation_group = 'autre' where id = ${theirs}`
      expect([await recorded(mine), await recorded(theirs)]).toEqual([[], []])
      await undone((tx) => tx`update platform.org_oauth_applications set client_id = 'client', client_secret_ciphertext = 'v2:c' where id = ${theirs}`)
      await undone((tx) => tx`delete from platform.private_connector_applications where private_connector_id = ${mine}`)

      await admin`
        insert into platform.private_connector_applications (private_connector_id, org_id, client_id, client_secret_ciphertext, secret_origin) values (${mine}, ${org.id}, 'client', 'v2:c', ${ORIGIN})
        on conflict (private_connector_id) do update set client_id = excluded.client_id, client_secret_ciphertext = excluded.client_secret_ciphertext`
      await admin`update platform.org_oauth_applications set client_id = 'client', client_secret_ciphertext = 'v2:c' where id = ${theirs}`
      await admin`delete from platform.private_connector_applications where private_connector_id = ${mine}`
      await admin`delete from platform.org_oauth_applications where id = ${theirs}`
      expect(await recorded(mine)).toEqual([["private_application_replaced", { private_connector_id: mine }], ["private_application_removed", { private_connector_id: mine }]])
      expect(await recorded(theirs)).toEqual([["org_application_replaced", { id: theirs }], ["org_application_removed", { id: theirs }]])
      await admin`delete from platform.orgs where id = ${org.id}`
      expect(await recorded(gone)).toEqual([])
    }, SETUP_TIMEOUT)

    it("should record an address removed by its date, never its name, and tell when that date is not its own", async () => {
      const { admin } = fx
      const org = await fx.createOrg()
      const [alone, one, two] = [await address(org.id, "2026-01-02T03:04:05.123456Z"), await address(org.id), await address(org.id)]
      await undone((tx) => tx`delete from platform.org_domains where host = ${alone.host}`)
      for (const { host } of [alone, one, two]) await admin`delete from platform.org_domains where host = ${host}`
      const lines = await recorded(org.id)
      expect(lines).toEqual([
        ["org_domain", { org_id: org.id, created_at: "2026-01-02T03:04:05.123456+00:00", alone: true }],
        ["org_domain", { org_id: org.id, created_at: one.created, alone: false }],
        ["org_domain", { org_id: org.id, created_at: two.created, alone: true }],
      ])
      expect(JSON.stringify(lines)).not.toContain("reconnaissable")
      await address(org.id)
      await admin`delete from platform.orgs where id = ${org.id}`
      expect(await recorded(org.id)).toHaveLength(3)
    }, SETUP_TIMEOUT)

    it("should record a platform access shortened, not one extended nor revoked", async () => {
      const { admin } = fx
      const org = await fx.createOrg()
      const grant = await fx.grantPlatformAccess(org.id, staff.id, staff.id)
      const set = (sql: postgres.Sql | postgres.TransactionSql, at: string | null) => sql`update platform.platform_grants set expires_at = ${at} where id = ${grant}`
      await set(admin, null)
      await undone((tx) => set(tx, "2027-01-02T00:00:00Z"))
      await set(admin, "2027-01-02T00:00:00Z")
      await set(admin, "2027-01-05T00:00:00Z")
      await set(admin, "2027-01-03T00:00:00Z")
      await admin`update platform.platform_grants set revoked_at = now(), expires_at = '2027-01-01' where id = ${grant}`
      expect((await recorded(grant)).map(([kind, subject]) => [kind, (subject as { expires_at: string }).expires_at])).toEqual([
        ["platform_grant_shortened", "2027-01-02T00:00:00+00:00"],
        ["platform_grant_shortened", "2027-01-03T00:00:00+00:00"],
      ])
    }, SETUP_TIMEOUT)

    it("should record an authorization still to revoke, then settled, not one given up at its term, without its print", async () => {
      const { admin } = fx
      const name = await connector()
      const [settled, failed] = [await revocation(name), await revocation(name)]
      const pending = (id: string) => ["revocation_pending", { id, org_id: o.org.id, user_id: o.people.lea.id, connector: name }]
      await undone((tx) => tx`delete from platform.pending_revocations where id = ${settled}`)
      await admin`delete from platform.pending_revocations where id = ${settled}`
      await admin`update platform.pending_revocations set token_ciphertext = null, failed_at = now() where id = ${failed}`
      await admin`delete from platform.pending_revocations where id = ${failed}`
      expect(await recorded(settled)).toEqual([pending(settled), ["revocation_settled", { id: settled }]])
      expect(await recorded(failed)).toEqual([pending(failed)])
    })

    it("should record a name of origin forgotten once for each organisation and command, and never the name", async () => {
      const { admin } = fx
      const org = await fx.buildReferenceOrg(o.people)
      const nodes = Object.values(org.nodes).slice(0, 3)
      for (const id of nodes) await admin`insert into platform.node_origins (node_id, created_by, updated_by, revision) values (${id}, 'Nom Reconnaissable', 'Autre', 1)`
      const forget = (apply: boolean) => forgetOrigins(admin, { slug: org.org.slug, name: "nom reconnaissable", apply })
      await forget(false)
      expect(await recorded(org.org.id)).toEqual([])
      expect((await forget(true)).nodes).toBe(nodes.length)
      expect(await recorded(org.org.id)).toEqual([["origins_forgotten", { org_id: org.org.id }]])
      // Une date corrigée ne retire aucun nom.
      await admin`update platform.node_origins set updated_by = 'Encore' where node_id = ${nodes[0]}`
      expect(await recorded(org.org.id)).toHaveLength(1)
      await undone((tx) => tx`update platform.node_origins set updated_by = null where node_id = ${nodes[0]}`)
    }, SETUP_TIMEOUT)
  })

  it("should close again what closes without opening anything, once, and write nothing when dry", async () => {
    const { admin } = fx
    const store = memoryList()
    const org = await fx.createOrg()
    const host = await opening("host")
    const staffClosed = await connector()
    closedToStaff.push(staffClosed)
    const [mine, theirs] = [await privateApplication(), await orgApplication()]
    const [first, last] = [await address(org.id, "2026-01-02T03:04:05.123456Z"), await address(org.id)]
    const grants = await Promise.all([null, "2027-02-01T00:00:00Z", "2026-12-01T00:00:00Z"].map(async (until) => {
      const user = await fx.createUser()
      await fx.makeStaff(user.id)
      const id = await fx.grantPlatformAccess(org.id, user.id, staff.id)
      await admin`update platform.platform_grants set granted_at = ${DAY_AGO}, expires_at = ${until} where id = ${id}`
      return id
    }))
    lost(store, "connector_opening_closed", { org_id: o.org.id, connector: host })
    lost(store, "staff_connector_closed", { connector: staffClosed })
    lost(store, "private_application_removed", { private_connector_id: mine })
    lost(store, "org_application_removed", { id: theirs })
    lost(store, "org_domain", { org_id: org.id, created_at: first.created, alone: true })
    lost(store, "org_domain", { org_id: org.id, created_at: last.created, alone: true }, later(1))
    for (const id of grants) lost(store, "platform_grant_shortened", { id, expires_at: "2026-12-20T10:11:12.123456+00:00" })

    const state = async () => ({
      open: await isOpen(host),
      staff: await exists(admin`select 1 from platform.staff_closed_connectors where connector = ${staffClosed}`),
      applications: [await hasPrivate(mine), await hasApplication(theirs)],
      addresses: [await isServed(first.host), await isServed(last.host)],
      expiries: await Promise.all(grants.map(async (id) => (await admin<{ at: string | null }[]>`select to_json(expires_at) #>> '{}' as at from platform.platform_grants where id = ${id}`)[0].at)),
    })
    const before = { open: true, staff: false, applications: [true, true], addresses: [true, true], expiries: [null, "2027-02-01T00:00:00+00:00", "2026-12-01T00:00:00+00:00"] }
    expect(await state()).toEqual(before)
    const dry = await replay(store, false)
    expect([dry.code, dry.lines.at(-2)]).toEqual([0, "erasures replay : 0 déjà dans la base, 8 à refaire, 1 rien à refaire, 0 laissé, né après, 0 refusé, 0 à revoir à la main."])
    expect(await state()).toEqual(before)

    const run = await redo(store)
    expect([run.code, run.adopted]).toEqual([0, true])
    expect(run.lines).toContainEqual(expect.stringContaining(`(${last.host} ; l'organisation n'a plus d'adresse : en rattacher une`))
    const after = { open: false, staff: true, applications: [false, false], addresses: [false, false], expiries: ["2026-12-20T10:11:12.123456+00:00", "2026-12-20T10:11:12.123456+00:00", "2026-12-01T00:00:00+00:00"] }
    expect(await state()).toEqual(after)
    // Le connecteur privé, lui, reste : son application seule est partie.
    expect(await exists(admin`select 1 from platform.private_connectors where id = ${mine} and removed_at is null`)).toBe(true)

    // Relancée : rien deux fois, même ce qui a été rouvert depuis.
    await admin`insert into platform.connector_openings (org_id, connector, application) values (${o.org.id}, ${host}, 'host')`
    expect((await redo(store)).lines.at(-1)).toContain("9 déjà dans la base, 0 refait")
    expect(await isOpen(host)).toBe(true)
    // Une autre liste des mêmes gestes, déjà faits : rien à refaire.
    const again = memoryList()
    lost(again, "staff_connector_closed", { connector: staffClosed })
    lost(again, "private_application_removed", { private_connector_id: mine })
    lost(again, "org_application_removed", { id: theirs })
    lost(again, "org_domain", { org_id: org.id, created_at: first.created, alone: true })
    expect((await replay(again, false)).lines.at(-2)).toContain("0 à refaire, 4 rien à refaire")
  }, SETUP_TIMEOUT)

  it("should never touch an access given, extended or written again since", async () => {
    const { admin } = fx
    const store = memoryList()
    const org = await fx.createOrg()
    const reopened = await opening("host", [], o.org.id, new Date())
    const [mine, theirs] = [await privateApplication(o.org.id, new Date()), await orgApplication(o.org.id, new Date())]
    // L'adresse retirée puis rattachée : une autre date, une autre adresse.
    const { host } = await address(org.id, new Date().toISOString())
    const grant = await fx.grantPlatformAccess(org.id, staff.id, staff.id)
    lost(store, "connector_opening_closed", { org_id: o.org.id, connector: reopened })
    lost(store, "private_application_removed", { private_connector_id: mine })
    lost(store, "org_application_removed", { id: theirs })
    lost(store, "org_domain", { org_id: org.id, created_at: DAY_AGO.toISOString(), alone: true })
    lost(store, "platform_grant_shortened", { id: grant, expires_at: AT })
    const run = await redo(store)
    expect([run.code, kindsOf(run.lines)]).toEqual([1, ["connector_opening_closed", "org_application_removed", "private_application_removed"]])
    expect([await isOpen(reopened), await hasPrivate(mine), await hasApplication(theirs), await isServed(host)]).toEqual([true, true, true, true])
    expect(await exists(admin`select 1 from platform.platform_grants where id = ${grant} and expires_at > now()`)).toBe(true)
    const done = await redo(store, { reviewed: numbersOf(run.lines) })
    expect([done.code, done.adopted, await isOpen(reopened)]).toEqual([0, true, true])
  }, SETUP_TIMEOUT)

  it("should leave to a person every closing that could open or fail, until the gesture of the README settles it", async () => {
    const { admin } = fx
    const store = memoryList()
    const org = await fx.createOrg()
    const [byOrg, changed, replacedLater] = [await opening("org", ["a.example.invalid"]), await opening("org", ["a.example.invalid", "b.example.invalid"]), await opening("host")]
    const [mine, held, free] = [await privateApplication(), await orgApplication(), await orgApplication()]
    const account = await fx.createAccount(o.org.id, { ownerKind: "org", label: "Compte" })
    await admin`update platform.accounts set application_id = ${held}, secret_ciphertext = 'v2:x', created_at = ${DAY_AGO} where id = ${account}`
    const [kept, removed] = [await address(org.id), await address(org.id)]
    const orphan = randomUUID()
    const name = await connector()
    const settled = await revocation(name)
    lost(store, "connector_opening_closed", { org_id: o.org.id, connector: byOrg })
    lost(store, "connector_opening_changed", { org_id: o.org.id, connector: changed })
    // Refermé puis rouvert avant la perte : le dernier geste compte seul, rien ne se referme.
    lost(store, "connector_opening_closed", { org_id: o.org.id, connector: replacedLater })
    lost(store, "connector_opening_changed", { org_id: o.org.id, connector: replacedLater }, later(1))
    lost(store, "private_application_replaced", { private_connector_id: mine })
    lost(store, "org_application_removed", { id: held })
    lost(store, "org_application_replaced", { id: free })
    lost(store, "org_domain", { org_id: org.id, created_at: removed.created, alone: false })
    lost(store, "revocation_pending", { id: orphan, org_id: o.org.id, user_id: o.people.lea.id, connector: name })
    // Encore dans la base restaurée, ou réglée depuis : rien à revoir.
    lost(store, "revocation_pending", { id: settled, org_id: o.org.id, user_id: o.people.lea.id, connector: name })
    const past = randomUUID()
    lost(store, "revocation_pending", { id: past, org_id: o.org.id, user_id: o.people.lea.id, connector: name })
    lost(store, "revocation_settled", { id: past }, later(1))

    const first = await redo(store)
    const all = ["connector_opening_changed", "connector_opening_changed", "connector_opening_closed", "org_application_removed", "org_application_replaced", "org_domain", "private_application_replaced", "revocation_pending"]
    expect([first.code, first.adopted, kindsOf(first.lines)]).toEqual([1, false, all])
    expect([await isOpen(byOrg), await isOpen(replacedLater), await hasApplication(held), await isServed(kept.host), await isServed(removed.host)]).toEqual([true, true, true, true, true])
    const said = reviews(first.lines).join("\n")
    expect(said).toContain("1 compte(s) et 0 autorisation(s) à révoquer en dépendent")
    expect(said).toContain([kept.host, removed.host].sort().join(", "))
    expect(said).toContain(`${name}, autorisation de ${o.people.lea.email} : elle restait à révoquer`)

    await gesture("connector_opening_closed", { org_id: o.org.id, connector: byOrg })
    await gesture("connector_opening_changed", { org_id: o.org.id, connector: changed, application: "org", domaines: "a.example.invalid" })
    await gesture("connector_opening_changed", { org_id: o.org.id, connector: replacedLater, application: "host", domaines: "" })
    await gesture("private_application_replaced", { private_connector_id: mine })
    await gesture("org_application_replaced", { id: free })
    await gesture("org_domain", { org_id: org.id, adresse: removed.host })
    await gesture("account_secret", { id: account })

    // Le compte ne tient plus à l'application : elle se retire seule, et n'est plus à acquitter.
    const number = numbersOf(first.lines)[kindsOf(first.lines).length && reviews(first.lines).findIndex((line) => line.includes("org_application_removed"))]
    expect((await replay(store, false, { reviewed: [number] })).lines).toContainEqual(expect.stringContaining("--reviewed : cette ligne n'est plus à revoir, elle se refait seule"))
    const second = await redo(store)
    expect([second.code, kindsOf(second.lines), await hasApplication(held)]).toEqual([1, ["org_domain", "revocation_pending"], false])
    const last = await redo(store, { reviewed: numbersOf(second.lines) })
    expect([last.code, last.adopted, await isServed(kept.host), await isServed(removed.host)]).toEqual([0, true, true, false])
    expect(await admin`select domains from platform.connector_openings where connector = ${changed}`).toEqual([{ domains: ["a.example.invalid"] }])
  }, SETUP_TIMEOUT)

  it("should leave what was to review when dry for the whole pass, even once an earlier gesture settles it, and redo it on the next", async () => {
    const store = memoryList()
    const application = await orgApplication()
    const account = await fx.createAccount(o.org.id, { ownerKind: "org", label: "Dernier" })
    await fx.admin`update platform.accounts set application_id = ${application}, created_at = ${DAY_AGO} where id = ${account}`
    lost(store, "account", { id: account })
    lost(store, "org_application_removed", { id: application }, later(1))
    const first = await redo(store)
    expect(kindsOf(first.dry.lines)).toEqual(["org_application_removed"])
    expect([first.code, first.adopted, reviews(first.lines), await hasApplication(application)]).toEqual([1, false, reviews(first.dry.lines), true])
    expect(await exists(fx.admin`select 1 from platform.accounts where id = ${account}`)).toBe(false)

    const second = await redo(store)
    expect(second.dry.lines).toContainEqual(expect.stringContaining("à refaire : org_application_removed"))
    expect([second.code, second.adopted, await hasApplication(application)]).toEqual([0, true, false])
  }, SETUP_TIMEOUT)

  it("should ask for a forgotten name of origin while the organisation still has names, and be done once it has none", async () => {
    const store = memoryList()
    const org = await fx.buildReferenceOrg(o.people)
    const [node] = Object.values(org.nodes)
    await fx.admin`insert into platform.node_origins (node_id, created_by, revision) values (${node}, 'Nom Reconnaissable', 1)`
    lost(store, "origins_forgotten", { org_id: org.org.id })
    const run = await redo(store)
    expect([run.code, kindsOf(run.lines)]).toEqual([1, ["origins_forgotten"]])
    expect(run.lines.join()).not.toContain("Reconnaissable")
    await forgetOrigins(fx.admin, { slug: org.org.slug, name: "Nom Reconnaissable", apply: true })
    expect((await redo(store)).code).toBe(0)
  }, SETUP_TIMEOUT)

  it("should say to apply the migrations when the database has no list, to send and to replay", async () => {
    const advice = "la base n'a pas toutes les migrations de ce paquet : appliquez-les (« oto-platform migrations apply » ou « supabase db push »), puis relancez"
    // La base d'avant la migration : ses tables n'y sont pas.
    const connect = ((url: string, options: object) => {
      const sql = postgres(url, options)
      const before = (strings: TemplateStringsArray, ...values: never[]) => (strings.join("").includes("platform.erasures") ? sql`select 1 from platform.erasures_absente` : sql(strings, ...values))
      return Object.assign(before, { end: (one: { timeout: number }) => sql.end(one) })
    }) as unknown as typeof postgres
    const lines: string[] = []
    const say = (line: string) => void lines.push(line)
    const shared = { dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", env: { PLATFORM_ERASURES_SIGNING_KEY: KEY }, print: say, printError: say, connect, store: memoryList() }
    expect(await erasuresSendCommand(shared)).toBe(1)
    expect(await erasuresReplayCommand({ ...shared, since: AT.slice(0, 10), until: new Date(LOSS.getTime() - HOUR / 60).toISOString().replace(/\.\d+Z/, "Z"), yes: false, withoutStorage: true })).toBe(1)
    expect(lines).toEqual([`erasures send : ${advice}`, `erasures replay : ${advice}`])
  })

  it("should have recorded every kind of this list, each with its fields and nothing readable", async () => {
    const lines = await fx.admin<{ kind: string; subject: Record<string, unknown> }[]>`select kind, subject from platform.erasures where kind in ${fx.admin(Object.keys(ACCESS_KINDS))}`
    expect([...new Set(lines.map(({ kind }) => kind))].sort()).toEqual(Object.keys(ACCESS_KINDS).sort())
    expect(lines.filter((line) => !hasFields(line))).toEqual([])
    expect(JSON.stringify(lines)).not.toMatch(/reconnaissable|example|empreinte|v2:|client|@/i)
  })
})
