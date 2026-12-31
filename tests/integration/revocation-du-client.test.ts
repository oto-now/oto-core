// @vitest-environment node
// Une révocation faite par le client tient (`docs/conception/acces-de-l-equipe-plateforme.md` § Une révocation du client
// tient ; migration 20261231130000), sur une vraie base : elle bloque toute ouverture, par toutes les voies, pour toute
// l'équipe plateforme ; seul un administrateur du client la lève, ou l'outillage sur sa demande écrite.
import { randomUUID } from "crypto"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { allowAccess, markOwnOrg, openAccess } from "../../packages/plateforme/cli/platform-access.mjs"
import { addAdmin } from "../../packages/plateforme/server/admin/first-admin"
import { grantAccess, revokeAccess } from "../../packages/plateforme/server/admin/grants"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { allowPlatformAccess, listPlatformAccess, removeMember, revokePlatformAccess, updateMember } from "../../packages/plateforme/server/members"
import { asCaller, codeOf, portable, seedWithAdmin, sqlConfigured, testAdminSql, type SeededData, type SeededOrg, type SeededPerson } from "../helpers/sql"

const BLOCKED = { code: "forbidden", details: { reason: "access_blocked" } }

describe.skipIf(!sqlConfigured)(portable("a revocation by the client holds"), { timeout: 60_000 }, () => {
  let seed: SeededData
  let org: SeededOrg
  let chief: SeededPerson
  let staff: SeededPerson
  let colleague: SeededPerson

  beforeAll(async () => {
    seed = seedWithAdmin()
    chief = seed.person()
    staff = seed.person()
    colleague = seed.person()
    for (const person of [staff, colleague]) await seed.admin`insert into platform.platform_staff (user_id, email, name) values (${person.id}, ${person.email}, 'Équipe')`
  })
  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    org = await seed.createOrg()
    await seed.addMember(org.id, chief, "admin")
  })
  afterAll(async () => {
    await seed.admin`delete from platform.admin_journal where user_id in ${seed.admin([staff.id, colleague.id])}`
    await seed.cleanup()
  })

  const dbOf = (person: SeededPerson) => asCaller(person.id, person.email)
  const identityOf = (person: SeededPerson, at = org): Promise<Identity> => resolveIdentity(dbOf(person), at.host, { email: person.email })
  const grant = async (person: SeededPerson, at = org): Promise<string> => {
    const [row] = await seed.admin<{ id: string }[]>`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${at.id}, ${person.id}, ${person.id}, 'essai') returning id`
    return row.id
  }
  const revoke = async (by: SeededPerson, id: string) => revokePlatformAccess(dbOf(by), await identityOf(by), id)
  const blocked = async (at = org) => (await seed.admin`select 1 from platform.platform_access_blocks where org_id = ${at.id} and lifted_at is null`).length === 1
  const open = async (person: SeededPerson) => (await seed.admin`select 1 from platform.platform_grants where org_id = ${org.id} and user_id = ${person.id} and revoked_at is null`).length
  const direct = (by: SeededPerson, to: SeededPerson) => codeOf(dbOf(by).tx((sql) => sql`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${org.id}, ${to.id}, ${by.id}, 'essai')`))
  const request = { email: "", org: "", reason: "essai", by: "" }

  it("should refuse a colleague who keeps an administrator seat to open an access again, for anyone, by any way", async () => {
    await seed.addMember(org.id, staff, "admin")
    await revoke(chief, await grant(staff))
    expect(await blocked()).toBe(true)
    const seated = await identityOf(staff)
    for (const person of [staff, colleague]) {
      await expect(grantAccess(dbOf(staff), seated, { email: person.email, reason: "essai" })).rejects.toMatchObject(BLOCKED)
      expect(await codeOf(dbOf(staff).tx((sql) => sql`select * from platform.open_platform_access(${org.id}, ${person.id}, 'essai')`))).toBe("42501")
      expect(await direct(staff, person)).toBe("42501")
      await expect(openAccess(seed.admin, { ...request, org: org.slug, email: person.email, by: staff.email, apply: true })).rejects.toThrow("a mis fin à un accès")
      expect(await open(person)).toBe(0)
    }
  })

  it("should close the access with the seat or the administrator role, and let the person in no more", async () => {
    await seed.addMember(org.id, staff, "admin")
    await grant(staff)
    await removeMember(dbOf(chief), await identityOf(chief), staff.id)
    await expect(identityOf(staff)).rejects.toMatchObject({ code: "not_member" })
    expect([await open(staff), await blocked()]).toEqual([0, true])

    org = await seed.createOrg()
    await seed.addMember(org.id, chief, "admin")
    await seed.addMember(org.id, staff, "admin")
    await grant(staff)
    await updateMember(dbOf(chief), await identityOf(chief), staff.id, { role: "member" })
    const [judged] = await dbOf(staff).tx((sql) => sql`select platform.is_org_admin(${org.id}) as admin`)
    expect([judged, await open(staff), await blocked()]).toEqual([{ admin: false }, 0, true])
  })

  it("should block when the client removes or demotes someone of the team, present or past, who has no access in progress", async () => {
    const former = seed.person()
    await seed.admin`insert into platform.platform_staff (user_id, email, name) values (${former.id}, ${former.email}, 'Ancien')`
    await seed.admin`delete from platform.platform_staff where user_id = ${former.id}`
    const gestures: [SeededPerson, (identity: Identity) => Promise<unknown>][] = [
      [staff, (identity) => removeMember(dbOf(chief), identity, staff.id)],
      [former, (identity) => removeMember(dbOf(chief), identity, former.id)],
      [staff, (identity) => updateMember(dbOf(chief), identity, staff.id, { role: "member" })],
    ]
    for (const [person, gesture] of gestures) {
      org = await seed.createOrg()
      for (const seated of [chief, person, colleague]) await seed.addMember(org.id, seated, "admin")
      await gesture(await identityOf(chief))
      expect(await blocked()).toBe(true)
      expect(await direct(colleague, staff)).toBe("42501")
      await expect(grantAccess(dbOf(colleague), await identityOf(colleague), { email: staff.email, reason: "essai" })).rejects.toMatchObject(BLOCKED)
    }
  })

  it("should block nothing when the client removes someone else, or when the team removes its own", async () => {
    const member = seed.person()
    await seed.addMember(org.id, member, "admin")
    for (const seated of [staff, colleague]) await seed.addMember(org.id, seated, "admin")
    await removeMember(dbOf(chief), await identityOf(chief), member.id)
    await removeMember(dbOf(staff), await identityOf(staff), colleague.id)
    await removeMember(dbOf(staff), await identityOf(staff), staff.id)
    expect(await blocked()).toBe(false)
  })

  it("should replace a block taken over by the migration by the client's new decision, and keep any other", async () => {
    await seed.addMember(org.id, staff, "admin")
    await seed.admin`insert into platform.platform_access_blocks (org_id, blocked_at, blocked_by, origin) values (${org.id}, now() - interval '9 days', ${colleague.id}, 'history')`
    await removeMember(dbOf(chief), await identityOf(chief), staff.id)
    const read = () => seed.admin`select blocked_by, origin, blocked_at > now() - interval '1 day' as recent from platform.platform_access_blocks where org_id = ${org.id}`
    expect(await read()).toEqual([{ blocked_by: chief.id, origin: "seat", recent: true }])
    const other = seed.person()
    await seed.addMember(org.id, other, "admin")
    await seed.addMember(org.id, staff, "admin")
    await removeMember(dbOf(other), await identityOf(other), staff.id)
    expect(await read()).toEqual([{ blocked_by: chief.id, origin: "seat", recent: true }])
  })

  it("should let only an administrator of the client allow the team again, and open nothing by itself", async () => {
    const former = seed.person()
    await seed.admin`insert into platform.platform_staff (user_id, email, name) values (${former.id}, ${former.email}, 'Ancien')`
    await seed.admin`delete from platform.platform_staff where user_id = ${former.id}`
    const member = seed.person()
    await seed.addMember(org.id, member)
    for (const person of [staff, former]) await seed.addMember(org.id, person, "admin")
    await revoke(chief, await grant(colleague))
    for (const person of [staff, former, member]) {
      await expect(allowPlatformAccess(dbOf(person), await identityOf(person))).rejects.toMatchObject({ code: "forbidden" })
      expect(await codeOf(dbOf(person).tx((sql) => sql`select platform.allow_platform_access(${org.id})`))).toBe("42501")
    }
    const elsewhere = await seed.createOrg()
    const other = seed.person()
    await seed.addMember(elsewhere.id, other, "admin")
    expect(await codeOf(dbOf(other).tx((sql) => sql`select platform.allow_platform_access(${org.id})`))).toBe("42501")
    expect(await dbOf(other).tx((sql) => sql`select id from platform.platform_access_blocks where org_id = ${org.id}`)).toEqual([])
    expect(await codeOf(dbOf(chief).tx((sql) => sql`update platform.platform_access_blocks set lifted_at = now() where org_id = ${org.id}`))).toBe("42501")
    expect(await blocked()).toBe(true)

    expect((await allowPlatformAccess(dbOf(chief), await identityOf(chief))).data).toEqual({ allowed: true })
    expect([await blocked(), await open(colleague)]).toEqual([false, 0])
    expect(await seed.admin`select blocked_by, lifted_by, lifted_at is not null as lifted from platform.platform_access_blocks where org_id = ${org.id}`).toEqual([{ blocked_by: chief.id, lifted_by: chief.id, lifted: true }])
    await grantAccess(dbOf(staff), await identityOf(staff), { email: colleague.email, reason: "essai" })
    expect(await open(colleague)).toBe(1)
  })

  it("should tell the client what is blocked and what stays open, and keep the other accesses until their end, not renewed", async () => {
    await grant(colleague)
    await revoke(chief, await grant(staff))
    const overview = await listPlatformAccess(dbOf(chief), await identityOf(chief))
    expect(overview).toMatchObject({ decides: true, block: { since: expect.any(String), byName: expect.any(String) } })
    expect(overview.accesses.filter((access) => access.open)).toHaveLength(1)
    const inside = await identityOf(colleague)
    expect((await listPlatformAccess(dbOf(colleague), inside)).decides).toBe(false)
    await expect(grantAccess(dbOf(colleague), inside, { email: colleague.email, reason: "essai" })).rejects.toMatchObject(BLOCKED)
    expect(await open(colleague)).toBe(1)
  })

  it("should list every ended access, beyond the last five, to the client only, never to an administrator of another organisation", async () => {
    for (let week = 1; week <= 8; week += 1) {
      await seed.admin`
        insert into platform.platform_grants (org_id, user_id, granted_by, reason, granted_at, expires_at, revoked_at)
        values (${org.id}, ${staff.id}, ${staff.id}, ${`essai ${week}`}, now() - make_interval(weeks => ${week + 1}), now() - make_interval(weeks => ${week}),
                ${week === 1 ? null : seed.admin`now() - make_interval(weeks => ${week})`})`
    }
    const { accesses } = await listPlatformAccess(dbOf(chief), await identityOf(chief))
    expect(accesses.map((access) => [access.open, access.reason])).toEqual(Array.from({ length: 8 }, (_, index) => [false, `essai ${index + 1}`]))

    const elsewhere = await seed.createOrg()
    const other = seed.person()
    await seed.addMember(elsewhere.id, other, "admin")
    expect((await listPlatformAccess(dbOf(other), await identityOf(other, elsewhere))).accesses).toEqual([])
    expect(await dbOf(other).tx((sql) => sql`select id from platform.platform_grants where org_id = ${org.id}`)).toEqual([])
    await expect(identityOf(other)).rejects.toMatchObject({ code: "not_member" })
  })

  it("should block nothing when an access ends, is renewed, or is closed by the team, and never in an organisation of the team", async () => {
    await grant(staff)
    await grantAccess(dbOf(staff), await identityOf(staff), { email: staff.email, reason: "essai" })
    await revokeAccess(dbOf(staff), await identityOf(staff), { org: org.slug, email: staff.email, confirm: true })
    await seed.admin`insert into platform.platform_grants (org_id, user_id, granted_by, reason, expires_at) values (${org.id}, ${staff.id}, ${staff.id}, 'essai', now() - interval '1 second')`
    expect(await blocked()).toBe(false)
    await openAccess(seed.admin, { ...request, org: org.slug, email: staff.email, by: staff.email, apply: true })
    expect([await blocked(), await open(staff)]).toEqual([false, 1])

    const own = await seed.createOrg()
    await seed.addMember(own.id, chief, "admin")
    await markOwnOrg(seed.admin, { org: own.slug, by: staff.email, apply: true })
    await revokePlatformAccess(dbOf(chief), await identityOf(chief, own), await grant(staff, own))
    expect(await blocked(own)).toBe(false)

    // Marquée après une révocation : le blocage déjà posé se lève.
    await revoke(chief, (await seed.admin<{ id: string }[]>`select id from platform.platform_grants where org_id = ${org.id} and user_id = ${staff.id} and revoked_at is null`)[0].id)
    expect(await blocked()).toBe(true)
    const mark = { org: org.slug, by: staff.email }
    expect(await markOwnOrg(seed.admin, { ...mark, apply: false })).toMatch(/blocage y est en cours depuis le \d{4}-\d\d-\d\d, et elle a un administrateur étranger à l'équipe/)
    await expect(markOwnOrg(seed.admin, { ...mark, apply: true })).rejects.toThrow("--lift-block")
    expect(await blocked()).toBe(true)
    expect(await seed.admin`select 1 from platform.platform_orgs where org_id = ${org.id}`).toEqual([])
    expect(await markOwnOrg(seed.admin, { ...mark, apply: true, "lift-block": true })).toContain("son blocage est levé")
    expect(await blocked()).toBe(false)
    expect(await seed.admin`select args from platform.admin_journal where org_id = ${org.id} and op = 'own_org'`).toEqual([{ args: { lifted_block: true } }])
  })

  it("should refuse the team a first administrator while blocked, who would allow it again for the team", async () => {
    await grant(colleague)
    await revoke(chief, await grant(staff))
    await seed.admin`delete from platform.members where org_id = ${org.id} and user_id = ${chief.id}`
    await expect(addAdmin(dbOf(colleague), await identityOf(colleague), { admin_email: "nouveau@example.invalid" }, { origin: "https://admin.example.invalid" })).rejects.toMatchObject(BLOCKED)
    expect(await codeOf(dbOf(colleague).tx((sql) => sql`insert into platform.invitations (org_id, email, role, invited_by) values (${org.id}, 'nouveau@example.invalid', 'admin', ${colleague.id})`))).toBe("42501")
  })

  it("should lift the block by the tooling only on a written request, traced, opening nothing", async () => {
    await revoke(chief, await grant(staff))
    const allow = { org: org.slug, by: staff.email }
    // Un administrateur du client est en place : à lui de le faire.
    for (const apply of [false, true]) await expect(allowAccess(seed.admin, { ...allow, request: "courriel du 3 janvier", apply })).rejects.toThrow("c'est à lui d'autoriser")
    expect(await blocked()).toBe(true)
    await seed.admin`delete from platform.members where org_id = ${org.id} and user_id = ${chief.id}`
    await seed.addMember(org.id, colleague, "admin")
    await expect(allowAccess(seed.admin, { ...allow, request: " ", apply: true })).rejects.toThrow("demande écrite")
    expect(await allowAccess(seed.admin, { ...allow, request: "courriel du 3 janvier", apply: false })).toContain("rien n'est écrit")
    expect(await blocked()).toBe(true)
    expect(await allowAccess(seed.admin, { ...allow, request: "courriel du 3 janvier", apply: true })).toContain("aucun accès n'est ouvert")
    expect([await blocked(), await open(staff)]).toEqual([false, 0])
    expect(await seed.admin`select op, args from platform.admin_journal where org_id = ${org.id} and op = 'allow'`).toEqual([{ op: "allow", args: { request: "courriel du 3 janvier" } }])
  })

  it("should close without blocking when nobody is the author, and let an organisation or a person be deleted", async () => {
    const id = await grant(staff)
    await seed.admin`update platform.platform_grants set revoked_at = now() where id = ${id}`
    expect(await blocked()).toBe(false)
    await seed.addMember(org.id, staff, "admin")
    await grant(staff)
    await seed.admin`delete from platform.members where org_id = ${org.id} and user_id = ${staff.id}`
    expect([await open(staff), await blocked()]).toEqual([0, false])

    const leaving = seed.person()
    await seed.addMember(org.id, leaving, "admin")
    await revoke(leaving, await grant(staff))
    await seed.admin`select platform.forget_user(${leaving.id})`
    expect(await seed.admin`select blocked_by, lifted_at from platform.platform_access_blocks where org_id = ${org.id}`).toEqual([{ blocked_by: null, lifted_at: null }])

    const gone = await seed.createOrg()
    await seed.addMember(gone.id, chief, "admin")
    await seed.addMember(gone.id, staff, "admin")
    await grant(staff, gone)
    await asCaller(chief.id, chief.email).tx((sql) => sql`select 1`)
    await seed.admin.begin(async (tx) => {
      // L'auteur est connu : la fermeture en cascade ne doit pas écrire un blocage dans une organisation qui part.
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: chief.id })}, true)`
      await tx`delete from platform.orgs where id = ${gone.id}`
    })
    expect(await seed.admin`select id from platform.orgs where id = ${gone.id}`).toEqual([])
  })

  it.each(["access", "seat"])("should make an opening wait for a revocation in progress (%s), then refuse it", async (origin) => {
    for (const seated of [staff, colleague]) await seed.addMember(org.id, seated, "admin")
    const id = origin === "access" ? await grant(colleague) : null
    const other = testAdminSql()
    try {
      let opening: Promise<string | null> = Promise.resolve(null)
      let settled = false
      await dbOf(chief).tx(async (sql) => {
        if (id) await sql`update platform.platform_grants set revoked_at = now(), revoked_by = ${chief.id} where id = ${id}`
        else await sql`delete from platform.members where org_id = ${org.id} and user_id = ${colleague.id}`
        opening = codeOf(other`insert into platform.platform_grants (id, org_id, user_id, granted_by, reason) values (${randomUUID()}, ${org.id}, ${staff.id}, ${staff.id}, 'essai')`).finally(() => { settled = true })
        await new Promise((resolve) => setTimeout(resolve, 400))
        expect(settled).toBe(false)
      })
      expect(await opening).toBe("42501")
      expect(await open(staff)).toBe(0)
    } finally {
      await other.end({ timeout: 5 })
    }
  })
})
