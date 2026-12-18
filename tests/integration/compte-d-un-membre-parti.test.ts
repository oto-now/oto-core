// @vitest-environment node
// Le compte personnel d'un membre parti sur une vraie base (décidé par Alexis le 15/12/2026 ; `droits-d-acces.md`
// § Partage d'un compte de connecteur, Départ) : l'administrateur le voit avec ses partages, en retire un (journalisé) et
// le supprime, sans jamais s'en servir (ni l'appeler, ni le partager) ; un membre présent garde son compte hors de sa
// portée (`not_found`), un compte d'équipe ne se supprime pas, la personne revenue retrouve le sien ; la fonction de la
// base (`platform.delete_departed_account`) ne supprime que ce cas, quel que soit l'appelant. `mail` simulé : aucun réseau.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { accountLevel } from "../../packages/plateforme/server/access"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { deleteAccount, listDepartedAccounts } from "../../packages/plateforme/server/connectors/departed-accounts"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { removeMember } from "../../packages/plateforme/server/members"
import { listAccountRules, removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const VERSION = "20261218013706"
const pending = (await pendingMigrations()).includes(VERSION)
const ORIGIN = "https://acme.test"
const DRAFT = { to: "sophie@valbrune.test", subject: "Votre rendez-vous", body: "Bonjour Sophie, …" }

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
  const member = async (fullName: string) => {
    const user: SqlUser = await fx.createUser({ fullName })
    await fx.addMember(o.org.id, user.id, { profile: { name: fullName } })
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
})
