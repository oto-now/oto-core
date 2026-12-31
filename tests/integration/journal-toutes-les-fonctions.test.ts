// @vitest-environment node
// Le journal de chaque fonction native qui touche un contenu, et des outils `write` et `read`, par de vrais appels de Claire,
// relus par l'administratrice : sur une page de son Privé, sur une page privée depuis par son ancien chemin, sur une page
// privée rangée sous le dossier d'une équipe, et, témoin, sur une page partagée. Une nouvelle fonction de contenu sans cas ici
// fait échouer la suite. Bucket et téléchargement en mémoire, aucun réseau.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { catalogFunctions } from "../../packages/plateforme/server/catalog/registry"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { completeTransitUpload, requestTransitUpload } from "../../packages/plateforme/server/files/transit"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { listActivities } from "../../packages/plateforme/server/activities"
import { readConversation } from "../../packages/plateforme/server/journal-read"
import { addTeamMember, createTeam, deleteTeam, setTeamMemberRole } from "../../packages/plateforme/server/teams"
import { usageSummary } from "../../packages/plateforme/server/usage"
import { writeNode } from "../../packages/plateforme/server/nodes/write"
import { setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"

const storage = vi.hoisted(() => ({ store: null as MemoryFileStore | null }))
vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => storage.store,
}))

const SETUP = 180_000
const MARK = "MOTPRIVE"
const ABSENT = "00000000-0000-4000-8000-000000000000"
const CONTENT_CONNECTORS: readonly string[] = ["citation", "comment", "file", "node", "table", "upload"]
/** Où est la page : dans le Privé de Claire, partagée puis déplacée dans son Privé, privée sous le dossier Ventes, partagée. */
type Kind = "private" | "old path" | "private in a team folder" | "shared"
const KINDS: Kind[] = ["private", "old path", "private in a team folder", "shared"]
type Args = Record<string, unknown>
/** Les noms d'une page et d'un tableau de Claire, tels que l'appel les écrit, et ce que le cas en prépare. */
type Target = { at: string; page: string; table: string; id: string; revision: number; comment: string; thread: string; file: string; free: string }
type Case = { by: "path" | "id"; args: (target: Target) => Args; before?: (target: Target) => Promise<void> }

