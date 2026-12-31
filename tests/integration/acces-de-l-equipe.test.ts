// @vitest-environment node
// L'accès de l'équipe plateforme à une organisation (`docs/conception/acces-de-l-equipe-plateforme.md` ; migration
// 20261229101500), sur une vraie base : il prend fin seul, jugé à chaque appel ; il se renouvelle et se rouvre avec un
// motif ; il ne se change pas en place permanente ; il n'ouvre aucun compte Google du client, par aucun chemin
// (assistant, écran, administration, tâche différée) ; et le journal d'administration ne se lit que de l'équipe.
import { randomUUID } from "crypto"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as library from "@otomata_tech/connectors"
import { countAccesses, dateAccesses, leaveStaff, markOwnOrg, openAccess } from "../../packages/plateforme/cli/platform-access.mjs"
import { accountLevel } from "../../packages/plateforme/server/access"
import { addAdmin } from "../../packages/plateforme/server/admin/first-admin"
import { grantAccess } from "../../packages/plateforme/server/admin/grants"
import { listAdminLog } from "../../packages/plateforme/server/admin/journal"
import { createOrg } from "../../packages/plateforme/server/admin/orgs"
import { createAccount, listOrgAccounts, managedAccount } from "../../packages/plateforme/server/connectors/accounts"
import { resolveAccount } from "../../packages/plateforme/server/connectors/resolution"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { identityInOrg, resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { registerInvitation } from "../../packages/plateforme/server/invitations"
import { memberList } from "../../packages/plateforme/server/member-functions"
import { listMembers, listPlatformAccess, removeMember, revokePlatformAccess, updateMember } from "../../packages/plateforme/server/members"
import { setAccountRule } from "../../packages/plateforme/server/rules"
import { asCaller, codeOf, portable, seedWithAdmin, sqlConfigured, type SeededData, type SeededOrg, type SeededPerson } from "../helpers/sql"
import "../helpers/mail-simule"

const FORBIDDEN = { code: "forbidden", details: { reason: "closed_to_platform_team" } }
const STAFF_INVITE = { code: "forbidden", details: { reason: "staff_invite" } }
const STAFF_SEAT = { code: "forbidden", details: { reason: "staff_seat" } }

describe.skipIf(!sqlConfigured)(portable("the platform team's access to an organisation"), { timeout: 60_000 }, () => {
  let seed: SeededData
  let org: SeededOrg
  let chief: SeededPerson
  let member: SeededPerson
  let staff: SeededPerson
  let colleague: SeededPerson
  const privateKeys: string[] = []

  beforeAll(async () => {
    seed = seedWithAdmin()
    chief = seed.person()
    member = seed.person()
    staff = seed.person()
    colleague = seed.person()
    await seed.admin`insert into platform.connectors (name, label) values ('gmail', 'Gmail'), ('mail', 'Mail') on conflict do nothing`
    for (const person of [staff, colleague]) await seed.admin`insert into platform.platform_staff (user_id, email, name) values (${person.id}, ${person.email}, 'Staff')`
  })

  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    org = await seed.createOrg()
    await seed.addMember(org.id, chief, "admin")
    await seed.addMember(org.id, member)
  })

  afterAll(async () => {
    const people = [staff.id, colleague.id]
    await seed.admin`delete from platform.admin_journal where user_id in ${seed.admin(people)}`
    await seed.admin`delete from platform.platform_staff where user_id in ${seed.admin(people)}`
    await seed.admin`delete from platform.former_platform_staff where user_id in ${seed.admin(people)}`
    await seed.admin`delete from platform.accounts where connector in ${seed.admin(privateKeys)}`
    await seed.admin`delete from platform.connectors where name in ${seed.admin(privateKeys)}`
    await seed.cleanup()
  })

  const dbOf = (person: SeededPerson) => asCaller(person.id, person.email)
  const identityOf = (person: SeededPerson, at = org): Promise<Identity> =>
    resolveIdentity(dbOf(person), at.host, { email: person.email })
  /** Un accès semé ; `expires` : l'expression SQL de sa fin, `null` pour un accès d'avant les échéances. */
  const grant = (person: SeededPerson, expires: "past" | "future" | null = "future") => seed.admin`
    insert into platform.platform_grants (org_id, user_id, granted_by, reason, expires_at)
    values (${org.id}, ${person.id}, ${person.id}, 'essai', ${expires === null ? null : expires === "past" ? seed.admin`now() - interval '1 second'` : seed.admin`now() + interval '1 day'`})`

  describe("an access ends by itself (C)", () => {
    it("should refuse an access that has ended, in the service and in every function of the base, and keep one not dated yet", async () => {
      await grant(staff, "past")
      await expect(identityOf(staff)).rejects.toMatchObject({ code: "not_member" })
      const [judged] = await dbOf(staff).tx((sql) => sql`select platform.is_org_admin(${org.id}) as admin, exists (select 1 from platform.member_orgs() o where o = ${org.id}) as member`)
      expect(judged).toEqual({ admin: false, member: false })
      await grant(colleague, null)
      expect(await identityOf(colleague)).toMatchObject({ viaGrant: true, hasOpenGrant: true })
    })

    it("should end it between two calls, without any gesture", async () => {
      await grant(staff)
      expect((await identityOf(staff)).hasOpenGrant).toBe(true)
      await seed.admin`update platform.platform_grants set expires_at = now() - interval '1 second' where org_id = ${org.id}`
      await expect(identityOf(staff)).rejects.toMatchObject({ code: "not_member" })
    })

    it("should hide the gestures of a colleague on the pages of the client, in the admin journal, once it has ended", async () => {
      await grant(staff)
      const page = `page_${randomUUID().slice(0, 8)}`
      const [root] = await seed.admin<{ id: string }[]>`insert into platform.nodes (org_id, parent_id, path, title, summary, owner_kind) values (${org.id}, null, 'guide', 'Guide', 'Racine.', 'org') returning id`
      await seed.admin`
        insert into platform.nodes (org_id, parent_id, path, title, summary, owner_kind, created_at)
        values (${org.id}, ${root.id}, ${page}, 'Page', 'R.', 'org', now() - interval '1 hour')`
      await seed.admin`insert into platform.admin_journal (org_id, user_id, method, tool, op, target, ctx, args)
        values (${org.id}, ${colleague.id}, 'tools/call', 'admin_node', 'write', ${page}, '7K3Q-M2XA', ${seed.admin.json({ org: org.slug, path: page, text: "MOTDUCLIENT" })})`
      const read = async () => (await listAdminLog(dbOf(staff), { userId: staff.id, email: staff.email }, { orgId: org.id, days: 1, code: "7K3Q-M2XA", opsOf: () => ["write"] })).entries
      const [open] = await read()
      expect(open).toMatchObject({ org: org.slug, target: page })
      expect(JSON.stringify(open)).toContain("MOTDUCLIENT")
      await seed.admin`update platform.platform_grants set expires_at = now() - interval '1 second' where org_id = ${org.id}`
      const [ended] = await read()
      expect(ended).toMatchObject({ org: null, target: null, args: null, hidden: true })
      for (const word of ["MOTDUCLIENT", page, org.slug]) expect(JSON.stringify(ended)).not.toContain(word)
    })

    it("should not let a session write the end of an access", async () => {
      await grant(staff)
      expect(await codeOf(dbOf(staff).tx((sql) => sql`update platform.platform_grants set expires_at = now() + interval '1 year' where org_id = ${org.id}`))).toBe("42501")
    })
  })

  describe("opening and reopening (B, E)", () => {
    it("should need a reason, open for 7 days, and renew by a new dated line", async () => {
      await grant(staff)
      const identity = await identityOf(staff)
      for (const reason of [undefined, "", "   "]) await expect(grantAccess(dbOf(staff), identity, { email: staff.email, reason })).rejects.toMatchObject({ code: "invalid_arguments" })
      const renewed = await grantAccess(dbOf(staff), identity, { email: staff.email, reason: "Demande du client" })
      expect(renewed.renewed).toBe(true)
      expect(Date.parse(renewed.expiresAt) - Date.parse(renewed.grantedAt)).toBe(7 * 24 * 3600 * 1000)
      const lines = await seed.admin`select reason, revoked_at is null as open from platform.platform_grants where org_id = ${org.id} order by granted_at`
      expect(lines).toEqual([{ reason: "essai", open: false }, { reason: "Demande du client", open: true }])
      expect((await identityOf(staff)).hasOpenGrant).toBe(true)
    })

    it("should not let whoever has no access in progress reopen one from the application", async () => {
      await grant(staff, "past")
      expect(await codeOf(dbOf(staff).tx((sql) => sql`select * from platform.open_platform_access(${org.id}, ${staff.id}, 'motif')`))).toBe("42501")
    })

    it("should reopen an ended access by the host's command, with its reason, nothing written without --yes", async () => {
      await grant(staff, "past")
      const request = { org: org.slug, email: staff.email, reason: "Panne signalée par le client", by: colleague.email }
      expect(await openAccess(seed.admin, { ...request, apply: false })).toContain("rien n'est écrit")
      await expect(identityOf(staff)).rejects.toMatchObject({ code: "not_member" })
      expect(await openAccess(seed.admin, { ...request, apply: true })).toContain("accès échu, remplacé")
      expect((await identityOf(staff)).hasOpenGrant).toBe(true)
      const [line] = await seed.admin`select user_id, op, args from platform.admin_journal where org_id = ${org.id}`
      expect(line).toEqual({ user_id: colleague.id, op: "open", args: { reason: request.reason } })
      await expect(openAccess(seed.admin, { ...request, reason: " ", apply: true })).rejects.toThrow("motif")
      await expect(openAccess(seed.admin, { ...request, email: member.email, apply: true })).rejects.toThrow("équipe plateforme")
    })

    it("should date the accesses opened before the end dates apart from the migration, and count without any name", async () => {
      await grant(staff, null)
      expect(await dateAccesses(seed.admin, { by: undefined, apply: false })).toContain("rien n'est écrit")
      const count = await countAccesses(seed.admin)
      expect(count).toMatch(/acces sans echeance : [1-9]/)
      for (const secret of [org.slug, org.id, staff.email, staff.id]) expect(count).not.toContain(secret)
      await dateAccesses(seed.admin, { by: staff.email, apply: true })
      const [row] = await seed.admin`select expires_at between now() + interval '6 days' and now() + interval '7 days' as dated from platform.platform_grants where org_id = ${org.id}`
      expect(row.dated).toBe(true)
    })
  })

  describe("no permanent seat at a client's (D, F)", () => {
    it("should refuse oneself and a colleague, by add_admin, an invitation or a promotion, in the service and in the base", async () => {
      await grant(staff)
      const identity = await identityOf(staff)
      for (const person of [staff, colleague]) {
        await expect(addAdmin(dbOf(staff), identity, { admin_email: person.email }, { origin: "https://admin.example.invalid" })).rejects.toMatchObject(STAFF_SEAT)
        await expect(registerInvitation(dbOf(staff), identity, { email: person.email, role: "member" })).rejects.toMatchObject(STAFF_SEAT)
      }
      await seed.addMember(org.id, colleague)
      await expect(updateMember(dbOf(staff), identity, colleague.id, { role: "admin" })).rejects.toMatchObject(STAFF_SEAT)
      expect(await codeOf(dbOf(staff).tx((sql) => sql`select platform.claim_org_admin(${org.id})`))).toBe("42501")
      await seed.admin`delete from platform.members where org_id = ${org.id} and user_id = ${colleague.id}`
      expect(await codeOf(dbOf(staff).tx((sql) => sql`insert into platform.invitations (org_id, email, role, invited_by) values (${org.id}, ${colleague.email}, 'member', ${staff.id})`))).toBe("42501")
    })

    it("should refuse a seat written straight in members under the session of a colleague: added, promoted, or by a change of person", async () => {
      await grant(staff)
      const db = dbOf(staff)
      for (const person of [staff, colleague]) {
        for (const role of ["admin", "member"]) expect(await codeOf(db.tx((sql) => sql`insert into platform.members (org_id, user_id, role) values (${org.id}, ${person.id}, ${role})`))).toBe("42501")
      }
      expect(await codeOf(db.tx((sql) => sql`update platform.members set user_id = ${staff.id} where org_id = ${org.id} and user_id = ${member.id}`))).toBe("42501")
      await seed.addMember(org.id, colleague)
      const promote = (person: SeededPerson, role: string) => codeOf(db.tx((sql) => sql`update platform.members set role = ${role} where org_id = ${org.id} and user_id = ${person.id}`))
      expect(await promote(colleague, "admin")).toBe("42501")
      // Le retrait du rôle à un collègue reste possible.
      await seed.admin`update platform.members set role = 'admin' where org_id = ${org.id} and user_id = ${colleague.id}`
      expect(await promote(colleague, "member")).toBeNull()
      const [seat] = await seed.admin`select count(*)::int as n from platform.members where org_id = ${org.id} and user_id = ${staff.id}`
      expect(seat.n).toBe(0)
    })

    it("should not let an open entry seat the platform team at a client's", async () => {
      await seed.admin`update platform.orgs set settings = '{"open_entry": {"enabled": true, "email_domains": ["example.invalid"]}}' where id = ${org.id}`
      await expect(identityOf(staff)).rejects.toMatchObject({ code: "not_member" })
      expect((await identityOf(seed.person())).member.role).toBe("member")
    })

    it("should let an administrator of the client invite the platform team", async () => {
      expect((await registerInvitation(dbOf(chief), await identityOf(chief), { email: colleague.email, role: "member" })).email).toBe(colleague.email)
    })

    /** Les écritures directes en base d'un collègue, que le paquet précédent fait encore. */
    const written = (person: SeededPerson, email: string, role: string) =>
      codeOf(dbOf(person).tx((sql) => sql`insert into platform.invitations (org_id, email, role, invited_by) values (${org.id}, ${email}, ${role}, ${person.id})`))

    it("should invite and promote nobody once the client has its administrator, in the service and in the base", async () => {
      await grant(staff)
      const [db, identity] = [dbOf(staff), await identityOf(staff)]
      for (const role of ["admin", "member"]) {
        const { email } = seed.person()
        await expect(registerInvitation(db, identity, { email, role })).rejects.toMatchObject(STAFF_INVITE)
        expect(await written(staff, email, role)).toBe("42501")
      }
      await expect(updateMember(db, identity, member.id, { role: "admin" })).rejects.toMatchObject(STAFF_INVITE)
      for (const person of [member, seed.person()]) await expect(addAdmin(db, identity, { admin_email: person.email }, { origin: "https://admin.example.invalid" })).rejects.toMatchObject(STAFF_INVITE)
      const next = seed.person()
      expect(await codeOf(db.tx((sql) => sql`update platform.members set role = 'admin' where org_id = ${org.id} and user_id = ${member.id}`))).toBe("42501")
      expect(await codeOf(db.tx((sql) => sql`insert into platform.members (org_id, user_id, role) values (${org.id}, ${next.id}, 'member')`))).toBe("42501")
      // L'administrateur du client, lui, continue d'inviter et de promouvoir.
      const own = await identityOf(chief)
      expect((await registerInvitation(dbOf(chief), own, { email: next.email, role: "member" })).email).toBe(next.email)
      expect((await updateMember(dbOf(chief), own, member.id, { role: "admin" })).data.role).toBe("admin")
    })

    it("should name the first administrator of the client, one at a time, a colleague seated as administrator not counting", async () => {
      await seed.admin`delete from platform.members where org_id = ${org.id} and user_id = ${chief.id}`
      await seed.addMember(org.id, staff, "admin")
      const [db, identity] = [dbOf(staff), await identityOf(staff)]
      const [first, second] = [seed.person(), seed.person()]
      await expect(registerInvitation(db, identity, { email: first.email, role: "member" })).rejects.toMatchObject(STAFF_INVITE)
      const invited = await registerInvitation(db, identity, { email: first.email, role: "admin" })
      await expect(registerInvitation(db, identity, { email: second.email, role: "admin" })).rejects.toMatchObject(STAFF_INVITE)
      await expect(updateMember(db, identity, member.id, { role: "admin" })).rejects.toMatchObject(STAFF_INVITE)
      expect(await written(staff, second.email, "admin")).toBe("42501")
      await seed.admin`update platform.invitations set revoked_at = now() where id = ${invited.id}`
      expect((await registerInvitation(db, identity, { email: second.email, role: "admin" })).role).toBe("admin")
      await dbOf(second).tx((sql) => sql`select platform.accept_invitations()`)
      expect((await identityOf(second)).member.role).toBe("admin")
      await expect(registerInvitation(db, identity, { email: first.email, role: "admin" })).rejects.toMatchObject(STAFF_INVITE)
    })

    it("should neither demote nor remove the last administrator of the client, a colleague seated as administrator not counting", async () => {
      await seed.addMember(org.id, staff, "admin")
      const [db, identity] = [dbOf(staff), await identityOf(staff)]
      const last = { code: "conflict", details: { reason: "last_client_admin" } }
      const demote = () => codeOf(db.tx((sql) => sql`update platform.members set role = 'member' where org_id = ${org.id} and user_id = ${chief.id}`))
      const remove = () => codeOf(db.tx((sql) => sql`delete from platform.members where org_id = ${org.id} and user_id = ${chief.id}`))
      await expect(updateMember(db, identity, chief.id, { role: "member" })).rejects.toMatchObject(last)
      await expect(removeMember(db, identity, chief.id)).rejects.toMatchObject(last)
      expect([await demote(), await remove()]).toEqual(["42501", "42501"])
      // Un second administrateur du client : le premier n'est plus le dernier.
      await updateMember(dbOf(chief), await identityOf(chief), member.id, { role: "admin" })
      expect((await updateMember(db, identity, chief.id, { role: "member" })).data.role).toBe("member")
      await expect(removeMember(db, identity, member.id)).rejects.toMatchObject(last)
      // Le client, lui, retire son administrateur tant qu'il en reste un.
      expect((await removeMember(dbOf(member), await identityOf(member), staff.id)).data.userId).toBe(staff.id)
    })

    it("should promote a member as the first administrator of the client", async () => {
      await seed.admin`delete from platform.members where org_id = ${org.id} and user_id = ${chief.id}`
      await grant(staff)
      expect(await addAdmin(dbOf(staff), await identityOf(staff), { admin_email: member.email }, { origin: "https://admin.example.invalid" })).toMatchObject({ outcome: "promoted" })
    })

    it("should create the organisation of a client without an administrator, with a reason and 7 days, and refuse oneself", async () => {
      const slug = `t${randomUUID().slice(0, 8)}`
      const input = { org: slug, name: "Client neuf", prefix: slug, reason: "Installation demandée", confirm: true }
      const call = (given: object) => createOrg(dbOf(staff), { userId: staff.id, email: staff.email }, given, { origin: "https://admin.example.invalid" })
      await expect(call({ ...input, reason: undefined })).rejects.toMatchObject({ code: "invalid_arguments" })
      for (const person of [staff, colleague]) await expect(call({ ...input, admin_email: person.email })).rejects.toMatchObject(STAFF_SEAT)
      const made = await call(input)
      expect(made).toMatchObject({ created: true, firstAdmin: null })
      const [state] = await seed.admin`
        select g.reason, g.expires_at - g.granted_at = interval '7 days' as week, (select count(*)::int from platform.members m where m.org_id = o.id) as members
          from platform.orgs o join platform.platform_grants g on g.org_id = o.id where o.slug = ${slug}`
      expect(state).toEqual({ reason: "Installation demandée", week: true, members: 0 })
      await seed.admin`delete from platform.orgs where slug = ${slug}`
    })

    it("should seat the platform team in an organisation of its own, marked by the host's command only", async () => {
      await grant(staff)
      expect(await codeOf(dbOf(staff).tx((sql) => sql`insert into platform.platform_orgs (org_id) values (${org.id})`))).toBe("42501")
      await markOwnOrg(seed.admin, { org: org.slug, by: staff.email, apply: true })
      expect(await addAdmin(dbOf(staff), await identityOf(staff), { admin_email: staff.email }, { origin: "https://admin.example.invalid" })).toMatchObject({ outcome: "joined" })
      expect((await registerInvitation(dbOf(staff), await identityOf(staff), { email: seed.person().email, role: "member" })).role).toBe("member")
    })
  })

  describe("the Google accounts of the client stay closed (A)", () => {
    type ClosedFunction = { name: string; connector: string; class: "read"; origin: "connecteur" }
    const gmail: ClosedFunction = { name: "gmail.search", connector: "gmail", class: "read", origin: "connecteur" }
    /** Un compte Gmail de l'organisation, de l'équipe de `team`, ou d'une personne, ouvert à toute l'organisation. */
    async function mailbox(owner: "org" | "team" | "user"): Promise<string> {
      
      const [team] = await seed.admin<{ id: string }[]>`insert into platform.teams (org_id, slug, name) values (${org.id}, ${`e${randomUUID().slice(0, 6)}`}, 'Équipe') returning id`
      const [account] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, owner_team_id, owner_user_id, label, mode, secret_ciphertext)
        values (${org.id}, 'gmail', ${owner}, ${owner === "team" ? team.id : null}, ${owner === "user" ? chief.id : null}, ${`Boîte ${owner}`}, 'reel', 'chiffré') returning id`
      await seed.admin`insert into platform.access_rules (org_id, account_id, subject_org, level) values (${org.id}, ${account.id}, true, 'manage')`
      return account.id
    }

    /** Chaque chemin vers le compte, refusé et muet, pour cette identité. */
    async function closedByEveryPath(person: SeededPerson, id: string, fn: ClosedFunction = gmail): Promise<void> {
      const db = dbOf(person)
      const identity = await identityOf(person)
      // L'assistant : sans nommer le compte, en le nommant.
      for (const account of [undefined, id]) await expect(resolveAccount(db, identity, { fn, team: null, account, origin: "https://x.example.invalid" })).rejects.toMatchObject(FORBIDDEN)
      // L'écran : ni listé, ni ouvert.
      expect((await listOrgAccounts(db, identity)).map((account) => account.id)).not.toContain(id)
      await expect(managedAccount(db, identity, id, { service: "probeAccount", gesture: "Probing" })).rejects.toMatchObject(FORBIDDEN)
      // L'administration : ni règle de partage, ni compte neuf du client.
      await expect(setAccountRule(db, identity, { account_id: id, subject: { kind: "user", id: person.id }, level: "manage" })).rejects.toMatchObject({ code: expect.stringMatching(/not_found|forbidden|invalid_arguments/) })
      // La tâche différée : l'identité relue à l'exécution, le compte nommé par son identifiant.
      const later = await identityInOrg(db, identity.org, { userId: person.id, email: person.email })
      await expect(resolveAccount(db, later, { fn, team: null, account: id, origin: "https://x.example.invalid" })).rejects.toMatchObject(FORBIDDEN)
      // La base, seconde barrière : le même niveau, et aucun secret.
      expect(await accountLevel(db, identity, id)).toBe(0)
      const [base] = await seed.admin`select platform.account_level_of(${person.id}, ${id}) as level`
      expect(base.level).toBe(0)
      const [secret] = await db.tx((sql) => sql`select platform.account_secret(${id}) as secret, platform.account_token(${id}) as token`)
      expect(secret).toEqual({ secret: null, token: null })
    }

    it.each(["org", "team", "user"] as const)("should refuse a mailbox of the %s, shared with everyone, to an access in progress", async (owner) => {
      await grant(staff)
      await closedByEveryPath(staff, await mailbox(owner))
    })

    it("should refuse it to a member of the platform team seated before, administrator or not, of unknown origin", async () => {
      const id = await mailbox("org")
      await seed.addMember(org.id, staff, "admin")
      await seed.addMember(org.id, colleague)
      await closedByEveryPath(staff, id)
      await closedByEveryPath(colleague, id)
    })

    it("should stay closed to whom an administrator of the client invited, administrator included", async () => {
      const id = await mailbox("org")
      for (const [person, role] of [[staff, "member"], [colleague, "admin"]] as const) {
        await registerInvitation(dbOf(chief), await identityOf(chief), { email: person.email, role })
        await dbOf(person).tx((sql) => sql`select platform.accept_invitations()`)
        await closedByEveryPath(person, id)
      }
    })

    it("should stay closed to whom has left the platform team and kept a seat, the departure closing the accesses and naming the seat", async () => {
      const id = await mailbox("org")
      const gone = seed.person()
      await seed.admin`insert into platform.platform_staff (user_id, email) values (${gone.id}, ${gone.email})`
      await seed.addMember(org.id, gone)
      await grant(gone)
      const own = await seed.createOrg()
      await seed.addMember(own.id, gone, "admin")
      await markOwnOrg(seed.admin, { org: own.slug, by: staff.email, apply: true })
      expect(await leaveStaff(seed.admin, { email: gone.email, by: staff.email, apply: false })).toContain("rien n'est écrit")
      await expect(leaveStaff(seed.admin, { email: gone.email, by: gone.email, apply: true })).rejects.toThrow("un autre membre")
      const told = await leaveStaff(seed.admin, { email: gone.email, by: staff.email, apply: true })
      expect(told).toContain("1 accès clos")
      expect(told).toContain(`leur administrateur : ${org.slug} (member)`)
      expect(told).toContain(`à retirer aujourd'hui : ${own.slug} (admin)`)
      expect(await identityOf(gone)).toMatchObject({ isStaff: false, hasOpenGrant: false })
      await closedByEveryPath(gone, id)
      await seed.admin`select platform.forget_user(${gone.id})`
      expect(await seed.admin`select 1 from platform.former_platform_staff where user_id = ${gone.id}`).toEqual([])
    })

    it("should leave the client, the other connectors and one's own account untouched", async () => {
      const id = await mailbox("org")
      await grant(staff)
      expect(await accountLevel(dbOf(member), await identityOf(member), id)).toBe(4)
      const [other] = await seed.admin<{ id: string }[]>`insert into platform.accounts (org_id, connector, owner_kind, label, mode) values (${org.id}, 'mail', 'org', 'Mail', 'simule') returning id`
      expect(await accountLevel(dbOf(staff), await identityOf(staff), other.id)).toBe(4)
      const [own] = await seed.admin<{ id: string }[]>`insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode) values (${org.id}, 'gmail', 'user', ${staff.id}, 'La mienne', 'reel') returning id`
      expect(await accountLevel(dbOf(staff), await identityOf(staff), own.id)).toBe(4)
    })

    /** Un connecteur privé de l'organisation, ses versions dans l'ordre, et un compte d'organisation ouvert à tous. */
    async function privateAccount(versions: object[], origin: string | null = null): Promise<{ key: string; id: string }> {
      const key = `custom_${randomUUID().slice(0, 8)}`
      await seed.admin`insert into platform.connectors (name, label) values (${key}, 'Privé')`
      privateKeys.push(key)
      await seed.admin.begin(async (tx) => {
        const [{ id }] = await tx<{ id: string }[]>`insert into platform.private_connectors (org_id, name, namespace, version) values (${org.id}, ${key}, ${key}, ${versions.length}) returning id`
        for (const [i, connector] of versions.entries()) await tx`insert into platform.private_connector_versions (private_connector_id, org_id, version, document) values (${id}, ${org.id}, ${i + 1}, ${tx.json({ connector } as never)})`
      })
      const [account] = await seed.admin<{ id: string }[]>`
        insert into platform.accounts (org_id, connector, owner_kind, label, mode, secret_ciphertext, secret_origin) values (${org.id}, ${key}, 'org', ${key}, 'reel', 'chiffré', ${origin}) returning id`
      await seed.admin`insert into platform.access_rules (org_id, account_id, subject_org, level) values (${org.id}, ${account.id}, true, 'manage')`
      return { key, id: account.id }
    }

    it.each([
      ["its base address", [{ base_url: "https://Gmail.GoogleAPIs.com/gmail/v1" }], null],
      ["a file host", [{ base_url: "https://lh3.googleusercontent.com/d" }], null],
      ["a final dot", [{ base_url: "https://gmail.com./api" }], null],
      ["the YouTube host", [{ base_url: "https://www.YouTube.com:443/youtubei" }], null],
      ["its consent", [{ base_url: "https://relay.example.com", auth: { token_url: "https://oauth2.googleapis.com/token" } }], null],
      ["a past version", [{ base_url: "https://www.googleapis.com" }, { base_url: "https://api.example.com" }], null],
      ["the origin of its secret", [{ base_url: "https://%67mail.example.com" }], "oauth2_user token=https://oauth2.googleapis.com api=https://api.example.com"],
    ])("should close a private connector of the client that reaches Google by %s", async (_by, versions, origin) => {
      const { key, id } = await privateAccount(versions, origin)
      await grant(staff)
      await closedByEveryPath(staff, id, { name: `${key}.search`, connector: key, class: "read", origin: "connecteur" })
      expect(await accountLevel(dbOf(member), await identityOf(member), id)).toBe(4)
    })

    it("should leave the platform team the other private connectors, a look-alike address included", async () => {
      await grant(staff)
      for (const base_url of ["https://api.example.com/google.com/", "https://notgoogle.com", "https://notgmail.com", "https://youtube.com.example.com", "https://google.com.example.com"]) {
        const { id } = await privateAccount([{ base_url, logo_domain: "google.com" }], new URL(base_url).origin)
        expect(await accountLevel(dbOf(staff), await identityOf(staff), id)).toBe(4)
        expect((await seed.admin`select platform.account_level_of(${staff.id}, ${id}) as level`)[0].level).toBe(4)
      }
    })

    it("should refuse a whole call on a closed connector, the one that passes when it is open", async () => {
      await seed.admin`insert into platform.connector_activations (org_id, connector, state) values (${org.id}, 'mail', 'active') on conflict (org_id, connector) do update set state = 'active'`
      await seed.admin`insert into platform.accounts (org_id, connector, owner_kind, label, mode) values (${org.id}, 'mail', 'org', 'Mail', 'simule')`
      await grant(staff)
      const identity = await identityOf(staff)
      const call = (as: Identity) =>
        callFunction(dbOf(staff), as, { function: "mail.create_draft", arguments: { to: "a@example.com", subject: "Essai", body: "Essai" }, account: "Mail" }, { origin: "https://x.example.invalid" })
      expect((await call(identity)).status).toBe("done")
      await expect(call({ ...identity, closedConnectors: ["mail"] })).rejects.toMatchObject(FORBIDDEN)
    })

    it("should refuse to create an account of the client on a closed connector", async () => {
      await grant(staff)
      const identity: Identity = { ...(await identityOf(staff)), closedConnectors: ["mail"] }
      await expect(createAccount(dbOf(staff), identity, { connector: "mail", owner_kind: "org", label: "Neuf", mode: "simule" })).rejects.toMatchObject(FORBIDDEN)
    })

    it("should close every Google connector the library ships", async () => {
      // Un module par connecteur : sa définition et ses fonctions, dont les portées ou les adresses disent Google.
      const shipped = Object.values(library).flatMap((module) => {
        const definition: unknown = module && typeof module === "object" ? Reflect.get(module, "connector") : undefined
        const name: unknown = definition && typeof definition === "object" ? Reflect.get(definition, "name") : undefined
        return typeof name === "string" && /googleapis\.com|accounts\.google\.com/.test(JSON.stringify(module)) ? [name] : []
      })
      const closed = (await seed.admin<{ connector: string }[]>`select connector from platform.staff_closed_connectors`).map((row) => row.connector)
      expect(shipped.length).toBeGreaterThanOrEqual(7)
      expect([...new Set(shipped)].filter((name) => !closed.includes(name))).toEqual([])
    })
  })

  it("should tell every member of a client who is of the platform team, never elsewhere nor to an outsider", async () => {
    const marked = async (person: SeededPerson, at = org) =>
      (await listMembers(dbOf(person), await identityOf(person, at))).filter((entry) => entry.platformTeam).map((entry) => entry.userId)
    const read = (person: SeededPerson, at = org) => dbOf(person).tx((sql) => sql`select platform.staff_among_members(${at.id}) as id`)
    expect(await marked(member)).toEqual([])
    await seed.addMember(org.id, staff, "admin")
    for (const person of [chief, member, staff]) expect(await marked(person)).toEqual([staff.id])
    // L'assistant le dit aussi, à qui a le droit de lister, et ne le dit que de cette personne.
    const { text, data } = await memberList.run({ db: dbOf(chief), identity: await identityOf(chief), ctx: null }, { offset: 0 } as never)
    const people = (data as { people: { member_id: string; platform_team?: true }[] }).people
    expect(people.filter((person) => "platform_team" in person).map((person) => person.member_id)).toEqual([staff.id])
    expect(text.split("\n").filter((line) => line.includes("· platform team ·"))).toHaveLength(1)
    // Un accès sans place ne met personne dans la liste ; qui n'est pas de l'organisation n'apprend rien, l'équipe comprise.
    await grant(colleague)
    expect(await marked(member)).toEqual([staff.id])
    const outsider = seed.person()
    expect(await read(outsider)).toEqual([])
    const elsewhere = await seed.createOrg()
    await seed.addMember(elsewhere.id, colleague, "admin")
    expect(await read(staff, elsewhere)).toEqual([])
    // Une organisation de l'équipe : aucune mention.
    await markOwnOrg(seed.admin, { org: elsewhere.slug, by: staff.email, apply: true })
    expect(await marked(colleague, elsewhere)).toEqual([])
  })

  it("should let an administrator of the client read the accesses and end one, and refuse a member", async () => {
    await grant(staff)
    await seed.addMember(org.id, colleague, "admin")
    const administrator = await identityOf(chief)
    const { accesses, addedByStaff } = await listPlatformAccess(dbOf(chief), administrator)
    expect(accesses).toMatchObject([{ userId: staff.id, open: true, revokedAt: null }])
    // Une place sans accès : dite aussi, une révocation ne la retirant pas.
    expect(addedByStaff).toMatchObject([{ userId: colleague.id, via: "staff" }])
    const id = accesses[0]?.id
    const simple = await identityOf(member)
    await expect(listPlatformAccess(dbOf(member), simple)).rejects.toMatchObject({ code: "forbidden" })
    await expect(revokePlatformAccess(dbOf(member), simple, id)).rejects.toMatchObject({ code: "forbidden" })
    await revokePlatformAccess(dbOf(chief), administrator, id)
    await expect(identityOf(staff)).rejects.toMatchObject({ code: "not_member" })
    expect((await listPlatformAccess(dbOf(chief), administrator)).accesses).toMatchObject([{ id, open: false, revokedByName: expect.any(String) }])
  })

  it("should serve the admin journal to the platform team only, in the base too", async () => {
    await seed.admin`insert into platform.admin_journal (org_id, user_id, method, args) values (${org.id}, ${staff.id}, 'tools/call', '{"reason": "interne"}')`
    const read = (person: SeededPerson) => dbOf(person).tx((sql) => sql`select args from platform.admin_journal where org_id = ${org.id}`)
    expect([(await read(member)).length, (await read(chief)).length, (await read(staff)).length]).toEqual([0, 0, 1])
  })
})
