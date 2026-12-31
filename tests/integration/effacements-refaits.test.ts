// @vitest-environment node
// `oto-platform erasures replay` (base et portabilité, § Effacements gardés hors de la base), sur une vraie base qui ne
// connaît pas les effacements du stockage : celle d'une sauvegarde restaurée, où la ligne est et l'effacement n'est pas. La
// commande dit à blanc ce qui est à refaire, ne le refait que sur l'empreinte relue et les noms confirmés, une fois, laisse
// une ligne née après, et s'arrête sur tout objet douteux. Ce qu'une personne doit revoir, et ce qui s'écarte
// ensemble : `effacements-revus.test.ts` ; ce que la base inscrit : `effacements-inscrits.test.ts`. Suite portable : le job `bare-postgres` la joue.
import { createHash, randomUUID } from "crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { seal } from "../../packages/plateforme/cli/erasures-seal.mjs"
import { erasureKey } from "../../packages/plateforme/cli/erasures-store.mjs"
import { memoryFileStore } from "../../packages/plateforme/server/files/memory"
import { AT, DAY_AGO, HOUR, KEY, LOSS, memoryList, replayOf } from "../helpers/erasures"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const SUITE = "erasures redone after a restoration"
describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let staff: SqlUser
  let origin: string
  let { replay, redo, lost } = replayOf("", "")

  beforeAll(async () => {
    fx = createSqlFixtures()
    staff = await fx.createUser({ fullName: "Sol Équipe" })
    await fx.makeStaff(staff.id)
    o = await fx.buildReferenceOrg()
    origin = (await fx.admin<{ id: string }[]>`select id from platform.erasures_origin`)[0].id
    ;({ replay, redo, lost } = replayOf(origin, staff.email))
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  /** Une personne entrée dans l'organisation, et chez l'émetteur, il y a un jour ; `since` : une autre date. */
  async function oldMember(role: "admin" | "member" = "member", since = DAY_AGO): Promise<SqlUser> {
    const user = await fx.createUser()
    await fx.addMember(o.org.id, user.id, { role })
    await fx.admin`update platform.members set created_at = ${since} where org_id = ${o.org.id} and user_id = ${user.id}`
    await fx.admin`insert into platform.identities (issuer, subject, user_id, created_at) values ('https://issuer.example.invalid', ${user.id}, ${user.id}, ${since})`
    await fx.admin`update platform.nodes set created_at = ${since} where owner_user_id = ${user.id}`
    return user
  }

  const count = async (rows: PromiseLike<{ readonly length: number }>) => (await rows).length
  const isMember = async (id: string) => (await count(fx.admin`select 1 from platform.members where org_id = ${o.org.id} and user_id = ${id}`)) === 1
  const ids = (user: SqlUser) => ({ org_id: o.org.id, user_id: user.id })

  /** Une organisation d'hier, avec un fichier au stockage. */
  async function oldOrg() {
    const org = await fx.buildReferenceOrg(o.people)
    await fx.admin`update platform.orgs set created_at = ${DAY_AGO} where id = ${org.org.id}`
    const bucket = memoryFileStore()
    await bucket.put(`${org.org.id}/${randomUUID()}`, new Uint8Array([1]), "text/plain")
    return { id: org.org.id, slug: org.org.slug, bucket, exists: async () => (await count(fx.admin`select 1 from platform.orgs where id = ${org.org.id}`)) === 1 }
  }

  it("should say what is to do, write nothing, then do it once and leave what was born after", async () => {
    const { admin } = fx
    const store = memoryList()
    const [excluded, demoted, forgotten, back] = [await oldMember(), await oldMember("admin"), await oldMember(), await oldMember("member", new Date())]
    lost(store, "member", ids(excluded))
    lost(store, "member_exclusion", ids(excluded))
    lost(store, "member_role", ids(demoted))
    // Inscrits ensemble : la personne passe en dernier, et rien d'elle ne reste.
    lost(store, "person", { user_id: forgotten.id })
    lost(store, "member", ids(forgotten))
    lost(store, "member_exclusion", ids(forgotten))
    lost(store, "member", ids(back))
    lost(store, "invitation", { id: randomUUID() })
    const state = async () => ({
      excluded: await isMember(excluded.id),
      exclusions: await count(admin`select 1 from platform.member_exclusions where user_id in ${admin([excluded.id, forgotten.id])}`),
      role: (await admin<{ role: string }[]>`select role from platform.members where org_id = ${o.org.id} and user_id = ${demoted.id}`)[0].role,
      identity: await count(admin`select 1 from platform.identities where user_id = ${forgotten.id}`),
      back: await isMember(back.id),
    })

    const before = await state()
    const dry = await replay(store, false)
    expect(dry.code).toBe(0)
    expect(dry.lines.at(-2)).toBe("erasures replay : 0 déjà dans la base, 6 à refaire, 1 rien à refaire, 1 laissé, né après, 0 refusé, 0 à revoir à la main.")
    expect(await state()).toEqual(before)

    const run = await redo(store)
    expect(run.code).toBe(0)
    const after = { excluded: false, exclusions: 1, role: "member", identity: 0, back: true }
    expect(await state()).toEqual(after)
    expect(await count(admin`select 1 from platform.admin_journal where target = ${`erasures:${run.dry.print}`} and user_id = ${staff.id}`)).toBe(1)

    // Relancée : tout est connu ; la personne exclue, réinvitée depuis, reste.
    await fx.addMember(o.org.id, excluded.id)
    expect((await redo(store)).lines.at(-1)).toBe("erasures replay : 8 déjà dans la base, 0 refait, 0 rien à refaire, 0 laissé, né après, 0 refusé, 0 à revoir à la main.")
    expect(await state()).toEqual({ ...after, excluded: true })
  }, SETUP_TIMEOUT)

  it("should count everything a person has before forgetting them, even without an identity, and leave who came after", async () => {
    const { admin } = fx
    const store = memoryList()
    const [gone, returned] = [await oldMember(), await oldMember()]
    await admin`delete from platform.identities where user_id in ${admin([gone.id, returned.id])}`
    await admin`delete from platform.erasures where subject ->> 'user_id' in ${admin([gone.id, returned.id])}`
    const [space] = await admin<{ id: string; path: string }[]>`select id, path from platform.nodes where org_id = ${o.org.id} and owner_user_id = ${gone.id}`
    const mine = await fx.createNode(o.org.id, { parentId: space.id, path: `${space.path}/page` })
    await admin`update platform.nodes set created_at = ${DAY_AGO} where id = ${mine}`
    await admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level, created_at) values (${o.org.id}, ${o.nodes.ventes}, ${gone.id}, 'read', ${DAY_AGO}), (${o.org.id}, ${o.nodes.ventes}, ${returned.id}, 'read', now())`
    lost(store, "person", { user_id: gone.id })
    lost(store, "person", { user_id: returned.id })
    const dry = await replay(store, false)
    expect(dry.lines).toContainEqual(expect.stringMatching(new RegExp(`à refaire : person, personne ${gone.email}, .*1 appartenance\\(s\\), 3 contenu\\(s\\), 1 règle\\(s\\) d'accès`)))
    expect(dry.lines).toContainEqual(expect.stringContaining(`laissé, né après : person, personne ${returned.email}`))
    expect((await redo(store)).code).toBe(0)
    expect([await isMember(gone.id), await isMember(returned.id), await count(admin`select 1 from platform.nodes where id = ${mine}`)]).toEqual([false, true, 0])
  }, SETUP_TIMEOUT)

  it("should do nothing unless what was read is what is there, and each organisation and person is named", async () => {
    const store = memoryList()
    const org = await oldOrg()
    lost(store, "org", { id: org.id })
    const dry = await replay(store, false, { bucket: org.bucket })
    expect(dry.lines).toContainEqual(expect.stringMatching(new RegExp(`à refaire : org, id=${org.id}, .*\\(${org.slug}, « .+ » : \\d+ membre\\(s\\), \\d+ contenu\\(s\\), 1 fichier\\(s\\) au stockage\\)`)))
    // Le nom à confirmer se lit sur sa ligne ; ni la suite à donner ni le refus ne le redisent.
    const unnamed = (await replay(store, true, { bucket: org.bucket, expect: dry.print })).lines.at(-1)
    expect(unnamed).toContain("rien n'est refait : 1 organisation(s) ou personne(s) à supprimer ne sont pas nommées par --confirm")
    expect([dry.lines.at(-1), unnamed].join()).not.toMatch(new RegExp(`${org.slug}|${org.id}`))

    // Un effacement de plus depuis l'essai à blanc.
    lost(store, "invitation", { id: randomUUID() })
    const run = await replay(store, true, { bucket: org.bucket, expect: dry.print, confirm: [org.slug] })
    expect([run.code, run.lines.at(-1)]).toEqual([1, expect.stringContaining(`rien n'est refait : --expect ${dry.print} n'est pas l'empreinte d'aujourd'hui`)])
    expect([await org.exists(), org.bucket.objects.size]).toEqual([true, 1])

    expect((await redo(store, { bucket: org.bucket })).code).toBe(0)
    expect([await org.exists(), org.bucket.objects.size]).toEqual([false, 0])
  }, SETUP_TIMEOUT)

  it("should stop on every doubtful object, name why, and go on once each is put aside", async () => {
    const store = memoryList()
    const kept = await oldMember()
    const day = AT.slice(0, 10)
    const good = lost(store, "member", ids(kept))
    const object = (change: object, { key = KEY, list = origin, modified = AT, at = AT, path = "" } = {}) => {
      const erasure = { ...seal({ id: randomUUID(), kind: "org", subject: { id: o.org.id }, at }, list, key), ...change }
      const stored = path || erasureKey(erasure)
      store.drop(stored, JSON.stringify(erasure), modified)
      return stored
    }
    const other = randomUUID()
    const doubts: [string, string][] = [
      [object({}, { key: hex(32) }), "signé d'un autre secret, ou changé depuis"],
      [object({ signature: undefined }), "signature absente ou d'une autre liste"],
      [object({ subject: { id: randomUUID() } }), "signé d'un autre secret, ou changé depuis"],
      [object({}, { list: other }), `d'une autre liste (${other}) : mauvaise base, ou --list ${other}`],
      [object({}, { at: "2099-01-01T00:00:00Z", path: `erasures/${day}/${randomUUID()}.json` }), "sa clé ne dit ni son jour ni son identifiant"],
      [object({}, { modified: new Date().toISOString() }), "déposé après --until"],
      [object({}, { at: new Date(LOSS.getTime() + 1000).toISOString() }), "daté d'après --until"],
    ]
    // Une clé que n'importe qui a pu nommer : à l'écran, jamais au journal.
    const named = `erasures/${day}/nom.reconnaissable@example.invalid.json`
    store.drop(named, "pas du JSON")
    doubts.push([named, "illisible"])
    const run = await replay(store, true, { expect: "x", confirm: [o.org.slug] })
    expect(run.code).toBe(1)
    const said = run.lines.at(-1) ?? ""
    expect(said).toContain("8 objet(s) douteux, rien n'est refait")
    for (const [key, reason] of doubts) expect(said).toContain(`  ${key} : ${reason}`)
    expect(await isMember(kept.id)).toBe(true)

    expect((await replay(store, false, { skip: ["erasures/absent.json"] })).lines.at(-1)).toContain("--skip : aucun objet lu à erasures/absent.json")
    const skip = doubts.map(([key]) => key)
    const done = await redo(store, { skip })
    expect(done.code).toBe(0)
    expect(done.dry.lines.filter((line) => line.startsWith("  écarté : "))).toHaveLength(8)
    expect(await isMember(kept.id)).toBe(false)
    const [line] = await fx.admin<{ args: { skipped: string[] } }[]>`select * from platform.admin_journal where target = ${`erasures:${done.dry.print}`}`
    const trace = `hors format, sha256 ${createHash("sha256").update(named).digest("hex")}`
    expect(line.args.skipped).toEqual([...skip].sort().map((key) => (key === named ? trace : key)))
    expect(JSON.stringify(line)).not.toMatch(/reconnaissable|@/i)
    expect(good).not.toBe("")
  }, SETUP_TIMEOUT)

  it("should keep the signed version of an object written over, and say it has several", async () => {
    const store = memoryList()
    const gone = await oldMember()
    const key = lost(store, "member", ids(gone))
    store.drop(key, JSON.stringify({ kind: "invitation" }), new Date().toISOString())
    store.drop(key, "", new Date().toISOString(), true)
    const run = await redo(store)
    expect(run.dry.lines).toContain(`  à savoir : ${key} : 3 versions, dont 2 écartée(s)`)
    expect([run.code, await isMember(gone.id)]).toEqual([0, false])
    // Connu de la base, un objet sorti du stockage à sa date n'arrête plus rien.
    store.objects.splice(0, 2)
    expect((await replay(store, false)).lines.at(-2)).toContain("0 déjà dans la base, 0 à refaire")
  })

  it("should put a page back in the trash with what is under it, and cut a public link down, both to undo", async () => {
    const { admin } = fx
    const store = memoryList()
    const [parent] = await admin<{ path: string }[]>`select path from platform.nodes where id = ${o.nodes.ventes}`
    const tree = async () => {
      const path = `${parent.path}/d_${hex(4)}`
      const folder = await fx.createNode(o.org.id, { parentId: o.nodes.ventes, path })
      const child = await fx.createNode(o.org.id, { parentId: folder, path: `${path}/page` })
      await admin`update platform.nodes set created_at = ${DAY_AGO} where id in ${admin([folder, child])}`
      return { folder, child }
    }
    const [trashed, restored, still] = [await tree(), await tree(), await tree()]
    await admin`update platform.nodes set deleted_at = ${DAY_AGO} where id in ${admin([still.folder, still.child])}`
    const [link] = await admin<{ id: string }[]>`insert into platform.node_shares (org_id, node_id, include_children, created_at) values (${o.org.id}, ${restored.folder}, true, ${DAY_AGO}) returning id`
    lost(store, "node_trashed", { id: trashed.folder })
    lost(store, "node_trashed", { id: restored.folder })
    lost(store, "node_restored", { id: restored.folder }, new Date(Date.parse(AT) + 1000).toISOString())
    lost(store, "node_restored", { id: still.folder })
    lost(store, "node_share_reduced", { id: link.id })
    const run = await redo(store)
    expect(run.code).toBe(1)
    expect(run.lines).toContainEqual(expect.stringMatching(/refait : node_trashed, .*, 2 contenu\(s\), à la corbeille\)$/))
    expect(run.lines).toContainEqual(expect.stringMatching(/à revoir à la main : node_restored, .* est encore à la corbeille\) \[n° \S+\]$/))
    const live = (await admin<{ id: string }[]>`select id from platform.nodes where deleted_at is null and id in ${admin([trashed, restored, still].flatMap(({ folder, child }) => [folder, child]))}`).map(({ id }) => id)
    expect(live.sort()).toEqual([restored.folder, restored.child].sort())
    // Restaurable trente jours à compter du rejeu, non de l'effacement d'origine.
    expect(await count(admin`select 1 from platform.nodes where id = ${trashed.folder} and deleted_at > now() - interval '1 hour'`)).toBe(1)
    expect(await admin`select include_children, revoked_at from platform.node_shares where id = ${link.id}`).toEqual([{ include_children: false, revoked_at: null }])
  }, SETUP_TIMEOUT)

  it("should refuse to empty the version a connector serves, go on with the rest, and do it once another is served", async () => {
    const { admin } = fx
    const store = memoryList()
    const [connector] = await admin<{ id: string }[]>`
      with c as (insert into platform.private_connectors (org_id, name, namespace, version, created_at) values (${o.org.id}, ${`custom_${hex(4)}`}, ${`custom_${hex(4)}`}, 1, ${DAY_AGO}) returning id, org_id)
      insert into platform.private_connector_versions (private_connector_id, org_id, version, document, created_at)
      select id, org_id, v, '{"secret":"x"}'::jsonb, ${DAY_AGO} from c, generate_series(1, 2) v returning private_connector_id as id`
    const [link] = await admin<{ id: string }[]>`insert into platform.node_shares (org_id, node_id, created_at) values (${o.org.id}, ${o.nodes.ventes}, ${DAY_AGO}) returning id`
    lost(store, "private_connector_version", { private_connector_id: connector.id, version: 1 })
    lost(store, "node_share", { id: link.id })
    lost(store, "connector_closed", { org_id: o.org.id, connector: `test_${hex(4)}` })
    const run = await redo(store)
    expect(run.code).toBe(1)
    expect(run.lines.filter((line) => line.startsWith("  refusé"))).toEqual([expect.stringContaining("cette version est servie dans la base restaurée : servir une version corrigée")])
    expect(await count(admin`select 1 from platform.node_shares where id = ${link.id} and revoked_at is not null`)).toBe(1)

    await admin`update platform.private_connectors set version = 2 where id = ${connector.id}`
    expect((await redo(store)).lines.at(-1)).toContain("2 déjà dans la base, 1 refait")
    expect(await admin`select version, document, purged_at is not null as purged from platform.private_connector_versions where private_connector_id = ${connector.id} order by version`).toEqual([
      { version: 1, document: {}, purged: true },
      { version: 2, document: { secret: "x" }, purged: false },
    ])
  }, SETUP_TIMEOUT)

  it("should come back for the files of an organisation the storage kept, and never call them gone without looking", async () => {
    const store = memoryList()
    const org = await oldOrg()
    lost(store, "org", { id: org.id })
    const failing = {
      list: async (prefix: string) => {
        if (!(await org.exists())) throw new Error("storage list answered HTTP 503")
        return org.bucket.list(prefix)
      },
      remove: (key: string) => org.bucket.remove(key),
    }
    const broken = await redo(store, { bucket: failing })
    expect([broken.code, broken.lines.at(-1)]).toEqual([1, expect.stringContaining("base supprimée, stockage en échec")])
    await org.bucket.put(`${org.id}/reste`, new Uint8Array([1]), "text/plain")
    await fx.admin`insert into platform.file_removals (file_id, org_id, queued_at) values (gen_random_uuid(), ${org.id}, now() + interval '1 day')`

    const blind = await replay(store, false, { bucket: null, withoutStorage: true })
    expect([blind.code, blind.lines.filter((line) => line.startsWith("  refusé"))]).toEqual([1, [expect.stringContaining("1 fichier(s) d'elle restent à retirer du stockage")]])
    const again = await redo(store, { bucket: org.bucket })
    expect(again.dry.lines).toContainEqual(expect.stringContaining("déjà partie de la base, 1 fichier(s) restés au stockage"))
    expect([again.code, org.bucket.objects.size]).toEqual([0, 0])
    await fx.admin`delete from platform.file_removals where org_id = ${org.id}`
  }, SETUP_TIMEOUT)

  it("should count the files on their way too, of an organisation already gone, before it is confirmed", async () => {
    const store = memoryList()
    const gone = randomUUID()
    const bucket = memoryFileStore()
    for (const key of [`${gone}/joint`, `transit/${gone}/en-route`]) await bucket.put(key, new Uint8Array([1]), "text/plain")
    lost(store, "org", { id: gone })
    const run = await redo(store, { bucket })
    expect(run.dry.lines).toContainEqual(expect.stringContaining("déjà partie de la base, 2 fichier(s) restés au stockage"))
    expect([run.code, bucket.objects.size]).toEqual([0, 0])
  }, SETUP_TIMEOUT)

  it("should refuse, dry too, an organisation or a person whose accounts hold an authorization, unless told to leave it", async () => {
    const { admin } = fx
    const store = memoryList()
    const [org, person] = [await oldOrg(), await oldMember()]
    const holding = async (orgId: string, owner: string | null) => {
      const id = await fx.createAccount(orgId, owner ? { ownerKind: "user", ownerUserId: owner, label: "Compte" } : { ownerKind: "org", label: "Compte" })
      await admin`update platform.accounts set secret_ciphertext = 'v1.x', provider_grant = ${id}, created_at = ${DAY_AGO}, secret_updated_at = ${DAY_AGO} where id = ${id}`
      return id
    }
    const account = await holding(org.id, null)
    await holding(o.org.id, person.id)
    lost(store, "org", { id: org.id })
    lost(store, "person", { user_id: person.id })
    const held = expect.stringContaining("ses comptes tiennent 1 autorisation(s) chez un tiers, que cette commande ne révoque pas")
    const dry = await replay(store, false, { bucket: org.bucket })
    expect([dry.code, dry.lines.filter((line) => line.startsWith("  refusé"))]).toEqual([1, [held, held]])

    // Le compte parti dans le même passage lève le refus de l'organisation, que personne n'a nommée : elle attend le suivant.
    lost(store, "account", { id: account }, new Date(Date.parse(AT) - HOUR).toISOString())
    const run = await redo(store, { bucket: org.bucket })
    // Seul, un compte se refait ; ce qu'il tient se dit, à blanc déjà.
    expect(run.dry.lines).toContainEqual(expect.stringMatching(new RegExp(`à refaire : account, .*\\(il tient une autorisation chez un tiers, laissée sans révocation`)))
    expect([run.code, await org.exists(), await isMember(person.id)]).toEqual([1, true, true])
    expect(await count(admin`select 1 from platform.accounts where id = ${account}`)).toBe(0)

    const left = await redo(store, { bucket: org.bucket, acceptUnrevoked: true })
    expect(left.dry.lines).toContainEqual(expect.stringMatching(/à refaire : person, .*1 autorisation\(s\) chez un tiers, laissée\(s\) sans révocation/))
    expect([left.code, await org.exists(), await isMember(person.id)]).toEqual([0, false, false])
    const [{ args }] = await admin<{ args: { accept_unrevoked: boolean } }[]>`select args from platform.admin_journal where target = ${`erasures:${left.dry.print}`}`
    expect(args.accept_unrevoked).toBe(true)
  }, SETUP_TIMEOUT)

  it("should empty a journal up to its date only", async () => {
    const { admin } = fx
    const store = memoryList()
    for (const hours of [6, 4]) await admin`insert into platform.journal (org_id, method, tool, ts) values (${o.org.id}, 'tools/call', 'effacements', ${new Date(Date.now() - hours * HOUR)})`
    lost(store, "journal", { org_id: o.org.id, before: new Date(Date.now() - 5 * HOUR).toISOString() })
    expect((await redo(store)).code).toBe(0)
    expect(await count(admin`select 1 from platform.journal where org_id = ${o.org.id} and tool = 'effacements'`)).toBe(1)
  })

  it("should say which database it is on, and refuse options that would read the wrong list", async () => {
    const store = memoryList()
    const run = await replay(store, false)
    expect(run.lines[0]).toMatch(new RegExp(`^erasures replay : base \\S+ sur \\S+, liste ${origin}\\.$`))
    expect(run.lines[1]).toContain("Même endroit qu'à la naissance de sa liste")
    expect((await replay(store, false, { until: new Date(Date.now() + HOUR).toISOString() })).lines).toEqual([expect.stringContaining("--until attend l'instant de la perte, passé")])
    expect((await replay(store, false, { until: "2027-01-31" })).lines).toEqual([expect.stringContaining("--until attend l'instant de la perte, passé, avec son fuseau")])
    expect((await replay(store, false, { origin: "x" })).lines).toEqual([expect.stringContaining("--list attend l'identifiant d'une liste")])
  })
})