describe("every built-in function that touches a page, read by another administrator", () => {
  let fx: ReturnType<typeof createLocalFixtures>
  let ref: Awaited<ReturnType<ReturnType<typeof createLocalFixtures>["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>
  let session: Awaited<ReturnType<typeof connectMcp>>
  let handle: string
  let count = 0

  const run = async (tool: string, args: Args, ctx: string) => session.call(tool, { ctx, ...args })
  /** Un geste de préparation, dans sa propre conversation : il doit aboutir. */
  const prepare = async (tool: string, args: Args) => {
    const answer = await run(tool, args, (await session.openContext("Prépare")).code)
    expect(answer.isError, `${JSON.stringify(args).slice(0, 200)}: ${answer.text}`).toBe(false)
    return answer.result.structuredContent as { result?: Args } & Args
  }
  const prepared = (name: string, args: Args) => prepare("call", { function: name, arguments: args })

  const claire = () => {
    const [person, db] = [ref.people.claire, fx.as(ref.people.claire)]
    return { db, identity: () => resolveIdentity(db, ref.host, { userId: person.id, email: person.email }) }
  }
  const claim = async ({ table }: Target) => void (await prepared("table.claim", { table, worker: "w", limit: 1 }))
  const draft = async ({ at, revision }: Target) =>
    // Un brouillon ne s'écrit plus par l'assistant : le service, comme les écrans.
    void (await writeNode(claire().db, await claire().identity(), { path: at, base_revision: revision, publish: false, ops: [{ op: "append", section: "S", text: MARK }] }, { kind: "agent", ctx: null }))

  const CASES: Record<string, Case[]> = {
    "table.schema": [{ by: "path", args: ({ table }) => ({ table }) }],
    "table.rows": [{ by: "path", args: ({ table }) => ({ table, q: MARK }) }],
    "table.aggregate": [{ by: "path", args: ({ table }) => ({ table, where: { notes: MARK } }) }],
    "table.write": [{ by: "path", args: ({ table }) => ({ table, rows: [{ key: MARK, set: { notes: { value: MARK, comment: MARK } } }] }) }],
    "table.claim": [{ by: "path", args: ({ table }) => ({ table, worker: MARK, limit: 1 }) }],
    "table.release": [{ by: "path", args: ({ table }) => ({ table, key: "Un", worker: "w", state: "fait" }), before: claim }],
    "table.import": [{ by: "path", args: ({ table }) => ({ table, csv: `nom,notes\n${MARK},${MARK}`, file_name: `${MARK}.csv` }) }],
    "table.delete_rows": [{ by: "path", args: ({ table }) => ({ table, keys: ["Un"] }) }],
    "node.discard_draft": [{ by: "path", args: ({ page }) => ({ path: page }), before: draft }],
    "node.trash": [{ by: "path", args: ({ page }) => ({ path: page }) }],
    "node.move": [
      { by: "path", args: ({ page, free }) => ({ path: page, new_path: free }) },
      { by: "id", args: ({ id, free }) => ({ id, new_path: free }) },
    ],
    "node.describe": [{ by: "id", args: ({ id }) => ({ ids: [id] }) }],
    "node.write_many": [{ by: "path", args: ({ page, revision }) => ({ pages: [{ path: page, base_revision: revision, ops: [{ op: "append", section: "S", text: MARK }] }] }) }],
    "node.export_tree": [{ by: "path", args: ({ page }) => ({ paths: [page] }) }],
    "node.import_tree": [{ by: "path", args: ({ page }) => ({ source_url: `https://exemple.test/${MARK}.md`, parent: page }) }],
    "node.tree": [{ by: "path", args: ({ page }) => ({ path: page }) }],
    "node.check": [{ by: "path", args: ({ page }) => ({ path: page }) }],
    "node.count": [{ by: "path", args: ({ page }) => ({ path: page }) }],
    "node.access": [{ by: "path", args: ({ page }) => ({ path: page }) }],
    "node.share": [{ by: "path", args: ({ page }) => ({ path: page, subject: "person", name: "Léa Roux", level: "read" }) }],
    "node.public_link": [{ by: "path", args: ({ page }) => ({ path: page, action: "create" }) }],
    "upload.link": [{ by: "path", args: ({ page, revision }) => ({ path: page, kind: "file", mode: "attach", name: `${MARK}.pdf`, base_revision: revision }) }],
    "file.keep": [{ by: "path", args: ({ page, file, revision }) => ({ file, path: page, base_revision: revision }) }],
    "comment.list": [{ by: "path", args: ({ page }) => ({ path: page }) }],
    "comment.add": [
      { by: "path", args: ({ page }) => ({ path: page, text: MARK }) },
      { by: "path", args: ({ page }) => ({ text: `${MARK} `.repeat(400), path: page }) },
    ],
    "comment.edit": [{ by: "id", args: ({ comment }) => ({ comment, text: MARK }) }],
    "comment.delete": [{ by: "id", args: ({ comment }) => ({ comment }) }],
    "comment.mark_read": [{ by: "id", args: ({ thread }) => ({ threads: [{ thread, up_to: "2999-01-01T00:00:00Z" }] }) }],
    "citation.cited_by": [
      { by: "path", args: ({ page }) => ({ path: page }) },
      { by: "id", args: ({ id }) => ({ url: `https://exemple.test/${MARK}/${id}` }) },
    ],
    "comment.resolve": [{ by: "id", args: ({ thread }) => ({ thread }) }],
  }

  /** Celles qui ne suivent pas un ancien chemin : leur appel est refusé. */
  const CURRENT_PATH_ONLY = ["node.access", "node.share"]

  /** Une page et un tableau neufs de Claire, nommés par leur chemin d'aujourd'hui, ou d'avant (`old path`). */
  async function target(kind: Kind): Promise<Target> {
    const n = (count += 1)
    const mine = `private/${handle}`
    const born = kind === "old path" || kind === "shared" ? "ventes" : mine
    const [page, table] = [`${born}/p${n}`, `${born}/t${n}`]
    await prepare("write", { path: page, title: `${MARK} ${n}`, summary: "R.", ops: [{ op: "add_section", section: "S", text: "Texte." }] })
    const lifecycle = { column: "etat", states: ["a faire", "en cours", "fait"], working: "en cours" }
    const columns = [{ name: "nom", type: "text" }, { name: "notes", type: "text" }, { name: "etat", type: "enum", options: lifecycle.states }]
    await prepare("write", { path: table, kind: "table", title: `${MARK} t${n}`, summary: "R.", header: { columns, key: "nom", lifecycle } })
    await prepared("table.write", { table, rows: [{ key: "Un", set: { notes: "x", etat: "a faire" } }] })
    await prepared("comment.add", { path: page, text: "Avant." })
    if (kind === "old path") for (const path of [page, table]) await prepared("node.move", { path, new_path: `${mine}/${path.split("/")[1]}`, space: "destination" })
    if (kind === "private in a team folder") for (const path of [page, table]) await prepared("node.move", { path, new_path: `ventes/${path.split("/").at(-1)}`, space: "keep" })
    const home = kind === "private in a team folder" || kind === "shared" ? "ventes" : mine
    const at = `${home}/p${n}`
    const names = kind === "old path" ? { page, table } : { page: at, table: `${home}/t${n}` }
    const [node] = await sql<{ id: string; revision: number }[]>`select id, revision from platform.nodes where org_id = ${ref.org.id} and path = ${at}`
    const [said] = await sql<{ comment: string; thread: string }[]>`
      select c.id as comment, t.id as thread from platform.comments c join platform.comment_threads t on t.id = c.thread_id where t.node_id = ${node.id}`
    const db = claire().db
    const identity = await claire().identity()
    const bytes = new TextEncoder().encode("%PDF-1.7")
    const asked = await requestTransitUpload(db, identity, { name: `${MARK}.pdf`, mime: "", size: bytes.byteLength })
    await storage.store!.fetch(asked.upload.url, { method: "PUT", headers: asked.upload.headers, body: bytes })
    await completeTransitUpload(db, identity, asked.id)
    return { at, ...names, id: node.id, revision: node.revision, ...said, file: asked.id, free: `${home}/libre_${n}` }
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
    storage.store = memoryFileStore()
    vi.stubGlobal("fetch", storage.store.fetch)
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async () => {
        const bytes = new TextEncoder().encode(`# ${MARK}\n\n${MARK}`)
        return { status: 200, location: null, length: bytes.byteLength, type: "text/markdown", body: (async function* () { yield bytes })(), discard: () => {} }
      },
    })
    const author = ref.people.claire
    session = await connectMcp({ host: ref.host }, { id: author.id, email: author.email, accessToken: (await fx.sessionFor(author)).accessToken })
    const [member] = await sql<{ handle: string }[]>`select profile ->> 'handle' as handle from platform.members where org_id = ${ref.org.id} and user_id = ${author.id}`
    handle = member.handle
  }, SETUP)
  afterAll(async () => {
    vi.unstubAllGlobals()
    setTreeFetchDeps(null as never)
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  const content = catalogFunctions().filter((fn) => fn.origin === "paquet" && CONTENT_CONNECTORS.includes(fn.connector))

  it("should have a case for each of them, none of which runs in the background", () => {
    expect(Object.keys(CASES).sort()).toEqual(content.map((fn) => fn.name).sort())
    expect(content.filter((fn) => fn.background).map((fn) => fn.name)).toEqual([])
  })

  const lines = async (person: { id: string; email: string }, code: string) => {
    const db = fx.as(person as never)
    const identity = await resolveIdentity(db, ref.host, { userId: person.id, email: person.email })
    return (await readConversation(db, identity, code))!.detail.calls.filter((line) => line.tool === "call")
  }

  /** L'appel d'une fonction, confirmé quand elle le demande. */
  const attempt = async (name: string, args: Args, code: string) => {
    const first = await run("call", { function: name, arguments: args }, code)
    const token = (first.result.structuredContent as { confirm_token?: string; status?: string } | undefined) ?? {}
    if (first.isError || token.status !== "needs_confirmation") return first
    return run("call", { function: name, arguments: args, confirm: token.confirm_token ?? true }, code)
  }

  const plays = Object.entries(CASES).flatMap(([name, cases]) => cases.flatMap((one, index) => KINDS.map((kind) => [`${name} #${index + 1}`, kind, name, one] as const)))

  /** Sur une page partagée, un appel qui ne dit pas sa page : par un identifiant, ou coupé avant elle. */
  const unplaced = (name: string, one: Case, args: unknown) => one.by === "id" || name === "comment.edit" || (args as Args | null)?._truncated === true

  it.each(plays)("should show an administrator what is written on a page only when she reads it: %s, %s", async (_label, kind, name, one) => {
    const { claire: author, ada } = ref.people
    const place = await target(kind)
    await one.before?.(place)
    const absent = { ...place, page: `${place.at}_absente`, table: `${place.at}_absente`, id: ABSENT, comment: ABSENT, thread: ABSENT }
    const { code } = await session.openContext("Écris")
    session.journal.length = 0

    const unread = await run("call", { function: name, arguments: { ...one.args(place), [`champ_${MARK}`]: MARK } }, code)
    expect(unread.isError, unread.text).toBe(true)
    await attempt(name, one.args(absent), code)
    const served = await attempt(name, one.args(place), code)
    const refused = kind === "old path" && one.by === "path" && CURRENT_PATH_ONLY.includes(name)
    expect(served.isError, served.text).toBe(refused)
    await session.flush()

    const [hers, others] = [await lines(author, code), await lines(ada, code)]
    expect(others.map((line) => line.id)).toEqual(hers.map((line) => line.id))
    expect(JSON.stringify(others)).not.toContain("absente")
    const last = [hers.at(-1)!, others.at(-1)!]
    if (!refused) expect(last[0].args).not.toBeNull()
    if (kind === "shared") {
      expect(last[1].args).toEqual(unplaced(name, one, last[0].args) ? null : last[0].args)
      return
    }
    expect(JSON.stringify(others)).not.toContain(MARK)
    expect(others.filter((line) => !line.isError).map((line) => [line.hidden, line.args])).toEqual(hers.filter((line) => !line.isError).map(() => [true, null]))
    if (kind === "private in a team folder") expect(JSON.stringify(others)).not.toContain(place.at)
  }, SETUP)

  it.each(KINDS)("should follow the same rule for write and read, on every door: %s", async (kind) => {
    const { claire: author, ada } = ref.people
    const place = await target(kind)
    const { code } = await session.openContext("Écris")
    session.journal.length = 0
    const text = `${MARK} `.repeat(400)
    const ops = (value: string) => [{ op: "append", section: "S", text: value }]
    expect((await run("write", { path: place.page, base_revision: place.revision, ops: ops(MARK) }, code)).isError).toBe(false)
    expect((await run("write", { ops: ops(text), path: place.page, base_revision: place.revision + 1 }, code)).isError).toBe(false)
    expect((await run("read", { path: place.page }, code)).isError).toBe(false)
    await session.flush()

    const read = async (person: typeof ada) => {
      const db = fx.as(person)
      const identity = await resolveIdentity(db, ref.host, { userId: person.id, email: person.email })
      const calls = (await readConversation(db, identity, code))!.detail.calls.filter((line) => line.tool !== "context")
      return { calls, activities: (await listActivities(db, identity, { periodDays: 1 })).activities }
    }
    const [hers, others] = [await read(author), await read(ada)]
    const assistant = await connectMcp({ host: ref.host }, { id: ada.id, email: ada.email, accessToken: (await fx.sessionFor(ada)).accessToken })
    const opened = await assistant.openContext("Relis")
    const model = await assistant.call("read", { ctx: opened.code, path: "journal", section: code })
    expect(model.isError, model.text).toBe(false)
    expect(hers.calls.map((line) => line.args === null)).toEqual([false, false, false])
    if (kind === "shared") {
      expect(others.calls.map((line) => [line.target, line.args])).toEqual(hers.calls.map((line) => [line.target, line.args]))
      expect(others.activities.map((one) => one.path)).toContain(place.at)
      expect(JSON.stringify(model.result)).toContain(MARK)
      return
    }
    expect(others.calls.map((line) => [line.hidden, line.args])).toEqual([[true, null], [true, null], [true, null]])
    expect(new Set(others.calls.map((line) => line.target))).toEqual(new Set([kind === "private in a team folder" ? null : `private/${handle}`]))
    const pages = [place.at, place.page].filter((path) => !path.startsWith("private/"))
    // L'accueil nomme aussi les pages partagées des autres essais, par leur titre : seuls les chemins s'y vérifient.
    expect(JSON.stringify(others.calls)).not.toContain(MARK)
    expect(JSON.stringify(model.result)).not.toContain(MARK)
    for (const shown of [JSON.stringify(others), JSON.stringify(model.result)]) {
      for (const path of pages) expect(shown).not.toMatch(new RegExp(`${path}(?![0-9_])`))
    }
  }, SETUP)

  it("should judge a page on the rights of today, from the day it is known to be at this path", async () => {
    const { ada } = ref.people
    const place = await target("private in a team folder")
    const { code } = await session.openContext("Écris")
    session.journal.length = 0
    await run("call", { function: "comment.add", arguments: { path: place.page, text: MARK } }, code)
    await run("call", { function: "comment.add", arguments: { path: `${place.page}_absente`, text: MARK } }, code)
    await session.flush()
    expect(JSON.stringify(await lines(ada, code))).not.toContain(MARK)
    const usage = await usageSummary(fx.as(ada), await resolveIdentity(fx.as(ada), ref.host, { userId: ada.id, email: ada.email }), { period: 7 })
    expect(JSON.stringify([usage.functions, usage.unmatched])).not.toContain(MARK)
    await attempt("node.move", { path: place.page, new_path: `ventes/ouverte_${count}`, space: "destination" }, (await session.openContext("Partage")).code)
    // L'ancien chemin a pu être celui d'une autre page avant le départ : ce qui le nomme avant reste à son auteur.
    expect(JSON.stringify(await lines(ada, code))).not.toContain(MARK)
    session.journal.length = 0
    for (const path of [place.page, `ventes/ouverte_${count}`]) await run("call", { function: "comment.add", arguments: { path, text: MARK } }, code)
    await session.flush()
    expect((await lines(ada, code)).map((line) => line.args !== null)).toEqual([false, false, true, true])
  }, SETUP)

  it("should keep hidden what was written on a private page deleted for good, once an older shared page takes its path", async () => {
    const { ada } = ref.people
    const older = await target("shared")
    const place = await target("private in a team folder")
    const { code } = await session.openContext("Écris")
    session.journal.length = 0
    const comment = (path: string) => run("call", { function: "comment.add", arguments: { path, text: MARK } }, code)
    expect((await comment(place.page)).isError).toBe(false)
    expect((await run("write", { path: place.page, base_revision: place.revision, ops: [{ op: "append", section: "S", text: MARK }] }, code)).isError).toBe(false)
    await session.flush()
    // La purge de la corbeille : la page et ses anciens chemins disparaissent.
    await sql`delete from platform.nodes where org_id = ${ref.org.id} and id = ${place.id}`
    const moved = await attempt("node.move", { path: older.page, new_path: place.page, space: "destination" }, (await session.openContext("Range")).code)
    expect(moved.isError, moved.text).toBe(false)
    session.journal.length = 0
    expect((await comment(place.page)).isError).toBe(false)
    await session.flush()
    expect((await lines(ada, code)).map((line) => line.args !== null)).toEqual([false, true])
    const db = fx.as(ada)
    const calls = (await readConversation(db, await resolveIdentity(db, ref.host, { userId: ada.id, email: ada.email }), code))!.detail.calls
    expect(calls.filter((line) => line.tool === "write").map((line) => line.args)).toEqual([null])
  }, SETUP)

  it("should keep hidden what was written on a private page deleted for good, once a moved folder brings an older shared page to its path", async () => {
    const { ada } = ref.people
    const n = (count += 1)
    const [source, goal] = [`ventes/source_${n}`, `ventes/cible_${n}`]
    const add = (path: string) => prepare("write", { path, title: `Page ${n}`, summary: "R.", ops: [{ op: "add_section", section: "S", text: "Texte." }] })
    for (const path of [source, `${source}/note`, goal, `private/${handle}/note_${n}`]) await add(path)
    await prepared("node.move", { path: `private/${handle}/note_${n}`, new_path: `${goal}/note`, space: "keep" })
    const { code } = await session.openContext("Écris")
    const comment = () => run("call", { function: "comment.add", arguments: { path: `${goal}/note`, text: MARK } }, code)
    session.journal.length = 0
    expect((await comment()).isError).toBe(false)
    await session.flush()
    await sql`delete from platform.nodes where org_id = ${ref.org.id} and (path = ${goal} or path = ${`${goal}/note`})`
    const moved = await attempt("node.move", { path: source, new_path: goal, space: "destination" }, (await session.openContext("Range")).code)
    expect(moved.isError, moved.text).toBe(false)
    session.journal.length = 0
    expect((await comment()).isError).toBe(false)
    await session.flush()
    expect((await lines(ada, code)).map((line) => line.args !== null)).toEqual([false, true])
  }, SETUP)

  it("should keep hidden, once a team is deleted, what was written on a private page of its trash, even when a new team takes its path", async () => {
    const { ada, claire: author, lea } = ref.people
    const n = (count += 1)
    const admin = fx.as(ada)
    const identity = async () => resolveIdentity(admin, ref.host, { userId: ada.id, email: ada.email })
    /** Une équipe du même nom, donc du même dossier, menée par Claire, avec Léa. */
    const team = async () => {
      const { data } = await createTeam(admin, await identity(), { name: `Projet ${n}` })
      for (const person of [author, lea]) await addTeamMember(admin, await identity(), data.id, { userId: person.id })
      await setTeamMemberRole(admin, await identity(), { teamId: data.id, userId: author.id }, { role: "lead" })
      // Une session neuve : elle a lu les équipes de Claire à son ouverture.
      session = await connectMcp({ host: ref.host }, { id: author.id, email: author.email, accessToken: (await fx.sessionFor(author)).accessToken })
      return data
    }
    const add = (path: string) => prepare("write", { path, title: `Page ${n}`, summary: "R.", ops: [{ op: "add_section", section: "S", text: "Texte." }] })
    const older = `ventes/ancienne_${n}`
    await add(older)
    const first = await team()
    const [folder, place] = [`${first.slug}/dossier`, `${first.slug}/dossier/note`]
    await add(folder)
    await add(`private/${handle}/note_${n}`)
    await prepared("node.move", { path: `private/${handle}/note_${n}`, new_path: place, space: "keep" })
    const { code } = await session.openContext("Écris")
    session.journal.length = 0
    expect((await run("call", { function: "comment.add", arguments: { path: place, text: MARK } }, code)).isError).toBe(false)
    expect((await run("read", { path: place }, code)).isError).toBe(false)
    await session.flush()
    const [{ id }] = await sql<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${place}`
    /** Ce que voient l'administratrice et une ancienne membre de l'équipe. */
    const seen = async () => JSON.stringify([await read(ada), await read(lea)])
    const read = async (person: typeof ada) => {
      const db = fx.as(person)
      return (await readConversation(db, await resolveIdentity(db, ref.host, { userId: person.id, email: person.email }), code))?.detail.calls.filter((line) => line.tool !== "context") ?? []
    }
    const trashed = await attempt("node.trash", { path: folder }, (await session.openContext("Jette")).code)
    expect(trashed.isError, trashed.text).toBe(false)
    await deleteTeam(admin, await identity(), first.id)
    for (const secret of [MARK, place]) expect(await seen()).not.toContain(secret)

    // La page effacée pour de bon à son tour, une équipe neuve reprend le dossier, et une page plus ancienne ce chemin.
    await sql`delete from platform.nodes where org_id = ${ref.org.id} and id = ${id}`
    expect((await team()).slug).toBe(first.slug)
    await add(folder)
    const moved = await attempt("node.move", { path: older, new_path: place, space: "destination" }, (await session.openContext("Range")).code)
    expect(moved.isError, moved.text).toBe(false)
    for (const secret of [MARK, place]) expect(await seen()).not.toContain(secret)
    session.journal.length = 0
    expect((await run("call", { function: "comment.add", arguments: { path: place, text: MARK } }, code)).isError).toBe(false)
    await session.flush()
    expect((await lines(ada, code)).map((line) => line.args !== null)).toEqual([false, true])
  }, SETUP)
})
