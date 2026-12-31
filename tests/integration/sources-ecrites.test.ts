// @vitest-environment node
// Les sources d'une page écrites par `write` (`docs/conception/sources-d-une-page.md` § Écrire), sur une vraie base : la clé
// `sources:` de `set_markdown`, ce que la réponse en dit, un refus qui ne dit pas pourquoi une cible manque, une source
// cachée que la réécriture garde sans la montrer, et l'avertissement à l'auteur. La règle en base est essayée par
// `sources-d-une-page.test.ts`, le journal par `sources-au-journal.test.ts`. Portable : O de `seedReferenceOrg`.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { runCall, type CallInput } from "../../packages/plateforme/server/calls"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { writeNode, type WriteOrigin } from "../../packages/plateforme/server/nodes/write"
import { aliasRow, type Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, spyDb, SQL_SKIP_REASON, sqlConfigured, writesOf, type SeededData } from "../helpers/sql"
import { deferred } from "../helpers/verrou-consultatif"

const SETUP_TIMEOUT = 180_000
const SUITE = "the sources of a page, written by write"
const AGENT: WriteOrigin = { kind: "agent", ctx: null }

const url = (name: string) => `https://sources.example.test/${name}`
const front = (...entries: string[]) => ["---", "sources:", ...entries.map((entry) => `  - ${JSON.stringify(entry)}`), "---"].join("\n")
const cite = (...entries: string[]) => [{ op: "set_markdown", text: front(...entries) }]

