// @vitest-environment node
// La trace des partages d'un compte branché sous un accord (`connecteurs-et-comptes.md` § Trace des partages), sur une vraie
// base : gardée après la suppression du compte aussi longtemps que l'accord, sans la personne oubliée, lue par l'équipe
// plateforme avec l'accord et par aucune session. Aucun réseau.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { readAgreements } from "../../packages/plateforme/cli/agreements-read.mjs"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { AGREEMENT, hostedConnector } from "../factories/described-connector"
import { forgetAgreements, giveAgreement } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { codeOf, SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229170300"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const SUITE = "the trace of the shares of an account connected under an agreement"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
type Proof = { owner_user_id: string; action: string; subject_kind: string; subject_id: string | null; level: string; previous_level: string | null; actor_user_id: string | null }
type Line = { account_id: string; subject_kind: string; subject_id: string | null; action: string; level: string; at: Date }
/** Les partages en place à une date, rejoués depuis `shares` : par compte et par bénéficiaire, le dernier geste d'avant cette date. */
function inPlaceAt(shares: Record<string, unknown>[], date: Date) {
  const last = new Map<string, Line>()
  for (const line of shares as Line[]) if (line.at <= date) last.set(`${line.account_id} ${line.subject_kind} ${line.subject_id}`, line)
  return [...last.values()].filter((line) => line.action === "set").map(({ subject_kind, subject_id, level, at }) => ({ subject_kind, subject_id, level, at }))
}

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let staff: { id: string; email: string }

  /** Le connecteur déclaré, avec le texte à accepter ou, comme avant qu'un hôte n'en donne un, sans. */
  const declare = (texts: { agreement?: typeof AGREEMENT } = { agreement: AGREEMENT }) =>
    registerConnectors([hostedConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) }, ...texts })
  const idOf = (caller: Caller) => door.o.people[caller].id
  const connect = async (owner: string, agreement = true) => {
    const [{ id }] = await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${owner}, ${`Compte ${hex(3)}`}, 'reel', ${hex(6)}, now()) returning id`
    if (agreement) await giveAgreement(door.admin, id)
    return id
  }
  const proofs = (account: string) =>
    door.admin<Proof[]>`select owner_user_id, action, subject_kind, subject_id, level, previous_level, actor_user_id from platform.account_share_proofs where account_id = ${account} order by at, action desc, subject_kind`
  const remove = (account: string) => door.admin`delete from platform.accounts where id = ${account}`
  /** Léa partage à Paul, monte son niveau, le retire, puis ouvre à l'organisation. */
  async function sharedByLea(agreement = true) {
    const account = await connect(idOf("lea"), agreement)
    const { db, identity } = door.people.lea
    const paul = { kind: "user", id: idOf("paul") }
    const { data } = await setAccountRule(db, identity, { accountId: account, subject: paul, level: "read" })
    await setAccountRule(db, identity, { accountId: account, subject: paul, level: "sensitive" })
    await removeAccountRule(db, identity, data.id)
    await setAccountRule(db, identity, { accountId: account, subject: { kind: "org" }, level: "read" })
    return account
  }

  beforeAll(async () => {
    declare()
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
    staff = await door.fx.createUser({ fullName: "Sol Équipe" })
    await door.fx.makeStaff(staff.id)
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    declare()
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
  })

  it("should keep who received the account, at which level and when, and end the shares left, once the account is deleted", async () => {
    const account = await sharedByLea()
    expect(await proofs(account)).toEqual([])
    await remove(account)
    const [lea, paul] = [idOf("lea"), idOf("paul")]
    const line = { owner_user_id: lea, subject_id: paul, subject_kind: "user", previous_level: null, actor_user_id: lea }
    expect(await proofs(account)).toEqual([
      { ...line, action: "set", level: "read" },
      { ...line, action: "set", level: "sensitive", previous_level: "read" },
      { ...line, action: "removed", level: "sensitive" },
      { ...line, action: "set", subject_kind: "org", subject_id: null, level: "read" },
      { ...line, action: "removed", subject_kind: "org", subject_id: null, level: "read", actor_user_id: null },
    ])
    expect(await door.admin`select 1 from platform.account_share_events where account_id = ${account}`).toHaveLength(0)
  })

  it("should keep nothing of an account connected under no agreement, nor of a team account", async () => {
    declare({})
    const account = await sharedByLea(false)
    await remove(account)
    expect(await proofs(account)).toEqual([])
  })

  it("should last as long as the last agreement of its owner for this connector, then go with it", async () => {
    const first = await sharedByLea()
    await remove(first)
    const second = await connect(idOf("lea"))
    const agreements = await door.admin<{ id: string }[]>`select id from platform.terms_agreements where connector = ${CONNECTOR} order by accepted_at`
    expect(agreements).toHaveLength(2)
    const expire = (id: string) => door.admin`update platform.terms_agreements set disconnected_at = now() - interval '5 years 1 day' where id = ${id}`
    const purge = () => door.admin`select * from platform.purge_terms_agreements()`
    await expire(agreements[0].id)
    await purge()
    expect(await proofs(first)).toHaveLength(5)
    await remove(second)
    await expire(agreements[1].id)
    await purge()
    expect(await proofs(first)).toEqual([])
  })

  it("should forget a person who received the account, and keep the owner as their agreement does", async () => {
    const gone = await door.fx.createUser({ fullName: "Partie Loin" })
    const account = await sharedByLea()
    await door.admin`update platform.account_share_events set subject_id = ${gone.id} where account_id = ${account} and subject_kind = 'user'`
    await remove(account)
    await door.admin`select platform.forget_user(${gone.id})`
    expect((await proofs(account)).filter((line) => line.subject_kind === "user").map((line) => [line.action, line.subject_id, line.level])).toEqual([
      ["set", null, "read"],
      ["set", null, "sensitive"],
      ["removed", null, "sensitive"],
    ])
    // La personne du compte oubliée : son compte part, la trace et l'accord restent.
    const owner = await door.fx.createUser({ fullName: "Partie Aussi" })
    const own = await connect(owner.id)
    await door.admin`insert into platform.access_rules (org_id, account_id, subject_org, level) values (${door.o.org.id}, ${own}, true, 'read')`
    await door.admin`select platform.forget_user(${owner.id})`
    expect((await proofs(own)).map((line) => [line.owner_user_id, line.action])).toEqual([[owner.id, "set"], [owner.id, "removed"]])
    expect(await door.admin`select 1 from platform.terms_agreements where user_id = ${owner.id}`).toHaveLength(1)
  })

  it("should say an erased person in place of who received or shared, with the dates kept, and never for the whole organisation", async () => {
    const gone = await door.fx.createUser({ fullName: "Partie Loin" })
    const [deleted, serving] = [await sharedByLea(), await sharedByLea()]
    for (const account of [deleted, serving]) {
      await door.admin`update platform.account_share_events set subject_id = ${gone.id} where account_id = ${account} and subject_kind = 'user'`
      await door.admin`update platform.account_share_events set actor_user_id = ${gone.id} where account_id = ${account} and action = 'removed'`
    }
    await remove(deleted)
    const read = async () => (await readAgreements(door.admin, { by: staff.email, person: idOf("lea"), connector: CONNECTOR })).shares
    const before = await read()
    expect(before.some((line) => "subject" in line)).toBe(false)
    await door.admin`select platform.forget_user(${gone.id})`
    const after = await read()
    expect(after.map((line) => [line.at, line.action, line.level])).toEqual(before.map((line) => [line.at, line.action, line.level]))
    const erased = { fr: "personne effacée", en: "erased person" }
    const author = { fr: "personne effacée, ou geste sans auteur", en: "erased person, or no author" }
    for (const line of after) {
      expect([line.subject_id === null, line.subject], line.subject_kind).toEqual(line.subject_kind === "user" ? [true, erased] : [true, undefined])
      expect(line.actor).toEqual(line.actor_user_id === null ? author : undefined)
    }
    expect(after.filter((line) => line.subject)).toHaveLength(6)
    expect(after.filter((line) => line.actor)).toHaveLength(3)
  })

  it("should last five years after the disconnection, an erased person included, like the agreement", async () => {
    const account = await sharedByLea()
    const gone = await door.fx.createUser({ fullName: "Partie Loin" })
    await door.admin`update platform.account_share_events set subject_id = ${gone.id} where account_id = ${account} and subject_kind = 'user'`
    const left = async () => [(await proofs(account)).length, (await door.admin`select 1 from platform.terms_agreements where connector = ${CONNECTOR}`).length]
    const purgeAt = async (age: string) => {
      await door.admin`update platform.terms_agreements set disconnected_at = now() - ${age}::interval where connector = ${CONNECTOR}`
      await door.admin`select * from platform.purge_terms_agreements()`
    }
    await remove(account)
    const [agreement] = await door.admin<{ since: boolean }[]>`select disconnected_at > now() - interval '1 minute' as since from platform.terms_agreements where connector = ${CONNECTOR}`
    expect(agreement.since).toBe(true)
    await door.admin`select platform.forget_user(${gone.id})`
    await purgeAt("4 years 364 days")
    expect(await left()).toEqual([5, 1])
    await purgeAt("5 years 1 day")
    expect(await left()).toEqual([0, 0])
  })

  it("should give the shares in place at the date of an agreement, those made before it included, once the account is deleted too", async () => {
    const { db, identity } = door.people.lea
    const [paul, ada, claire] = [idOf("paul"), idOf("ada"), idOf("claire")]
    declare({})
    const account = await connect(idOf("lea"), false)
    const share = (subject: object, level: string) => setAccountRule(db, identity, { accountId: account, subject, level })
    await share({ kind: "user", id: paul }, "read")
    await share({ kind: "user", id: paul }, "write")
    const { data: org } = await share({ kind: "org" }, "read")
    const { data: ended } = await share({ kind: "user", id: ada }, "read")
    await removeAccountRule(db, identity, ended.id)
    // Les dates lues ici s'arrêtent à la milliseconde : l'accord s'écarte des gestes qui l'entourent.
    const pause = () => door.admin`select pg_sleep(0.02)`
    await pause()
    declare()
    await giveAgreement(door.admin, account)
    await pause()
    await share({ kind: "user", id: paul }, "sensitive")
    await share({ kind: "user", id: claire }, "read")
    await removeAccountRule(db, identity, org.id)

    const dates = await door.admin<{ subject_id: string | null; at: Date }[]>`
      select subject_id, at from platform.account_share_events where account_id = ${account} and action = 'set' and level in ('read', 'write') and subject_id is distinct from ${ada} and subject_id is distinct from ${claire} order by at`
    const read = async () => {
      const { agreements, shares } = await readAgreements(door.admin, { by: staff.email, person: idOf("lea"), connector: CONNECTOR })
      expect(agreements).toHaveLength(1)
      return { atAgreement: inPlaceAt(shares, agreements[0].accepted_at), now: inPlaceAt(shares, new Date(Date.now() + 60_000)) }
    }
    const expected = [
      { subject_kind: "user", subject_id: paul, level: "write", at: dates[1].at },
      { subject_kind: "org", subject_id: null, level: "read", at: dates[2].at },
    ]
    const serving = await read()
    expect(serving.atAgreement).toEqual(expected)
    expect(serving.now.map((line) => [line.subject_id, line.level])).toEqual([[paul, "sensitive"], [claire, "read"]])
    await remove(account)
    const deleted = await read()
    expect(deleted.atAgreement).toEqual(expected)
    expect(deleted.now).toEqual([])
  })

  it("should be read by the platform team with the agreement, whether the account serves or is deleted, and by no session", async () => {
    const deleted = await sharedByLea()
    await remove(deleted)
    const serving = await sharedByLea()
    const other = await connect(idOf("claire"), false)
    await door.admin`insert into platform.access_rules (org_id, account_id, subject_org, level) values (${door.o.org.id}, ${other}, true, 'read')`
    const { shares } = await readAgreements(door.admin, { by: staff.email, person: idOf("lea"), connector: CONNECTOR })
    const of = (account: string) => shares.filter((line) => line.account_id === account).map((line) => [line.action, line.account_deleted])
    expect([of(deleted).length, of(serving).length, shares.length]).toEqual([5, 4, 9])
    expect([of(deleted)[0], of(serving)[0]]).toEqual([["set", true], ["set", false]])
    for (const db of [door.people.lea.db, door.people.ada.db, door.fx.as(staff as never)]) {
      for (const role of [undefined, "server"] as const) {
        expect(await db.tx((sql) => sql`select 1 from platform.account_share_proofs`, role)).toHaveLength(0)
        expect(await codeOf(db.tx((sql) => sql`delete from platform.account_share_proofs`, role))).toBe("42501")
      }
    }
  })
})
