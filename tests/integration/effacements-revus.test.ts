// @vitest-environment node
// `oto-platform erasures replay` (base et portabilité, § Effacements gardés hors de la base), sur une vraie base : ce que la
// commande laisse à revoir le reste à chaque passage, jusqu'à ce que la base soit dans l'état voulu, par les gestes SQL du
// README joués tels quels, ou que la personne l'acquitte ; ce qui s'écarte par motif est compté, et retenu. Ce qui se refait
// seul : `effacements-refaits.test.ts`. Suite portable : le job `bare-postgres` la joue.
import { randomUUID } from "crypto"
import { readFileSync } from "fs"
import path from "path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { hasFields } from "../../packages/plateforme/cli/erasures-list.mjs"
import { seal } from "../../packages/plateforme/cli/erasures-seal.mjs"
import { erasureKey } from "../../packages/plateforme/cli/erasures-store.mjs"
import { AT, DAY_AGO, KEY, LOSS, memoryList, replayOf } from "../helpers/erasures"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const SUITE = "erasures reviewed by hand and put aside"
const README = readFileSync(path.resolve(__dirname, "../../packages/plateforme/README.md"), "utf8")

/** Le secret de signature d'avant un changement. */
const OLD_KEY = hex(32)

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let origin: string
  let root: string
  let everyone: { owner_kind: string; owner_id: string }
  let { replay, redo, lost } = replayOf("", "")

  beforeAll(async () => {
    fx = createSqlFixtures()
    const staff = await fx.createUser({ fullName: "Sol Équipe" })
    await fx.makeStaff(staff.id)
    o = await fx.buildReferenceOrg()
    origin = (await fx.admin<{ id: string }[]>`select id from platform.erasures_origin`)[0].id
    root = (await fx.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${o.org.id} and parent_id is null`)[0].id
    everyone = { owner_kind: "org", owner_id: o.org.id }
    ;({ replay, redo, lost } = replayOf(origin, staff.email))
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  const to = (person: string) => ({ owner_kind: "user", owner_id: person })
  const later = (seconds: number) => new Date(Date.parse(AT) + seconds * 1000).toISOString()
  const reviews = (lines: string[]) => lines.filter((line) => line.startsWith("  à revoir à la main : "))
  const kindsOf = (lines: string[]) => reviews(lines).map((line) => line.match(/main : (\w+)/)?.[1] ?? "").sort()
  const numbersOf = (lines: string[]) => reviews(lines).map((line) => line.match(/\[n° (\S+)\]$/)?.[1] ?? "")

  /** Un geste du README, ses noms à remplir remplis, dans une transaction. */
  async function gesture(kind: string, values: Record<string, string>) {
    const block = README.match(new RegExp(`\`\`\`sql\n-- ${kind}\n([^]*?)\`\`\``))?.[1] ?? ""
    const text = Object.entries(values).reduce((said, [name, value]) => said.replaceAll(`<${name}>`, value), block)
    expect(text).not.toMatch(/^$|<[a-z_ ]+>/)
    await fx.admin.begin((sql) => sql.unsafe(text))
  }

  /** Un dossier d'hier et sa page, dans l'espace de toute l'organisation. */
  async function folder(under: { id: string; path: string } | null = null) {
    const at = `${under ? `${under.path}/` : ""}r_${hex(4)}`
    const id = await fx.createNode(o.org.id, { parentId: under?.id ?? root, path: at, ownerKind: "org" })
    const child = await fx.createNode(o.org.id, { parentId: id, path: `${at}/page`, ownerKind: "org" })
    await fx.admin`update platform.nodes set created_at = ${DAY_AGO} where id in ${fx.admin([id, child])}`
    return { id, path: at, child }
  }

  /** Un compte d'hier, avec un secret. */
  async function account() {
    const id = await fx.createAccount(o.org.id, { ownerKind: "org", label: `Compte ${hex(4)}` })
    await fx.admin`update platform.accounts set secret_ciphertext = 'v1.x', secret_updated_at = ${DAY_AGO}, created_at = ${DAY_AGO} where id = ${id}`
    return id
  }

  it("should read every level the database allows, on an account as on a page", async () => {
    const [{ said }] = await fx.admin<{ said: string }[]>`select pg_get_constraintdef(oid) as said from pg_constraint where conname = 'access_rules_level_check'`
    const levels = [...new Set([...said.matchAll(/'(\w+)'::text/g)].map(([, level]) => level))]
    expect(levels.length).toBeGreaterThan(3)
    const rule = (level: string) => ({ kind: "access_rule", subject: { target_kind: "account", target_id: randomUUID(), subject_kind: "user", subject_id: randomUUID(), level } })
    expect([...levels, "removed"].filter((level) => !hasFields(rule(level)))).toEqual([])
    expect(hasFields(rule("owner"))).toBe(false)
  })

  it("should disable an account again, unless it was enabled since, and leave its secret", async () => {
    const store = memoryList()
    const [off, on, young] = [await account(), await account(), await account()]
    await fx.admin`update platform.accounts set created_at = now() where id = ${young}`
    for (const id of [off, on, young]) lost(store, "account_disabled", { id })
    lost(store, "account_enabled", { id: on }, later(1))
    expect((await redo(store)).code).toBe(0)
    const rows = await fx.admin<{ id: string; status: string; secret: string }[]>`select id, status, secret_ciphertext as secret from platform.accounts where id in ${fx.admin([off, on, young])}`
    expect(Object.fromEntries(rows.map(({ id, status, secret }) => [id, [status, secret]]))).toEqual({ [off]: ["disabled", "v1.x"], [on]: ["active", "v1.x"], [young]: ["active", "v1.x"] })
  }, SETUP_TIMEOUT)

  it("should keep a line to review until the database is as wanted, by the gestures of the README", async () => {
    const { admin } = fx
    const store = memoryList()
    const lea = o.people.lea
    const [closed, given, away, trashed] = [await folder(), await folder(), await folder(), await folder()]
    const [secret, enabled] = [await account(), await account()]
    const [team] = await admin<{ id: string }[]>`select id from platform.teams where org_id = ${o.org.id} limit 1`
    await admin`insert into platform.access_rules (org_id, node_id, subject_org, level) values (${o.org.id}, ${closed.id}, true, 'none')`
    await admin`update platform.nodes set deleted_at = ${DAY_AGO} where id in ${admin([trashed.id, trashed.child])}`
    await admin`update platform.accounts set status = 'disabled' where id = ${enabled}`
    await admin`update platform.orgs set settings = settings || '{"open_entry":{"enabled":true,"email_domains":["a.example.invalid"]}}'::jsonb where id = ${o.org.id}`
    const rule = { target_kind: "account", target_id: secret, subject_kind: "user", subject_id: lea.id }
    lost(store, "access_rule", { ...rule, level: "read" })
    lost(store, "access_rule", { ...rule, level: "sensitive" }, later(1))
    lost(store, "access_rule", { ...rule, target_id: randomUUID(), level: "none" })
    lost(store, "node_moved", { id: given.id, parent_id: root, ...to(lea.id) })
    lost(store, "node_left", { id: away.id, parent_id: closed.id, ...everyone })
    lost(store, "node_restored", { id: trashed.id })
    lost(store, "team", { id: team.id, org_id: o.org.id })
    lost(store, "account_secret", { id: secret })
    lost(store, "account_enabled", { id: enabled })
    lost(store, "open_entry_reduced", { id: o.org.id })
    const all = ["access_rule", "account_enabled", "account_secret", "node_left", "node_moved", "node_restored", "open_entry_reduced", "team"]

    const first = await redo(store)
    expect([first.code, first.adopted, kindsOf(first.lines)]).toEqual([1, false, all])
    expect(first.lines.at(-1)).toContain("Service à garder fermé")
    expect(reviews(first.lines).find((line) => line.includes("access_rule"))).toMatch(/pour la personne .+@.+ : aucune règle dans la base restaurée, sensitive avant la perte\) \[n° /)
    // Un second passage sans rien régler dit la même chose.
    const second = await redo(store)
    expect([second.code, second.adopted, reviews(second.lines)]).toEqual([1, false, reviews(first.lines)])

    await gesture("access_rule", { cible: "account_id", sujet: "subject_user_id", "nodes ou accounts": "accounts", target_id: secret, subject_id: lea.id, level: "sensitive" })
    await gesture("node_moved", { id: given.id, parent_id: root, owner_id: lea.id })
    await gesture("node_left", { id: away.id, parent_id: closed.id })
    await gesture("node_restored", { id: trashed.id })
    await gesture("team", { id: team.id })
    await gesture("account_secret", { id: secret })
    await gesture("account_enabled", { id: enabled })
    await gesture("open_entry_reduced", { id: o.org.id })
    const nodes = await admin<{ id: string; path: string; owner: string | null; trashed: boolean }[]>`select id, path, owner_user_id as owner, deleted_at is not null as trashed from platform.nodes where id in ${admin([given.child, away.child, trashed.child])}`
    expect(Object.fromEntries(nodes.map(({ id, ...node }) => [id, node]))).toEqual({
      [given.child]: { path: `${given.path}/page`, owner: lea.id, trashed: false },
      [away.child]: { path: `${closed.path}/${away.path}/page`, owner: null, trashed: false },
      [trashed.child]: { path: `${trashed.path}/page`, owner: null, trashed: false },
    })
    expect((await admin`select 1 from platform.team_members where team_id = ${team.id}`)).toHaveLength(0)

    // L'équipe ne se relit pas : elle attend d'être acquittée, seule une ligne à revoir peut l'être, et le journal le garde.
    const third = await redo(store)
    expect([third.code, third.adopted, kindsOf(third.lines)]).toEqual([1, false, ["team"]])
    const [number] = numbersOf(third.lines)
    const wrong = randomUUID()
    expect((await replay(store, false, { reviewed: [wrong] })).lines.at(-1)).toContain(`--reviewed : aucune ligne à revoir au n° ${wrong}`)
    const last = await redo(store, { reviewed: [number] })
    expect([last.code, last.adopted, reviews(last.lines)]).toEqual([0, true, []])
    const [line] = await admin<{ args: { reviewed: string[] } }[]>`select args from platform.admin_journal where target = ${`erasures:${last.dry.print}`}`
    expect(line.args.reviewed).toEqual([number])
    expect((await redo(store)).lines.at(-1)).toContain("0 à revoir à la main.")
  }, SETUP_TIMEOUT)

  it("should review a moved content only where a rule or a link differs between both places", async () => {
    const store = memoryList()
    const top = await folder()
    const [left, right] = [await folder(top), await folder(top)]
    const page = await folder(left)
    await fx.admin`insert into platform.access_rules (org_id, node_id, subject_org, level) values (${o.org.id}, ${top.id}, true, 'read')`
    lost(store, "node_left", { id: page.id, parent_id: right.id, ...everyone })
    // La même règle au-dessus des deux lieux : rien à revoir.
    const same = await replay(store, false)
    expect(kindsOf(same.lines)).toEqual([])
    expect(same.lines).toContainEqual(expect.stringContaining("(déplacé depuis, sous les mêmes accès)"))
    await fx.admin`insert into platform.node_shares (org_id, node_id, include_children) values (${o.org.id}, ${left.id}, true)`
    expect(kindsOf((await replay(store, false)).lines)).toEqual(["node_left"])
  }, SETUP_TIMEOUT)

  it("should bring a page given to a person back to its folder too, so that no link above still shows it", async () => {
    const { admin } = fx
    const store = memoryList()
    const lea = o.people.lea.id
    const [space] = await admin<{ id: string; path: string }[]>`select id, path from platform.nodes where org_id = ${o.org.id} and owner_user_id = ${lea} and parent_id = (select id from platform.nodes where org_id = ${o.org.id} and path = 'private')`
    const open = await folder()
    const page = await folder(open)
    await admin`insert into platform.node_shares (org_id, node_id, include_children) values (${o.org.id}, ${open.id}, true)`
    lost(store, "node_moved", { id: page.id, parent_id: space.id, ...to(lea) })
    const where = async () => (await admin<{ parent: string; owner: string | null; path: string }[]>`select parent_id as parent, owner_user_id as owner, path from platform.nodes where id = ${page.id}`)[0]

    expect(reviews((await redo(store)).lines)[0]).toMatch(new RegExp(`était passé à la personne .+@.+ et avait été déplacé dans ${space.path}\\) \\[n° `))
    // Le propriétaire seul ne suffit pas : la page est encore sous le lien.
    await admin`update platform.nodes set owner_kind = 'user', owner_user_id = ${lea} where id in ${admin([page.id, page.child])}`
    expect(kindsOf((await replay(store, false)).lines)).toEqual(["node_moved"])
    await admin`update platform.nodes set owner_kind = 'org', owner_user_id = null where id in ${admin([page.id, page.child])}`

    await gesture("node_moved", { id: page.id, parent_id: space.id, owner_id: lea })
    expect(await where()).toEqual({ parent: space.id, owner: lea, path: `${space.path}/${page.path.split("/").at(-1)}` })
    const done = await redo(store)
    expect([done.code, done.adopted, reviews(done.lines)]).toEqual([0, true, []])
  }, SETUP_TIMEOUT)

  it("should give every page under a content put back by the gesture of node_moved its right path", async () => {
    const { admin } = fx
    const store = memoryList()
    const { lea, marc } = o.people
    const target = await folder()
    const page = await folder(await folder())
    const deep = await fx.createNode(o.org.id, { parentId: page.child, path: `${page.path}/page/fond`, ownerKind: "org" })
    // Une page d'un autre espace, sous le même contenu : elle garde son propriétaire, et suit.
    const other = await fx.createNode(o.org.id, { parentId: page.id, path: `${page.path}/autre`, ownerKind: "user", ownerUserId: marc.id })
    lost(store, "node_moved", { id: page.id, parent_id: target.id, ...to(lea.id) })
    expect(kindsOf((await redo(store)).lines)).toEqual(["node_moved"])

    await gesture("node_moved", { id: page.id, parent_id: target.id, owner_id: lea.id })
    const rows = await admin<{ id: string; path: string; owner: string | null }[]>`select id, path, owner_user_id as owner from platform.nodes where id in ${admin([page.id, page.child, deep, other])}`
    const top = `${target.path}/${page.path.split("/").at(-1)}`
    expect(Object.fromEntries(rows.map(({ id, ...node }) => [id, node]))).toEqual({
      [page.id]: { path: top, owner: lea.id },
      [page.child]: { path: `${top}/page`, owner: lea.id },
      [deep]: { path: `${top}/page/fond`, owner: lea.id },
      [other]: { path: `${top}/autre`, owner: marc.id },
    })
    expect((await redo(store)).code).toBe(0)
  }, SETUP_TIMEOUT)

  it("should read only the last place of a content moved twice", async () => {
    const store = memoryList()
    const [page, first, last] = [await folder(), await folder(), await folder()]
    for (const { id } of [first, last]) await fx.admin`insert into platform.access_rules (org_id, node_id, subject_org, level) values (${o.org.id}, ${id}, true, 'none')`
    lost(store, "node_left", { id: page.id, parent_id: first.id, ...everyone })
    lost(store, "node_moved", { id: page.id, parent_id: first.id, ...to(o.people.lea.id) }, later(1))
    lost(store, "node_left", { id: page.id, parent_id: last.id, ...to(o.people.lea.id) }, later(2))
    const said = reviews((await replay(store, false)).lines)
    expect(said).toHaveLength(1)
    expect(said[0]).toMatch(new RegExp(`node_left, .*était passé à la personne .+ et avait été déplacé dans ${last.path}\\)`))
  }, SETUP_TIMEOUT)

  it("should never put aside together what an earlier signing secret signed, and read it once given that secret", async () => {
    const store = memoryList()
    const user = await fx.createUser()
    await fx.addMember(o.org.id, user.id)
    await fx.admin`update platform.members set created_at = ${DAY_AGO} where user_id = ${user.id}`
    const isMember = async () => (await fx.admin`select 1 from platform.members where user_id = ${user.id}`).length === 1
    const until = new Date(LOSS.getTime() - 1_200_000).toISOString().replace(/\.\d+Z/, "Z")
    const before = seal({ id: randomUUID(), kind: "member", subject: { org_id: o.org.id, user_id: user.id }, at: AT }, origin, OLD_KEY)
    store.drop(erasureKey(before), JSON.stringify(before))
    store.drop(`erasures/${AT.slice(0, 10)}/${randomUUID()}.json`, JSON.stringify({ ...before, id: randomUUID() }))
    lost(store, "invitation", { id: randomUUID() })

    const stopped = (await replay(store, false, { until, skip: ["unsigned"] })).lines.at(-1) ?? ""
    expect(stopped).toContain("1 objet(s) douteux")
    expect(stopped).toContain(`  ${erasureKey(before)} : signé d'un autre secret, ou changé depuis`)
    expect(stopped).toContain("relancez avec l'ancien dans PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS")
    const env = { PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS: OLD_KEY }
    expect([(await redo(store, { until, skip: ["unsigned"], env })).code, await isMember()]).toEqual([0, false])
    expect((await replay(store, false, { until, env: { PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS: "court" } })).lines.at(-1)).toBe("erasures replay : PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS attend un secret d'au moins 32 caractères")
  }, SETUP_TIMEOUT)

  it("should name an organisation whose second factor was required or lifted since, by its last state only", async () => {
    const { admin } = fx
    const store = memoryList()
    const [required, lifted, back] = [await fx.createOrg(), await fx.createOrg(), await fx.createOrg()]
    const requires = async (id: string) => (await admin`select 1 from platform.second_factor_orgs where org_id = ${id}`).length === 1
    await admin`insert into platform.second_factor_orgs (org_id) values (${lifted.id})`
    lost(store, "second_factor_required", { org_id: required.id })
    lost(store, "second_factor_required", { org_id: lifted.id })
    lost(store, "second_factor_lifted", { org_id: lifted.id }, later(1))
    // Exigé puis levé depuis la sauvegarde : la base restaurée est déjà comme il faut. Une organisation partie : rien à revoir.
    lost(store, "second_factor_required", { org_id: back.id })
    lost(store, "second_factor_lifted", { org_id: back.id }, later(1))
    lost(store, "second_factor_required", { org_id: randomUUID() })

    const run = await redo(store)
    expect([run.code, run.adopted, kindsOf(run.lines)]).toEqual([1, false, ["second_factor_lifted", "second_factor_required"]])
    const said = reviews(run.lines).join("\n")
    expect(said).toContain(`(${required.slug} exigeait un second facteur, la base restaurée ne l'exige pas)`)
    expect(said).toContain(`(${lifted.slug} n'exigeait plus de second facteur, la base restaurée l'exige)`)
    // Nommées, jamais changées par la commande.
    expect([await requires(required.id), await requires(lifted.id)]).toEqual([false, true])

    await gesture("second_factor_required", { organisation: required.slug })
    await gesture("second_factor_lifted", { organisation: lifted.slug })
    expect([await requires(required.id), await requires(lifted.id), await requires(back.id)]).toEqual([true, false, false])
    const done = await redo(store)
    expect([done.code, done.adopted, reviews(done.lines)]).toEqual([0, true, []])
  }, SETUP_TIMEOUT)

  it("should restore the block of the platform team, count what it leaves open, never lift it by itself, and keep the client's last word", async () => {
    const { admin } = fx
    const store = memoryList()
    const [closed, replaced, allowed, back, since] = [await fx.createOrg(), await fx.createOrg(), await fx.createOrg(), await fx.createOrg(), await fx.createOrg()]
    const blocks = async (id: string) => (await admin<{ origin: string }[]>`select origin from platform.platform_access_blocks where org_id = ${id} and lifted_at is null`).map(({ origin: from }) => from)
    const [{ id: helper }] = await admin<{ id: string }[]>`select user_id as id from platform.platform_staff limit 1`
    const open = (id: string) => admin`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${id}, ${helper}, ${helper}, 'essai')`
    const block = (id: string, from: string, at = AT) => lost(store, "platform_access_blocked", { org_id: id, origin: from }, at)
    await admin`insert into platform.platform_access_blocks (org_id, blocked_at, origin) values (${replaced.id}, ${DAY_AGO}, 'history'), (${allowed.id}, ${DAY_AGO}, 'access')`
    await admin`insert into platform.platform_access_blocks (org_id, blocked_at, origin, lifted_at) values (${since.id}, ${DAY_AGO}, 'access', now())`
    await open(closed.id)
    block(closed.id, "access")
    block(replaced.id, "seat")
    lost(store, "platform_access_allowed", { org_id: allowed.id })
    // Fermée puis autorisée depuis la sauvegarde : rien à refaire. Levée depuis la restauration : laissée. Partie : rien.
    block(back.id, "access")
    lost(store, "platform_access_allowed", { org_id: back.id }, later(1))
    block(since.id, "access")
    block(randomUUID(), "access")

    const run = await redo(store)
    expect([run.code, run.adopted, kindsOf(run.lines)]).toEqual([1, false, ["platform_access_allowed"]])
    expect(reviews(run.lines)[0]).toContain(`(${allowed.slug} autorisait de nouveau l'équipe plateforme, la base restaurée la bloque)`)
    expect([await blocks(closed.id), await blocks(replaced.id), await blocks(allowed.id), await blocks(back.id), await blocks(since.id)]).toEqual([["access"], ["seat"], ["access"], [], []])
    const notes = run.lines.filter((line) => line.includes("platform_access_blocked") && line.includes("en cours, que le blocage ne ferme pas"))
    expect(notes).toEqual([expect.stringMatching(new RegExp(`organisation ${closed.slug}.*1 accès de l'équipe plateforme en cours`))])
    await admin`update platform.platform_grants set revoked_at = now() where org_id = ${closed.id}`
    await expect(open(closed.id)).rejects.toThrow("access_blocked")
    await open(back.id)

    const done = await redo(store, { reviewed: numbersOf(run.lines) })
    expect([done.code, done.adopted, await blocks(allowed.id)]).toEqual([0, true, ["access"]])
  }, SETUP_TIMEOUT)

  it("should put aside by motive, count it, name what is signed but late, and remember it for the same loss", async () => {
    const store = memoryList()
    // Une perte à elle : ce qui est écarté est retenu pour cet instant, et les autres essais ont le leur.
    const at = (seconds: number) => new Date(LOSS.getTime() + seconds * 1000).toISOString().replace(/\.\d+Z/, "Z")
    const until = at(-600)
    const [member, waiting] = [await fx.createUser(), await fx.createUser()]
    for (const { id } of [member, waiting]) await fx.addMember(o.org.id, id)
    await fx.admin`update platform.members set created_at = ${DAY_AGO} where user_id in ${fx.admin([member.id, waiting.id])}`
    const isMember = async (id: string) => (await fx.admin`select 1 from platform.members where user_id = ${id}`).length === 1
    lost(store, "member", { org_id: o.org.id, user_id: member.id })
    const unsigned = () => store.drop(`erasures/${AT.slice(0, 10)}/${randomUUID()}.json`, JSON.stringify({ kind: "org" }))
    for (let i = 0; i < 60; i++) unsigned()
    const erasure = seal({ id: randomUUID(), kind: "member", subject: { org_id: o.org.id, user_id: waiting.id }, at: AT }, origin, KEY)
    store.drop(erasureKey(erasure), JSON.stringify(erasure), at(-580))

    const stopped = (await replay(store, false, { until })).lines.at(-1) ?? ""
    expect(stopped).toContain("61 objet(s) douteux")
    expect(stopped).toContain("60 non signé(s) ou illisible(s) : --skip unsigned")
    expect(stopped).toContain("1 postérieur(s) à --until : --skip late")
    expect((await replay(store, false, { until, skip: ["unsigned"] })).lines.at(-1)).toContain("1 objet(s) douteux")

    const skip = ["unsigned", "late"]
    const before = await replay(store, false, { until, skip })
    unsigned()
    expect((await replay(store, false, { until, skip })).print).not.toBe(before.print)
    const run = await redo(store, { until, skip })
    expect([run.code, await isMember(member.id), await isMember(waiting.id)]).toEqual([0, false, true])
    expect(run.dry.lines).toContain("  écartés ensemble : 61 non signé(s) ou illisible(s)")
    expect(run.dry.lines).toContainEqual(expect.stringContaining(`  à juger à la main : member, organisation ${o.org.slug}, personne ${waiting.email}, du ${AT} (déposé après --until`))
    expect(run.dry.lines).toContain(`  retraits par organisation : ${o.org.slug} 1`)
    const [line] = await fx.admin<{ args: object }[]>`select args from platform.admin_journal where target = ${`erasures:${run.dry.print}`}`
    expect(line.args).toMatchObject({ skipped: [], skipped_all: { late: 1, unsigned: 61 } })
    expect(JSON.stringify(line)).not.toContain("@")

    // Retenu au passage suivant, sans le redire ; un autre instant de la perte en juge de nouveau, et refait ce qui est vrai.
    expect((await redo(store, { until })).code).toBe(0)
    expect(await isMember(waiting.id)).toBe(true)
    expect((await replay(store, false, { until: at(-560) })).lines.at(-1)).toContain("61 objet(s) douteux")
    expect([(await redo(store, { until: at(-560), skip: ["unsigned"] })).code, await isMember(waiting.id)]).toEqual([0, false])
  }, SETUP_TIMEOUT)
})