type Target = { path: string; id: string }

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: 60_000 }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql
  let count = 0

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
  }, SETUP_TIMEOUT)
  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const write = (person: Person, input: Record<string, unknown>, options: { db?: PlatformDb; origin?: WriteOrigin } = {}) =>
    writeNode(options.db ?? dbOf(person), ref.identityOf(person), input, options.origin ?? AGENT)
  /** Une page publiée neuve, de l'équipe Ventes par défaut, que Léa et Claire écrivent ; `""` : sous la racine, que toute l'organisation lit. */
  async function page(under = "ventes/devis"): Promise<Target> {
    const path = `${under === "" ? "" : `${under}/`}s${++count}`
    await ref.addNodes([{ path }])
    return { path, id: ref.nodeId(path) }
  }
  const revisionOf = async (path: string) => (await seed.admin<{ revision: number }[]>`select revision from platform.nodes where org_id = ${ref.org.id} and path = ${path}`)[0].revision
  const edit = async (person: Person, path: string, ops: unknown, options: Parameters<typeof write>[2] = {}) => write(person, { path, base_revision: await revisionOf(path), ops }, options)
  /** Un fichier d'une page, ou en transit sans elle. */
  async function file(nodeId: string | null, status: "ready" | "pending" = "ready"): Promise<string> {
    const [row] = await seed.admin<{ id: string }[]>`
      insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at)
      values (${ref.org.id}, ${nodeId}, 'notes.txt', 'text/plain', 3, ${status}, ${ref.people.paul.id}, ${nodeId ? null : new Date(Date.now() + 3_600_000)}) returning id`
    return row.id
  }
  /** Une source posée par la connexion d'administration, sans aucun contrôle de droit. */
  const plant = (node: string, position: number, target: { node_id?: string; url?: string }, label: string | null = null) => seed.admin`
    insert into platform.citations (org_id, node_id, state, position, target_node_id, target_url, label)
    values (${ref.org.id}, ${node}, 'published', ${position}, ${target.node_id ?? null}, ${target.url ?? null}, ${label})`
  /** Les lignes gardées, dans l'ordre : cible, libellé, date. */
  async function stored(node: string, state = "published"): Promise<string[]> {
    const rows = await seed.admin<{ line: string }[]>`
      select concat_ws(' ', coalesce(target_node_id::text || coalesce('#' || target_key, ''), target_file_id::text, target_url), '«' || label || '»', dated_on::text) as line
        from platform.citations where node_id = ${node} and state = ${state} order by position`
    return rows.map((row) => row.line)
  }
  const bodyOf = (node: string) => seed.admin`select to_jsonb(b) - 'updated_at' as block from platform.blocks b where node_id = ${node} and state = 'published' order by position`
  /** Le message du refus d'une écriture, décidé avant toute écriture. */
  async function refusal(person: Person, target: Target, ops: unknown): Promise<string> {
    const before = [await stored(target.id), await revisionOf(target.path)]
    const spied = spyDb(dbOf(person))
    const failure = await failureOf(edit(person, target.path, ops, { db: spied.db }))
    expect(writesOf(spied.sent)).toEqual([])
    expect(spied.sent.filter((query) => /open_draft|set_citations/.test(String(query.detail)))).toEqual([])
    expect([await stored(target.id), await revisionOf(target.path)]).toEqual(before)
    expect(failure).toMatchObject({ code: "invalid_arguments" })
    return failure?.message ?? ""
  }
  const warningsOf = (answer: { data?: Record<string, unknown> }) => answer.data?.warnings ?? []

  it("should add, update, keep and remove the sources a write names, and leave the body alone", async () => {
    const [node, cited] = [await page(), await page()]
    const notes = await file(cited.id)
    const text = `${front(`[[${cited.path}|Transcription]] (2026-12-10)`, `[Notes](/f/${notes})`, "https://SOURCES.example.test/a")}\n\n## Objet\n\nLe corps.`
    const first = await edit("lea", node.path, [{ op: "set_markdown", text }])
    expect(first.text).toContain("sources: 3 added")
    expect(first.data?.sources).toEqual({ added: 3, updated: 0, removed: 0, kept: 0, not_accessible: 0 })
    expect(await stored(node.id)).toEqual([`${cited.id} «Transcription» 2026-12-10`, `${notes} «Notes»`, url("a")])

    const before = await bodyOf(node.id)
    expect(before.length).toBeGreaterThan(0)
    const second = await edit("claire", node.path, cite(`[[${cited.path}]]`, `remove /f/${notes}`, url("b")))
    expect(second.text).toContain(`sources: 1 added, 1 updated (was [[${cited.path}|Transcription]] (2026-12-10)), 1 removed ([Notes](/f/${notes})), kept: ${url("a")}`)
    expect(second.text).toContain("left the body as it is")
    expect(await bodyOf(node.id)).toEqual(before)
    expect(await stored(node.id)).toEqual([cited.id, url("a"), url("b")])
    // Ni l'identifiant d'une ligne, ni sa place.
    expect(JSON.stringify(second.data?.sources)).not.toMatch(/position|"id"/)

    // Une ligne recopiée ne fige pas le nom du jour ; une écriture sans la clé ne change rien et n'en dit rien.
    const [{ title }] = await seed.admin<{ title: string }[]>`select title from platform.nodes where id = ${cited.id}`
    const again = await edit("lea", node.path, cite(`[[${cited.path}|${title}]]`))
    expect(again.data?.sources).toMatchObject({ added: 0, updated: 0, kept: 3 })
    // Ce qui ne se voit pas dans un libellé en part ; réduit à cela, il n'y en a plus.
    const unseen = String.fromCodePoint(0x200b, 0xe0041)
    await edit("lea", node.path, cite(`[Dos${unseen}sier](${url("a")})`, `[${unseen}](${url("b")})`))
    expect(await stored(node.id)).toEqual([cited.id, `${url("a")} «Dossier»`, url("b")])
    await edit("lea", node.path, cite(url("a")))
    const plain = await edit("lea", node.path, [{ op: "set_markdown", text: "---\ntitle: X\n---\n\nAutre corps." }])
    expect(plain.text).not.toContain("sources:")
    expect(await stored(node.id)).toEqual([cited.id, url("a"), url("b")])
  })

  it("should write sources on a new page, in a draft kept open, and through an old path", async () => {
    const cited = await page()
    const path = `ventes/devis/neuve${++count}`
    const created = await write("lea", { path, title: "Neuve", summary: "S.", ops: [{ op: "set_markdown", text: `${front(url("a"))}\n\nCorps.` }] })
    expect(created.data?.sources).toMatchObject({ added: 1 })
    const [{ id }] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    expect(await stored(id)).toEqual([url("a")])

    await ref.write({ node_aliases: [aliasRow("ventes/devis/avant", cited.path)] })
    const origin: WriteOrigin = { kind: "human" }
    const base = { path, base_revision: await revisionOf(path), publish: false }
    const draft = await write("lea", { ...base, ops: cite("[[ventes/devis/avant]]") }, { origin })
    expect(draft.text).toContain(`sources: 1 added, kept: ${url("a")}`)
    expect([await stored(id), await stored(id, "draft")]).toEqual([[url("a")], [url("a"), cited.id]])
    const removed = await write("lea", { ...base, draft_stamp: draft.data?.draft_stamp, ops: cite(`remove ${url("a")}`) }, { origin })
    expect(removed.data?.sources).toMatchObject({ removed: 1, kept: 1 })
    expect(await stored(id, "draft")).toEqual([cited.id])
  })

  it("should answer the same sentence for every target it cannot give, to set as to remove, and write nothing", async () => {
    const [node, trashed] = [await page(), await page()]
    const hidden = { path: "support/faq", id: ref.nodeId("support/faq") }
    const files = [await file(hidden.id), await file(trashed.id), await file(null), await file(node.id, "pending"), randomUUID()]
    await seed.admin`update platform.nodes set deleted_at = now() where id = ${trashed.id}`
    // Citées par la page : un retrait ne dit pas non plus qu'elles y sont.
    await plant(node.id, 1, { node_id: hidden.id }, "Nom caché")
    await plant(node.id, 2, { node_id: trashed.id })
    for (const target of ["[[ventes/devis/inconnue]]", `[[${hidden.path}]]`, `[[${trashed.path}]]`, ...files.map((id) => `/f/${id}`)]) {
      expect(await refusal("lea", node, cite(url("a"), target)), target).toBe("Source 2 is not available. Nothing was written.")
      expect(await refusal("lea", node, cite(url("a"), `remove ${target}`)), `remove ${target}`).toBe("Source 2 is not available. Nothing was written.")
    }
  })

  it.each(["before", "during"] as const)("should answer that sentence for a target purged %s the database writes, at the rank its author wrote", async (moment) => {
    const [node, cited] = [await page(), await page()]
    await plant(node.id, 1, { url: url("a") })
    const [held, release] = [deferred(), deferred()]
    let purge: Promise<unknown> | undefined
    const { db } = spyDb(dbOf("lea"), {
      before: async (query) => {
        if (purge || !String(query.detail).includes("set_citations")) return
        // « during » : la purge tient la page sans l'avoir validée ; la base la lit encore, attend, puis sa clé étrangère refuse.
        purge = seed.admin.begin(async (sql) => {
          await sql`delete from platform.nodes where id = ${cited.id}`
          held.resolve()
          if (moment === "during") await release.promise
        })
        await (moment === "during" ? held.promise : purge)
      },
    })
    const written = failureOf(edit("lea", node.path, cite(`remove ${url("a")}`, url("b"), `[[${cited.path}]]`), { db }))
    if (moment === "during") {
      const waiting = async () => (await seed.admin`select 1 from pg_catalog.pg_stat_activity where wait_event_type = 'Lock' and query like '%set_citations%' and datname = current_database()`).length
      await expect.poll(waiting, { timeout: 10_000 }).toBeGreaterThan(0).finally(release.resolve)
    }
    expect((await written)?.message).toBe("Source 3 is not available. Nothing was written.")
    await purge
    expect(await stored(node.id)).toEqual([url("a")])
    expect(await stored(node.id, "draft")).toEqual([])
  })

  it("should answer that sentence when a target to remove is purged while the write runs", async () => {
    const [node, cited] = [await page(), await page()]
    await plant(node.id, 1, { node_id: cited.id })
    // Avant l'ouverture du brouillon : une fois copiée au brouillon, la source retient la purge jusqu'à la fin de l'écriture.
    const opening = (detail: unknown) => String(detail).includes("open_draft")
    const spied = spyDb(dbOf("lea"), { before: async (query) => (opening(query.detail) ? seed.admin`delete from platform.nodes where id = ${cited.id}` : undefined) })
    const failure = await failureOf(edit("lea", node.path, cite(url("a"), `remove [[${cited.path}]]`), { db: spied.db }))
    expect(spied.sent.some((query) => opening(query.detail))).toBe(true)
    expect(failure?.message).toBe("Source 2 is not available. Nothing was written.")
  })

  it("should keep a source its writer cannot read, and tell its number alone", async () => {
    const node = await page()
    await plant(node.id, 1, { node_id: ref.nodeId("support/faq") }, "Nom caché")
    await plant(node.id, 2, { url: url("a") })
    const answer = await edit("lea", node.path, [{ op: "set_markdown", text: `${front(`remove ${url("a")}`, url("b"))}\n\nUn corps tout neuf.` }])
    expect(answer.text).toContain(`sources: 1 added, 1 removed (${url("a")}), 1 not accessible to you`)
    expect(JSON.stringify(answer)).not.toMatch(/Nom caché|support\/faq/)
    // Réécrite sans la clé, la page garde tout.
    await edit("lea", node.path, [{ op: "set_markdown", text: "Encore un autre corps." }])
    expect(await stored(node.id)).toEqual([`${ref.nodeId("support/faq")} «Nom caché»`, url("b")])
  })

  it("should refuse more than 20 sources, hidden ones included, and tell how many are hidden", async () => {
    const node = await page()
    await plant(node.id, 1, { node_id: ref.nodeId("support/faq") })
    for (let at = 2; at <= 20; at++) await plant(node.id, at, { url: url(String(at)) })
    expect(await refusal("lea", node, cite(url("x")))).toBe("A page has 20 sources at most: this one would have 21, 1 of them not accessible to you. Nothing was written.")
    const swapped = await edit("lea", node.path, cite(url("x"), `remove ${url("2")}`))
    expect(swapped.data?.sources).toEqual({ added: 1, updated: 0, removed: 1, kept: 18, not_accessible: 1 })
  })

  it("should refuse each entry it cannot write by its rank, before any write, without its value", async () => {
    const [node, cited] = [await page(), await page()]
    const own = `https://${ref.org.host}`
    const cases: [string[], RegExp][] = [
      [[url("a"), `[[${node.path}]]`], /^Source 2 is the page itself\./],
      [[`[[${cited.path}]]`, `[[${cited.path}|Autre]]`], /^Source 2 is named twice\./],
      [[`remove [[${cited.path}]]`], /^Source 1 is not cited by this page\./],
      [[`[[${cited.path}|${"é".repeat(201)}]]`], /^Source 1 has a label of more than 200 characters\./],
      [[`${url("a")} (2026-02-30)`], /^Source 1 has a date that does not exist\./],
      [["http://sources.example.test/a"], /^Source 1 is not an https address\./],
      [[`${own}/${cited.path}`], /^Source 1 is an address of this organisation/],
      [[`${own}./${cited.path}`], /^Source 1 is an address of this organisation/],
    ]
    for (const [entries, sentence] of cases) {
      const message = await refusal("lea", node, cite(...entries))
      expect(message).toMatch(sentence)
      expect(message).toMatch(/Nothing was written\.$/)
      expect(message).not.toMatch(/ééé|2026-02-30|sources\.example/)
    }
    const twice = "Give one sources: key per write"
    expect(await refusal("lea", node, [{ op: "set_markdown", text: `${front(url("a"))}\n\nUn.` }, ...cite(url("b"))])).toContain(twice)
    expect(await refusal("lea", node, [{ op: "set_markdown", text: `---\nsources:\n  - ${url("a")}\nsources:\n  - ${url("b")}\n---\n\nUn.` }])).toContain(twice)

    // Un domaine de l'organisation, pour un fichier seulement.
    const notes = await file(cited.id)
    await edit("lea", node.path, cite(`${own}/f/${notes}`))
    expect(await stored(node.id)).toEqual([notes])
  })

  it("should warn the author of a target some readers of the page cannot read, naming nobody and no number", async () => {
    const [node, shared, open] = [await page(), await page(), await page("")]
    const sentence = "not everyone who reads this page can read it; they will see that a source exists, not which one"
    const answer = await edit("lea", node.path, cite(`[[${shared.path}]]`, "[[ventes/x/y#absente]]", url("a")))
    expect(warningsOf(answer)).toEqual([`source 2: ${sentence}`, "source 2: ventes/x/y has no block « absente »"])
    expect(answer.text).toContain(`- source 2: ${sentence}`)
    // Pas seulement le Privé : une page d'équipe, citée par une page que toute l'organisation lit.
    expect(warningsOf(await edit("ada", open.path, cite(`[[${shared.path}]]`)))).toEqual([`source 1: ${sentence}`])
    // La page naît avec sa source : ses lecteurs se lisent dans la même transaction.
    const created = await write("ada", { path: `neuve${++count}`, title: "Neuve", summary: "S.", space: "everyone", ops: [{ op: "set_markdown", text: `${front(`[[${shared.path}]]`)}\n\nCorps.` }] })
    expect(warningsOf(created)).toEqual([`source 1: ${sentence}`])
  })

  it("should give each page of node.write_many its sources, the warning and the hidden number kept when its line is cut", async () => {
    const [one, two] = [await page(), await page()]
    const long = Array.from({ length: 8 }, (_, at) => url(`${at}${"z".repeat(60)}`))
    for (const [at, address] of long.entries()) await plant(one.id, at + 1, { url: address })
    await plant(one.id, 9, { node_id: ref.nodeId("support/faq") })
    const pages = [
      { path: one.path, base_revision: await revisionOf(one.path), ops: cite("[[ventes/x/y]]") },
      { path: two.path, base_revision: await revisionOf(two.path), ops: cite("[[support/faq]]") },
    ]
    const deps = { db: dbOf("lea"), identity: ref.identityOf("lea"), ctxCode: null, origin: "https://acme.test", activeConnectors: async () => new Set<string>() }
    const input: CallInput = { function: "node.write_many", arguments: { pages } }
    const { text, data } = await runCall(deps, input)
    expect(text).toContain("1 not accessible to you. Warnings: source 1: not everyone who reads this page can read it")
    // Le reste tient dans la borne d'une ligne : cinquante pages passent sous le plafond d'un résultat.
    expect(Math.max(...text.split("\n").map((line) => line.length))).toBeLessThanOrEqual(403)
    expect(text).toContain("Source 1 is not available. Nothing was written.")
    expect(JSON.stringify(data)).toContain('"added":1,"updated":0,"removed":0,"kept":8,"not_accessible":1')
    expect([await stored(one.id), await stored(two.id)]).toEqual([[...long, ref.nodeId("support/faq"), ref.nodeId("ventes/x/y")], []])
  })
})
