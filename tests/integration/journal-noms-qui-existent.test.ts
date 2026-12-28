// @vitest-environment node
// Ce qu'une ligne refusée du journal garde d'un nom ou d'une requête : par le serveur MCP et la porte de l'API réels, une clé
// collée à la place d'une fonction ou d'un connecteur, un texte dans les champs d'un fichier en transit, le libellé d'un
// compte que le refus cite. Aucun n'est écrit, et les Statistiques comptent une fonction inconnue sans la nommer.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { usageSummary } from "../../packages/plateforme/server/usage"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"
import { outcomes } from "../helpers/issues-du-journal"

const SETUP = 180_000
/** La forme d'une clé, que rien ne distingue d'un nom. */
const KEY = "0123456789abcdef0123456789abcdef01234567"
const TEXT = "Devis Dupont confidentiel"
const FILE = "0c9e8d7f-6a5b-4c3d-8e2f-1a0b9c8d7e6f"
type Line = { tool: string; target: string | null; error: string | null; args: unknown }

describe("the names and texts of a refused request", () => {
  let fx: ReturnType<typeof createLocalFixtures>
  let ref: Awaited<ReturnType<ReturnType<typeof createLocalFixtures>["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>
  let token: string

  beforeAll(async () => {
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
    token = (await fx.sessionFor(ref.people.ada)).accessToken
  }, SETUP)
  afterAll(async () => {
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  /** Un geste d'Ada par la porte : sa réponse, et la ligne qu'il a écrite. */
  async function gesture(method: "POST" | "DELETE", path: string, body?: unknown) {
    const tasks: (() => Promise<void>)[] = []
    const origin = `https://${ref.host}`
    const request = new Request(`${origin}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin, "x-forwarded-proto": "https", "content-type": "application/json" },
    })
    const response = await handlePlateforme(request, { accessToken: token, host: ref.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) })
    const answer = (await response.json()) as { error?: { message: string } }
    await Promise.all(tasks.map((task) => task()))
    const [line] = await sql<Line[]>`select tool, target, error, args from platform.journal where org_id = ${ref.org.id} and method = 'api' order by id desc limit 1`
    return { status: response.status, message: answer.error?.message ?? null, line: outcomes([line])[0] }
  }

  it("should keep the function of a refused call only when it exists, and never name another in the usage", async () => {
    const { ada, claire } = ref.people
    const session = await connectMcp({ host: ref.host }, { id: claire.id, email: claire.email, accessToken: (await fx.sessionFor(claire)).accessToken })
    const { code } = await session.openContext("Bonjour")
    session.journal.length = 0
    for (const name of [KEY, `${KEY}.lire`, "invente.lire", " Table.Rows "]) expect((await session.call("call", { ctx: code, function: name, arguments: { inconnu: 1 } })).isError).toBe(true)
    await session.call("read", { ctx: code, path: `${KEY}.lire`, arguments: {} })
    await session.call("call", { ctx: "ZZZZ-ZZZZ", function: `${KEY}.lire` })
    expect(session.journal.map((line) => line.target)).toEqual(["[unknown]", "[unknown]", "[unknown]", "table.rows", "[unknown]", "[unknown]"])
    expect(JSON.stringify(session.journal)).not.toMatch(/0123456789abcdef|invente/)
    await session.flush()
    // Une ligne écrite avant cette règle porte encore le nom reçu.
    await sql`
      insert into platform.journal (org_id, user_id, ctx, method, tool, target, args, is_error, error)
      values (${ref.org.id}, ${claire.id}, ${code}, 'tools/call', ${`${ref.org.prefix}_call`}, ${`${KEY}.lire`}, ${sql.json({ _refusal: "before" })}, true, 'not_found: Unknown function.')`
    const db = fx.as(ada)
    const usage = await usageSummary(db, await resolveIdentity(db, ref.host, { userId: ada.id, email: ada.email }), { period: 7 })
    expect(JSON.stringify(usage)).not.toMatch(/0123456789abcdef|invente/)
    expect(usage.functions.map((fn) => [fn.name, fn.errors])).toEqual([["[unknown]", 5], ["table.rows", 1]])
  }, SETUP)

  it.each([
    ["transit-files", { name: TEXT, mime: TEXT, size: "x" }],
    [`transit-files/${FILE}/complete`, { mime: TEXT }],
    [`transit-files/${FILE}/keep`, { node: TEXT, base_revision: 1, section: TEXT, after_block: TEXT }],
    [`transit-files/${FILE}/keep`, { node: "ventes/absente", base_revision: 1, section: TEXT }],
  ])("should keep nothing of the fields of a refused transit file: %s", async (path, body) => {
    const { status, line } = await gesture("POST", path, body)
    expect(status).toBeGreaterThanOrEqual(400)
    expect(line.args).toEqual({ _withheld: true })
    expect(JSON.stringify(line)).not.toContain("Dupont")
  }, SETUP)

  it("should say why an account is not deleted to its caller, and only the code to the journal", async () => {
    const [account] = await sql<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, label, owner_kind, mode)
      values (${ref.org.id}, 'mail', ${TEXT}, 'org', 'simule') returning id`
    const { status, message, line } = await gesture("DELETE", `admin/accounts/${account.id}`)
    expect([status, message]).toEqual([403, expect.stringContaining(TEXT)])
    expect(line).toMatchObject({ target: account.id, error: "forbidden", args: null })
  }, SETUP)

  it.each(["connector-consent", "hosted-link"])("should name the connector of a refused %s only when it exists", async (path) => {
    for (const connector of [KEY, "custom_0123abcd", TEXT]) {
      const { status, line } = await gesture("POST", path, { connector })
      expect(status).toBeGreaterThanOrEqual(400)
      expect([line.target, line.args]).toEqual([null, { _withheld: true }])
      expect(line.error).not.toContain(connector)
    }
  }, SETUP)
})
