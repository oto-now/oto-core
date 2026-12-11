// @vitest-environment node
// Les sièges désignés d'un connecteur à clé de l'hôte (`connecteurs-et-comptes.md` § Compte de l'hôte et compte
// rattaché), sur une vraie base : la capacité `host_seats_max` lue chez l'hôte et contrôlée contre la déclaration,
// la désignation par un administrateur sous le verrou des limites (plafond, idempotence, non-membre, course), le siège
// libéré par le retrait du membre, le retrait d'une désignation qui désactive les comptes de la personne et rend les
// identifiants à supprimer chez le tiers, et la porte `admin/connector-seats`. Un faux port du branchement tient lieu du tiers :
// aucun réseau. Clé et identifiants tirés à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { assignConnectorSeat, createTeam, listConnectorSeats, registerOrgLimits, removeConnectorSeat, removeMember } from "@otomata_tech/oto_platform/server"
import type { OrgLimits } from "../../packages/plateforme/schemas"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { describedConnector, fakeHostedLinks, hostedConnector } from "../factories/described-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const VERSION = "20261211141649"
const pending = (await pendingMigrations()).includes(VERSION)

/** Le connecteur à compte rattaché payé par la clé de l'hôte, et un connecteur décrit sans compte rattaché. */
const CONNECTOR = `t${hex(4)}`
const KEYED = `t${hex(4)}`
const KEY = `hk_${randomBytes(16).toString("hex")}`

type Session = { db: PlatformDb; identity: Identity }
type Refusal = { code?: string; message?: string; details?: Record<string, unknown> }

/** Le refus d'un appel : code, message et détails ; `null` s'il passe. */
async function refusal(run: Promise<unknown>): Promise<Refusal | null> {
  return run.then(
    () => null,
    (error: Refusal) => ({ code: error.code, message: error.message, details: error.details }),
  )
}

