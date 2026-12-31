// @vitest-environment node
// Le journal des accords donnés avant un branchement (`connecteurs-et-comptes.md` § Journal des accords), sur une vraie
// base et par la vraie porte : une ligne par accord donné, sans rien du compte, jamais réécrite ; le texte exact de chaque
// version, qu'un autre texte sous la même version ne remplace pas ; la date du débranchement, écrite par toute voie et
// effacée si le compte resert ; la ligne qui survit au compte et à la personne ; l'effacement à son terme ; la lecture à
// l'équipe plateforme seule, tracée. L'organisation supprimée : `suppression-organisation.test.ts`. Port faux, aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { agreementsReadCommand, readAgreements } from "../../packages/plateforme/cli/agreements-read.mjs"
import { deleteOrg } from "../../packages/plateforme/cli/org-delete.mjs"
import { purgeCommand } from "../../packages/plateforme/cli/purge.mjs"
import { disableAccount, enableAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Agreement } from "../../packages/plateforme/server/connectors/agreement-declaration"
import { removeMember } from "../../packages/plateforme/server/members"
import { AGREEMENT, asNeverShared, fakeHostedLinks, hostedConnector, TERMS, versionFor } from "../factories/described-connector"
import { forgetAgreements } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, refusalOf, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { codeOf, SQL_SKIP_REASON, sqlConfigured, testAdminSql } from "../helpers/sql"

const VERSION = "20261229170900"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const terms = (version: string, text = "Texte\n\nsur deux « lignes »"): Agreement => ({
  version,
  title: { fr: "Relier {service}", en: "Connect {service}" },
  text: { fr: `${text} {terms}`, en: "Text {terms}" },
  checks: [
    { id: "own_account", label: { fr: "C'est mon compte", en: "This is my account" } },
    { id: "read", label: { fr: "J'ai lu", en: "I have read" } },
  ],
  button: { fr: "Relier mon compte", en: "Connect my account" },
  textWithoutTerms: AGREEMENT.textWithoutTerms,
  checksWithoutTerms: AGREEMENT.checksWithoutTerms,
})
/** La version composée, telle que l'écran la montre. */
const composed = (version: string, text?: string) => versionFor(terms(version, text), hostedConnector(CONNECTOR))
const agreed = (version: string, text?: string) => ({ connector: CONNECTOR, terms: { version: composed(version, text), locale: "en", checks: ["read", "own_account"] } })
const suite = !sqlConfigured ? `journal of agreements (${SQL_SKIP_REASON})` : pending ? `journal of agreements (${pendingReason([VERSION])})` : "the journal of agreements given before a hosted connection"

