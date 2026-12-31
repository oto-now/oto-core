// @vitest-environment node
// Les sources qu'une écriture porte, au journal (`docs/conception/sources-d-une-page.md` § Sécurité et confidentialité) :
// de vrais appels de Claire par la porte MCP, relus dans la table par la connexion d'administration. Une source peut être
// cachée à qui lit le journal : ni la ligne d'un appel réussi, ni celle d'un appel refusé, ne porte une de ses entrées.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"

const SETUP = 180_000
const MARK = "MOTCITE"
type Args = Record<string, unknown>

describe("the sources a call writes, in the journal", () => {
  let fx: ReturnType<typeof createLocalFixtures>
  let ref: Awaited<ReturnType<ReturnType<typeof createLocalFixtures>["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>
  let session: Awaited<ReturnType<typeof connectMcp>>
  let handle: string

  beforeAll(async () => {
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
    const { claire } = ref.people
    session = await connectMcp({ host: ref.host }, { id: claire.id, email: claire.email, accessToken: (await fx.sessionFor(claire)).accessToken })
    const [member] = await sql<{ handle: string }[]>`select profile ->> 'handle' as handle from platform.members where org_id = ${ref.org.id} and user_id = ${claire.id}`
    handle = member.handle
  }, SETUP)
  afterAll(async () => {
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  it("should keep no entry of them, whether the call is written, refused, cut or of several pages", async () => {
    const { code } = await session.openContext("Écris")
    session.journal.length = 0
    const run = (tool: string, args: Args) => session.call(tool, { ctx: code, ...args })
    const front = (...entries: string[]) => `---\nsources:\n${entries.map((entry) => `  - "${entry}"`).join("\n")}\n---\n`
    const address = `https://sources.example.test/${MARK}`
    const text = `${front(`[${MARK}](${address}) (2026-12-10)`)}\n## Objet\n\nLisible.`
    const page = (path: string, body: string): Args => ({ path: `private/${handle}/${path}`, title: "Notes", summary: "R.", ops: [{ op: "set_markdown", text: body }] })
    const long = Array.from({ length: 20 }, (_, at) => `${address}/${at}${"z".repeat(200)}`)

    const answers = [
      await run("write", page("sources_a", text)),
      await run("write", page("sources_b", front(`[[${MARK}/inconnue]]`))),
      await run("write", page("sources_c", `---\nsources:\n  - ${address}\nligne libre\n\nCorps`)),
      // Les entrées dépassent la coupe du journal : masquées avant elle.
      await run("write", page("sources_d", `${front(...long)}\nCorps.`)),
      await run("call", { function: "node.write_many", arguments: { pages: [page("sources_e", text), page("sources_f", front(`[[${MARK}]]`))] } }),
      // Refusés à la forme : les opérations envoyées en texte JSON.
      await run("write", { path: "sources_g", ops: JSON.stringify([{ op: "set_markdown", text }]) }),
    ]
    expect(answers.map((answer) => answer.isError), answers.map((answer) => answer.text).join("\n")).toEqual([false, true, true, false, false, true])
    await session.flush()

    const lines = await sql<{ line: string }[]>`select to_jsonb(j)::text as line from platform.journal j where org_id = ${ref.org.id} and ctx = ${code} and args::text like '%sources_%'`
    for (const { line } of lines) expect(line).not.toContain(MARK)
    // Une ligne par appel, en plus de celles d'un geste commencé ; un refus retient déjà toutes ses opérations.
    const calls = lines.filter(({ line }) => line.includes('"method": "tools/call"'))
    expect(calls).toHaveLength(6)
    expect(calls.filter(({ line }) => line.includes("sources: [masked]"))).toHaveLength(3)
    // Le corps d'une page reste au journal, comme avant.
    expect(lines.filter(({ line }) => line.includes("Lisible."))).toHaveLength(2)
  }, SETUP)
})