const suite = !sqlConfigured ? `connector seats (${SQL_SKIP_REASON})` : pending ? `connector seats (${pendingReason([VERSION])})` : "designated seats of a connector paid by the host's key"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  const sessions = new Map<string, Session>()
  const as = (person: SqlUser): Session => {
    const found = sessions.get(person.id)
    if (!found) throw new Error(`${person.email} has no session`)
    return found
  }
  const open = async (person: SqlUser): Promise<Session> => {
    const db = fx.as(person)
    const session = { db, identity: await resolveIdentity(db, o.host, { userId: person.id, email: person.email }) }
    sessions.set(person.id, session)
    return session
  }
  /** Pose les capacités de l'organisation de référence, comme le ferait l'hôte. */
  const limit = (limits: OrgLimits) => registerOrgLimits({ read: ({ id }) => (id === o.org.id ? limits : null) })
  /** Une personne neuve, membre simple de l'organisation de référence, avec sa session. */
  const newcomer = async (): Promise<SqlUser> => {
    const person = await fx.createUser({ fullName: `Nouvelle ${hex(3)}` })
    await fx.addMember(o.org.id, person.id)
    await open(person)
    return person
  }
  const ada = () => as(o.people.ada)
  const assign = (person: SqlUser, by: Session = ada()) => assignConnectorSeat(by.db, by.identity, { connector: CONNECTOR, userId: person.id })
  const seatsOf = async () =>
    (await fx.admin<{ user_id: string }[]>`select user_id from platform.connector_seats where org_id = ${o.org.id} and connector = ${CONNECTOR}`).map((row) => row.user_id)

  beforeAll(async () => {
    registerConnectors([hostedConnector(CONNECTOR), describedConnector(KEYED)], {
      hostCredentials: { [CONNECTOR]: () => ({ api_key: KEY }) },
      hostedLinks: { [CONNECTOR]: fakeHostedLinks().port },
    })
    fx = createLocalFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Hosted Crm'), (${KEYED}, 'Crm')`
    o = await fx.buildReferenceOrg()
    for (const person of Object.values(o.people)) await open(person)
  }, 180_000)

  afterEach(async () => {
    registerOrgLimits(null)
    vi.restoreAllMocks()
    // Chaque cas part sans siège ni compte du connecteur.
    await fx.admin`delete from platform.connector_seats where org_id = ${o.org.id}`
    await fx.admin`delete from platform.accounts where org_id = ${o.org.id} and connector in ${fx.admin([CONNECTOR, KEYED])}`
  })

  afterAll(async () => {
    registerConnectors([])
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      await admin`delete from platform.connectors where name in ${admin([CONNECTOR, KEYED])}`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  it("should designate up to host_seats_max, idempotently, then refuse with the common limit refusal", async () => {
    const { lea, claire, paul, marc } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 2 } })

    await assign(lea)
    const twice = await assign(lea)
    expect(twice).toMatchObject({ max: 2, used: 1, seats: [{ user: { id: lea.id }, assignedBy: { id: o.people.ada.id } }] })
    expect((await assign(claire)).used).toBe(2)
    // Déjà désignée, au plafond : rien n'est compté, rien n'est refusé.
    expect((await assign(claire)).used).toBe(2)

    expect(await refusal(assign(paul))).toEqual({
      code: "forbidden",
      message: `${o.org.name} is limited to 2 ${CONNECTOR} seats.`,
      details: { reason: "limit", limit: "host_seats_max", max: 2 },
    })
    // Le refus fait par un administrateur ne nomme personne ; la liste reste la même.
    expect((await seatsOf()).sort()).toEqual([lea.id, claire.id].sort())
    const listed = await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR })
    expect(listed).toMatchObject({ max: 2, used: 2 })
    expect(listed.seats.map((seat) => seat.user.id).sort()).toEqual([lea.id, claire.id].sort())
    expect(listed.seats.every((seat) => typeof seat.assignedAt === "string" && seat.user.name.length > 0)).toBe(true)
    expect(await seatsOf()).not.toContain(marc.id)
  })

  it("should refuse to designate a person who is not a member, writing nothing", async () => {
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    const stranger = await fx.createUser({ fullName: "Hors Organisation" })
    expect(await refusal(assign(stranger))).toMatchObject({ code: "not_found", message: `No member ${stranger.id} in ${o.org.name}.` })
    expect(await seatsOf()).toEqual([])
  })

  it("should free the seat of a member removed from the organisation, in the removal itself", async () => {
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    const leaving = await newcomer()
    await assign(leaving)
    expect(await refusal(assign(o.people.lea))).toMatchObject({ details: { limit: "host_seats_max" } })

    await removeMember(ada().db, ada().identity, leaving.id)

    expect(await seatsOf()).toEqual([])
    expect((await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR })).used).toBe(0)
    expect((await assign(o.people.lea)).seats.map((seat) => seat.user.id)).toEqual([o.people.lea.id])
  })

  it("should disable the person's accounts of the connector and return their linked ids when removing a designation, and touch nothing else", async () => {
    const { lea, claire } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(lea)
    await assign(claire)
    const ids = { active: `lea-${hex(4)}`, disabled: `lea-${hex(4)}`, claire: `claire-${hex(4)}` }
    await fx.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${lea.id}, ${`Lea ${hex(3)}`}, 'reel', 'active', ${ids.active}),
             (${o.org.id}, ${CONNECTOR}, 'user', ${lea.id}, ${`Lea ancien ${hex(3)}`}, 'reel', 'disabled', ${ids.disabled}),
             (${o.org.id}, ${CONNECTOR}, 'user', ${lea.id}, ${`Lea sans lien ${hex(3)}`}, 'reel', 'active', null),
             (${o.org.id}, ${CONNECTOR}, 'user', ${claire.id}, ${`Claire ${hex(3)}`}, 'reel', 'active', ${ids.claire})`
    const keyed = await fx.createAccount(o.org.id, { connector: KEYED, ownerKind: "user", ownerUserId: lea.id, label: `Crm ${hex(3)}`, mode: "reel" })

    const removal = await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: lea.id })

    expect(removal).toEqual({ userId: lea.id, releasedLinkedIds: [ids.active, ids.disabled].sort() })
    expect(await seatsOf()).toEqual([claire.id])
    const accounts = await fx.admin<{ owner_user_id: string; connector: string; linked_id: string | null; status: string; status_reason: string | null }[]>`
      select owner_user_id, connector, linked_id, status, status_reason from platform.accounts
       where org_id = ${o.org.id} and connector in ${fx.admin([CONNECTOR, KEYED])} order by connector, owner_user_id, linked_id nulls last`
    const of = (owner: string, connector: string) => accounts.filter((row) => row.owner_user_id === owner && row.connector === connector)
    expect(of(lea.id, CONNECTOR).map((row) => [row.linked_id, row.status, row.status_reason]).sort()).toEqual(
      [
        [ids.active, "disabled", "seat_removed"],
        [ids.disabled, "disabled", null],
        [null, "disabled", "seat_removed"],
      ].sort(),
    )
    expect(of(claire.id, CONNECTOR)).toEqual([{ owner_user_id: claire.id, connector: CONNECTOR, linked_id: ids.claire, status: "active", status_reason: null }])
    expect(of(lea.id, KEYED).map((row) => row.status)).toEqual(["active"])
    expect(keyed).toBeTruthy()
    // Plus de désignation : un second retrait est refusé, rien n'est écrit.
    expect(await refusal(removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: lea.id }))).toMatchObject({ code: "not_found" })
  })

  it("should keep a linked id the person also uses in another organisation, and release it once no active account carries it", async () => {
    const { lea } = o.people
    const other = await fx.buildReferenceOrg(o.people)
    const otherAda = { db: fx.as(o.people.ada), identity: await resolveIdentity(fx.as(o.people.ada), other.host, { userId: o.people.ada.id, email: o.people.ada.email }) }
    registerOrgLimits({ read: ({ id }) => (id === o.org.id || id === other.org.id ? { host_seats_max: { [CONNECTOR]: 5 } } : null) })
    const shared = `lea-${hex(4)}`
    await assign(lea)
    await assign(lea, otherAda)
    await fx.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${lea.id}, ${`Lea A ${hex(3)}`}, 'reel', 'active', ${shared}),
             (${other.org.id}, ${CONNECTOR}, 'user', ${lea.id}, ${`Lea B ${hex(3)}`}, 'reel', 'active', ${shared})`
    const statusIn = async (org: string) =>
      (await fx.admin<{ status: string }[]>`select status from platform.accounts where org_id = ${org} and connector = ${CONNECTOR} and linked_id = ${shared}`).map((row) => row.status)

    expect(await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: lea.id })).toEqual({ userId: lea.id, releasedLinkedIds: [] })
    expect([await statusIn(o.org.id), await statusIn(other.org.id)]).toEqual([["disabled"], ["active"]])

    expect(await removeConnectorSeat(otherAda.db, otherAda.identity, { connector: CONNECTOR, userId: lea.id })).toEqual({ userId: lea.id, releasedLinkedIds: [shared] })
    expect(await statusIn(other.org.id)).toEqual(["disabled"])
    await fx.admin`delete from platform.accounts where org_id = ${other.org.id} and connector = ${CONNECTOR}`
  })

  it("should let no one but an administrator list, designate or remove a seat", async () => {
    const { lea, claire } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(claire)
    for (const caller of [lea, claire]) {
      const { db, identity } = as(caller)
      expect(await refusal(assign(lea, as(caller)))).toMatchObject({ code: "forbidden", message: expect.stringContaining(`Only an administrator of ${o.org.name}`) })
      expect(await refusal(removeConnectorSeat(db, identity, { connector: CONNECTOR, userId: claire.id }))).toMatchObject({ code: "forbidden" })
      expect(await refusal(listConnectorSeats(db, identity, { connector: CONNECTOR }))).toMatchObject({ code: "forbidden" })
    }
    expect(await seatsOf()).toEqual([claire.id])
  })

  it("should refuse a designation on a connector without host_seats_max, and still list and remove what is left", async () => {
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    await assign(o.people.claire)
    limit({ teams_max: 1_000 })
    expect(await refusal(assign(o.people.lea))).toMatchObject({ code: "not_enabled", details: { reason: "host_closed" } })
    registerOrgLimits(null)
    expect(await refusal(assign(o.people.lea))).toMatchObject({ code: "not_enabled", details: { reason: "host_closed" } })
    expect(await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR })).toMatchObject({ max: null, used: 1 })
    expect(await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: o.people.claire.id })).toEqual({ userId: o.people.claire.id, releasedLinkedIds: [] })
    expect(await seatsOf()).toEqual([])
  })

  it("should refuse with internal any gesture when the host sets host_seats_max for an unknown connector or one without linked accounts on its key", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
    for (const name of [`t${hex(4)}`, KEYED]) {
      limit({ host_seats_max: { [CONNECTOR]: 5, [name]: 1 } })
      expect(await refusal(assign(o.people.lea))).toMatchObject({ code: "internal", message: "Internal error." })
      limit({ teams_max: 1_000, host_seats_max: { [name]: 1 } })
      expect(await refusal(createTeam(ada().db, ada().identity, { name: `Jamais ${hex(3)}` }))).toMatchObject({ code: "internal" })
    }
    expect(errors.mock.calls.flat().join(" ")).toContain(`host_seats_max for ${KEYED}`)
    expect(await seatsOf()).toEqual([])
  })

  it("should let one of two concurrent designations pass at the limit minus one", async () => {
    const [first, second] = [await newcomer(), await newcomer()]
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    const results = await Promise.all([first, second].map((person) => refusal(assign(person))))
    expect(results.filter((result) => result === null)).toHaveLength(1)
    expect(results.find((result) => result !== null)).toMatchObject({ code: "forbidden", details: { limit: "host_seats_max", max: 1 } })
    expect(await seatsOf()).toHaveLength(1)
  })

  it("should serve the seats through admin/connector-seats, journaled, and refuse a member who does not administer", async () => {
    const { lea, claire } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    const gate = async (person: SqlUser, method: string, path: string, body?: unknown) => {
      const tasks: (() => Promise<void>)[] = []
      const response = await handlePlateforme(
        new Request(`https://${o.host}/api/platform/admin/connector-seats/${path}`, {
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: { origin: `https://${o.host}`, "x-forwarded-proto": "https", "content-type": "application/json" },
        }),
        { accessToken: (await fx.sessionFor(person)).accessToken, host: o.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) },
      )
      for (const task of tasks) await task()
      return { status: response.status, body: (await response.json()) as { data?: Record<string, unknown>; error?: Refusal } }
    }

    const designated = await gate(o.people.ada, "POST", CONNECTOR, { userId: lea.id })
    expect(designated.status).toBe(200)
    expect(designated.body.data?.seats).toMatchObject({ max: 2, used: 1 })
    expect((await gate(o.people.ada, "GET", CONNECTOR)).body.data?.seats).toMatchObject({ used: 1, seats: [{ user: { id: lea.id } }] })
    const refused = await gate(claire, "POST", CONNECTOR, { userId: claire.id })
    expect([refused.status, refused.body.error?.code]).toEqual([403, "forbidden"])
    const removed = await gate(o.people.ada, "DELETE", `${CONNECTOR}/${lea.id}`)
    expect([removed.status, removed.body.data?.removal]).toEqual([200, { userId: lea.id, releasedLinkedIds: [] }])
    expect(await seatsOf()).toEqual([])
    const lines = await fx.admin<{ tool: string; target: string | null; is_error: boolean }[]>`
      select tool, target, is_error from platform.journal where org_id = ${o.org.id} and tool like '% admin/connector-seats' order by id`
    expect(lines).toEqual([
      { tool: "POST admin/connector-seats", target: `${CONNECTOR}/${lea.id}`, is_error: false },
      { tool: "POST admin/connector-seats", target: CONNECTOR, is_error: true },
      { tool: "DELETE admin/connector-seats", target: `${CONNECTOR}/${lea.id}`, is_error: false },
    ])
  })
})
