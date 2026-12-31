// @vitest-environment node
// Ce qu'un appel écrit dans une page, relu au journal par une administratrice qui ne fait que la lire, puis l'écrit, puis ne la
// lit plus : par de vrais appels de Claire, à l'écran et par `read journal`. La ligne et sa cible restent, seul le contenu change.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { readConversation } from "../../packages/plateforme/server/journal-read"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"

const SETUP = 180_000
const MARK = "MOTECRIT"
type Args = Record<string, unknown>

describe("what a call writes in a page, read by someone else in the journal", () => {
  let fx: ReturnType<typeof createLocalFixtures>
  let ref: Awaited<ReturnType<ReturnType<typeof createLocalFixtures>["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>
  let session: Awaited<ReturnType<typeof connectMcp>>
  let handle: string

  const sessionOf = async (person: typeof ref.people.ada) => connectMcp({ host: ref.host }, { id: person.id, email: person.email, accessToken: (await fx.sessionFor(person)).accessToken })
  const prepare = async (tool: string, args: Args) => {
    const ctx = (await session.openContext("Prépare")).code
    const first = await session.call(tool, { ctx, ...args })
    const asked = first.result.structuredContent as { status?: string; confirm_token?: string } | undefined
    const answer = asked?.status === "needs_confirmation" ? await session.call(tool, { ctx, ...args, confirm: asked.confirm_token ?? true }) : first
    expect(answer.isError, answer.text).toBe(false)
  }
  const prepared = (name: string, args: Args) => prepare("call", { function: name, arguments: args })
  /** Une page ou un tableau de Claire, privé, rangé sous le dossier de l'équipe Ventes. */
  const own = async (name: string, more: Args) => {
    await prepare("write", { path: `private/${handle}/${name}`, title: name, summary: "R.", ...more })
    await prepared("node.move", { path: `private/${handle}/${name}`, new_path: `ventes/${name}`, space: "keep" })
    return `ventes/${name}`
  }
  const revision = async (path: string) => (await sql<{ revision: number }[]>`select revision from platform.nodes where org_id = ${ref.org.id} and path = ${path}`)[0].revision

  beforeAll(async () => {
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
    session = await sessionOf(ref.people.claire)
    const [member] = await sql<{ handle: string }[]>`select profile ->> 'handle' as handle from platform.members where org_id = ${ref.org.id} and user_id = ${ref.people.claire.id}`
    handle = member.handle
  }, SETUP)
  afterAll(async () => {
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  it("should show it to who may write in the page, and keep the line for who only reads it", async () => {
    const { ada } = ref.people
    const section = { ops: [{ op: "add_section", section: "S", text: "Texte." }] }
    const page = await own("contenu_ecrit", section)
    const other = await own("contenu_ecrit_2", section)
    const table = await own("contenu_ecrit_t", { kind: "table", header: { columns: [{ name: "nom", type: "text" }], key: "nom" } })
    const ops = [{ op: "append", section: "S", text: MARK }]

    const { code } = await session.openContext("Écris")
    session.journal.length = 0
    const run = (tool: string, args: Args) => session.call(tool, { ctx: code, ...args })
    const call = (name: string, args: Args) => run("call", { function: name, arguments: args })
    const [start, second] = [await revision(page), await revision(other)]
    const answers = [
      await run("write", { path: page, base_revision: start, ops }),
      await call("node.write_many", { pages: [{ path: other, base_revision: second, ops }, { path: page, base_revision: start + 1, ops }] }),
      await call("table.write", { table, rows: [{ key: MARK, set: {} }] }),
      await call("comment.add", { path: page, text: "Un avis." }),
      await run("read", { path: page }),
      await run("write", { path: page, base_revision: 999, ops }),
      await run("write", { path: page, base_revision: start + 2, ops: MARK }),
    ]
    expect(answers.map((answer) => answer.isError), answers.map((answer) => answer.text).join("\n")).toEqual([false, false, false, false, false, true, true])
    await session.flush()

    const db = fx.as(ada)
    const seen = async () => {
      const identity = await resolveIdentity(db, ref.host, { userId: ada.id, email: ada.email })
      const calls = (await readConversation(db, identity, code))!.detail.calls.filter((line) => line.tool !== "context")
      const reader = await sessionOf(ada)
      const text = JSON.stringify((await reader.call("read", { ctx: (await reader.openContext("Relis")).code, path: "journal", section: code })).result)
      expect(text.includes(MARK)).toBe(JSON.stringify(calls).includes(MARK))
      return { shown: calls.map((line) => line.args !== null), targets: calls.map((line) => line.target), marked: calls.map((line) => JSON.stringify(line.args).includes(MARK)) }
    }
    const share = async (paths: string[], level: string) => {
      for (const path of paths) await prepared("node.share", { path, subject: "person", name: ada.name, level })
    }
    // La ligne d'un appel refusé ne garde pas de cible.
    const names = [page, "node.write_many", "table.write", "comment.add", page, null, null]

    await share([page, other, table], "read")
    const reading = await seen()
    // Le refus tardif garde le contenu de l'appel, pour son auteur seul ; l'autre est construit, sans contenu.
    expect(reading).toEqual({ shown: [false, false, false, true, true, false, true], targets: names, marked: names.map(() => false) })

    // Une des deux pages du lot ne se fait encore que lire : le lot reste caché.
    await share([page, table], "write")
    expect(await seen()).toMatchObject({ shown: [true, false, true, true, true, false, true], targets: names })
    await share([other], "write")
    expect(await seen()).toEqual({ shown: [true, true, true, true, true, false, true], targets: names, marked: [true, true, true, false, false, false, false] })

    await share([page, other, table], "none")
    const closed = await seen()
    expect(closed.shown.slice(0, 5)).toEqual([false, false, false, false, false])
    expect(closed.targets).not.toContain(page)
    expect(closed.marked).not.toContain(true)
  }, SETUP)
})
