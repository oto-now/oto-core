// @vitest-environment node
// Les sièges désignés d'un connecteur à clé de l'hôte (`connecteurs-et-comptes.md` § Compte de l'hôte et compte
// rattaché), sur une vraie base : la capacité `host_seats_max` lue chez l'hôte et contrôlée contre la déclaration,
// la désignation par un administrateur sous le verrou des limites (plafond, idempotence, non-membre, course), le siège
// libéré par le retrait du membre, qui désactive aussi ses comptes reliés, le retrait d'une désignation qui désactive les
// comptes de la personne et rend les identifiants à supprimer chez le tiers, leur mise en attente (`hosted_releases`,
// suppression d'un compte et d'une organisation comprises), et la porte `admin/connector-seats`. Un faux port du branchement tient lieu du tiers :
// aucun réseau. Clé et identifiants tirés à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import {
  assignConnectorSeat,
  createTeam,
  disableAccount,
  enableAccount,
  hostSeatsUsage,
  listConnectorSeats,
  orgConnectorSeats,
  orgLimitsView,
  orgUsage,
  pendingHostedReleases,
  previewHostSeats,
  registerOrgLimits,
  removeConnectorSeat,
  removeMember,
  settleHostedRelease,
  syncHostSeats,
} from "@otomata_tech/oto_platform/server"
import type { OrgLimits } from "../../packages/plateforme/schemas"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { AGREEMENT, describedConnector, fakeHostedLinks, hostedConnector, TERMS } from "../factories/described-connector"
import { forgetAgreements, giveAgreement } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

/**
 * La migration de la version 3.0.0 : les sièges, leur décompte et leur mise au plafond par le serveur de l'hôte
 * (`org_slug`, `trim_host_seats`), l'aperçu (`preview_host_seats`), le décompte et la file des identifiants libérés lus
 * sans personne (`host_seats_usage`, `pending_hosted_releases`, `settle_hosted_release`).
 */
const VERSION = "20261217105132"
const missing = (await pendingMigrations()).filter((version) => version === VERSION)
const pending = missing.length > 0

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