type Line = { id: string; user_id: string; user_email: string; org_id: string; connector: string; version: string; checks: string[]; locale: string; accepted_at: Date; disconnected_at: Date | null }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let fake: ReturnType<typeof fakeHostedLinks>
  let staff: { id: string; email: string }

  const register = (given: Agreement) =>
    registerConnectors([asNeverShared(hostedConnector(CONNECTOR))], {
      hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) },
      hostedLinks: { [CONNECTOR]: fake.port },
      agreement: given,
    })
  const lines = () => door.admin<Line[]>`select * from platform.terms_agreements where connector = ${CONNECTOR} order by accepted_at, id`
  const ended = async () => (await lines()).map((line) => line.disconnected_at !== null)
  const account = async (caller: Caller) =>
    (await door.admin<{ id: string; status: string; terms_agreements: string[]; terms_version: string | null }[]>`
      select id, status, terms_agreements, terms_version from platform.accounts where connector = ${CONNECTOR} and owner_user_id = ${door.o.people[caller].id} order by created_at`)[0]
  const start = (caller: Caller, body: unknown) => door.gate(caller, "hosted-link", body)
  /** Un premier branchement entier : l'accord, le tiers, le retour. */
  async function connect(caller: Caller, version = "v1", linkedId = `acc-${caller}`): Promise<string> {
    expect((await start(caller, agreed(version))).status).toBe(200)
    const [request] = await door.admin<{ id: string; created_at: Date }[]>`
      select id, created_at from platform.hosted_link_requests where connector = ${CONNECTOR} and user_id = ${door.o.people[caller].id} order by created_at desc limit 1`
    fake.state.accounts = [{ id: linkedId, createdAt: new Date(request.created_at.getTime() + 60_000).toISOString(), probe: "alive", who: caller }]
    expect((await door.gate(caller, `hosted-link/callback?request=${request.id}&account_id=${linkedId}`)).location?.searchParams.get("hosted")).toBe("connected")
    return (await account(caller)).id
  }
  /** La date du débranchement reculée : une seule colonne se modifie. */
  const endedAgo = (id: string, ago: string) => door.admin`update platform.terms_agreements set disconnected_at = now() - ${ago}::interval where id = ${id}`
  /** L'effacement vaut pour toute la base : une autre suite peut passer avant, on ne juge que les lignes qui restent. */
  const purge = () => door.admin`select * from platform.purge_terms_agreements()`

  beforeAll(async () => {
    fake = fakeHostedLinks()
    register(terms("v1"))
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
    staff = await door.fx.createUser({ fullName: "Sol Équipe" })
    await door.fx.makeStaff(staff.id)
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    fake = fakeHostedLinks()
    register(terms("v1"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await door.admin`delete from platform.hosted_link_requests where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should write one line per agreement given, with nothing of the account, and none when the kept one serves", async () => {
    const id = await connect("lea")
    const { lea } = door.o.people
    const [line] = await lines()
    expect(line).toEqual({
      id: expect.any(String),
      user_id: lea.id,
      user_email: lea.email,
      org_id: door.o.org.id,
      connector: CONNECTOR,
      version: composed("v1"),
      checks: ["own_account", "read"],
      locale: "en",
      accepted_at: expect.any(Date),
      disconnected_at: null,
    })
    expect(JSON.stringify(line)).not.toMatch(new RegExp(`acc-lea|${id}`))
    expect((await account("lea")).terms_agreements).toEqual([line.id])
    // Une reconnexion à la même version garde l'accord ; une version neuve en ajoute un, le premier intact.
    fake.state.accounts = [{ id: "acc-lea", createdAt: null, probe: "alive", who: "lea" }]
    expect((await start("lea", { connector: CONNECTOR })).status).toBe(200)
    expect(await lines()).toEqual([line])
    register(terms("v2"))
    expect((await start("lea", agreed("v2"))).status).toBe(200)
    const [first, second] = await lines()
    expect([first, second.version]).toEqual([line, composed("v2")])
    expect((await account("lea")).terms_agreements).toEqual([first.id, second.id])
  })

  it("should let no one rewrite a line or a text, the database administrator included, but the date of the disconnection", async () => {
    await connect("lea")
    const [{ id }] = await lines()
    for (const change of [{ version: "v9" }, { user_email: "x@example.invalid" }, { checks: ["read"] }, { locale: "fr" }, { accepted_at: new Date(0) }]) {
      expect(await codeOf(door.admin`update platform.terms_agreements set ${door.admin(change)} where id = ${id}`)).toBe("42501")
    }
    expect(await codeOf(door.admin`update platform.terms_texts set content = '{}'::jsonb where connector = ${CONNECTOR}`)).toBe("42501")
    expect(await codeOf(endedAgo(id, "1 day"))).not.toBe("42501")
  })

  it("should keep the exact text of a version at the first agreement, and never let another text pass for it", async () => {
    await start("lea", agreed("v1"))
    const texts = () => door.admin<{ version: string; content: unknown; wording: string }[]>`select version, content, wording from platform.terms_texts where connector = ${CONNECTOR} order by archived_at`
    const { checks } = terms("v1")
    const service = "Hosted Crm"
    const before = await texts()
    expect(before).toEqual([
      {
        version: composed("v1"),
        wording: expect.stringMatching(/^[0-9a-f]{64}$/),
        content: {
          title: { fr: `Relier ${service}`, en: `Connect ${service}` },
          text: { fr: `Texte\n\nsur deux « lignes » ${TERMS.url}`, en: `Text ${TERMS.url}` },
          checks,
          button: { fr: "Relier mon compte", en: "Connect my account" },
          service,
          terms: TERMS.url,
          details: null,
        },
      },
    ])
    // Le texte change sans version neuve : son empreinte change, l'accord se redemande, et l'ancien texte reste tel quel.
    register(terms("v1", "Un autre texte"))
    fake.calls.length = 0
    expect((await start("claire", agreed("v1"))).error?.details).toMatchObject({ reason: "terms_required", version: composed("v1", "Un autre texte") })
    expect((await start("lea", { connector: CONNECTOR })).error?.details?.reason).toBe("terms_required")
    expect([await texts(), (await lines()).length, fake.calls]).toEqual([before, 1, []])
    expect((await start("claire", agreed("v1", "Un autre texte"))).status).toBe(200)
    expect((await texts()).map((row) => row.version)).toEqual([composed("v1"), composed("v1", "Un autre texte")])
  })

  it("should connect no one when the archived text of this version is another one", async () => {
    await door.admin`insert into platform.terms_texts (connector, version, content, wording) values (${CONNECTOR}, ${composed("v1")}, ${door.admin.json({ text: "autre" })}, ${"0".repeat(64)})`
    expect((await start("lea", agreed("v1"))).error?.code).toBe("internal")
    expect([await lines(), fake.calls, await door.admin`select 1 from platform.hosted_link_requests where connector = ${CONNECTOR}`]).toEqual([[], [], []])
  })

  it("should date the disconnection by the person, clear it when the account serves again, and date it anew", async () => {
    const id = await connect("lea")
    const { db, identity } = door.people.lea
    await disableAccount(db, identity, { account_id: id })
    const [first] = await lines()
    expect(Math.abs((first.disconnected_at?.getTime() ?? 0) - Date.now())).toBeLessThan(60_000)
    await enableAccount(db, identity, { account_id: id }, { origin: door.origin })
    expect(await ended()).toEqual([false])
    await disableAccount(db, identity, { account_id: id })
    expect(await ended()).toEqual([true])
    // Déjà débranché, sa suppression ne change pas la date.
    await endedAgo(first.id, "3 days")
    const [before] = await lines()
    await door.admin`delete from platform.accounts where id = ${id}`
    expect(await lines()).toEqual([before])
  })

  it.each<[string, (id: string) => Promise<unknown>]>([
    ["an administrator", (id) => door.gate("ada", `admin/accounts/${id}/disable`, {})],
    ["the removal of the seat", async () => {
      await door.admin`insert into platform.connector_seats (org_id, connector, user_id) values (${door.o.org.id}, ${CONNECTOR}, ${door.o.people.claire.id})`
      await door.people.ada.db.tx((sql) => sql`select platform.release_seat_accounts(${door.o.org.id}, ${door.o.people.claire.id}, ${CONNECTOR})`, "server")
    }],
    ["the departure of the member", async () => {
      await removeMember(door.people.ada.db, door.people.ada.identity, door.o.people.claire.id)
      await door.fx.addMember(door.o.org.id, door.o.people.claire.id, { role: "member" })
    }],
    ["the deletion of the account", (id) => door.admin`delete from platform.accounts where id = ${id}`],
    ["another account of the third party in its place", (id) => door.admin`update platform.accounts set linked_id = 'acc-other' where id = ${id}`],
  ])("should date the disconnection by %s, the line kept", async (_, disconnect) => {
    const id = await connect("claire")
    expect(await ended()).toEqual([false])
    await disconnect(id)
    expect(await ended()).toEqual([true])
  })

  it("should keep the line of a person deleted from the platform, with their address and the date", async () => {
    const user = await door.fx.createUser({ fullName: "Partie Demain" })
    const id = await connect("claire")
    // L'accord et le compte d'une personne jetable, que rien d'autre ne tient.
    const [copy] = await door.admin<{ id: string }[]>`
      insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale) values (${user.id}, ${user.email}, ${door.o.org.id}, ${CONNECTOR}, ${composed("v1")}, '{read}', 'en') returning id`
    await door.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, terms_version, terms_accepted_at, terms_agreements)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${user.id}, 'Compte jetable', 'reel', 'acc-gone', ${composed("v1")}, now(), array[${copy.id}]::uuid[])`
    await door.admin`select platform.forget_user(${user.id})`
    expect(await door.admin`select 1 from platform.accounts where owner_user_id = ${user.id}`).toHaveLength(0)
    const left = (await lines()).find((line) => line.id === copy.id)
    expect([left?.user_id, left?.user_email, left?.disconnected_at !== null]).toEqual([user.id, user.email, true])
    expect((await door.admin`select status from platform.accounts where id = ${id}`)[0].status).toBe("active")
  })

  it("should wait for the last account that carries an agreement, even when both are disconnected at the same time", async () => {
    await connect("lea")
    const [{ id }] = await lines()
    const [other] = await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, terms_version, terms_accepted_at, terms_agreements)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${door.o.people.lea.id}, 'Second', 'reel', 'acc-second', ${composed("v1")}, now(), array[${id}]::uuid[]) returning id`
    const off = (account: string) => door.admin`update platform.accounts set status = 'disabled' where id = ${account}`
    await off(other.id)
    expect(await ended()).toEqual([false])
    await door.admin`update platform.accounts set status = 'active' where id = ${other.id}`
    const second = testAdminSql()
    try {
      let closed: Promise<unknown> = Promise.resolve()
      await door.admin.begin(async (tx) => {
        await tx`update platform.accounts set status = 'disabled' where id = ${other.id}`
        closed = second`update platform.accounts set status = 'disabled' where connector = ${CONNECTOR} and linked_id = 'acc-lea'`.then((rows) => rows)
        await new Promise((resolve) => setTimeout(resolve, 300))
      })
      await closed
    } finally {
      await second.end({ timeout: 5 })
    }
    expect(await ended()).toEqual([true])
  })

  it("should erase a line five years after the disconnection, thirty days after an agreement that connected nothing, and nothing else", async () => {
    const id = await connect("lea")
    const { db, identity } = door.people.lea
    await disableAccount(db, identity, { account_id: id })
    const [{ id: line }] = await lines()
    const never = async (ago: string) =>
      (await door.admin<{ id: string }[]>`
        insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale, accepted_at)
        values (${door.o.people.paul.id}, 'p@example.invalid', ${door.o.org.id}, ${CONNECTOR}, ${composed("v1")}, '{read}', 'fr', now() - ${ago}::interval) returning id`)[0].id
    const recent = await never("29 days")
    await never("31 days")
    await endedAgo(line, "4 years 364 days")
    await purge()
    expect((await lines()).map((row) => row.id).sort()).toEqual([line, recent].sort())
    await endedAgo(line, "5 years 1 day")
    // La commande de la tâche planifiée de l'hôte l'efface, sans option de plus.
    const printed: string[] = []
    const print = (text: string) => printed.push(text)
    expect(await purgeCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", journalDays: "36500", print, printError: print })).toBe(0)
    expect(printed.at(-3)).toMatch(/^journal purge : \d+ accord\(s\) effacé\(s\), cinq ans après le débranchement ; \d+ sans branchement, après 30 jours\.$/)
    expect((await lines()).map((row) => row.id)).toEqual([recent])
    // Le compte resté débranché ne porte plus d'accord : le réactiver demande le texte.
    expect(await account("lea")).toMatchObject({ terms_agreements: [], terms_version: null })
    expect((await refusalOf(enableAccount(db, identity, { account_id: id }, { origin: door.origin }))).details?.reason).toBe("terms_required")
    // Au passage aussi : un accord neuf efface les lignes arrivées à leur terme.
    await never("31 days")
    await start("lea", agreed("v1"))
    expect((await lines()).map((row) => row.user_id)).toEqual([door.o.people.paul.id, door.o.people.lea.id])
  })

  it("should keep the line of a connected account however old the agreement is", async () => {
    await connect("lea")
    const [{ id }] = await lines()
    await door.admin`update platform.accounts set terms_agreements = '{}' where connector = ${CONNECTOR}`
    await door.admin`delete from platform.terms_agreements where id = ${id}`
    const [old] = await door.admin<{ id: string }[]>`
      insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale, accepted_at)
      values (${door.o.people.lea.id}, 'l@example.invalid', ${door.o.org.id}, ${CONNECTOR}, ${composed("v1")}, '{read}', 'fr', now() - interval '9 years') returning id`
    await door.admin`update platform.accounts set terms_agreements = array[${old.id}]::uuid[] where connector = ${CONNECTOR}`
    await purge()
    expect((await lines()).map((line) => line.id)).toEqual([old.id])
  })

  it("should refuse an acceptance without the language shown, or in another one, and never store one", async () => {
    for (const locale of [undefined, "de", "FR", ""]) {
      expect((await start("lea", { connector: CONNECTOR, terms: { ...agreed("v1").terms, locale } })).error).toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("locale") })
    }
    expect([await lines(), fake.calls]).toEqual([[], []])
    await start("lea", agreed("v1"))
    for (const locale of ["de", null]) {
      const stored = door.admin`
        insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale)
        values (${door.o.people.lea.id}, 'l@example.invalid', ${door.o.org.id}, ${CONNECTOR}, ${composed("v1")}, '{read}', ${locale})`
      expect(await codeOf(stored)).toBe(locale ? "23514" : "23502")
    }
  })

  /** L'accord vieilli de quarante jours, sans passer par les déclencheurs : lui seul ne se réécrit pas. */
  const aged = (id: string) =>
    door.admin.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update platform.terms_agreements set accepted_at = now() - interval '40 days' where id = ${id}`
    })
  /** Le compte et la personne d'une organisation jetable, sous un accord : ce que sa suppression emporte. */
  const elsewhere = async (orgId: string, user: { id: string; email: string }) => {
    const [line] = await door.admin<{ id: string }[]>`
      insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale)
      values (${user.id}, ${user.email}, ${orgId}, ${CONNECTOR}, ${composed("v1")}, '{read}', 'fr') returning id`
    await door.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, terms_version, terms_accepted_at, terms_agreements)
      values (${orgId}, ${CONNECTOR}, 'user', ${user.id}, 'Compte jetable', 'reel', ${`acc-${hex(4)}`}, ${composed("v1")}, now(), array[${line.id}]::uuid[])`
    return line.id
  }
  const own = async () => (await account("claire")).terms_agreements[0]
  const off = (id: string) => door.admin`update platform.accounts set status = 'disabled' where id = ${id}`
  const drop = (id: string) => door.admin`delete from platform.accounts where id = ${id}`
  const replaced = (id: string, by: string | null) => door.admin`update platform.accounts set linked_id = ${by} where id = ${id}`

  it.each<[string, (id: string) => Promise<string>]>([
    ["disabled", async (id) => { const line = await own(); await off(id); return line }],
    ["disabled by an administrator", async (id) => { const line = await own(); await door.gate("ada", `admin/accounts/${id}/disable`, {}); return line }],
    ["deleted", async (id) => { const line = await own(); await drop(id); return line }],
    ["disabled, then deleted", async (id) => { const line = await own(); await off(id); await drop(id); return line }],
    ["enabled again, then deleted", async (id) => { const line = await own(); await off(id); await door.admin`update platform.accounts set status = 'active' where id = ${id}`; await drop(id); return line }],
    ["replaced by another id", async (id) => { const line = await own(); await replaced(id, "acc-other"); return line }],
    ["without an id any more", async (id) => { const line = await own(); await replaced(id, null); return line }],
    ["replaced, then deleted", async (id) => { const line = await own(); await replaced(id, "acc-other"); await drop(id); return line }],
    ["disabled, then replaced", async (id) => { const line = await own(); await off(id); await replaced(id, "acc-other"); return line }],
    ["agreed to in place, then deleted", async (id) => {
      register(terms("v2"))
      expect((await door.gate("claire", "hosted-link/terms", agreed("v2"))).status).toBe(200)
      const line = (await account("claire")).terms_agreements[1]
      await drop(id)
      return line
    }],
    ["of a member who left", async () => {
      const line = await own()
      await removeMember(door.people.ada.db, door.people.ada.identity, door.o.people.claire.id)
      await door.fx.addMember(door.o.org.id, door.o.people.claire.id, { role: "member" })
      return line
    }],
    ["of a person deleted from the platform", async () => {
      const user = await door.fx.createUser({ fullName: "Partie Demain" })
      const line = await elsewhere(door.o.org.id, user)
      await door.admin`select platform.forget_user(${user.id})`
      return line
    }],
    ["of an organisation deleted", async () => {
      const o = await door.fx.buildReferenceOrg()
      const line = await elsewhere(o.org.id, o.people.lea)
      await deleteOrg({ sql: door.admin, store: null }, { slug: o.org.slug, by: staff.email, apply: true })
      expect(await door.admin`select 1 from platform.orgs where id = ${o.org.id}`).toHaveLength(0)
      return line
    }],
  ])("should never apply the thirty days to the agreement of an account that was connected, now %s: five years", async (_, then) => {
    const line = await then(await connect("claire"))
    await aged(line)
    await purge()
    const kept = (await lines()).find((row) => row.id === line)
    expect([kept?.id, kept?.disconnected_at]).toEqual([line, expect.any(Date)])
    await endedAgo(line, "4 years 364 days")
    await purge()
    expect((await lines()).map((row) => row.id)).toContain(line)
    await endedAgo(line, "5 years 1 day")
    await purge()
    expect((await lines()).map((row) => row.id)).not.toContain(line)
  })

  it("should let neither the person, nor an administrator, nor a session of the platform team read or write the journal", async () => {
    await connect("lea")
    const [{ id }] = await lines()
    for (const db of [door.people.lea.db, door.people.ada.db, door.fx.as(staff as never)]) {
      for (const role of [undefined, "server"] as const) {
        expect(await db.tx((sql) => sql`select 1 from platform.terms_agreements`, role)).toHaveLength(0)
        expect(await db.tx((sql) => sql`select 1 from platform.terms_texts`, role)).toHaveLength(0)
        expect(await codeOf(db.tx((sql) => sql`delete from platform.terms_agreements where id = ${id}`, role))).toBe("42501")
        expect(await codeOf(db.tx((sql) => sql`update platform.terms_agreements set disconnected_at = now()`, role))).toBe("42501")
        expect(await codeOf(db.tx((sql) => sql`select * from platform.purge_terms_agreements()`, role))).toBe("42501")
      }
      expect(await codeOf(db.tx((sql) => sql`select platform.record_terms_agreement(${door.o.org.id}, ${CONNECTOR}, ${composed("v1")}, '{read}', 'fr', 'x@example.invalid')`))).toBe("42501")
      expect(await codeOf(db.tx((sql) => sql`select terms_agreements from platform.accounts`))).toBe("42501")
    }
  })

  it("should give the lines and their texts to a member of the platform team by the command, and trace the reading without the address asked", async () => {
    await connect("lea")
    const [line] = await lines()
    const { lea, ada } = door.o.people
    const traces = () => door.admin<{ user_id: string; target: string; args: unknown }[]>`
      select user_id, target, args from platform.admin_journal where method = 'cli' and tool = 'agreements' and user_id = ${staff.id} order by id desc`
    const said: string[] = []
    const run = (options: object) =>
      agreementsReadCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", by: staff.email, connector: CONNECTOR, print: (text) => said.push(text), printError: (text) => said.push(text), ...options })
    expect(await run({ person: lea.email.toUpperCase() })).toBe(0)
    const read = JSON.parse(said[0])
    expect(read.agreements).toEqual([JSON.parse(JSON.stringify(line))])
    const { checks, button } = terms("v1")
    expect(read.texts).toMatchObject([{ connector: CONNECTOR, version: composed("v1"), content: { title: { fr: "Relier Hosted Crm" }, checks, button, terms: TERMS.url } }])
    expect((await traces())[0]).toEqual({ user_id: staff.id, target: "terms_agreements", args: { by: ["person"], agreements: [line.id], shares: 0 } })
    for (const found of [{ person: lea.id }, { org: door.o.org.slug }, { org: door.o.org.id }]) expect((await readAgreements(door.admin, { by: staff.email, connector: CONNECTOR, ...found })).agreements).toHaveLength(1)
    expect((await readAgreements(door.admin, { by: staff.email, person: ada.email })).agreements).toEqual([])
    const count = (await traces()).length
    expect(count).toBe(5)
    expect(await run({ by: ada.email, org: door.o.org.slug })).toBe(1)
    expect(said.at(-1)).toBe(`agreements read : --by : ${ada.email} n'est pas un membre de l'équipe plateforme (platform_staff)`)
    expect(await traces()).toHaveLength(count)
  })
})
