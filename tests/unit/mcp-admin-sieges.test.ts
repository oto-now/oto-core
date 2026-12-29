// @vitest-environment node
// Les sièges désignés d'un connecteur à clé de l'hôte par `admin_connector` du MCP admin (`seats`, `assign_seat`,
// `remove_seat`), sur une vraie base : l'équipe plateforme agit dans l'organisation visée sous son accès en cours
// (`resolveAdminOrg`), les services décident droit et plafond (`seats.ts`) et leurs refus sont rendus tels quels. Sam a
// un accès en cours à acme et administre demo sans accès : au plafond, il est refusé dans l'une comme dans l'autre (un
// siège est un coût de l'hôte, que l'équipe plateforme ne passe pas). Théo, membre simple de demo le temps d'un cas, sans
// accès, n'y administre rien. La base des tests admin (`seedAdminFixture`), semée une fois ; ce qu'un cas écrit, il
// l'efface après lui. En suite portable (`sqlConfigured`).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { OrgLimits } from "../../packages/plateforme/schemas"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { registerOrgLimits } from "../../packages/plateforme/server/limits"
import { fakeHostedLinks, HOSTED_TERMS, hostedConnector } from "../factories/described-connector"
import { connectAdminMcp, type AdminPerson } from "../helpers/mcp-admin"
import { seedAdminFixture, type AdminFixtureSql } from "../helpers/mcp-admin-sql"
import { hex } from "../helpers/plateforme"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"

const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000

/** Le connecteur à compte rattaché payé par la clé de l'hôte : nom et clé tirés à l'exécution. */
const CONNECTOR = `t${hex(4)}`
const KEY = `hk_${hex(16)}`
const NOTHING = "Nothing was removed. Show this to the user and ask for explicit approval, then call again with confirm: true."