const suite = !sqlConfigured ? `connector seats (${SQL_SKIP_REASON})` : pending ? `connector seats (${pendingReason(missing)})` : "designated seats of a connector paid by the host's key"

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
  /** Un compte du connecteur relié chez le tiers à `linkedId`, à `person` dans `orgId`, posé comme le ferait le branchement. */
  const link = async (orgId: string, person: SqlUser, linkedId: string, status = "active") => {
    await fx.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${orgId}, ${CONNECTOR}, 'user', ${person.id}, ${`Compte ${hex(4)}`}, 'reel', ${status}, ${linkedId})`
  }
  /** Les identifiants du connecteur en attente de suppression chez le tiers, avec leur raison. */
  const queued = async () =>
    await fx.admin<{ linked_id: string; reason: string }[]>`
      select linked_id, reason from platform.hosted_releases where connector = ${CONNECTOR} order by linked_id`
  /** Désigne `person` à la date `at`, sous l'administratrice : l'ordre des désignations ne dépend pas de l'horloge. */
  const assignAt = async (person: SqlUser, at: string) => {
    await assign(person)
    await fx.admin`update platform.connector_seats set assigned_at = ${at} where org_id = ${o.org.id} and connector = ${CONNECTOR} and user_id = ${person.id}`
  }
  /** Les lignes du journal de l'organisation écrites par la mise au plafond. */
  const trimLines = async () =>
    await fx.admin<{ user_id: string | null; method: string; target: string; args: unknown }[]>`
      select user_id, method, target, args from platform.journal where org_id = ${o.org.id} and tool = 'host seats trimmed' order by id`
  /** Une demande de branchement ouverte de `person` dans l'organisation de référence, comme la pose le départ. */
  const request = async (person: SqlUser): Promise<string> => {
    const [row] = await fx.admin<{ id: string }[]>`
      insert into platform.hosted_link_requests (org_id, user_id, connector, kind, expires_at)
      values (${o.org.id}, ${person.id}, ${CONNECTOR}, 'create', now() + interval '30 minutes') returning id`
    return row.id
  }
  /**
   * La liaison de `linkedId` au retour du tiers, sous le rôle du serveur et la session de `person`, sans plafond de sièges
   * (la garde des sièges a ses propres cas, `garde-des-sieges.test.ts`) : son refus, ou `null`.
   */
  const relink = async (person: SqlUser, requestId: string, linkedId: string): Promise<string | null> => {
    const [row] = await as(person).db.tx(
      (sql) => sql<{ refusal: string | null }[]>`select refusal from platform.link_hosted_account(${requestId}, ${linkedId}, now(), ${`Compte ${hex(4)}`}, null::integer, false)`,
      "server",
    )
    return row.refusal
  }
  /** Les comptes du connecteur reliés chez le tiers dans `orgId` : identifiant, état et raison. */
  const linkedIn = async (orgId: string) =>
    await fx.admin<{ linked_id: string; status: string; status_reason: string | null }[]>`
      select linked_id, status, status_reason from platform.accounts
       where org_id = ${orgId} and connector = ${CONNECTOR} and linked_id is not null order by linked_id`

  beforeAll(async () => {
    registerConnectors([hostedConnector(CONNECTOR), { ...describedConnector(KEYED), terms: TERMS }], {
      hostCredentials: { [CONNECTOR]: () => ({ api_key: KEY }) },
      hostedLinks: { [CONNECTOR]: fakeHostedLinks().port },
      agreement: AGREEMENT,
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
    await fx.admin`delete from platform.hosted_releases where connector in ${fx.admin([CONNECTOR, KEYED])}`
    await fx.admin`delete from platform.hosted_link_requests where connector = ${CONNECTOR}`
    await fx.admin`delete from platform.journal where org_id = ${o.org.id} and tool = 'host seats trimmed'`
  })

  afterAll(async () => {
    registerConnectors([])
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      // Les identifiants que la suppression des organisations de test a mis en attente de suppression chez le tiers.
      await admin`delete from platform.hosted_releases where connector in ${admin([CONNECTOR, KEYED])}`
      await forgetAgreements(admin, CONNECTOR)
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
    // Rendus, et mis en attente de suppression chez le tiers ; celui de Claire, encore en usage, non.
    expect(await queued()).toEqual([ids.active, ids.disabled].sort().map((linked_id) => ({ linked_id, reason: "seat_removed" })))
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

  it("should name one seat in the singular, and none or several in the plural, at the limit", async () => {
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    await assign(o.people.claire)
    expect((await refusal(assign(o.people.lea)))?.message).toBe(`${o.org.name} is limited to 1 ${CONNECTOR} seat.`)
    limit({ host_seats_max: { [CONNECTOR]: 0 } })
    expect((await refusal(assign(o.people.lea)))?.message).toBe(`${o.org.name} is limited to 0 ${CONNECTOR} seats.`)
  })

  it("should disable the linked accounts of a member removed from the organisation and queue their ids, leaving one paid account per seat", async () => {
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    const [first, second] = [await newcomer(), await newcomer()]
    const ids = { first: `a-${hex(4)}`, second: `b-${hex(4)}` }
    await assign(first)
    await link(o.org.id, first, ids.first)

    await removeMember(ada().db, ada().identity, first.id)

    expect(await linkedIn(o.org.id)).toEqual([{ linked_id: ids.first, status: "disabled", status_reason: "member_removed" }])
    expect(await queued()).toEqual([{ linked_id: ids.first, reason: "member_removed" }])
    await assign(second)
    await link(o.org.id, second, ids.second)
    expect((await linkedIn(o.org.id)).filter((row) => row.status === "active").map((row) => row.linked_id)).toEqual([ids.second])
  })

  it("should not queue an id the removed member still uses in another organisation, then queue it once she leaves that one too", async () => {
    const other = await fx.buildReferenceOrg(o.people)
    const otherAda = { db: fx.as(o.people.ada), identity: await resolveIdentity(fx.as(o.people.ada), other.host, { userId: o.people.ada.id, email: o.people.ada.email }) }
    const person = await newcomer()
    await fx.addMember(other.org.id, person.id)
    const shared = `x-${hex(4)}`
    await link(o.org.id, person, shared)
    await link(other.org.id, person, shared)

    await removeMember(ada().db, ada().identity, person.id)
    expect([await linkedIn(o.org.id), (await linkedIn(other.org.id)).map((row) => row.status)]).toEqual([
      [{ linked_id: shared, status: "disabled", status_reason: "member_removed" }],
      ["active"],
    ])
    expect(await queued()).toEqual([])

    await removeMember(otherAda.db, otherAda.identity, person.id)
    expect(await linkedIn(other.org.id)).toEqual([{ linked_id: shared, status: "disabled", status_reason: "member_removed" }])
    expect(await queued()).toEqual([{ linked_id: shared, reason: "member_removed" }])
  })

  it("should queue the ids of a deleted account, and of every linked account of a deleted organisation", async () => {
    const gone = await fx.buildReferenceOrg(o.people)
    const ids = { deleted: `d-${hex(4)}`, lea: `l-${hex(4)}`, claire: `c-${hex(4)}`, kept: `k-${hex(4)}` }
    await link(gone.org.id, o.people.lea, ids.deleted)
    await link(gone.org.id, o.people.lea, ids.lea, "disabled")
    await link(gone.org.id, o.people.claire, ids.claire)
    // Le même identifiant relié par Paul dans l'organisation de référence, qui reste : il y sert encore.
    await link(gone.org.id, o.people.paul, ids.kept)
    await link(o.org.id, o.people.paul, ids.kept)

    await fx.admin`delete from platform.accounts where org_id = ${gone.org.id} and linked_id = ${ids.deleted}`
    expect(await queued()).toEqual([{ linked_id: ids.deleted, reason: "account_deleted" }])

    await fx.admin`delete from platform.orgs where id = ${gone.org.id}`
    expect(await queued()).toEqual(
      [
        { linked_id: ids.deleted, reason: "account_deleted" },
        { linked_id: ids.lea, reason: "account_deleted" },
        { linked_id: ids.claire, reason: "account_deleted" },
      ].sort((a, b) => a.linked_id.localeCompare(b.linked_id)),
    )
    expect((await linkedIn(o.org.id)).map((row) => [row.linked_id, row.status])).toEqual([[ids.kept, "active"]])
  })

  it("should take an id out of the queue when its person links it again", async () => {
    const { lea } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    const linked = `x-${hex(4)}`
    await assign(lea)
    await link(o.org.id, lea, linked)
    await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: lea.id })
    expect(await queued()).toEqual([{ linked_id: linked, reason: "seat_removed" }])

    await assign(lea)
    expect(await relink(lea, await request(lea), linked)).toBeNull()

    expect(await linkedIn(o.org.id)).toEqual([{ linked_id: linked, status: "active", status_reason: null }])
    expect(await queued()).toEqual([])
  })

  it("should take an id out of the queue when its account is enabled again, and keep it out once its person disables it", async () => {
    const { lea, claire } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    const [linked, other] = [`x-${hex(4)}`, `y-${hex(4)}`]
    for (const person of [lea, claire]) await assign(person)
    await link(o.org.id, lea, linked)
    await link(o.org.id, claire, other)
    for (const person of [lea, claire]) await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: person.id })
    const [{ id }] = await fx.admin<{ id: string }[]>`select id from platform.accounts where org_id = ${o.org.id} and linked_id = ${linked}`
    await giveAgreement(fx.admin, id)
    const hers = as(lea)
    await fx.admin`insert into platform.connector_activations (org_id, connector) values (${o.org.id}, ${CONNECTOR}) on conflict do nothing`

    // Refusée sans siège : l'identifiant reste en file.
    expect((await refusal(enableAccount(hers.db, hers.identity, { account_id: id })))?.code).toBe("forbidden")
    expect((await queued()).map((row) => row.linked_id).sort()).toEqual([linked, other].sort())

    await assign(lea)
    expect((await enableAccount(hers.db, hers.identity, { account_id: id })).status).toBe("active")
    expect(await queued()).toEqual([{ linked_id: other, reason: "seat_removed" }])

    // Désactivé par sa personne, qui garde son siège : rien à supprimer chez le tiers.
    await disableAccount(hers.db, hers.identity, { account_id: id })
    expect((await pendingHostedReleases(CONNECTOR)).map((release) => release.linkedId)).toEqual([other])
    await fx.admin`delete from platform.connector_activations where org_id = ${o.org.id} and connector = ${CONNECTOR}`
  })

  it("should keep in the queue the id of a person who left the organisation, and of an account out of the caller's reach", async () => {
    const { lea } = o.people
    const linked = `x-${hex(4)}`
    const [{ id }] = await fx.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${"00000000-0000-4000-8000-0000000000aa"}, ${`Compte ${hex(4)}`}, 'reel', 'disabled', ${linked}) returning id`
    await fx.admin`insert into platform.hosted_releases (connector, linked_id, reason) values (${CONNECTOR}, ${linked}, 'member_removed')`
    await ada().db.tx((sql) => sql`select platform.keep_hosted_account(${id}::uuid)`, "server")
    expect((await queued()).map((row) => row.linked_id)).toContain(linked)

    // La personne membre, mais l'appelant d'une autre organisation.
    await fx.admin`update platform.accounts set owner_user_id = ${lea.id} where id = ${id}`
    const stranger = await fx.createUser({ fullName: `Tiers ${hex(3)}` })
    await fx.as(stranger).tx((sql) => sql`select platform.keep_hosted_account(${id}::uuid)`, "server")
    expect((await queued()).map((row) => row.linked_id)).toContain(linked)
    await ada().db.tx((sql) => sql`select platform.keep_hosted_account(${id}::uuid)`, "server")
    expect(await queued()).toEqual([])
  })

  it("should leave in the queue the id of an account deleted while it is being enabled", async () => {
    const { lea } = o.people
    const linked = `x-${hex(4)}`
    await link(o.org.id, lea, linked, "disabled")
    const [{ id }] = await fx.admin<{ id: string }[]>`select id from platform.accounts where org_id = ${o.org.id} and linked_id = ${linked}`
    const second = testAdminSql()
    try {
      let kept: Promise<unknown> = Promise.resolve()
      let done = false
      await second.begin(async (sql) => {
        await sql`delete from platform.accounts where id = ${id}`
        kept = ada().db.tx((tx) => tx`select platform.keep_hosted_account(${id}::uuid)`, "server").then(() => (done = true))
        await new Promise((resolve) => setTimeout(resolve, 400))
        expect(done).toBe(false)
      })
      await kept
      expect(await queued()).toEqual([{ linked_id: linked, reason: "account_deleted" }])
    } finally {
      await second.end({ timeout: 5 })
    }
  })

  it("should make a link wait for a concurrent removal of its person, then refuse it, leaving no active account", async () => {
    const person = await newcomer()
    const requestId = await request(person)
    const admin = testAdminSql()
    try {
      let deleted: () => void = () => undefined
      let commit: () => void = () => undefined
      const removedNow = new Promise<void>((resolve) => (deleted = resolve))
      const committed = new Promise<void>((resolve) => (commit = resolve))
      const removal = admin.begin(async (tx) => {
        await tx`delete from platform.members where org_id = ${o.org.id} and user_id = ${person.id}`
        deleted()
        await committed
      })
      await removedNow
      const linking = relink(person, requestId, `y-${hex(4)}`)
      // Sans le verrou de la ligne de membre, la liaison aboutirait pendant ce délai, avant le retrait.
      await new Promise((resolve) => setTimeout(resolve, 300))
      commit()
      await removal
      expect(await linking).toBe("not_found")
      expect(await linkedIn(o.org.id)).toEqual([])
    } finally {
      await admin.end({ timeout: 5 })
    }
  })

  it("should take over once the linked accounts left by people removed before the trigger, queueing the ids no account still uses", async () => {
    const [gone, alsoGone] = [await fx.createUser({ fullName: `Partie ${hex(3)}` }), await fx.createUser({ fullName: `Partie ${hex(3)}` })]
    const ids = { orphan: `o-${hex(4)}`, used: `u-${hex(4)}` }
    // Des comptes d'une personne qui n'est plus membre, posés comme avant le déclencheur ; l'un porte un identifiant que
    // Paul, membre, relie aussi ailleurs.
    await link(o.org.id, gone, ids.orphan)
    await link(o.org.id, alsoGone, ids.used)
    const other = await fx.buildReferenceOrg(o.people)
    await link(other.org.id, o.people.paul, ids.used)

    const [{ disabled }] = await fx.admin<{ disabled: number }[]>`select platform.release_orphan_hosted_accounts() as disabled`

    expect(disabled).toBeGreaterThanOrEqual(2)
    expect(await linkedIn(o.org.id)).toEqual(
      [
        { linked_id: ids.orphan, status: "disabled", status_reason: "member_removed" },
        { linked_id: ids.used, status: "disabled", status_reason: "member_removed" },
      ].sort((a, b) => a.linked_id.localeCompare(b.linked_id)),
    )
    expect(await queued()).toEqual([{ linked_id: ids.orphan, reason: "member_removed" }])
    expect((await linkedIn(other.org.id)).map((row) => row.status)).toEqual(["active"])
  })

  it("should not link the account of a platform team member with an access to the organisation but no membership", async () => {
    const staff = await fx.createUser({ fullName: `Equipe ${hex(3)}` })
    await fx.admin`insert into platform.platform_staff (user_id, email) values (${staff.id}, ${staff.email})`
    await fx.admin`insert into platform.platform_grants (org_id, user_id) values (${o.org.id}, ${staff.id})`
    try {
      const db = fx.as(staff)
      const requestId = await request(staff)
      const [row] = await db.tx(
        (sql) => sql<{ refusal: string | null }[]>`select refusal from platform.link_hosted_account(${requestId}, ${`s-${hex(4)}`}, now(), ${`Compte ${hex(4)}`}, null::integer, false)`,
        "server",
      )
      expect(row.refusal).toBe("not_found")
      expect(await linkedIn(o.org.id)).toEqual([])
    } finally {
      await fx.admin`delete from platform.platform_grants where user_id = ${staff.id}`
      await fx.admin`delete from platform.platform_staff where user_id = ${staff.id}`
    }
  })

  it("should let a seat removal and a member removal of the same person run together without a deadlock", async () => {
    const person = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(person)
    await link(o.org.id, person, `z-${hex(4)}`)
    const outcomes = await Promise.all([
      refusal(removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: person.id })),
      refusal(removeMember(ada().db, ada().identity, person.id)),
    ])
    // L'un passe d'abord ; le retrait de siège qui arrive après le membre ne trouve plus de désignation. Un interblocage
    // sortirait en `conflict`.
    expect(outcomes.filter((outcome) => outcome !== null).map((outcome) => outcome?.code)).toEqual(outcomes[0] === null ? [] : ["not_found"])
    expect(await seatsOf()).toEqual([])
    expect((await linkedIn(o.org.id)).map((row) => row.status)).toEqual(["disabled"])
  })

  it("should count designations and billable linked accounts per connector in the view and the list, in one transaction", async () => {
    const { lea, claire, paul, marc } = o.people
    const unseated = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 4 } })
    // Léa désignée sans compte ; Claire désignée, branchée ; Paul désigné, compte désactivé ; Marc sans désignation, branché.
    for (const person of [lea, claire, paul]) await assign(person)
    await link(o.org.id, claire, `c-${hex(4)}`)
    await link(o.org.id, paul, `p-${hex(4)}`, "disabled")
    await link(o.org.id, marc, `m-${hex(4)}`)
    // Un compte d'un autre connecteur, relié, ne compte pas ; un compte non relié non plus.
    await fx.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${KEYED}, 'user', ${lea.id}, ${`Crm ${hex(3)}`}, 'reel', 'active', ${`k-${hex(4)}`}),
             (${o.org.id}, ${CONNECTOR}, 'user', ${unseated.id}, ${`Sans lien ${hex(3)}`}, 'reel', 'active', null)`
    let transactions = 0
    const counted: PlatformDb = { tx: (fn, session) => ((transactions += 1), ada().db.tx(fn, session)) }

    expect((await orgLimitsView(counted, ada().identity)).hostSeats).toEqual({ [CONNECTOR]: { max: 4, used: 3, linked: 2 } })
    expect(transactions).toBe(1)
    limit({ members_max: 1_000, host_seats_max: { [CONNECTOR]: 4 } })
    expect((await orgLimitsView(counted, ada().identity)).hostSeats).toEqual({ [CONNECTOR]: { max: 4, used: 3, linked: 2 } })
    expect(transactions).toBe(2)

    const listed = await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR })
    expect(listed).toMatchObject({ max: 4, used: 3, linked: 2 })
    expect(Object.fromEntries(listed.seats.map((seat) => [seat.user.id, seat.linked]))).toEqual({ [lea.id]: false, [claire.id]: true, [paul.id]: false })
  })

  it("should count designations and billable linked accounts for the host's server without a person, as the view does", async () => {
    const { lea, claire, paul, marc } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 4 } })
    // Léa désignée sans compte ; Claire désignée, branchée ; Paul désigné, compte désactivé ; Marc sans désignation, branché.
    for (const person of [lea, claire, paul]) await assign(person)
    await link(o.org.id, claire, `c-${hex(4)}`)
    await link(o.org.id, paul, `p-${hex(4)}`, "disabled")
    await link(o.org.id, marc, `m-${hex(4)}`)
    // Un compte d'un autre connecteur, relié, ne compte pas ; un compte non relié non plus.
    await fx.admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${KEYED}, 'user', ${lea.id}, ${`Crm ${hex(3)}`}, 'reel', 'active', ${`k-${hex(4)}`}),
             (${o.org.id}, ${CONNECTOR}, 'user', ${lea.id}, ${`Sans lien ${hex(3)}`}, 'reel', 'active', null)`

    expect(await hostSeatsUsage(o.org.id, CONNECTOR)).toEqual({ max: 4, used: 3, linked: 2 })
    expect((await orgLimitsView(ada().db, ada().identity)).hostSeats[CONNECTOR]).toEqual(await hostSeatsUsage(o.org.id, CONNECTOR))

    // Un plafond absent se montre (`null`, une ligne au journal du serveur) sans refuser, comme dans la vue.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    registerOrgLimits({ read: ({ id }) => (id === o.org.id ? {} : null) })
    expect(await hostSeatsUsage(o.org.id, CONNECTOR)).toEqual({ max: null, used: 3, linked: 2 })
    expect(errors.mock.calls.flat().join(" ")).toContain(`hostSeatsUsage: the host's limits for ${o.org.slug} have no host_seats_max for ${CONNECTOR}`)
    registerOrgLimits(null)
    expect(await hostSeatsUsage(o.org.id, CONNECTOR)).toEqual({ max: null, used: 3, linked: 2 })

    expect(await refusal(hostSeatsUsage(o.org.id, KEYED))).toMatchObject({ code: "invalid_arguments" })
    expect(await refusal(hostSeatsUsage("not-an-id", CONNECTOR))).toMatchObject({ code: "invalid_arguments" })
    expect(await refusal(hostSeatsUsage("00000000-0000-4000-8000-000000000000", CONNECTOR))).toMatchObject({ code: "not_found" })

    // La fonction, refusée à toute session qui porte une personne, celle du serveur comprise.
    const codeOf = (run: Promise<unknown>) => run.then(() => null, (error: { code?: string }) => error.code)
    const { db } = ada()
    expect(await codeOf(db.tx((sql) => sql`select * from platform.host_seats_usage(${o.org.id}, ${CONNECTOR})`))).toBe("42501")
    expect(await codeOf(db.tx((sql) => sql`select * from platform.host_seats_usage(${o.org.id}, ${CONNECTOR})`, "server"))).toBe("42501")
  })

  it("should list the released ids still free for the host's server, and take out of the queue the one it deleted at the third party", async () => {
    const { lea, claire, paul } = o.people
    const ids = { lea: `l-${hex(4)}`, claire: `c-${hex(4)}`, paul: `p-${hex(4)}` }
    limit({ host_seats_max: { [CONNECTOR]: 3 } })
    for (const person of [lea, claire, paul]) await assign(person)
    await link(o.org.id, lea, ids.lea)
    await link(o.org.id, claire, ids.claire)
    await link(o.org.id, paul, ids.paul)
    for (const person of [lea, claire, paul]) await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: person.id })
    await fx.admin`update platform.hosted_releases set queued_at = '2026-01-02T00:00:00Z' where connector = ${CONNECTOR} and linked_id = ${ids.lea}`
    await fx.admin`update platform.hosted_releases set queued_at = '2026-01-01T00:00:00Z' where connector = ${CONNECTOR} and linked_id = ${ids.claire}`
    // Le compte de Paul réactivé depuis : son identifiant reste en file, mais il sert, et l'hôte ne doit pas le supprimer.
    await fx.admin`update platform.accounts set status = 'active', status_reason = null where org_id = ${o.org.id} and linked_id = ${ids.paul}`

    expect(await pendingHostedReleases(CONNECTOR)).toEqual([
      { linkedId: ids.claire, reason: "seat_removed", queuedAt: "2026-01-01T00:00:00+00:00" },
      { linkedId: ids.lea, reason: "seat_removed", queuedAt: "2026-01-02T00:00:00+00:00" },
    ])
    expect(await pendingHostedReleases(KEYED)).toEqual([])

    // Supprimé chez le tiers, l'identifiant sort de la file, une fois ; celui qui sert y reste, sans être rendu.
    expect(await settleHostedRelease(CONNECTOR, ids.claire)).toBe(true)
    expect(await settleHostedRelease(CONNECTOR, ids.claire)).toBe(false)
    expect(await settleHostedRelease(CONNECTOR, ids.paul)).toBe(false)
    expect(await queued()).toEqual([
      { linked_id: ids.lea, reason: "seat_removed" },
      { linked_id: ids.paul, reason: "seat_removed" },
    ].sort((a, b) => a.linked_id.localeCompare(b.linked_id)))
    expect((await pendingHostedReleases(CONNECTOR)).map((release) => release.linkedId)).toEqual([ids.lea])

    expect(await refusal(settleHostedRelease(CONNECTOR, ""))).toMatchObject({ code: "invalid_arguments" })
    expect(await refusal(pendingHostedReleases("Not A Connector"))).toMatchObject({ code: "invalid_arguments" })

    // Les deux fonctions, refusées à toute session qui porte une personne, celle du serveur comprise.
    const codeOf = (run: Promise<unknown>) => run.then(() => null, (error: { code?: string }) => error.code)
    const { db } = ada()
    for (const session of [undefined, "server"] as const) {
      expect(await codeOf(db.tx((sql) => sql`select * from platform.pending_hosted_releases(${CONNECTOR})`, session))).toBe("42501")
      expect(await codeOf(db.tx((sql) => sql`select platform.settle_hosted_release(${CONNECTOR}, ${ids.lea})`, session))).toBe("42501")
    }
    expect((await queued()).map((row) => row.linked_id)).toContain(ids.lea)
  })

  it("should trim the most recent designations beyond a lowered ceiling read from the host, with the effect of removing them, journaled once", async () => {
    const { lea, claire, paul } = o.people
    const reads: { id: string; slug: string }[] = []
    let ceiling = 3
    registerOrgLimits({ read: (org) => (reads.push(org), org.id === o.org.id ? { host_seats_max: { [CONNECTOR]: ceiling } } : null) })
    const ids = { lea: `l-${hex(4)}`, claire: `c-${hex(4)}`, paul: `p-${hex(4)}` }
    await assignAt(lea, "2026-01-01T00:00:00Z")
    await assignAt(claire, "2026-01-02T00:00:00Z")
    await assignAt(paul, "2026-01-03T00:00:00Z")
    for (const [person, id] of [[lea, ids.lea], [claire, ids.claire], [paul, ids.paul]] as const) await link(o.org.id, person, id)

    expect(await syncHostSeats(o.org.id, CONNECTOR)).toEqual({ removed: [], releasedLinkedIds: [] })
    ceiling = 1
    const synced = await syncHostSeats(o.org.id, CONNECTOR)

    // Claire et Paul, désignés après Léa.
    expect(synced.removed.map((removal) => removal.userId).sort()).toEqual([claire.id, paul.id].sort())
    expect(synced.removed.find((removal) => removal.userId === claire.id)?.releasedLinkedIds).toEqual([ids.claire])
    expect(synced.releasedLinkedIds).toEqual([ids.claire, ids.paul].sort())
    expect(reads.at(-1)).toEqual({ id: o.org.id, slug: o.org.slug })
    expect(await seatsOf()).toEqual([lea.id])
    expect((await linkedIn(o.org.id)).map((row) => [row.linked_id, row.status, row.status_reason]).sort()).toEqual(
      [
        [ids.lea, "active", null],
        [ids.claire, "disabled", "seat_removed"],
        [ids.paul, "disabled", "seat_removed"],
      ].sort(),
    )
    expect(await queued()).toEqual([ids.claire, ids.paul].sort().map((linked_id) => ({ linked_id, reason: "seat_removed" })))
    expect(await trimLines()).toEqual([{ user_id: null, method: "api", target: CONNECTOR, args: { max: 1, removed: 2 } }])

    // Idempotente : rien de plus, aucune ligne de plus.
    expect(await syncHostSeats(o.org.id, CONNECTOR)).toEqual({ removed: [], releasedLinkedIds: [] })
    expect(await trimLines()).toHaveLength(1)
  })

  it("should preview a trim at the ceiling read from the host or projected, with the numbers of the trim, writing nothing", async () => {
    const { lea, claire, paul } = o.people
    /** Les comptes du connecteur dans l'organisation, reliés ou non : identifiant chez le tiers, état et raison. */
    const accountsIn = async () =>
      await fx.admin<{ owner_user_id: string; linked_id: string | null; status: string; status_reason: string | null }[]>`
        select owner_user_id, linked_id, status, status_reason from platform.accounts
         where org_id = ${o.org.id} and connector = ${CONNECTOR} order by owner_user_id, linked_id nulls last, status`
    /**
     * Léa, Claire puis Paul désignés, chacun avec un compte actif relié ; Claire avec aussi un compte actif jamais relié
     * (sans `linked_id`), que le retrait désactive comme les autres ; Paul avec un compte déjà désactivé, qui ne se compte
     * pas : le retrait ne le désactive pas de nouveau.
     */
    const scenario = async () => {
      limit({ host_seats_max: { [CONNECTOR]: 3 } })
      await assignAt(lea, "2026-01-01T00:00:00Z")
      await assignAt(claire, "2026-01-02T00:00:00Z")
      await assignAt(paul, "2026-01-03T00:00:00Z")
      for (const person of [lea, claire, paul]) await link(o.org.id, person, `w-${hex(4)}`)
      await fx.admin`
        insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
        values (${o.org.id}, ${CONNECTOR}, 'user', ${claire.id}, ${`Sans lien ${hex(3)}`}, 'reel', 'active', null)`
      await link(o.org.id, paul, `d-${hex(4)}`, "disabled")
    }
    await scenario()
    const before = { seats: await seatsOf(), accounts: await accountsIn() }
    const journal = async () => (await fx.admin<{ n: number }[]>`select count(*)::int as n from platform.journal where org_id = ${o.org.id}`)[0].n
    const lines = await journal()

    // Au plafond de l'hôte, rien à retirer ; au plafond projeté de 1, Claire et Paul, désignés après Léa, et leurs trois
    // comptes actifs, celui que Claire n'a jamais relié compris ; à 0, aussi Léa et le sien.
    expect(await previewHostSeats(o.org.id, CONNECTOR)).toEqual({ max: 3, removedDesignations: 0, disabledAccounts: 0 })
    expect(await previewHostSeats(o.org.id, CONNECTOR, 1)).toEqual({ max: 1, removedDesignations: 2, disabledAccounts: 3 })
    expect(await previewHostSeats(o.org.id, CONNECTOR, 0)).toEqual({ max: 0, removedDesignations: 3, disabledAccounts: 4 })
    expect(await previewHostSeats(o.org.id, CONNECTOR, 5)).toEqual({ max: 5, removedDesignations: 0, disabledAccounts: 0 })

    // Rien n'est écrit : désignations, comptes, file des identifiants, journal.
    expect(await seatsOf()).toEqual(before.seats)
    expect(await accountsIn()).toEqual(before.accounts)
    expect(await queued()).toEqual([])
    expect(await trimLines()).toEqual([])
    expect(await journal()).toBe(lines)

    // La mise au plafond au même plafond retire ce que l'aperçu annonçait : baissé à 1 ou à 0, relevé au-dessus de l'usage
    // (5), où rien ne part ; chaque fois sur le même point de départ.
    for (const max of [1, 0, 5]) {
      const preview = await previewHostSeats(o.org.id, CONNECTOR, max)
      limit({ host_seats_max: { [CONNECTOR]: max } })
      const synced = await syncHostSeats(o.org.id, CONNECTOR)
      expect(synced.removed, `removed at ${max}`).toHaveLength(preview.removedDesignations)
      expect(await seatsOf(), `kept at ${max}`).toHaveLength(3 - preview.removedDesignations)
      const disabled = (await accountsIn()).filter((row) => row.status_reason === "seat_removed")
      expect(disabled, `disabled at ${max}`).toHaveLength(preview.disabledAccounts)
      await fx.admin`delete from platform.connector_seats where org_id = ${o.org.id}`
      await fx.admin`delete from platform.accounts where org_id = ${o.org.id} and connector = ${CONNECTOR}`
      await fx.admin`delete from platform.hosted_releases where connector = ${CONNECTOR}`
      await scenario()
    }
  })

  it("should refuse a preview as syncHostSeats refuses a trim, and take a projected ceiling without the host's source", async () => {
    const person = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(person)
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})

    // Plafond absent : une source qui répond sans `host_seats_max` pour ce connecteur, ou aucune source.
    registerOrgLimits({ read: ({ id }) => (id === o.org.id ? {} : null) })
    expect(await refusal(previewHostSeats(o.org.id, CONNECTOR))).toMatchObject({ code: "internal" })
    expect(errors.mock.calls.flat().join(" ")).toContain(`previewHostSeats: the host's limits for ${o.org.slug} have no host_seats_max for ${CONNECTOR}`)
    registerOrgLimits(null)
    expect(await refusal(previewHostSeats(o.org.id, CONNECTOR))).toMatchObject({ code: "internal" })
    expect(errors.mock.calls.flat().join(" ")).toContain("previewHostSeats: no source of the host's limits registered")
    // Le plafond projeté se passe de la source.
    expect(await previewHostSeats(o.org.id, CONNECTOR, 0)).toEqual({ max: 0, removedDesignations: 1, disabledAccounts: 0 })

    expect(await refusal(previewHostSeats(o.org.id, KEYED, 1))).toMatchObject({ code: "invalid_arguments" })
    expect(await refusal(previewHostSeats(o.org.id, CONNECTOR, -1))).toMatchObject({ code: "invalid_arguments" })
    expect(await refusal(previewHostSeats(o.org.id, CONNECTOR, 1.5))).toMatchObject({ code: "invalid_arguments" })
    // Borné comme un plafond des capacités : au-delà d'un million, refusé avant la base, dont l'entier déborderait.
    expect(await previewHostSeats(o.org.id, CONNECTOR, 1_000_000)).toEqual({ max: 1_000_000, removedDesignations: 0, disabledAccounts: 0 })
    expect(await refusal(previewHostSeats(o.org.id, CONNECTOR, 1_000_001))).toMatchObject({ code: "invalid_arguments" })
    expect(await refusal(previewHostSeats(o.org.id, CONNECTOR, 3_000_000_000))).toMatchObject({ code: "invalid_arguments" })
    expect(await refusal(previewHostSeats("00000000-0000-4000-8000-000000000000", CONNECTOR, 1))).toMatchObject({ code: "not_found" })

    // La fonction, refusée à toute session qui porte une personne, celle du serveur comprise.
    const codeOf = (run: Promise<unknown>) => run.then(() => null, (error: { code?: string }) => error.code)
    const { db } = ada()
    expect(await codeOf(db.tx((sql) => sql`select * from platform.preview_host_seats(${o.org.id}, ${CONNECTOR}, 0)`))).toBe("42501")
    expect(await codeOf(db.tx((sql) => sql`select * from platform.preview_host_seats(${o.org.id}, ${CONNECTOR}, 0)`, "server"))).toBe("42501")
    expect(await seatsOf()).toEqual([person.id])
  })

  it("should trim every designation when the ceiling is an explicit 0", async () => {
    const { lea, claire } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    await assign(lea)
    await assign(claire)
    limit({ host_seats_max: { [CONNECTOR]: 0 } })
    expect((await syncHostSeats(o.org.id, CONNECTOR)).removed).toHaveLength(2)
    expect(await seatsOf()).toEqual([])
  })

  it("should refuse to trim with internal when the source answers without the connector's ceiling, removing nothing", async () => {
    const person = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(person)
    const linkedId = `e-${hex(4)}`
    await link(o.org.id, person, linkedId)
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})

    // Abonnement introuvable, cache vide : `{}`, `null`, ou d'autres capacités sans `host_seats_max`. Une clé absente n'est
    // pas un plafond de 0 : rien n'est retiré, rien n'est rendu à supprimer chez le tiers.
    const answers: (OrgLimits | null)[] = [{}, null, { teams_max: 1_000 }]
    for (const answer of answers) {
      registerOrgLimits({ read: ({ id }) => (id === o.org.id ? answer : null) })
      expect(await refusal(syncHostSeats(o.org.id, CONNECTOR))).toMatchObject({ code: "internal" })
    }
    expect(errors.mock.calls.flat().join(" ")).toContain(`no host_seats_max for ${CONNECTOR}`)
    expect(await seatsOf()).toEqual([person.id])
    expect(await linkedIn(o.org.id)).toEqual([{ linked_id: linkedId, status: "active", status_reason: null }])
    expect(await queued()).toEqual([])
    expect(await trimLines()).toEqual([])
  })

  it("should not return an id the trimmed person still uses in another organisation", async () => {
    const { lea, claire } = o.people
    const other = await fx.buildReferenceOrg(o.people)
    const shared = `x-${hex(4)}`
    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    await assignAt(claire, "2026-01-01T00:00:00Z")
    await assignAt(lea, "2026-01-02T00:00:00Z")
    await link(o.org.id, lea, shared)
    await link(other.org.id, lea, shared)
    limit({ host_seats_max: { [CONNECTOR]: 1 } })

    expect(await syncHostSeats(o.org.id, CONNECTOR)).toEqual({ removed: [{ userId: lea.id, releasedLinkedIds: [] }], releasedLinkedIds: [] })
    expect(await queued()).toEqual([])
    expect((await linkedIn(other.org.id)).map((row) => row.status)).toEqual(["active"])
  })

  it("should answer not_found for an unknown organisation, writing nothing, and keep both functions from any role but the server's", async () => {
    limit({ host_seats_max: { [CONNECTOR]: 0 } })
    await fx.admin`insert into platform.connector_seats (org_id, connector, user_id, assigned_by) values (${o.org.id}, ${CONNECTOR}, ${o.people.lea.id}, ${o.people.ada.id})`
    expect(await refusal(syncHostSeats("00000000-0000-4000-8000-000000000000", CONNECTOR))).toMatchObject({ code: "not_found" })
    expect(await refusal(syncHostSeats("not-an-id", CONNECTOR))).toMatchObject({ code: "invalid_arguments" })
    expect(await seatsOf()).toEqual([o.people.lea.id])

    const codeOf = (run: Promise<unknown>) => run.then(() => null, (error: { code?: string }) => error.code)
    const { db } = ada()
    expect(await codeOf(db.tx((sql) => sql`select platform.trim_host_seats(${o.org.id}, ${CONNECTOR}, 0)`))).toBe("42501")
    expect(await codeOf(db.tx((sql) => sql`select platform.org_slug(${o.org.id})`))).toBe("42501")
    expect(await codeOf(db.tx((sql) => sql`select platform.release_seat_holder(${o.org.id}, ${o.people.lea.id}, ${CONNECTOR})`))).toBe("42501")
    expect(await codeOf(db.tx((sql) => sql`select platform.release_seat_holder(${o.org.id}, ${o.people.lea.id}, ${CONNECTOR})`, "server"))).toBe("42501")
    // Le rôle du serveur dans une transaction qui porte une personne : refusé, la session sans personne seule les appelle.
    expect(await codeOf(db.tx((sql) => sql`select platform.trim_host_seats(${o.org.id}, ${CONNECTOR}, 0)`, "server"))).toBe("42501")
    expect(await codeOf(db.tx((sql) => sql`select platform.org_slug(${o.org.id})`, "server"))).toBe("42501")
    expect(await seatsOf()).toEqual([o.people.lea.id])
    expect(await trimLines()).toEqual([])
  })

  it("should refuse to trim with internal when no source of the host's limits is registered, removing nothing", async () => {
    const person = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(person)
    await link(o.org.id, person, `n-${hex(4)}`)
    registerOrgLimits(null)
    vi.spyOn(console, "error").mockImplementation(() => {})

    expect(await refusal(syncHostSeats(o.org.id, CONNECTOR))).toMatchObject({ code: "internal" })
    expect(await seatsOf()).toEqual([person.id])
    expect((await linkedIn(o.org.id)).map((row) => row.status)).toEqual(["active"])
    expect(await queued()).toEqual([])
    expect(await trimLines()).toEqual([])
  })

  it("should refuse to trim a connector that cannot have seats with invalid_arguments, removing nothing", async () => {
    const person = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(person)
    limit({})

    for (const connector of [KEYED, `absent-${hex(3)}`]) {
      expect(await refusal(syncHostSeats(o.org.id, connector))).toMatchObject({ code: "invalid_arguments" })
    }
    expect(await seatsOf()).toEqual([person.id])
    expect(await trimLines()).toEqual([])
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

  it("should refuse a designation without a source of the host's limits, and still list and remove what is left", async () => {
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    await assign(o.people.claire)
    registerOrgLimits(null)
    expect(await refusal(assign(o.people.lea))).toMatchObject({ code: "not_enabled", details: { reason: "host_closed" } })
    // Déjà désignée : désignée de nouveau, elle retrouve la liste telle quelle, sans refus, comme une seconde désignation.
    expect(await assign(o.people.claire)).toMatchObject({ max: null, used: 1, seats: [{ user: { id: o.people.claire.id } }] })
    expect(await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR })).toMatchObject({ max: null, used: 1 })
    expect(await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: o.people.claire.id })).toEqual({ userId: o.people.claire.id, releasedLinkedIds: [] })
    expect(await seatsOf()).toEqual([])
  })

  it("should refuse a designation with internal when the source answers without the connector's ceiling, writing nothing, and give back an existing one", async () => {
    const { claire, lea } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 1 } })
    await assign(claire)
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)

    // Abonnement introuvable, cache vide : une clé absente n'ouvre ni ne ferme le connecteur, elle refuse.
    const answers: (OrgLimits | null)[] = [{}, null, { teams_max: 1_000 }]
    for (const answer of answers) {
      registerOrgLimits({ read: ({ id }) => (id === o.org.id ? answer : null) })
      expect(await refusal(assign(lea))).toMatchObject({ code: "internal", message: "Internal error." })
    }
    expect(errors.mock.calls.flat().join(" ")).toContain(`assignConnectorSeat: the host's limits for ${o.org.slug} have no host_seats_max for ${CONNECTOR}`)
    expect(await seatsOf()).toEqual([claire.id])
    // Déjà désignée : la liste telle quelle, sans refus ni écriture.
    expect(await assign(claire)).toMatchObject({ max: null, used: 1, seats: [{ user: { id: claire.id } }] })
    expect(await seatsOf()).toEqual([claire.id])
  })

  it("should read for the Connectors screen, for an adopted connector, the seats to an administrator and to a member only whether they hold a valid one", async () => {
    const { lea, claire, paul } = o.people
    // Sans source de limites : aucun connecteur à sièges, aucune lecture de la base.
    let transactions = 0
    const counted: PlatformDb = { tx: (fn, session) => ((transactions += 1), as(lea).db.tx(fn, session)) }
    expect(await orgConnectorSeats(counted, as(lea).identity)).toEqual([])
    expect(transactions).toBe(0)

    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    await assignAt(lea, "2026-12-01T09:00:00Z")
    await link(o.org.id, lea, `s-${hex(4)}`)
    await assignAt(claire, "2026-12-02T09:00:00Z")
    // Un connecteur payé par la clé de l'hôte que l'organisation n'a pas adopté n'est pas actif : pas de bloc des sièges
    // pour le membre ; ses désignations restent à l'administrateur, pour les retirer (`inactive connector` ci-dessous).
    expect(await orgConnectorSeats(as(lea).db, as(lea).identity)).toEqual([])
    await fx.admin`insert into platform.connector_activations (org_id, connector, state, activated_by) values (${o.org.id}, ${CONNECTOR}, 'active', ${o.people.ada.id})`
    try {
      // Le plafond baissé sans mise au plafond : Claire, la plus récente, passe au-delà.
      limit({ host_seats_max: { [CONNECTOR]: 1 } })
      const forAdmin = await orgConnectorSeats(ada().db, ada().identity)
      expect(forAdmin).toEqual([{ connector: CONNECTOR, active: true, adopted: true, held: false, seats: await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR }) }])
      expect(forAdmin[0].seats).toMatchObject({ max: 1, used: 2, linked: 1, seats: [{ user: { id: lea.id }, linked: true }, { user: { id: claire.id }, linked: false }] })
      // Léa tient un siège valide ; Claire, désignée au-delà du plafond, n'en tient pas ; Paul n'est pas désigné. Le
      // membre ne reçoit pas le plafond.
      expect(await orgConnectorSeats(as(lea).db, as(lea).identity)).toEqual([{ connector: CONNECTOR, active: true, adopted: true, held: true, seats: null }])
      expect(await orgConnectorSeats(as(claire).db, as(claire).identity)).toEqual([{ connector: CONNECTOR, active: true, adopted: true, held: false, seats: null }])
      expect(await orgConnectorSeats(as(paul).db, as(paul).identity)).toEqual([{ connector: CONNECTOR, active: true, adopted: true, held: false, seats: null }])

      // Un plafond à 0 : l'administrateur garde la liste pour retirer, le membre n'a rien à lire.
      limit({ host_seats_max: { [CONNECTOR]: 0 } })
      expect(await orgConnectorSeats(ada().db, ada().identity)).toMatchObject([{ connector: CONNECTOR, active: true, adopted: true, held: false, seats: { max: 0, used: 2 } }])
      expect(await orgConnectorSeats(as(lea).db, as(lea).identity)).toEqual([])

      // Une source qui ne rend pas le plafond de ce connecteur : l'administrateur garde la liste à `max: null`, le membre
      // n'a rien à lire ; une ligne au journal du serveur par lecture.
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
      limit({ teams_max: 1_000 })
      expect(await orgConnectorSeats(ada().db, ada().identity)).toMatchObject([{ connector: CONNECTOR, active: true, adopted: true, held: false, seats: { max: null, used: 2, linked: 1 } }])
      expect(await orgConnectorSeats(as(lea).db, as(lea).identity)).toEqual([])
      const lines = errors.mock.calls.flat().filter((line) => String(line).includes(`orgConnectorSeats: the host's limits for ${o.org.slug} have no host_seats_max for ${CONNECTOR}`))
      expect(lines).toHaveLength(2)
    } finally {
      await fx.admin`delete from platform.connector_activations where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    }
  })

  it("should read for the Connectors screen a disabled connector to an administrator while it keeps designations, and never to a member", async () => {
    const { lea, claire } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    // Désactivé sans désignation : écarté, pour tous.
    await fx.admin`insert into platform.connector_activations (org_id, connector, state, activated_by) values (${o.org.id}, ${CONNECTOR}, 'inactive', ${o.people.ada.id})`
    try {
      expect(await orgConnectorSeats(ada().db, ada().identity)).toEqual([])

      // Une désignation restée : retenu pour l'administrateur, adopté puis désactivé, avec la liste pour la retirer ; un
      // siège qui ne branche rien, `held` faux ; le membre, même désigné, ne lit rien.
      await assignAt(lea, "2026-12-01T09:00:00Z")
      await link(o.org.id, lea, `i-${hex(4)}`)
      const forAdmin = await orgConnectorSeats(ada().db, ada().identity)
      expect(forAdmin).toEqual([
        { connector: CONNECTOR, active: false, adopted: true, held: false, seats: await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR }) },
      ])
      expect(forAdmin[0].seats).toMatchObject({ max: 2, used: 1, linked: 1, seats: [{ user: { id: lea.id }, linked: true }] })
      expect(await orgConnectorSeats(as(lea).db, as(lea).identity)).toEqual([])
      expect(await orgConnectorSeats(as(claire).db, as(claire).identity)).toEqual([])

      // La dernière désignation retirée : écarté de nouveau.
      await removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: lea.id })
      expect(await orgConnectorSeats(ada().db, ada().identity)).toEqual([])
    } finally {
      await fx.admin`delete from platform.connector_activations where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    }
  })

  it("should read for the Connectors screen a connector never adopted, with seats designated ahead, to an administrator only, as not adopted", async () => {
    const { lea, claire } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    // Jamais adopté (aucune ligne de `connector_activations`) sans désignation : écarté, pour tous.
    expect(await orgConnectorSeats(ada().db, ada().identity)).toEqual([])

    // Des sièges désignés d'avance : retenu pour l'administrateur, ni actif ni adopté ; personne n'a de compte connecté ;
    // le membre, même désigné, ne lit rien.
    await assignAt(lea, "2026-12-01T09:00:00Z")
    const forAdmin = await orgConnectorSeats(ada().db, ada().identity)
    expect(forAdmin).toEqual([
      { connector: CONNECTOR, active: false, adopted: false, held: false, seats: await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR }) },
    ])
    expect(forAdmin[0].seats).toMatchObject({ max: 2, used: 1, linked: 0, seats: [{ user: { id: lea.id }, linked: false }] })
    expect(await orgConnectorSeats(as(lea).db, as(lea).identity)).toEqual([])
    expect(await orgConnectorSeats(as(claire).db, as(claire).identity)).toEqual([])
  })

  it("should show a missing ceiling as max: null in the list and the view, with a line in the server's log, without refusing", async () => {
    const { lea } = o.people
    limit({ host_seats_max: { [CONNECTOR]: 2 } })
    await assign(lea)
    await link(o.org.id, lea, `v-${hex(4)}`)
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)

    limit({ teams_max: 1_000 })
    expect(await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR })).toMatchObject({ max: null, used: 1, linked: 1 })
    expect((await orgLimitsView(ada().db, ada().identity)).hostSeats).toEqual({ [CONNECTOR]: { max: null, used: 1, linked: 1 } })
    const logged = errors.mock.calls.flat().join(" ")
    for (const caller of ["listConnectorSeats", "orgLimitsView"]) {
      expect(logged).toContain(`${caller}: the host's limits for ${o.org.slug} have no host_seats_max for ${CONNECTOR}`)
    }

    // Sans source : pas de sièges, rien au journal.
    errors.mockClear()
    registerOrgLimits(null)
    expect(await listConnectorSeats(ada().db, ada().identity, { connector: CONNECTOR })).toMatchObject({ max: null, used: 1 })
    expect((await orgLimitsView(ada().db, ada().identity)).hostSeats).toEqual({})
    expect(errors).not.toHaveBeenCalled()
  })

  it("should read the host's source outside the designation's transaction: a source that calls the package designates", async () => {
    const person = await newcomer()
    // Lue dans la transaction, la source qui appelle le paquet ouvrirait une seconde session pendant la première.
    registerOrgLimits({
      read: async ({ id }) => (id === o.org.id && (await orgUsage(id)) !== null ? { host_seats_max: { [CONNECTOR]: 1 } } : null),
    })
    expect(await assign(person)).toMatchObject({ max: 1, used: 1 })
    expect(await seatsOf()).toEqual([person.id])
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

  /**
   * Tient le verrou des limites de l'organisation (7601), comme une mise au plafond, le temps de `during` : rend ce que
   * `during` rend, une fois le verrou rendu.
   */
  const underLimitsLock = async <T>(during: () => Promise<T>): Promise<T> => {
    const admin = testAdminSql()
    try {
      let locked: () => void = () => undefined
      let release: () => void = () => undefined
      const lockedNow = new Promise<void>((resolve) => (locked = resolve))
      const released = new Promise<void>((resolve) => (release = resolve))
      const holder = admin.begin(async (tx) => {
        await tx`select pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(${o.org.id}::text))`
        locked()
        await released
      })
      await lockedNow
      try {
        return await during()
      } finally {
        release()
        await holder
      }
    } finally {
      await admin.end({ timeout: 5 })
    }
  }

  it("should leave a designation that read the ceiling before it was lowered to the next sync, which removes it as the most recent", async () => {
    const [first, second] = [await newcomer(), await newcomer()]
    let ceiling = 2
    const reads: number[] = []
    registerOrgLimits({ read: ({ id }) => (id === o.org.id ? (reads.push(ceiling), { host_seats_max: { [CONNECTOR]: ceiling } }) : null) })
    await assign(first)
    const designation = await underLimitsLock(async () => {
      const waiting = refusal(assign(second))
      // Le plafond de 2, lu hors de la transaction avant d'attendre le verrou : la baisse ne le change plus pour elle.
      await vi.waitFor(() => expect(reads).toHaveLength(2), { timeout: 10_000 })
      ceiling = 1
      return { waiting }
    })
    expect(await designation.waiting).toBeNull()
    // Une lecture par désignation, jamais sous le verrou.
    expect(reads).toEqual([2, 2])
    expect(await seatsOf()).toEqual(expect.arrayContaining([first.id, second.id]))
    // La désignation en trop est la plus récente : la mise au plafond suivante la retire, elle seule.
    expect(await syncHostSeats(o.org.id, CONNECTOR)).toEqual({ removed: [{ userId: second.id, releasedLinkedIds: [] }], releasedLinkedIds: [] })
    expect(await seatsOf()).toEqual([first.id])
  })

  it("should make a seat removal wait for the organisation's limits lock, the one a trim holds", async () => {
    const person = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    await assign(person)
    const removal = await underLimitsLock(async () => {
      const waiting = removeConnectorSeat(ada().db, ada().identity, { connector: CONNECTOR, userId: person.id })
      // Sans le verrou de l'organisation, le retrait aboutirait pendant ce délai, au milieu d'une mise au plafond qui a
      // déjà compté cette désignation : un siège de trop libéré.
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(await seatsOf()).toEqual([person.id])
      return { waiting }
    })
    expect(await removal.waiting).toEqual({ userId: person.id, releasedLinkedIds: [] })
    expect(await seatsOf()).toEqual([])
  })

  it("should date a designation when it is written under the limits lock, never when its transaction began", async () => {
    const person = await newcomer()
    limit({ host_seats_max: { [CONNECTOR]: 5 } })
    // Une attente du verrou des limites de l'organisation (7601, deux clés : `objid` porte la seconde, non signée).
    const waitingForLock = async () =>
      (
        await fx.admin<{ waiting: boolean }[]>`
          select exists (
            select 1 from pg_catalog.pg_locks
             where locktype = 'advisory' and classid = 7601 and objsubid = 2 and not granted
               and objid::bigint = (pg_catalog.hashtext(${o.org.id}::text)::bigint & 4294967295)
          ) as waiting`
      )[0].waiting
    const designation = await underLimitsLock(async () => {
      const waiting = refusal(assign(person))
      for (let tries = 0; !(await waitingForLock()); tries += 1) {
        if (tries > 500) throw new Error("the designation never waited for the limits lock")
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      // Sa transaction ouverte attend le verrou : son `now()` est déjà pris, avant cette heure-ci.
      const [{ at }] = await fx.admin<{ at: string }[]>`select to_json(pg_catalog.clock_timestamp()) #>> '{}' as at`
      return { waiting, at }
    })
    expect(await designation.waiting).toBeNull()
    const [{ later }] = await fx.admin<{ later: boolean }[]>`
      select assigned_at > ${designation.at}::timestamptz as later from platform.connector_seats
       where org_id = ${o.org.id} and connector = ${CONNECTOR} and user_id = ${person.id}`
    expect(later).toBe(true)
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
      select tool, target, is_error from platform.journal where org_id = ${o.org.id} and method = 'api' and tool like '% admin/connector-seats' order by id`
    expect(lines).toEqual([
      { tool: "POST admin/connector-seats", target: `${CONNECTOR}/${lea.id}`, is_error: false },
      { tool: "POST admin/connector-seats", target: CONNECTOR, is_error: true },
      { tool: "DELETE admin/connector-seats", target: `${CONNECTOR}/${lea.id}`, is_error: false },
    ])
  })
})
