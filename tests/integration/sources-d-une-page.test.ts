// @vitest-environment node
// Les sources d'une page (`docs/conception/sources-d-une-page.md`), la règle en base essayée seule, sans aucun service
// (migration `20270102083000`) : qui lit une ligne de `citations`, ce que `hidden_citations` rend, ce que `set_citations`
// pose, retire et refuse, le cycle du brouillon, la copie, la corbeille et l'oubli d'une personne. Chaque geste passe par
// le rôle de l'application, sous la session d'une personne ; la connexion d'administration ne sert qu'à semer et à relire.
// L'effacement d'une organisation, son export et son import sont dans leurs suites. Suite portable.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Tx } from "../../packages/plateforme/server/sql"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, failureOf, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser, type TestSql } from "../helpers/sql"
import { deferred } from "../helpers/verrou-consultatif"

const VERSION = "20270102083000"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "the sources of a page, in the database"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE
const SETUP_TIMEOUT = 180_000

/** Les deux sessions d'une personne : la sienne, et celle du serveur, aux mêmes claims. */
const SESSIONS = [undefined, "server"] as const

type State = "published" | "draft"
type Target = { node_id?: string; key?: string; file_id?: string; url?: string }
type Entry = Target & { label?: string; dated_on?: string }

const url = (name: string) => `https://sources.example.test/${name}`
const urls = (count: number) => Array.from({ length: count }, (_, index) => ({ url: url(String(index)) }))