describe.skipIf(!sqlConfigured)(portable("admin_connector seats of the admin MCP"), { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let admin: AdminFixtureSql

  /** Pose les capacités d'acme et de demo, comme le ferait l'hôte. */
  const limit = (limits: { acme?: OrgLimits; demo?: OrgLimits }) =>
    registerOrgLimits({ read: ({ id }) => (id === admin.orgs.acme.id ? (limits.acme ?? {}) : id === admin.orgs.demo.id ? (limits.demo ?? {}) : null) })
  const seats = (max: number): OrgLimits => ({ host_seats_max: { [CONNECTOR]: max } })

  /** Le MCP admin de `caller`, sa session ouverte, et `admin_connector` sur `org` (acme par défaut). */
  async function session(caller: AdminPerson = "sam") {
    const deps = await admin.deps(caller)
    const mcp = await connectAdminMcp(deps)
    const { code } = await mcp.openAdmin()
    const connector = (args: Record<string, unknown>, org = admin.orgs.acme.slug) => mcp.call("admin_connector", { ctx: code, org, connector: CONNECTOR, ...args })
    return { journal: deps.journal, connector }
  }

  /** Les désignations du connecteur à acme, par personne semée. */
  const designated = async () =>
    (await seed.admin<{ user_id: string }[]>`select user_id from platform.connector_seats where org_id = ${admin.orgs.acme.id} and connector = ${CONNECTOR} order by assigned_at, user_id`).map(
      (row) => row.user_id,
    )
  /** Désigne `person` à acme à la date `at`, comme l'aurait fait Ada : l'ordre ne dépend pas de l'horloge. */
  const seat = async (person: AdminPerson, at: string) => {
    await seed.admin`
      insert into platform.connector_seats (org_id, connector, user_id, assigned_by, assigned_at)
      values (${admin.orgs.acme.id}, ${CONNECTOR}, ${admin.persons[person].id}, ${admin.persons.ada.id}, ${at})`
  }
  /** Un compte du connecteur de `person` à acme, relié chez le tiers à `linkedId`, comme le poserait le branchement. */
  const link = async (person: AdminPerson, linkedId: string) => {
    await seed.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${admin.orgs.acme.id}, ${CONNECTOR}, 'user', ${admin.persons[person].id}, ${`Compte ${hex(4)}`}, 'reel', 'active', ${linkedId})`
  }

  beforeAll(async () => {
    seed = seedWithAdmin()
    admin = await seedAdminFixture(seed)
    await seed.admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Hosted Crm') on conflict do nothing`
  }, SETUP_TIMEOUT)

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    registerConnectors([hostedConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: KEY }) }, hostedLinks: { [CONNECTOR]: fakeHostedLinks().port }, hostedTerms: { [CONNECTOR]: HOSTED_TERMS } })
  })

  afterEach(async () => {
    registerOrgLimits(null)
    registerConnectors([])
    vi.restoreAllMocks()
    const orgs = seed.admin([admin.orgs.acme.id, admin.orgs.demo.id])
    await seed.admin`delete from platform.connector_seats where org_id in ${orgs}`
    await seed.admin`delete from platform.accounts where org_id in ${orgs} and connector = ${CONNECTOR}`
    await seed.admin`delete from platform.hosted_releases where connector = ${CONNECTOR}`
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    try {
      await admin?.forgetJournal()
      if (seed) await seed.admin`delete from platform.connectors where name = ${CONNECTOR}`
    } finally {
      await seed?.cleanup()
    }
  }, SETUP_TIMEOUT)

  it("should list the ceiling, the designations in order and the linked accounts", async () => {
    limit({ acme: seats(1) })
    await seat("claire", "2026-12-01T09:00:00Z")
    await seat("marc", "2026-12-02T09:00:00Z")
    await link("claire", `acc_${hex(6)}`)
    const { connector, journal } = await session()
    const listed = await connector({ op: "seats" })
    const { claire, marc } = admin.persons
    expect(listed.isError).toBe(false)
    expect(listed.text).toBe(
      [
        `${CONNECTOR} in ${admin.orgs.acme.slug}: 2 of 1 seat designated, 1 linked account (active and linked at the third party). Only the first designation connects an account.`,
        `- Claire Morel (user ${claire.id}) · since 2026-12-01 by Ada Martin · linked`,
        `- Marc Petit (user ${marc.id}) · since 2026-12-02 by Ada Martin · not linked · beyond the ceiling of 1: cannot connect`,
      ].join("\n"),
    )
    expect(listed.structured?.seats).toMatchObject({
      connector: CONNECTOR,
      max: 1,
      used: 2,
      linked: 1,
      seats: [
        { user_id: claire.id, name: "Claire Morel", assigned_by: "Ada Martin", linked: true, within_ceiling: true },
        { user_id: marc.id, name: "Marc Petit", assigned_by: "Ada Martin", linked: false, within_ceiling: false },
      ],
    })
    expect(journal.at(-1)).toMatchObject({ tool: "admin_connector", op: "seats", org_id: admin.orgs.acme.id, target: `seats:${CONNECTOR}` })
    expect(journal.at(-1)?.is_error).toBeUndefined()
  })

  it("should designate a member by email, then by user id, and change nothing for one already designated, each call in the admin journal", async () => {
    limit({ acme: seats(3) })
    const { connector, journal } = await session()
    const { claire, marc } = admin.persons
    const byEmail = await connector({ op: "assign_seat", person: claire.email.toUpperCase() })
    expect(byEmail.text).toBe(`Claire Morel is designated on ${CONNECTOR} in ${admin.orgs.acme.slug} (1 of 3 seats): they can now connect their ${CONNECTOR} account.`)
    const byId = await connector({ op: "assign_seat", person: marc.id })
    expect(byId.text).toBe(`Marc Petit is designated on ${CONNECTOR} in ${admin.orgs.acme.slug} (2 of 3 seats): they can now connect their ${CONNECTOR} account.`)
    const again = await connector({ op: "assign_seat", person: claire.id })
    expect(again.text).toBe(`Claire Morel is already designated on ${CONNECTOR} in ${admin.orgs.acme.slug}; nothing changed.`)
    expect(await designated()).toEqual([claire.id, marc.id])
    // La désignation porte qui l'a faite : le membre de l'équipe plateforme, sous son accès en cours.
    const [row] = await seed.admin<{ assigned_by: string }[]>`select assigned_by from platform.connector_seats where org_id = ${admin.orgs.acme.id} and user_id = ${claire.id}`
    expect(row.assigned_by).toBe(admin.persons.sam.id)
    expect(journal.filter((line) => line.op === "assign_seat").map(({ org_id, target, is_error }) => ({ org_id, target, is_error }))).toEqual([
      { org_id: admin.orgs.acme.id, target: `seat:${CONNECTOR}/${claire.id}`, is_error: undefined },
      { org_id: admin.orgs.acme.id, target: `seat:${CONNECTOR}/${marc.id}`, is_error: undefined },
      { org_id: admin.orgs.acme.id, target: `seat:${CONNECTOR}/${claire.id}`, is_error: undefined },
    ])
  })

  it("should refuse a person who is not a member of the organisation, by email or by user id, and write nothing", async () => {
    limit({ acme: seats(3) })
    const { connector, journal } = await session()
    const { otto } = admin.persons
    const byEmail = await connector({ op: "assign_seat", person: otto.email })
    expect(byEmail).toMatchObject({ isError: true, text: `No member of ${admin.orgs.acme.slug} has the email ${otto.email}. Invite them first from the web app (Équipes).` })
    const byId = await connector({ op: "assign_seat", person: otto.id })
    expect(byId).toMatchObject({ isError: true, text: `No member ${otto.id} in Acme Test.` })
    const neither = await connector({ op: "assign_seat", person: "Otto" })
    expect(neither).toMatchObject({ isError: true, text: "person must be the email or the user id of a member of the organisation." })
    expect(await designated()).toEqual([])
    expect(journal.filter((line) => line.op === "assign_seat").map((line) => line.error?.split(":")[0])).toEqual(["not_found", "not_found", "invalid_arguments"])
  })

  it("should refuse at the ceiling an administrator without a platform access, and the platform team with one as well, writing nothing", async () => {
    // demo : Sam en est administrateur, sans accès plateforme ; plafond 0, il s'y désigne lui-même.
    limit({ acme: seats(1), demo: seats(0) })
    const { connector, journal } = await session()
    const refused = await connector({ op: "assign_seat", person: admin.persons.sam.email }, admin.orgs.demo.slug)
    expect(refused).toMatchObject({ isError: true, text: `Démo is limited to 0 ${CONNECTOR} seats.` })
    expect(journal.at(-1)).toMatchObject({ op: "assign_seat", org_id: admin.orgs.demo.id, is_error: true, error: `forbidden: Démo is limited to 0 ${CONNECTOR} seats.` })
    expect(await seed.admin`select 1 from platform.connector_seats where org_id = ${admin.orgs.demo.id}`).toHaveLength(0)
    // acme : sous son accès en cours, Sam est refusé au plafond comme tout administrateur, sans ligne `limit passed`.
    await seat("claire", "2026-12-01T09:00:00Z")
    const atCeiling = await connector({ op: "assign_seat", person: admin.persons.marc.email })
    expect(atCeiling).toMatchObject({ isError: true, text: `Acme Test is limited to 1 ${CONNECTOR} seat.` })
    expect(journal.at(-1)).toMatchObject({ op: "assign_seat", org_id: admin.orgs.acme.id, is_error: true, error: `forbidden: Acme Test is limited to 1 ${CONNECTOR} seat.` })
    expect(await designated()).toEqual([admin.persons.claire.id])
    expect(await seed.admin`select 1 from platform.journal where org_id in ${seed.admin([admin.orgs.acme.id, admin.orgs.demo.id])} and tool = 'limit passed'`).toHaveLength(0)
  })

  it("should refuse a platform team member who is only a member of the organisation, without a platform access, to assign or remove a seat", async () => {
    limit({ demo: seats(3) })
    const { theo, sam } = admin.persons
    await seed.admin`insert into platform.members (org_id, user_id, role, email, name) values (${admin.orgs.demo.id}, ${theo.id}, 'member', ${theo.email}, ${theo.name})`
    await seed.admin`
      insert into platform.connector_seats (org_id, connector, user_id, assigned_by)
      values (${admin.orgs.demo.id}, ${CONNECTOR}, ${sam.id}, ${sam.id})`
    try {
      const { connector, journal } = await session("theo")
      const assign = await connector({ op: "assign_seat", person: theo.email }, admin.orgs.demo.slug)
      expect(assign).toMatchObject({ isError: true })
      const remove = await connector({ op: "remove_seat", person: sam.id, confirm: true }, admin.orgs.demo.slug)
      expect(remove).toMatchObject({ isError: true })
      expect(journal.filter((line) => line.op === "assign_seat" || line.op === "remove_seat").map((line) => line.error?.split(":")[0])).toEqual(["forbidden", "forbidden"])
      expect(await seed.admin<{ user_id: string }[]>`select user_id from platform.connector_seats where org_id = ${admin.orgs.demo.id}`).toEqual([{ user_id: sam.id }])
    } finally {
      await seed.admin`delete from platform.members where org_id = ${admin.orgs.demo.id} and user_id = ${theo.id}`
    }
  })

  it("should tell apart, when the ceiling is null, no source of limits, a source without the connector's key, and a connector without seats", async () => {
    const { connector } = await session()
    await seat("claire", "2026-12-01T09:00:00Z")
    // Sans source de limites enregistrée : l'application ne donne pas de sièges ; la liste reste lisible.
    const noSource = await connector({ op: "seats" })
    expect(noSource.isError).toBe(false)
    expect(noSource.text.split("\n")[0]).toBe(`This application gives no seats (no host limits are registered): designating is refused. 0 linked accounts of ${CONNECTOR} in ${admin.orgs.acme.slug}.`)
    expect(noSource.structured?.seats).toMatchObject({ max: null, used: 1, seats: [{ name: "Claire Morel", within_ceiling: false }] })
    // Une source qui ne donne pas la clé de ce connecteur : une ligne au journal du serveur, la liste et le retrait restent.
    limit({ acme: {} })
    const errors = vi.mocked(console.error)
    errors.mockClear()
    const missing = await connector({ op: "seats" })
    expect(missing.isError).toBe(false)
    expect(missing.text.split("\n")).toEqual([
      `The host's limits for ${admin.orgs.acme.slug} give no seat ceiling for ${CONNECTOR} (max: null): designating is refused until the host gives one; listing and removing still work. 0 linked accounts of ${CONNECTOR} in ${admin.orgs.acme.slug}.`,
      `- Claire Morel (user ${admin.persons.claire.id}) · since 2026-12-01 by Ada Martin · not linked`,
    ])
    expect(missing.structured?.seats).toMatchObject({ max: null, used: 1 })
    expect(errors.mock.calls.filter(([line]) => String(line).includes(`have no host_seats_max for ${CONNECTOR}`))).toHaveLength(1)
    // Un nom inconnu : ce connecteur n'existe pas ou n'a pas de sièges, jamais « l'hôte ne donne pas de plafond ».
    const typo = await connector({ op: "seats", connector: `${CONNECTOR}x` })
    expect(typo).toMatchObject({
      isError: true,
      text: `${CONNECTOR}x is not a connector with seats in this application: it does not exist, or has no linked accounts on the application's key. See the connectors with admin_connector {"op": "catalogue"}.`,
    })
  })

  it("should refuse a connector the application does not open, and a ceiling the host does not give, without writing", async () => {
    const { connector } = await session()
    // Sans source de limites enregistrée : pas de sièges.
    const closed = await connector({ op: "assign_seat", person: admin.persons.claire.email })
    expect(closed).toMatchObject({ isError: true, text: `${CONNECTOR} has no seats at Acme Test in this application. Ask whoever runs this application to open them.` })
    // Une source qui ne nomme pas ce connecteur : une clé absente n'ouvre rien ; les capacités lues une fois, une ligne.
    limit({ acme: {} })
    const errors = vi.mocked(console.error)
    errors.mockClear()
    const missing = await connector({ op: "assign_seat", person: admin.persons.claire.email })
    expect(missing).toMatchObject({ isError: true, text: "Internal error. Retry once; if it fails again, report it to the platform developers." })
    expect(errors.mock.calls.filter(([line]) => String(line).includes(`have no host_seats_max for ${CONNECTOR}`))).toHaveLength(1)
    expect(await designated()).toEqual([])
  })

  it("should remove a seat in two steps, disabling the linked account and queueing its id", async () => {
    limit({ acme: seats(2) })
    const linkedId = `acc_${hex(6)}`
    await seat("claire", "2026-12-01T09:00:00Z")
    await link("claire", linkedId)
    const { connector, journal } = await session()
    const { claire } = admin.persons
    const summary = await connector({ op: "remove_seat", person: claire.email })
    expect(summary.isError).toBe(false)
    expect(summary.text).toBe(
      [
        `About to remove the seat of Claire Morel on ${CONNECTOR} in ${admin.orgs.acme.slug}: Claire Morel has a linked ${CONNECTOR} account, which stops at once. Their ${CONNECTOR} accounts in ${admin.orgs.acme.slug} are disabled (seat_removed), the ids no account uses any more are queued for deletion at the third party, and Claire Morel can no longer connect one.`,
        NOTHING,
      ].join("\n"),
    )
    expect(await designated()).toEqual([claire.id])
    const removed = await connector({ op: "remove_seat", person: claire.id, confirm: true })
    expect(removed.text).toBe(`Seat of Claire Morel on ${CONNECTOR} removed in ${admin.orgs.acme.slug}: their ${CONNECTOR} accounts there are disabled; 1 id queued for deletion at the third party.`)
    expect(removed.structured?.removal).toEqual({ user_id: claire.id, released_linked_ids: [linkedId] })
    expect(await designated()).toEqual([])
    expect(await seed.admin`select status, status_reason from platform.accounts where org_id = ${admin.orgs.acme.id} and connector = ${CONNECTOR}`).toEqual([{ status: "disabled", status_reason: "seat_removed" }])
    expect(await seed.admin`select linked_id, reason from platform.hosted_releases where connector = ${CONNECTOR}`).toEqual([{ linked_id: linkedId, reason: "seat_removed" }])
    expect(journal.filter((line) => line.op === "remove_seat").map(({ target, is_error }) => ({ target, is_error }))).toEqual([
      { target: `seat:${CONNECTOR}/${claire.id}`, is_error: undefined },
      { target: `seat:${CONNECTOR}/${claire.id}`, is_error: undefined },
    ])
    const absent = await connector({ op: "remove_seat", person: claire.id })
    expect(absent).toMatchObject({ isError: true, text: `user ${claire.id} has no seat of ${CONNECTOR} in ${admin.orgs.acme.slug}. See them with admin_connector {"op": "seats"}.` })
  })

  it("should say before removing the seat of a person without a linked account that there is none, removing nothing", async () => {
    limit({ acme: seats(2) })
    await seat("marc", "2026-12-01T09:00:00Z")
    const { connector } = await session()
    const summary = await connector({ op: "remove_seat", person: admin.persons.marc.email })
    expect(summary.isError).toBe(false)
    expect(summary.text).toBe(
      [
        `About to remove the seat of Marc Petit on ${CONNECTOR} in ${admin.orgs.acme.slug}: Marc Petit has no linked ${CONNECTOR} account. Their ${CONNECTOR} accounts in ${admin.orgs.acme.slug} are disabled (seat_removed), the ids no account uses any more are queued for deletion at the third party, and Marc Petit can no longer connect one.`,
        NOTHING,
      ].join("\n"),
    )
    expect(await designated()).toEqual([admin.persons.marc.id])
  })
})
