// @vitest-environment node
// Les effacements inscrits en base et déposés hors d'elle (base et portabilité, § Effacements gardés hors de la base), sur
// une vraie base : chaque effacement et chaque retrait d'accès s'inscrit dans sa transaction, quel que soit son chemin, sans
// nom ni adresse ; `oto-platform erasures send` les dépose signés, garde en attente ce que le stockage refuse, et ne dépose
// rien depuis une base copiée. La base est partagée : `send` peut déposer les lignes d'une autre suite, les assertions
// portent sur celles de celle-ci. Suite portable : le job `bare-postgres` la joue.
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity } from "@otomata_tech/oto_platform/server"
import { removeMember, updateMember } from "../../packages/plateforme/server/members"
import { isSealed, type SealedErasure } from "../../packages/plateforme/cli/erasures-seal.mjs"
import { erasuresSendCommand, sendErasures } from "../../packages/plateforme/cli/erasures-send.mjs"
import { erasureKey } from "../../packages/plateforme/cli/erasures-store.mjs"
import { KINDS } from "../../packages/plateforme/cli/erasures-kinds.mjs"
import { ACCESS_KINDS } from "../../packages/plateforme/cli/erasures-kinds-access.mjs"
import { hasFields } from "../../packages/plateforme/cli/erasures-list.mjs"
import { purgeCommand } from "../../packages/plateforme/cli/purge.mjs"
import { disableAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { moveNode } from "../../packages/plateforme/server/nodes/move"
import { restoreNode, trashNode } from "../../packages/plateforme/server/nodes/trash"
import { setOpenEntry } from "../../packages/plateforme/server/open-entry"
import { hex } from "../helpers/plateforme"
import { codeOf, createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const SUITE = "erasures kept outside the database"
const KEY = hex(32)
const ISSUER = "https://issuer.example.invalid"

/** Le stockage à part, en mémoire ; `refuses` : il refuse tout effacement qui porte cet identifiant. */
function memoryErasures() {
  const objects = new Map<string, string>()
  const store = {
    refuses: "",
    objects,
    put: async (erasure: SealedErasure) => {
      if (store.refuses && JSON.stringify(erasure).includes(store.refuses)) throw new Error("storage PUT answered HTTP 503")
      objects.set(erasureKey(erasure), JSON.stringify(erasure))
    },
  }
  return store
}
type Store = ReturnType<typeof memoryErasures>

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let staff: SqlUser

  beforeAll(async () => {
    fx = createSqlFixtures()
    staff = await fx.createUser({ fullName: "Sol Équipe" })
    await fx.makeStaff(staff.id)
    o = await fx.buildReferenceOrg()
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  const dbUrl = () => process.env.PLATFORM_ADMIN_DATABASE_URL ?? ""

  async function send(store: Store | undefined, env: Record<string, string> = { PLATFORM_ERASURES_SIGNING_KEY: KEY }) {
    const lines: string[] = []
    const code = await erasuresSendCommand({ dbUrl: dbUrl(), env, print: (line) => lines.push(line), printError: (line) => lines.push(line), store })
    return { code, lines }
  }

  /** Les effacements inscrits dont un identifiant est `id`, sans leur date. */
  const recorded = async (id: string) =>
    (await fx.admin<{ kind: string; subject: Record<string, unknown> }[]>`
      select kind, subject from platform.erasures where exists (select 1 from jsonb_each_text(subject) f where f.value = ${id}) order by kind`).map(({ kind, subject }) => [kind, subject])

  /** Une personne entrée dans l'organisation, et chez l'émetteur. */
  async function newMember(role: "admin" | "member" = "member"): Promise<SqlUser> {
    const user = await fx.createUser({ fullName: "Nom Reconnaissable" })
    await fx.addMember(o.org.id, user.id, { role })
    await fx.admin`insert into platform.identities (issuer, subject, user_id) values (${ISSUER}, ${user.id}, ${user.id})`
    return user
  }

  const isMember = async (id: string) => (await fx.admin`select 1 from platform.members where org_id = ${o.org.id} and user_id = ${id}`).length === 1

  /** Un dossier neuf sous Ventes, et une page dessous. */
  async function tree(): Promise<{ folder: string; child: string; path: string }> {
    const [parent] = await fx.admin<{ path: string }[]>`select path from platform.nodes where id = ${o.nodes.ventes}`
    const path = `${parent.path}/dossier_${hex(4)}`
    const folder = await fx.createNode(o.org.id, { parentId: o.nodes.ventes, path })
    return { folder, child: await fx.createNode(o.org.id, { parentId: folder, path: `${path}/page` }), path }
  }

  /** Le propriétaire et le dossier qu'un contenu a, tels qu'une ligne les porte. */
  async function place(id: string) {
    const [row] = await fx.admin<{ id: string; parent_id: string; owner_kind: string; owner_id: string }[]>`
      select id, parent_id, owner_kind, coalesce(owner_team_id, owner_user_id, org_id) as owner_id from platform.nodes where id = ${id}`
    return { ...row }
  }

  it("should record a member demoted, then removed and excluded, by the services, with ids only", async () => {
    const gone = await newMember("admin")
    const ada = fx.as(o.people.ada)
    const identity = await resolveIdentity(ada, o.host, { userId: o.people.ada.id, email: o.people.ada.email })
    await updateMember(ada, identity, gone.id, { role: "member" })
    await removeMember(ada, identity, gone.id)
    const ids = { org_id: o.org.id, user_id: gone.id }
    expect(await recorded(gone.id)).toEqual([["member", ids], ["member_exclusion", ids], ["member_role", ids]])
  })

  it("should record every other withdrawal, and only the organisation or the person when they go whole", async () => {
    const { admin } = fx
    const org = await fx.buildReferenceOrg(o.people)
    const orgId = org.org.id
    const lea = org.people.lea.id
    const one = async (rows: PromiseLike<{ id: string }[]>) => (await rows)[0].id
    const share = await one(admin<{ id: string }[]>`insert into platform.node_shares (org_id, node_id) values (${orgId}, ${org.nodes.ventes}) returning id`)
    const invitation = await one(admin<{ id: string }[]>`insert into platform.invitations (org_id, email) values (${orgId}, ${`test-${hex(6)}@example.invalid`}) returning id`)
    const grant = await fx.grantPlatformAccess(orgId, staff.id, staff.id)
    const account = await fx.createAccount(orgId, { ownerKind: "org", label: "Mail" })
    const [connector] = await admin<{ id: string }[]>`
      with c as (insert into platform.private_connectors (org_id, name, namespace, version) values (${orgId}, ${`custom_${hex(4)}`}, 'custom_erp', 1) returning id, org_id)
      insert into platform.private_connector_versions (private_connector_id, org_id, version, document) select id, org_id, 1, '{}'::jsonb from c returning private_connector_id as id`
    const [membership] = await admin<{ team_id: string; user_id: string }[]>`select team_id, user_id from platform.team_members where team_id in (select id from platform.teams where org_id = ${orgId}) limit 1`
    const helper = await fx.createUser()
    await fx.makeStaff(helper.id)

    // Une transaction annulée n'inscrit rien.
    await admin.begin(async (tx) => {
      await tx`delete from platform.accounts where id = ${account}`
      throw new Error("undone")
    }).catch(() => {})
    expect(await recorded(account)).toEqual([])

    await admin`update platform.node_shares set include_children = true where id = ${share}`
    await admin`update platform.node_shares set include_children = false where id = ${share}`
    await admin`update platform.node_shares set revoked_at = now() where id = ${share}`
    await admin`update platform.invitations set revoked_at = now() where id = ${invitation}`
    await admin`update platform.platform_grants set revoked_at = now() where id = ${grant}`
    await admin`delete from platform.accounts where id = ${account}`
    await admin`update platform.team_members set role = 'lead' where team_id = ${membership.team_id} and user_id = ${membership.user_id}`
    await admin`update platform.team_members set role = 'member' where team_id = ${membership.team_id} and user_id = ${membership.user_id}`
    await admin`delete from platform.team_members where team_id = ${membership.team_id} and user_id = ${membership.user_id}`
    await admin`delete from platform.platform_staff where user_id = ${helper.id}`
    await admin`update platform.private_connectors set removed_at = now() where id = ${connector.id}`
    await admin`update platform.private_connector_versions set purged_at = now() where private_connector_id = ${connector.id}`
    await fx.addActivation(orgId, "mail", "inactive")
    await admin`select platform.empty_journal(${orgId}, '2026-01-01T00:00:00Z')`
    expect(await recorded(share)).toEqual([["node_share", { id: share }], ["node_share_reduced", { id: share }]])
    expect(await recorded(invitation)).toEqual([["invitation", { id: invitation }]])
    expect(await recorded(grant)).toEqual([["platform_grant", { id: grant }]])
    expect(await recorded(account)).toEqual([["account", { id: account }]])
    expect(await recorded(membership.team_id)).toEqual([["team_member", membership], ["team_member_role", membership]])
    expect(await recorded(helper.id)).toEqual([["platform_staff", { user_id: helper.id }]])
    expect(await recorded(connector.id)).toEqual([["private_connector", { id: connector.id }], ["private_connector_version", { private_connector_id: connector.id, version: 1 }]])
    expect((await recorded(orgId)).map(([kind]) => kind)).toEqual(["connector_closed", "journal"])
    expect(await codeOf(admin`select platform.empty_journal(null, now())`)).toBe("22023")

    // L'organisation part entière : ses membres, équipes et connecteurs partent avec elle, sans ligne à eux.
    await admin`delete from platform.orgs where id = ${orgId}`
    expect((await recorded(orgId)).map(([kind]) => kind)).toEqual(["connector_closed", "journal", "org"])
    expect((await recorded(lea)).filter(([, subject]) => (subject as { org_id?: string }).org_id === orgId)).toEqual([])

  }, SETUP_TIMEOUT)

  it("should record a person once nothing links them any more, not one identity removed among two", async () => {
    const { admin } = fx
    const person = await newMember()
    await admin`insert into platform.identities (issuer, subject, user_id) values ('https://other.example.invalid', ${person.id}, ${person.id})`
    await admin`delete from platform.identities where user_id = ${person.id} and issuer = ${ISSUER}`
    // La dernière correspondance remplacée à la main : la personne est toujours membre.
    await admin`delete from platform.identities where user_id = ${person.id}`
    expect(await recorded(person.id)).toEqual([])
    for (const issuer of ["https://one.example.invalid", "https://two.example.invalid"]) await admin`insert into platform.identities (issuer, subject, user_id) values (${issuer}, ${person.id}, ${person.id})`
    await admin`select platform.forget_user(${person.id})`
    expect((await recorded(person.id)).filter(([kind]) => kind === "person")).toEqual([["person", { user_id: person.id }]])
  })

  it("should record a folder put in the trash once, by its top, and its return", async () => {
    const ada = fx.as(o.people.ada)
    const identity = await resolveIdentity(ada, o.host, { userId: o.people.ada.id, email: o.people.ada.email })
    const { folder, child, path } = await tree()
    await trashNode(ada, identity, { path })
    expect([await recorded(folder), await recorded(child)]).toEqual([[["node_trashed", { id: folder }]], []])
    await restoreNode(ada, identity, { path })
    expect([await recorded(folder), await recorded(child)]).toEqual([[["node_restored", { id: folder }], ["node_trashed", { id: folder }]], []])
  })

  it("should record what a hand must review: a rule set, changed or removed, a content given away, a team, a secret", async () => {
    const { admin } = fx
    const lea = o.people.lea.id
    const { folder, child } = await tree()
    const [rule] = await admin<{ id: string }[]>`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${o.org.id}, ${folder}, ${lea}, 'none') returning id`
    await admin`update platform.access_rules set level = 'read' where id = ${rule.id}`
    await admin`delete from platform.access_rules where id = ${rule.id}`
    const ruled = { target_kind: "node", target_id: folder, subject_kind: "user", subject_id: lea }
    const levels = (await recorded(folder)).filter(([kind]) => kind === "access_rule")
    expect(levels).toHaveLength(3)
    for (const level of ["none", "read", "removed"]) expect(levels).toContainEqual(["access_rule", { ...ruled, level }])

    await admin`update platform.nodes set owner_kind = 'user', owner_user_id = ${lea}, owner_team_id = null where id in ${admin([folder, child])}`
    expect((await recorded(folder)).filter(([kind]) => kind === "node_moved")).toEqual([["node_moved", { id: folder, parent_id: o.nodes.ventes, owner_kind: "user", owner_id: lea }]])
    expect(await recorded(child)).toEqual([])

    const account = await fx.createAccount(o.org.id, { ownerKind: "org", label: "Mail" })
    await admin`update platform.accounts set secret_ciphertext = 'v1', secret_updated_at = now() where id = ${account}`
    // Un renouvellement : le jeton est là ; puis une saisie.
    await admin`update platform.accounts set secret_ciphertext = 'v2', token_ciphertext = 't', secret_updated_at = now() where id = ${account}`
    expect(await recorded(account)).toEqual([])
    await admin`update platform.accounts set secret_ciphertext = null, token_ciphertext = null, secret_updated_at = now() where id = ${account}`
    expect(await recorded(account)).toEqual([["account_secret", { id: account }]])

    const [team] = await admin<{ id: string }[]>`insert into platform.teams (org_id, slug, name) values (${o.org.id}, ${`equipe_${hex(4)}`}, 'Équipe') returning id`
    await admin`delete from platform.teams where id = ${team.id}`
    expect(await recorded(team.id)).toEqual([["team", { id: team.id, org_id: o.org.id }]])
  })

  it("should record an account disabled and enabled again, and a token erased alone", async () => {
    const ada = fx.as(o.people.ada)
    const identity = await resolveIdentity(ada, o.host, { userId: o.people.ada.id, email: o.people.ada.email })
    const account = await fx.createAccount(o.org.id, { ownerKind: "org", label: "Courrier" })
    await disableAccount(ada, identity, { account_id: account })
    expect(await recorded(account)).toEqual([["account_disabled", { id: account }]])
    await fx.admin`update platform.accounts set status = 'error' where id = ${account}`
    await fx.admin`update platform.accounts set status = 'active' where id = ${account}`
    expect(await recorded(account)).toEqual([["account_disabled", { id: account }], ["account_enabled", { id: account }]])

    const consented = await fx.createAccount(o.org.id, { ownerKind: "org", label: "Agenda" })
    await fx.admin`update platform.accounts set token_ciphertext = 't1' where id = ${consented}`
    await fx.admin`update platform.accounts set token_ciphertext = 't2' where id = ${consented}`
    expect(await recorded(consented)).toEqual([])
    await fx.admin`update platform.accounts set token_ciphertext = null where id = ${consented}`
    expect(await recorded(consented)).toEqual([["account_secret", { id: consented }]])
  })

  it("should record a content leaving its folder, by its top, and the open entry closed or narrowed", async () => {
    const { admin } = fx
    const ada = fx.as(o.people.ada)
    const identity = await resolveIdentity(ada, o.host, { userId: o.people.ada.id, email: o.people.ada.email })
    const [open, moved] = [await tree(), await tree()]
    await moveNode(ada, identity, { path: moved.path, new_path: `${open.path}/range` })
    expect([await recorded(moved.folder), await recorded(moved.child)]).toEqual([[["node_left", await place(moved.folder)]], []])
    expect((await place(moved.folder)).parent_id).toBe(open.folder)
    // Un chemin changé sur place ne le sort de rien.
    await moveNode(ada, identity, { path: `${open.path}/range`, new_path: `${open.path}/renomme` })
    expect(await recorded(moved.folder)).toHaveLength(1)

    // Passé dans un espace privé : le dossier d'arrivée s'inscrit avec le propriétaire, d'un seul geste.
    const [space] = await admin<{ id: string }[]>`select id from platform.nodes where org_id = ${o.org.id} and owner_user_id = ${o.people.ada.id} and parent_id = (select id from platform.nodes where org_id = ${o.org.id} and path = 'private')`
    await admin`update platform.nodes set parent_id = ${space.id}, path = (select path from platform.nodes where id = ${space.id}) || '/repris', owner_kind = 'user', owner_user_id = ${o.people.ada.id}, owner_team_id = null where id = ${moved.folder}`
    expect(await recorded(moved.folder)).toContainEqual(["node_moved", { id: moved.folder, parent_id: space.id, owner_kind: "user", owner_id: o.people.ada.id }])
    expect(await recorded(moved.folder)).toHaveLength(2)

    const entries = async () => (await recorded(o.org.id)).filter(([kind]) => kind === "open_entry_reduced")
    const set = (enabled: boolean, email_domains: string[]) => setOpenEntry(ada, identity, { enabled, email_domains })
    await set(true, ["a.example.invalid", "b.example.invalid"])
    await admin`update platform.orgs set settings = settings || '{"autre": 1}'::jsonb where id = ${o.org.id}`
    await set(true, ["b.example.invalid", "a.example.invalid", "c.example.invalid"])
    expect(await entries()).toEqual([])
    await set(true, ["a.example.invalid", "c.example.invalid"])
    await set(false, ["a.example.invalid", "c.example.invalid"])
    expect(await entries()).toEqual([["open_entry_reduced", { id: o.org.id }], ["open_entry_reduced", { id: o.org.id }]])
  })

  it("should record a second factor required, then lifted, not one gone with its organisation", async () => {
    const { admin } = fx
    const org = await fx.createOrg()
    const require = () => admin`insert into platform.second_factor_orgs (org_id) values (${org.id}) on conflict do nothing`
    const factors = async () => (await recorded(org.id)).filter(([kind]) => String(kind).startsWith("second_factor"))
    const line = (kind: string) => [kind, { org_id: org.id }]
    await require()
    // Déjà exigé : rien ne change, rien ne s'inscrit.
    await require()
    expect(await factors()).toEqual([line("second_factor_required")])
    await admin`delete from platform.second_factor_orgs where org_id = ${org.id}`
    await require()
    const all = [line("second_factor_lifted"), line("second_factor_required"), line("second_factor_required")]
    expect(await factors()).toEqual(all)
    await admin`delete from platform.orgs where id = ${org.id}`
    expect(await factors()).toEqual(all)
  }, SETUP_TIMEOUT)

  it("should record the platform team closed out by a client, then allowed again, without who did it", async () => {
    const { admin } = fx
    const { org, people } = await fx.buildReferenceOrg()
    const said = async () => (await recorded(org.id)).filter(([kind]) => String(kind).startsWith("platform_access"))
    const open = () => admin`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${org.id}, ${staff.id}, ${staff.id}, 'essai')`
    const close = (by: string) => admin`update platform.platform_grants set revoked_at = now(), revoked_by = ${by} where org_id = ${org.id} and revoked_at is null`
    // Fermé par l'équipe elle-même : rien ne se bloque, rien ne s'inscrit.
    await open()
    await close(staff.id)
    expect(await said()).toEqual([])
    await open()
    await close(people.ada.id)
    const blocked = ["platform_access_blocked", { org_id: org.id, origin: "access" }]
    expect(await said()).toEqual([blocked])
    const allowed = ["platform_access_allowed", { org_id: org.id }]
    await admin`update platform.platform_access_blocks set lifted_at = now(), lifted_by = ${people.ada.id} where org_id = ${org.id}`
    expect(await said()).toEqual([allowed, blocked])
    // Un blocage repris d'avant, puis une vraie décision qui le remplace.
    await admin`insert into platform.platform_access_blocks (org_id, blocked_by, origin) values (${org.id}, ${people.ada.id}, 'history')`
    await admin`select platform.block_platform_access(${org.id}, ${people.ada.id}, 'seat')`
    expect((await said()).map(([, subject]) => (subject as { origin?: string }).origin ?? "").sort()).toEqual(["", "access", "history", "seat"])
  }, SETUP_TIMEOUT)

  it("should show the list to no session, and let none write it nor empty a journal", async () => {
    const ada = fx.as(o.people.ada)
    expect({
      read: (await ada.tx((sql) => sql`select id from platform.erasures`)).length,
      insert: await codeOf(ada.tx((sql) => sql`insert into platform.erasures (kind, subject) values ('org', '{}'::jsonb)`)),
      update: await codeOf(ada.tx((sql) => sql`update platform.erasures set sent_at = now()`)),
      delete: await codeOf(ada.tx((sql) => sql`delete from platform.erasures`)),
      origin: (await ada.tx((sql) => sql`select id from platform.erasures_origin`)).length,
      empty: await codeOf(ada.tx((sql) => sql`select platform.empty_journal(${o.org.id}, now())`)),
    }).toEqual({ read: 0, insert: "42501", update: "42501", delete: "42501", origin: 0, empty: "42501" })
  })

  it("should keep what the storage refuses, say so, then send it once, with no name nor address", async () => {
    const gone = await newMember()
    const store = memoryErasures()
    store.refuses = gone.id
    await fx.admin`delete from platform.members where org_id = ${o.org.id} and user_id = ${gone.id}`
    const refused = await send(store)
    expect(refused.code).toBe(1)
    expect(refused.lines[0]).toBe("erasures send : storage PUT answered HTTP 503")
    expect(refused.lines[1]).toMatch(/^erasures send : \d+ effacement\(s\) en attente, le plus ancien du .+, repris à la passe suivante\.$/)
    expect(await isMember(gone.id)).toBe(false)
    expect(await fx.admin`select sent_at from platform.erasures where subject ->> 'user_id' = ${gone.id}`).toEqual([{ sent_at: null }])

    store.refuses = ""
    expect((await send(store)).code).toBe(0)
    const mine = [...store.objects].filter(([, body]) => body.includes(gone.id))
    expect(mine).toHaveLength(1)
    const [key, body] = mine[0]
    const sealed = JSON.parse(body) as SealedErasure
    const { id, at, origin, signature, ...rest } = sealed
    expect(rest).toEqual({ kind: "member", subject: { org_id: o.org.id, user_id: gone.id } })
    expect(key).toBe(`erasures/${new Date(at).toISOString().slice(0, 10)}/${id}.json`)
    expect(body).not.toMatch(/Reconnaissable|@/)
    expect([{ id: origin }]).toEqual(await fx.admin`select id from platform.erasures_origin`)
    expect(signature).toMatch(/^[0-9a-f]{64}$/)
    expect([isSealed(sealed, KEY), isSealed(sealed, hex(32)), isSealed({ ...sealed, kind: "org" }, KEY), isSealed({ ...sealed, at: "2020-01-01T00:00:00Z" }, KEY)]).toEqual([true, false, false, false])

    store.objects.clear()
    expect((await send(store)).code).toBe(0)
    expect([...store.objects.values()].filter((again) => again.includes(gone.id))).toEqual([])
  })

  it("should refuse to send without the storage variables, or to the bucket of the files", async () => {
    const env = { ENDPOINT: "https://s3.example.test", BUCKET: "fichiers", REGION: "fr-par", ACCESS_KEY_ID: "id", SECRET_ACCESS_KEY: hex(8) }
    const erasures = Object.fromEntries(Object.entries(env).map(([name, value]) => [`PLATFORM_ERASURES_${name}`, value]).concat([["PLATFORM_ERASURES_SIGNING_KEY", KEY]]))
    expect((await send(memoryErasures(), {})).lines[0]).toBe("erasures send : PLATFORM_ERASURES_SIGNING_KEY attend un secret d'au moins 32 caractères")
    expect((await send(undefined)).lines[0]).toMatch(/^erasures send : stockage des effacements non configuré : posez PLATFORM_ERASURES_ENDPOINT, PLATFORM_ERASURES_BUCKET, /)
    expect((await send(undefined, { ...erasures, PLATFORM_STORAGE_BUCKET: "fichiers" })).lines[0]).toMatch(/demande un bucket à part$/)
  })

  it("should send nothing from a copied database", async () => {
    const { admin } = fx
    const store = memoryErasures()
    // Un autre endroit, le temps d'une transaction qu'aucune autre suite ne voit : la requête même de la commande.
    await admin.begin(async (tx) => {
      await tx`update platform.erasures_origin set place = 'ailleurs/1'`
      await expect(sendErasures({ sql: tx as never, store, key: KEY })).rejects.toThrow("cette base est une copie ou une sauvegarde restaurée : rien n'est déposé")
      throw new Error("undone")
    }).catch((error: Error) => expect(error.message).toBe("undone"))
    expect(store.objects.size).toBe(0)
  })

  it("should drop every line past 120 days with the journal purge, stored or not, and tell apart what was never stored", async () => {
    const { admin } = fx
    await admin`select * from platform.purge_erasures()`
    const line = async (age: string, sent: string | null) => (await admin<{ id: string }[]>`insert into platform.erasures (kind, subject, at, sent_at) values ('invitation', '{"id":"purge"}'::jsonb, now() - ${age}::interval, now() - ${sent}::interval) returning id`)[0].id
    const kept = [await line("119 days", "119 days"), await line("119 days", null)]
    const gone = [await line("121 days", "121 days"), await line("121 days", "1 day"), await line("121 days", null)]
    const lines: string[] = []
    const print = (one: string) => void lines.push(one)
    expect(await purgeCommand({ dbUrl: process.env.PLATFORM_DATABASE_URL ?? "", role: "server", feedbackDays: "36500", print, printError: print })).toBe(0)
    expect(lines.at(-1)).toBe("journal purge : effacements de plus de 120 jours retirés de la base : 2 déposé(s) hors d'elle, 1 jamais déposé(s).")
    const left = await admin<{ id: string }[]>`select id from platform.erasures where id in ${admin([...kept, ...gone])}`
    expect(left.map(({ id }) => id).sort()).toEqual([...kept].sort())
    await admin`delete from platform.erasures where id in ${admin(kept)}`
  })

  it("should refuse the purge of the list under a person, even in a server session", async () => {
    const ada = fx.as(o.people.ada)
    expect(await codeOf(ada.tx((sql) => sql`select * from platform.purge_erasures()`, "server"))).toBe("42501")
    expect(await codeOf(ada.tx((sql) => sql`select * from platform.purge_erasures()`))).toBe("42501")
  })

  it("should say to apply the migrations when the database lacks them, what is purged before staying so", async () => {
    const lines: string[] = []
    const connect = ((url: string, options: object) => {
      const sql = postgres(url, options)
      // La base d'avant la migration : la fonction n'y est pas.
      return Object.assign(Object.create(sql), {
        begin: (fn: (tx: postgres.TransactionSql) => Promise<unknown>) =>
          sql.begin((tx) => fn(((strings: TemplateStringsArray, ...values: never[]) => (strings.join("").includes("purge_erasures") ? tx`select * from platform.purge_erasures_absente()` : tx(strings, ...values))) as never)),
        end: (options: { timeout: number }) => sql.end(options),
      })
    }) as unknown as typeof postgres
    expect(await purgeCommand({ dbUrl: process.env.PLATFORM_DATABASE_URL ?? "", role: "server", feedbackDays: "36500", print: (one) => lines.push(one), printError: (one) => lines.push(`error: ${one}`), connect })).toBe(1)
    expect(lines).toHaveLength(4)
    expect(lines.at(-1)).toBe("error: journal purge : la base n'a pas toutes les migrations de ce paquet : appliquez-les (« oto-platform migrations apply » ou « supabase db push »), puis relancez. Ce qui est dit purgé plus haut l'est")
  })

  it("should hold no name nor address in any line, whatever its kind: ids, closed words, dates, versions", async () => {
    const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
    /** Ce que chaque champ peut porter, tout le reste étant un identifiant ; un connecteur est un nom du registre, qu'aucune organisation n'écrit. */
    const words: Record<string, RegExp> = {
      level: /^(none|read|write|sensitive|manage|removed)$/,
      owner_kind: /^(team|user|org)$/,
      target_kind: /^(node|account)$/,
      subject_kind: /^(team|user|org)$/,
      origin: /^(access|seat|history)$/,
      before: /^\d{4}-\d{2}-\d{2}T[\d:.]+([+-][\d:]+|Z)$/,
      version: /^\d+$/,
      connector: /^[a-z][a-z0-9_]{0,39}$/,
      created_at: /^\d{4}-\d{2}-\d{2}T[\d:.]+([+-][\d:]+|Z)$/,
      expires_at: /^\d{4}-\d{2}-\d{2}T[\d:.]+([+-][\d:]+|Z)$/,
      alone: /^(true|false)$/,
    }
    // Les gestes des essais ci-dessus, sur des lignes qui ont, elles, un nom, une adresse, un titre.
    const lines = await fx.admin<{ kind: string; subject: Record<string, unknown> }[]>`select kind, subject from platform.erasures`
    const unfit = lines.flatMap(({ kind, subject }) => Object.entries(subject).filter(([field, value]) => !(words[field] ?? ID).test(String(value))).map(([field, value]) => `${kind}.${field} : ${String(value)}`))
    expect(unfit).toEqual([])
    const kinds = "access_rule account account_disabled account_enabled account_secret connector_closed invitation journal member member_exclusion member_role node_left node_moved node_restored node_share node_share_reduced node_trashed open_entry_reduced org person platform_access_allowed platform_access_blocked platform_grant platform_staff private_connector private_connector_version second_factor_lifted second_factor_required team team_member team_member_role"
    // Celles de `ACCESS_KINDS` ont leurs gestes dans `effacements-acces.test.ts`, sur la même base.
    const access = Object.keys(ACCESS_KINDS)
    expect([...new Set(lines.map(({ kind }) => kind))].filter((kind) => !access.includes(kind)).sort().join(" ")).toBe(kinds)
    // Et `erasures replay` les lit toutes, chacune avec ses champs.
    expect([Object.keys(KINDS).sort(), lines.filter((line) => !hasFields(line))]).toEqual([[...kinds.split(" "), ...access].sort(), []])
  })
})
