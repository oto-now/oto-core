// @vitest-environment node
// Le compte personnel d'un membre parti sur une vraie base (décidé par Alexis le 15/12/2026 ; `droits-d-acces.md`
// § Partage d'un compte de connecteur, Départ) : l'administrateur le voit avec ses partages, en retire un (journalisé) et
// le supprime, sans jamais s'en servir (ni l'appeler, ni le partager) ; un membre présent garde son compte hors de sa
// portée (`not_found`), un compte d'équipe ne se supprime pas, la personne revenue retrouve le sien ; la fonction de la
// base (`platform.delete_departed_account`) ne supprime que ce cas, quel que soit l'appelant. L'équipe plateforme sous
// un accès en cours le fait comme l'administrateur, jamais sous un accès révoqué (décidé par Alexis le 18/12/2026). Une
// règle de gestion posée avant le départ ne sert plus (ni test, ni secret, ni libellé, ni état) ; le compte relié chez
// un tiers part sans siège et son identifiant reste en attente de suppression chez le tiers ; suppression et retour d'un
// membre sérialisés (verrou 7901). `mail` simulé : aucun réseau.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { accountLevel } from "../../packages/plateforme/server/access"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { disableAccount, updateAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { deleteAccount, listDepartedAccounts } from "../../packages/plateforme/server/connectors/departed-accounts"
import { probeAccount } from "../../packages/plateforme/server/connectors/probe"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { removeMember } from "../../packages/plateforme/server/members"
import { listAccountRules, removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"
import { advisoryLocks, deferred, waitsForAdvisoryLock } from "../helpers/verrou-consultatif"
import "../helpers/mail-simule"

const VERSION = "20261218100938"
const pending = (await pendingMigrations()).includes(VERSION)
const ORIGIN = "https://acme.test"
const DRAFT = { to: "sophie@valbrune.test", subject: "Votre rendez-vous", body: "Bonjour Sophie, …" }
/** Le verrou de la paire (organisation, personne) : suppression et retour d'un membre sérialisés. */
const MEMBER_ENTRY_LOCK = 7901
/** Un connecteur à compte relié chez un tiers, le temps de la suite : sa ligne seule, aucun appel. */
const HOSTED = `t${hex(4)}`

type Person = { db: PlatformDb; identity: Identity }

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

const suite = !sqlConfigured
  ? `account of a former member (${SQL_SKIP_REASON})`
  : pending
    ? `account of a former member (${pendingReason([VERSION])})`
    : "account of a former member: listed, shares removed and deleted by the administrator, never used"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let outside: SqlReferenceOrg
  let paul: Person
  let ada: Person
  let lea: Person
  let stranger: Person

  const person = async (org: SqlReferenceOrg, user: { id: string; email: string }): Promise<Person> => {
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }) }
  }
  /** Une personne de passage, membre d'acme, et son compte personnel simulé. */
  const member = async (fullName: string, role: "admin" | "member" = "member") => {
    const user: SqlUser = await fx.createUser({ fullName })
    await fx.addMember(o.org.id, user.id, { role, profile: { name: fullName } })
    const label = `Mail ${fullName} ${hex(3)}`
    const id = await fx.createAccount(o.org.id, { ownerKind: "user", ownerUserId: user.id, label })
    return { user, who: await person(o, user), account: { id, label } }
  }
  const draft = (who: Person, account: string) =>
    callFunction(who.db, who.identity, { function: "mail.create_draft", arguments: DRAFT, account }, { origin: ORIGIN })
  const departedIds = async () => (await listDepartedAccounts(ada.db, ada.identity)).map((account) => account.id)
  const stillThere = async (id: string) => (await fx.admin<{ id: string }[]>`select id from platform.accounts where id = ${id}`).length === 1

  beforeAll(async () => {
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${HOSTED}, 'Hosted Crm')`
    o = await fx.buildReferenceOrg()
    outside = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, "mail")
    paul = await person(o, o.people.paul)
    ada = await person(o, o.people.ada)
    lea = await person(o, o.people.lea)
    stranger = await person(outside, outside.people.ada)
  }, 180_000)

  afterAll(async () => {
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      // Les identifiants que la suppression des comptes et des organisations de test a mis en attente chez le tiers.
      await admin`delete from platform.hosted_releases where connector = ${HOSTED}`
      await admin`delete from platform.connectors where name = ${HOSTED}`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  it("should let the administrator list the account of a former member with its shares, remove a share and delete it, never use it", async () => {
    const zoe = await member("Zoé Faure")
    const { account } = zoe
    const support = await setAccountRule(zoe.who.db, zoe.who.identity, { accountId: account.id, subject: { kind: "team", id: o.teams.support }, level: "write" })
    const general = await setAccountRule(zoe.who.db, zoe.who.identity, { accountId: account.id, subject: { kind: "org" }, level: "read" })
    expect(await departedIds()).not.toContain(account.id)
    await removeMember(ada.db, ada.identity, zoe.user.id)

    const listed = (await listDepartedAccounts(ada.db, ada.identity)).find((candidate) => candidate.id === account.id)
    expect(listed).toEqual({
      id: account.id,
      label: account.label,
      connector: "mail",
      status: "active",
      ownerLeft: true,
      shares: [
        { ruleId: support.data.id, subject: { kind: "team", name: "Support" }, level: "write" },
        { ruleId: general.data.id, subject: { kind: "org", name: o.org.name }, level: "read" },
      ],
    })
    // Jamais s'en servir : ni l'appeler, ni le partager ; son niveau ne change pas (la règle d'organisation, lecture).
    expect((await refusal(draft(ada, account.label))).code).toBe("not_enabled")
    expect((await refusal(setAccountRule(ada.db, ada.identity, { accountId: account.id, subject: { kind: "user", id: o.people.lea.id }, level: "read" }))).code).toBe("forbidden")
    expect(await accountLevel(ada.db, ada.identity, account.id)).toBe(1)
    // Ni un membre, ni une autre organisation.
    expect((await refusal(listDepartedAccounts(paul.db, paul.identity))).message).toBe(`Only an administrator of ${o.org.name} can see the accounts of former members.`)
    expect((await refusal(deleteAccount(paul.db, paul.identity, account.id))).message).toBe(`Only an administrator of ${o.org.name} can delete the account of a former member.`)
    expect((await refusal(removeAccountRule(paul.db, paul.identity, support.data.id))).code).toBe("forbidden")
    expect((await refusal(deleteAccount(stranger.db, stranger.identity, account.id))).message).toBe(`Unknown account ${account.id}.`)

    // Retirer un partage : ses règles se lisent, la règle part, le journal des partages le garde, à son nom.
    expect((await listAccountRules(ada.db, ada.identity, account.id)).rules.map((rule) => rule.id)).toEqual([support.data.id])
    await removeAccountRule(ada.db, ada.identity, support.data.id)
    const journal = await fx.admin<{ action: string; actor_user_id: string }[]>`
      select action, actor_user_id from platform.account_share_events where account_id = ${account.id} order by at desc limit 1`
    expect(journal).toEqual([{ action: "removed", actor_user_id: o.people.ada.id }])

    // Supprimer : le compte, ses règles et son journal partent.
    expect(await deleteAccount(ada.db, ada.identity, account.id)).toEqual({ id: account.id, label: account.label })
    const left = await fx.admin<{ accounts: number; rules: number; events: number }[]>`
      select (select count(*)::int from platform.accounts where id = ${account.id}) as accounts,
             (select count(*)::int from platform.access_rules where account_id = ${account.id}) as rules,
             (select count(*)::int from platform.account_share_events where account_id = ${account.id}) as events`
    expect(left).toEqual([{ accounts: 0, rules: 0, events: 0 }])
    expect(await departedIds()).not.toContain(account.id)
    expect((await refusal(deleteAccount(ada.db, ada.identity, account.id))).message).toBe(`Unknown account ${account.id}.`)
  })

  it("should keep a present member's account out of the administrator's reach, delete no team account, and give the account back to its owner who returns", async () => {
    const present = await member("Yan Leroy")
    const rule = await setAccountRule(present.who.db, present.who.identity, { accountId: present.account.id, subject: { kind: "team", id: o.teams.support }, level: "read" })
    expect((await refusal(deleteAccount(ada.db, ada.identity, present.account.id))).message).toBe(`Unknown account ${present.account.id}.`)
    expect((await refusal(removeAccountRule(ada.db, ada.identity, rule.data.id))).code).toBe("not_found")
    expect(await departedIds()).not.toContain(present.account.id)

    const ventes = { label: `Mail Ventes ${hex(3)}` }
    const team = await fx.createAccount(o.org.id, { ownerKind: "team", ownerTeamId: o.teams.ventes, ...ventes })
    expect((await refusal(deleteAccount(ada.db, ada.identity, team))).message).toBe(
      `Account « ${ventes.label} » cannot be deleted: only the personal account of a former member is, by an administrator. Disable it instead.`,
    )

    const back = await member("Alix Morel")
    await removeMember(ada.db, ada.identity, back.user.id)
    expect(await departedIds()).toContain(back.account.id)
    await fx.addMember(o.org.id, back.user.id, { profile: { name: "Alix Morel" } })
    expect(await departedIds()).not.toContain(back.account.id)
    expect((await refusal(deleteAccount(ada.db, ada.identity, back.account.id))).code).toBe("not_found")
    expect((await draft(back.who, back.account.label)).account?.label).toBe(back.account.label)
    expect([await stillThere(present.account.id), await stillThere(team), await stillThere(back.account.id)]).toEqual([true, true, true])
  })

  it("should delete nothing in the base but the personal account of a former member, for an administrator of its organisation", async () => {
    const gone = await member("Noé Petit")
    await removeMember(ada.db, ada.identity, gone.user.id)
    const present = await member("Inès Robin")
    const remove = (who: Person, id: string) => who.db.tx((sql) => sql<{ deleted: boolean }[]>`select platform.delete_departed_account(${id}) as deleted`)
    expect(await remove(paul, gone.account.id)).toEqual([{ deleted: false }])
    expect(await remove(lea, gone.account.id)).toEqual([{ deleted: false }])
    expect(await remove(stranger, gone.account.id)).toEqual([{ deleted: false }])
    expect(await remove(ada, present.account.id)).toEqual([{ deleted: false }])
    expect([await stillThere(gone.account.id), await stillThere(present.account.id)]).toEqual([true, true])
    expect(await remove(ada, gone.account.id)).toEqual([{ deleted: true }])
    expect(await stillThere(gone.account.id)).toBe(false)
  })

  it("should let the platform team under a current access list, unshare and delete the account of a former member, never under a revoked one", async () => {
    const deleteInBase = (who: Person, id: string) => who.db.tx((sql) => sql<{ deleted: boolean }[]>`select platform.delete_departed_account(${id}) as deleted`)
    // L'une entre par l'accès seul, sans être membre ; l'autre est membre simple, avec un accès en cours.
    const outsiderUser = await fx.createUser({ fullName: "Sam Plateforme" })
    const insider = await member("Théo Plateforme")
    for (const user of [outsiderUser, insider.user]) {
      await fx.makeStaff(user.id)
      await fx.grantPlatformAccess(o.org.id, user.id, user.id)
    }
    const outsider = await person(o, outsiderUser)
    const staff = await person(o, insider.user)
    expect([outsider.identity.viaGrant, staff.identity.viaGrant, staff.identity.hasOpenGrant]).toEqual([true, false, true])
    const [first, second, third] = [await member("Max Bernard"), await member("Eva Simon"), await member("Lina Perrin")]
    const rule = await setAccountRule(first.who.db, first.who.identity, { accountId: first.account.id, subject: { kind: "team", id: o.teams.support }, level: "read" })
    for (const gone of [first, second, third]) await removeMember(ada.db, ada.identity, gone.user.id)

    // Le service, sous l'accès en cours : la liste, le retrait d'un partage, la suppression.
    expect((await listDepartedAccounts(staff.db, staff.identity)).map((account) => account.id)).toEqual(expect.arrayContaining([first.account.id, second.account.id]))
    await removeAccountRule(staff.db, staff.identity, rule.data.id)
    expect(await deleteAccount(staff.db, staff.identity, first.account.id)).toEqual({ id: first.account.id, label: first.account.label })
    // La base, sous l'accès en cours, sans ligne de membre.
    expect(await deleteInBase(outsider, second.account.id)).toEqual([{ deleted: true }])
    expect([await stillThere(first.account.id), await stillThere(second.account.id)]).toEqual([false, false])

    // L'accès révoqué : membre simple, il est refusé par le service et par la base ; sans ligne de membre, il n'entre plus.
    await fx.admin`update platform.platform_grants set revoked_at = now() where org_id = ${o.org.id} and user_id in ${fx.admin([outsiderUser.id, insider.user.id])} and revoked_at is null`
    const revoked = await person(o, insider.user)
    expect(revoked.identity.hasOpenGrant).toBe(false)
    expect((await refusal(listDepartedAccounts(revoked.db, revoked.identity))).message).toBe(`Only an administrator of ${o.org.name} can see the accounts of former members.`)
    // Un compte qu'il ne voit pas (niveau 0, aucun partage) : introuvable, comme pour tout membre simple.
    expect((await refusal(deleteAccount(revoked.db, revoked.identity, third.account.id))).message).toBe(`Unknown account ${third.account.id}.`)
    expect(await deleteInBase(revoked, third.account.id)).toEqual([{ deleted: false }])
    expect(await deleteInBase(outsider, third.account.id)).toEqual([{ deleted: false }])
    expect((await refusal(resolveIdentity(outsider.db, o.host, { userId: outsiderUser.id, email: outsiderUser.email }))).code).toBe("not_member")
    expect(await stillThere(third.account.id)).toBe(true)
  })

  it("should let a manage rule posed before the departure neither probe, set the secret, rename, disable nor share the account", async () => {
    const owner = await member("Rose Lemaire", "admin")
    await setAccountRule(owner.who.db, owner.who.identity, { accountId: owner.account.id, subject: { kind: "user", id: o.people.lea.id }, level: "manage" })
    const renamed = `${owner.account.label} bis`
    const rename = (label: string) => updateAccount(lea.db, lea.identity, { account_id: owner.account.id, input: { label } })
    expect((await rename(renamed)).label).toBe(renamed)
    await removeMember(ada.db, ada.identity, owner.user.id)

    const refused = (gesture: string) =>
      `${gesture} « ${renamed} » is not possible: it is the personal account of a former member, which nobody uses any more. An administrator deletes it or removes its shares.`
    const byLea = { account_id: owner.account.id }
    const refusals = [
      await refusal(probeAccount(lea.db, lea.identity, byLea, { origin: ORIGIN })),
      await refusal(setAccountSecret(lea.db, lea.identity, { ...byLea, input: { secret: { api_key: "k" } } })),
      await refusal(rename(`${renamed} ter`)),
      await refusal(disableAccount(lea.db, lea.identity, byLea)),
      await refusal(setAccountRule(lea.db, lea.identity, { accountId: owner.account.id, subject: { kind: "team", id: o.teams.support }, level: "read" })),
    ]
    expect(refusals.map((error) => [error.code, error.message])).toEqual([
      ["forbidden", refused("Probing")],
      ["forbidden", refused("Setting the secret of")],
      ["forbidden", refused("Changing")],
      ["forbidden", refused("Disabling")],
      ["forbidden", refused("Sharing")],
    ])
    const [{ rules }] = await fx.admin<{ rules: number }[]>`select count(*)::int as rules from platform.access_rules where account_id = ${owner.account.id}`
    expect(rules).toBe(1)
    // Son niveau ne change pas : la règle reste, elle ne sert plus.
    expect(await accountLevel(lea.db, lea.identity, owner.account.id)).toBe(4)
    const [row] = await fx.admin<{ label: string; status: string }[]>`select label, status from platform.accounts where id = ${owner.account.id}`
    expect(row).toEqual({ label: renamed, status: "active" })
  })

  it("should delete the linked account of a former member whose seat is already free, its identifier left to delete at the third party", async () => {
    const lou = await member("Lou Garnier")
    const linkedId = `l${hex(6)}`
    await fx.admin`insert into platform.connector_seats (org_id, connector, user_id, assigned_by) values (${o.org.id}, ${HOSTED}, ${lou.user.id}, ${o.people.ada.id})`
    const [{ id }] = await fx.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${HOSTED}, 'user', ${lou.user.id}, ${`Crm ${hex(3)}`}, 'reel', 'active', ${linkedId}) returning id`
    const seats = async () =>
      (await fx.admin<{ n: number }[]>`select count(*)::int as n from platform.connector_seats where org_id = ${o.org.id} and user_id = ${lou.user.id}`)[0].n
    const carried = async () => (await fx.admin<{ n: number }[]>`select count(*)::int as n from platform.accounts where connector = ${HOSTED} and linked_id = ${linkedId}`)[0].n
    const queued = async () => await fx.admin<{ reason: string }[]>`select reason from platform.hosted_releases where connector = ${HOSTED} and linked_id = ${linkedId}`
    expect(await seats()).toBe(1)

    await removeMember(ada.db, ada.identity, lou.user.id)
    expect(await seats()).toBe(0)
    expect(await departedIds()).toContain(id)
    expect(await deleteAccount(ada.db, ada.identity, id)).toMatchObject({ id })

    expect([await stillThere(id), await seats(), await carried()]).toEqual([false, 0, 0])
    expect(await queued()).toHaveLength(1)
  })

  it("should serialize the deletion and the return of a member", async () => {
    const key = (user: SqlUser) => `${o.org.id}:${user.id}`
    const back = await member("Jade Roux")
    await removeMember(ada.db, ada.identity, back.user.id)

    // Le retour d'abord : la suppression attend sa fin, puis le voit, et ne supprime rien.
    const entered = deferred()
    const release = deferred()
    const entry = fx.admin.begin(async (tx) => {
      await tx`insert into platform.members (org_id, user_id, role, profile, email, name)
               values (${o.org.id}, ${back.user.id}, 'member', ${tx.json({ name: "Jade Roux" })}, ${back.user.email}, 'Jade Roux')`
      entered.resolve()
      await release.promise
    })
    await entered.promise
    // La transaction ouverte se ferme quoi qu'il arrive : un échec ne laisse rien pendre.
    let held = 0
    let waited = false
    let deletion: Promise<PlatformError> | null = null
    try {
      held = (await advisoryLocks(fx.admin, MEMBER_ENTRY_LOCK, key(back.user))).held
      deletion = refusal(deleteAccount(ada.db, ada.identity, back.account.id))
      waited = await waitsForAdvisoryLock(fx.admin, MEMBER_ENTRY_LOCK, key(back.user))
    } finally {
      release.resolve()
      await entry
    }
    expect([held, waited]).toEqual([1, true])
    expect((await deletion)?.message).toBe(`The owner of « ${back.account.label} » is a member again: only they manage it.`)
    expect(await stillThere(back.account.id)).toBe(true)

    // La suppression d'abord : le retour attend sa fin ; le compte est parti, la personne revient sans lui.
    const gone = await member("Hugo Faure")
    await removeMember(ada.db, ada.identity, gone.user.id)
    const deleted = deferred()
    const commit = deferred()
    const removal = ada.db.tx(async (sql) => {
      const [row] = await sql<{ deleted: boolean }[]>`select platform.delete_departed_account(${gone.account.id}) as deleted`
      deleted.resolve()
      await commit.promise
      return row.deleted
    })
    await deleted.promise
    let blocked = false
    let returning: Promise<void> = Promise.resolve()
    try {
      returning = fx.addMember(o.org.id, gone.user.id, { profile: { name: "Hugo Faure" } })
      blocked = await waitsForAdvisoryLock(fx.admin, MEMBER_ENTRY_LOCK, key(gone.user))
    } finally {
      commit.resolve()
    }
    expect(await removal).toBe(true)
    await returning
    expect(blocked).toBe(true)
    expect(await stillThere(gone.account.id)).toBe(false)
    expect(await departedIds()).not.toContain(gone.account.id)
  })
})