describe.skipIf(!sqlConfigured || pending)(suite, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let other: SqlReferenceOrg
  /** Une page de Support et son fichier : Léa, qui écrit Ventes, ne les lit pas. */
  let hiddenPage: string
  let hiddenFile: string

  const under = <T>(who: SqlUser, query: (sql: Tx) => Promise<T>, session?: "server") => fx.as(who).tx(query, session)

  /** Une page neuve sous `parentId`, dont elle prend l'espace. */
  async function page(parentId: string, options: { kind?: "table" } = {}): Promise<string> {
    const [parent] = await fx.admin<{ org_id: string; path: string; root: boolean }[]>`select org_id, path, parent_id is null as root from platform.nodes where id = ${parentId}`
    const segment = `p${hex(5)}`
    return fx.createNode(parent.org_id, { ...options, parentId, path: parent.root ? segment : `${parent.path}/${segment}`, status: "published", revision: 1 })
  }
  /** Un fichier d'une page, ou en transit sans elle. */
  async function file(nodeId: string | null, options: { status?: "pending"; author?: string } = {}): Promise<string> {
    const [row] = await fx.admin<{ id: string }[]>`
      insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at)
      values (coalesce((select org_id from platform.nodes where id = ${nodeId}), ${o.org.id}), ${nodeId}, 'notes.txt', 'text/plain', 3, ${options.status ?? "ready"},
              ${options.author ?? o.people.paul.id}, ${nodeId ? null : new Date(Date.now() + 3_600_000)}) returning id`
    return row.id
  }

  /** Des sources posées par la connexion d'administration, à la suite, sans aucun contrôle de droit. */
  async function cite(node: string, entries: Entry[], state: State = "published"): Promise<void> {
    for (const entry of entries) {
      await fx.admin`
        insert into platform.citations (org_id, node_id, state, position, target_node_id, target_key, target_file_id, target_url, label, dated_on)
        select org_id, id, ${state}, (select coalesce(max(position), 0) + 1 from platform.citations where node_id = ${node} and state = ${state}),
               ${entry.node_id ?? null}, ${entry.key ?? null}, ${entry.file_id ?? null}, ${entry.url ?? null}, ${entry.label ?? null}, ${entry.dated_on ?? null}
          from platform.nodes where id = ${node}`
    }
  }

  const listed = async (sql: Tx | TestSql, node: string, state: State): Promise<string[]> => {
    const rows = await sql<{ target: string }[]>`
      select coalesce(target_node_id::text || coalesce('#' || target_key, ''), target_file_id::text, target_url) as target
        from platform.citations where node_id = ${node} and state = ${state} order by position`
    return rows.map((row) => row.target)
  }
  /** Les cibles de toutes les lignes, dans l'ordre, relues par la connexion d'administration. */
  const stored = (node: string, state: State = "published") => listed(fx.admin, node, state)
  /** Ce qu'une personne en obtient : ses lignes, et le nombre des autres. */
  const seen = (who: SqlUser, node: string, state: State = "published", session?: "server") =>
    under(
      who,
      async (sql) => {
        const rows = await listed(sql, node, state)
        const [{ hidden }] = await sql<{ hidden: number }[]>`select platform.hidden_citations(${node}, ${state}) as hidden`
        return { rows, hidden }
      },
      session,
    )

  async function openDraft(sql: Tx | TestSql, node: string): Promise<number> {
    const [draft] = await sql<{ base_revision: number }[]>`select base_revision from platform.open_draft(${node})`
    return draft.base_revision
  }
  const json = (value: unknown) => fx.admin.json(JSON.parse(JSON.stringify(value)))
  /** Le tampon en texte : une `Date` perdrait ses microsecondes. */
  async function setCitations(sql: Tx, node: string, set: unknown, remove: unknown = []): Promise<string> {
    const [row] = await sql<{ stamp: string }[]>`select to_json(platform.set_citations(${node}, ${json(set)}, ${json(remove)})) #>> '{}' as stamp`
    return row.stamp
  }
  async function publish(sql: Tx, node: string, base: number, stamp: string): Promise<number> {
    const [row] = await sql<{ revision: number }[]>`
      select platform.publish_node(p_node => ${node}, p_base_revision => ${base}, p_draft_stamp => ${stamp}::text::timestamptz) as revision`
    return row.revision
  }
  /** Le code et le message du refus de `set_citations`, ou `null`. */
  async function refusal(who: SqlUser, node: string, set: unknown, { remove = [], session }: { remove?: unknown; session?: "server" } = {}): Promise<string | null> {
    const failure = await failureOf(under(who, (sql) => setCitations(sql, node, set, remove), session))
    return failure && `${failure.code} ${failure.message}`
  }

  beforeAll(async () => {
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg(o.people)
    hiddenPage = await page(o.nodes.support)
    hiddenFile = await file(hiddenPage)
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  it.each(SESSIONS)("should give a source only to who reads both the page and its target, and to the others a count alone (session %s)", async (session) => {
    const { ada, lea, paul, marc } = o.people
    const [node, common] = [await page(o.nodes.ventes), await page(o.nodes.root)]
    await fx.addRule({ orgId: o.org.id, nodeId: node, userId: paul.id, level: "read" })
    // Léa est l'auteur du fichier : elle ne lit pas pour autant la page qui le porte.
    const own = await file(hiddenPage, { author: lea.id })
    const all = [hiddenPage, own, url("a"), common]
    const entries = [{ node_id: hiddenPage, label: "Nom caché" }, { file_id: own }, { url: url("a") }, { node_id: common }]
    await cite(node, entries)
    await cite(node, entries, "draft")

    // Lit les deux côtés ; lit la page, pas deux des cibles ; lit la page sans l'écrire ; ne lit que des cibles.
    expect(await seen(ada, node, "published", session)).toEqual({ rows: all, hidden: 0 })
    expect(await seen(lea, node, "published", session)).toEqual({ rows: [url("a"), common], hidden: 2 })
    expect(await seen(paul, node, "published", session)).toEqual({ rows: all, hidden: 0 })
    expect(await seen(marc, node, "published", session)).toEqual({ rows: [], hidden: 0 })
    // Le brouillon : au niveau écriture seul.
    expect(await seen(lea, node, "draft", session)).toEqual({ rows: [url("a"), common], hidden: 2 })
    expect(await seen(paul, node, "draft", session)).toEqual({ rows: [], hidden: 0 })
    // Une page cachée répond comme une page absente.
    expect(await seen(marc, node, "draft", session)).toEqual(await seen(marc, randomUUID(), "draft", session))
  })

  it("should not count the hidden sources of a draft to who only reads its page", async () => {
    const node = await page(o.nodes.root)
    await cite(node, [{ node_id: hiddenPage }], "draft")
    expect(await seen(o.people.marc, node, "draft")).toEqual({ rows: [], hidden: 0 })
    await cite(node, [{ node_id: hiddenPage }])
    expect(await seen(o.people.marc, node)).toEqual({ rows: [], hidden: 1 })
  })

  it.each(SESSIONS)("should let no session write the table itself (session %s)", async (session) => {
    const node = await page(o.nodes.ventes)
    await cite(node, [{ url: url("a") }], "draft")
    const attempts: Record<string, (sql: Tx) => Promise<unknown>> = {
      insert: async (sql) => sql`insert into platform.citations (org_id, node_id, state, position, target_url) values (${o.org.id}, ${node}, 'draft', 2, ${url("b")})`,
      update: async (sql) => sql`update platform.citations set label = 'x' where node_id = ${node}`,
      delete: async (sql) => sql`delete from platform.citations where node_id = ${node}`,
      truncate: async (sql) => sql`truncate platform.citations`,
    }
    const codes: Record<string, string | undefined> = {}
    for (const [name, attempt] of Object.entries(attempts)) codes[name] = (await failureOf(under(o.people.ada, attempt, session)))?.code
    expect(codes).toEqual({ insert: "42501", update: "42501", delete: "42501", truncate: "42501" })
    expect(await stored(node, "draft")).toEqual([url("a")])
  })

  it.each(SESSIONS)("should refuse who does not write the page, in the same words for a hidden page as for an absent one (session %s)", async (session) => {
    const { paul, marc } = o.people
    const node = await page(o.nodes.ventes)
    await fx.addRule({ orgId: o.org.id, nodeId: node, userId: paul.id, level: "read" })
    await openDraft(fx.admin, node)
    const set = [{ url: url("a") }]
    const absent = await refusal(marc, randomUUID(), set, { session })
    expect(absent).toMatch(/^42501 /)
    expect([await refusal(marc, node, set, { session }), await refusal(paul, node, set, { session })]).toEqual([absent, absent])
    // Sans personne, aucun droit ne se juge : refusé.
    expect((await failureOf(fx.admin`select platform.set_citations(${node}, '[]', '[]')`))?.code).toBe("42501")
    expect(await stored(node, "draft")).toEqual([])
  })

  it("should refuse every target that is not available in the same words, to set as to remove, cited or not, and write nothing", async () => {
    const { lea } = o.people
    const node = await page(o.nodes.ventes)
    const [trashed, foreign] = [await page(o.nodes.ventes), await page(other.nodes.ventes)]
    const trashedFile = await file(trashed)
    await fx.admin`update platform.nodes set deleted_at = now() where id = ${trashed}`
    await cite(node, [{ node_id: hiddenPage }, { file_id: hiddenFile }, { node_id: trashed }])
    await openDraft(fx.admin, node)
    const targets: Record<string, Target> = {
      "unknown page": { node_id: randomUUID() },
      "unknown file": { file_id: randomUUID() },
      "hidden page": { node_id: hiddenPage },
      "hidden page, a key": { node_id: hiddenPage, key: "a" },
      "file of a hidden page": { file_id: hiddenFile },
      "page in the trash": { node_id: trashed },
      "file of a page in the trash": { file_id: trashedFile },
      // Léa écrit aussi dans l'autre organisation : cette page-ci n'en cite rien.
      "page of another organisation": { node_id: foreign },
      "file of another organisation": { file_id: await file(foreign) },
      "file in transit": { file_id: await file(null, { author: lea.id }) },
    }
    const before = await stored(node, "draft")
    const said: Record<string, unknown> = {}
    for (const [name, target] of Object.entries(targets)) said[name] = [await refusal(lea, node, [{ url: url("a") }, target]), await refusal(lea, node, [{ url: url("a") }], { remove: [target] })]
    const same = ["22023 source 2 is not available", "22023 source 2 is not available"]
    expect(said).toEqual(Object.fromEntries(Object.keys(targets).map((name) => [name, same])))
    // Un fichier pas encore reçu ne se pose pas.
    expect(await refusal(lea, node, [{ file_id: await file(node, { status: "pending" }) }])).toBe("22023 source 1 is not available")
    expect(await stored(node, "draft")).toEqual(before)
  })

  it("should name a malformed entry by its rank, without its value", async () => {
    const { lea } = o.people
    const node = await page(o.nodes.ventes)
    await openDraft(fx.admin, node)
    const [a, b] = [{ url: url("a") }, { url: url("b") }]
    const malformed: Record<string, unknown> = {
      text: "x",
      null: null,
      "no target": { label: "x" },
      "two targets": { ...b, file_id: hiddenFile },
      "unknown field": { ...b, title: "x" },
      "not a text": { url: 3 },
      "not an identifier": { node_id: "x" },
      "key of an address": { ...b, key: "k" },
      "empty key": { node_id: hiddenPage, key: "" },
      "long key": { node_id: hiddenPage, key: "k".repeat(501) },
      http: { url: "http://sources.example.test" },
      "long address, in bytes": { url: `https://${"é".repeat(247)}` },
      "blank label": { ...b, label: " " },
      "long label": { ...b, label: "l".repeat(201) },
      "long label, in spaces": { ...b, label: `l${" ".repeat(200)}` },
      "no such day": { ...b, dated_on: "2026-02-30" },
      "other form of date": { ...b, dated_on: "30/01/2026" },
      "year 0": { ...b, dated_on: "0000-01-01" },
    }
    const said: Record<string, unknown> = {}
    for (const [name, entry] of Object.entries(malformed)) said[name] = await refusal(lea, node, [a, entry])
    const shape = "22023 source 2 is not {node_id, key?}, {file_id} or {url}, with a label and a date to set"
    expect(said).toEqual(Object.fromEntries(Object.keys(malformed).map((name) => [name, shape])))
    expect(await refusal(lea, node, [a], { remove: [{ ...b, label: "x" }] })).toBe(shape)
    const twice = "22023 source 2 is the page itself, or is named twice"
    expect([await refusal(lea, node, [a, a]), await refusal(lea, node, [a], { remove: [a] }), await refusal(lea, node, [a, { node_id: node }])]).toEqual([twice, twice, twice])
    expect(await refusal(lea, node, [a], { remove: [{ node_id: o.nodes.devis }] })).toBe("22023 source 2 is not cited by this page")
    expect(await refusal(lea, node, {})).toBe("22023 p_set and p_remove are arrays of sources")
    expect(await refusal(lea, node, urls(21))).toBe("22023 p_set and p_remove hold 20 sources at most")
    // Les bornes mêmes passent ; une valeur nulle vaut une clé absente, un argument nul une liste vide.
    const bounds = [
      { url: `https://${"é".repeat(246)}`, label: "l".repeat(200), dated_on: "2024-02-29" },
      { node_id: o.nodes.devis, key: "k".repeat(500), file_id: null, label: null },
    ]
    expect(await refusal(lea, node, bounds, { remove: null })).toBeNull()
    expect(await stored(node, "draft")).toHaveLength(2)
    expect(await refusal(lea, await page(o.nodes.ventes, { kind: "table" }), [a])).toBe("22023 a table has no sources")
    expect(await refusal(lea, await page(o.nodes.ventes), [a])).toMatch(/^PT409 no open draft/)
  })

  it("should add after the others, replace a label and a date, remove what is named, and keep the rest, hidden sources included", async () => {
    const { lea, ada } = o.people
    const node = await page(o.nodes.ventes)
    await cite(node, [{ url: url("a"), label: "Avant" }, { node_id: hiddenPage, label: "Caché" }, { url: url("b"), label: "Avant", dated_on: "2026-01-01" }, { url: url("c"), label: "Avant", dated_on: "2026-01-01" }])
    await under(lea, async (sql) => {
      await openDraft(sql, node)
      await setCitations(sql, node, [{ node_id: o.nodes.devis, key: "k" }, { url: url("b"), label: "Après", dated_on: "2026-12-10" }, { url: url("c") }], [{ url: url("a") }])
    })
    expect(await seen(lea, node, "draft")).toEqual({ rows: [url("b"), url("c"), `${o.nodes.devis}#k`], hidden: 1 })
    expect(await seen(ada, node, "draft")).toEqual({ rows: [hiddenPage, url("b"), url("c"), `${o.nodes.devis}#k`], hidden: 0 })
    const rows = await fx.admin`select position, label, dated_on::text as dated_on from platform.citations where node_id = ${node} and state = 'draft' order by position`
    expect([...rows]).toEqual([
      { position: 1, label: "Caché", dated_on: null },
      { position: 2, label: "Après", dated_on: "2026-12-10" },
      { position: 3, label: null, dated_on: null },
      { position: 4, label: null, dated_on: null },
    ])
    expect(await stored(node)).toEqual([url("a"), hiddenPage, url("b"), url("c")])
  })

  it("should hold 20 sources, hidden ones included, and say how many are hidden", async () => {
    const { lea } = o.people
    const node = await page(o.nodes.ventes)
    await cite(node, [{ node_id: hiddenPage }, { file_id: hiddenFile }, ...urls(17)])
    await openDraft(fx.admin, node)
    expect(await refusal(lea, node, [{ url: url("x") }, { url: url("y") }])).toBe("22023 a page has 20 sources at most: this one would have 21, 2 of them not available to the caller")
    // Une cible déjà citée n'en ajoute pas ; un retrait fait la place.
    expect(await refusal(lea, node, [{ url: url("0"), label: "Zéro" }, { url: url("x") }])).toBeNull()
    expect(await refusal(lea, node, [{ url: url("y") }])).toMatch(/^22023 a page has 20 sources at most/)
    expect(await refusal(lea, node, [{ url: url("y") }], { remove: [{ url: url("1") }] })).toBeNull()
    expect(await stored(node, "draft")).toHaveLength(20)
  })

  it("should hold 20 sources between two writes at the same time: the second waits, then is refused", async () => {
    const { lea, claire } = o.people
    const node = await page(o.nodes.ventes)
    await cite(node, urls(19))
    await openDraft(fx.admin, node)
    const [written, release] = [deferred(), deferred()]
    const first = under(lea, async (sql) => {
      const [{ pid }] = await sql<{ pid: number }[]>`select pg_catalog.pg_backend_pid() as pid`
      await setCitations(sql, node, [{ url: url("lea") }])
      written.resolve()
      await release.promise
      return pid
    })
    await written.promise
    const second = refusal(claire, node, [{ url: url("claire") }])
    // La seconde attend le brouillon que tient la première, puis juge sur ce que celle-ci a laissé.
    const waiting = async () => (await fx.admin`select 1 from pg_catalog.pg_stat_activity where wait_event_type = 'Lock' and query like '%set_citations%' and datname = current_database()`).length
    await expect.poll(waiting, { timeout: 5_000 }).toBe(1)
    release.resolve()
    await first
    expect(await second).toBe("22023 a page has 20 sources at most: this one would have 21, 0 of them not available to the caller")
    expect((await stored(node, "draft")).at(-1)).toBe(url("lea"))
  })

  it("should give back the stamp that publishes sources written alone, in the same transaction or later", async () => {
    const { lea } = o.people
    const node = await page(o.nodes.ventes)
    const revision = await under(lea, async (sql) => {
      const base = await openDraft(sql, node)
      return publish(sql, node, base, await setCitations(sql, node, [{ url: url("a") }]))
    })
    expect({ revision, published: await stored(node), draft: await stored(node, "draft") }).toEqual({ revision: 2, published: [url("a")], draft: [] })

    const stamp = await under(lea, async (sql) => {
      await openDraft(sql, node)
      return setCitations(sql, node, [{ url: url("b") }])
    })
    expect(await under(lea, (sql) => publish(sql, node, 2, stamp))).toBe(3)
    expect(await stored(node)).toEqual([url("a"), url("b")])
  })

  it("should move the stamp of a draft another person opened, and let only the new one publish", async () => {
    const { lea, claire } = o.people
    const node = await page(o.nodes.ventes)
    await under(claire, (sql) => openDraft(sql, node))
    const draftOf = async () => (await fx.admin`select to_json(updated_at) #>> '{}' as stamp, created_by, updated_by from platform.node_drafts where node_id = ${node}`)[0]
    const { stamp: read } = await draftOf()
    const written = await under(lea, (sql) => setCitations(sql, node, [{ url: url("a") }]))
    expect(await draftOf()).toEqual({ stamp: written, created_by: claire.id, updated_by: lea.id })
    expect(written).not.toBe(read)
    expect((await failureOf(under(claire, (sql) => publish(sql, node, 1, read))))?.code).toBe("PT409")
    expect(await under(lea, (sql) => publish(sql, node, 1, written))).toBe(2)
    expect(await stored(node)).toEqual([url("a")])
  })

  it("should carry every source through the draft of someone who does not read them all, and drop those of a discarded draft", async () => {
    const { lea } = o.people
    const node = await page(o.nodes.ventes)
    const all = [url("a"), hiddenPage, hiddenFile]
    await cite(node, [{ url: url("a") }, { node_id: hiddenPage, label: "Caché" }, { file_id: hiddenFile }])
    await under(lea, async (sql) => {
      await openDraft(sql, node)
      await sql`select platform.publish_node(${node}, 1, null::jsonb)`
    })
    expect([await stored(node), await stored(node, "draft")]).toEqual([all, []])

    await under(lea, async (sql) => {
      await openDraft(sql, node)
      await setCitations(sql, node, [{ url: url("b") }], [{ url: url("a") }])
    })
    expect([await stored(node), await stored(node, "draft")]).toEqual([all, [hiddenPage, hiddenFile, url("b")]])
    await under(lea, async (sql) => sql`select platform.discard_draft(${node}, null)`)
    expect([await stored(node), await stored(node, "draft")]).toEqual([all, []])
  })

  it("should hide a source whose target is in the trash, give it back when restored, and lose it when purged", async () => {
    const { lea } = o.people
    const [node, target] = [await page(o.nodes.ventes), await page(o.nodes.ventes)]
    const attached = await file(target)
    await cite(node, [{ node_id: target, label: "Nom" }, { url: url("a") }, { file_id: attached }])
    const trash = async (id: string, at: Date | null) => void (await fx.admin`update platform.nodes set deleted_at = ${at} where id = ${id}`)

    await trash(target, new Date())
    expect(await seen(lea, node)).toEqual({ rows: [url("a")], hidden: 2 })
    await trash(target, null)
    expect(await seen(lea, node)).toEqual({ rows: [target, url("a"), attached], hidden: 0 })
    // La page qui cite, à la corbeille, se tait comme une page absente.
    await trash(node, new Date())
    expect(await seen(lea, node)).toEqual({ rows: [], hidden: 0 })
    await trash(node, null)

    await trash(target, new Date(Date.now() - 31 * 86_400_000))
    await under(lea, async (sql) => sql`select * from platform.purge_trash(${o.org.id})`)
    expect(await fx.admin`select 1 from platform.nodes where id = ${target}`).toHaveLength(0)
    expect(await seen(lea, node)).toEqual({ rows: [url("a")], hidden: 0 })
    expect(await stored(node)).toEqual([url("a")])
  })

  it("should copy the published sources with a page: a file of a copied page as its copy, any other target as it is", async () => {
    const { lea } = o.people
    const top = await page(o.nodes.ventes)
    const child = await page(top)
    // Un fichier qu'un bloc montre, un autre que seule une source cite, un troisième que rien ne cite.
    const [shown, cited] = [await file(top), await file(child)]
    await file(top)
    await fx.admin`
      insert into platform.blocks (org_id, node_id, state, position, type, data)
      values (${o.org.id}, ${top}, 'published', 1, 'file', ${json({ file_id: shown, name: "notes.txt", size: 3, mime: "text/plain" })})`
    await cite(top, [{ file_id: shown }, { file_id: cited }, { node_id: child }, { node_id: hiddenPage, label: "Caché", dated_on: "2026-05-04" }, { file_id: hiddenFile }, { url: url("a") }])
    await cite(child, [{ file_id: shown }])
    await cite(top, [{ url: url("brouillon") }], "draft")

    const copies = await under(lea, async (sql) => sql<{ source_id: string; copy_id: string; copied_files: Record<string, string> }[]>`
      select source_id, copy_id, copied_files
        from platform.duplicate_subtree(p_source => ${top}, p_nodes => ${[child]}::uuid[], p_segment => ${`c${hex(5)}`}, p_title => 'Copie', p_position => 99)`)
    const copyOf = (id: string) => copies.find((row) => row.source_id === id)?.copy_id ?? ""
    const files: Record<string, string> = Object.assign({}, ...copies.map((row) => row.copied_files))
    expect(Object.keys(files).sort()).toEqual([shown, cited].sort())
    expect(await stored(copyOf(top))).toEqual([files[shown], files[cited], child, hiddenPage, hiddenFile, url("a")])
    expect(await stored(copyOf(child))).toEqual([files[shown]])
    expect(await stored(copyOf(top), "draft")).toEqual([])
    const [kept] = await fx.admin`
      select c.label, c.dated_on::text as dated_on, (select b.data ->> 'file_id' from platform.blocks b where b.node_id = c.node_id) as shown
        from platform.citations c where c.node_id = ${copyOf(top)} and c.target_node_id = ${hiddenPage}`
    expect(kept).toEqual({ label: "Caché", dated_on: "2026-05-04", shown: files[shown] })
    // Qui copie n'apprend des sources cachées que leur nombre ; l'original n'a pas changé.
    expect(await seen(lea, copyOf(top))).toEqual({ rows: [files[shown], files[cited], child, url("a")], hidden: 2 })
    expect(await stored(top)).toEqual([shown, cited, child, hiddenPage, hiddenFile, url("a")])
  })

  it("should forget a person with the sources of their private pages, and those that lead there", async () => {
    const gone = await fx.createUser({ fullName: "Noé Bref" })
    const handle = `n${hex(4)}`
    await fx.addMember(o.org.id, gone.id, { profile: { handle, name: "Noé Bref" } })
    const own = await page(await fx.nodeId(o.org.id, `private/${handle}`))
    const ownFile = await file(own, { author: gone.id })
    const shared = await page(o.nodes.root)
    await cite(own, [{ node_id: shared }, { url: url("a") }])
    await cite(own, [{ url: url("a") }], "draft")
    await cite(shared, [{ node_id: own, label: "Privé" }, { file_id: ownFile }, { url: url("b"), label: "Séance avec Noé" }])
    await fx.admin`select platform.forget_user(${gone.id})`
    const left = await fx.admin`select node_id, target_url, label from platform.citations where node_id in (${own}, ${shared})`
    expect([...left]).toEqual([{ node_id: shared, target_url: url("b"), label: "Séance avec Noé" }])
  })
})
