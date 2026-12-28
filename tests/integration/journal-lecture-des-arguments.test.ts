// @vitest-environment node
// Qui lit les arguments d'un appel au journal : par le serveur MCP réel, à l'écran, par `read journal` et dans l'usage,
// l'autrice et une administratrice, sur une ligne d'aujourd'hui et sur la même telle qu'écrite avant la clé `_refusal`.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { readConversation } from "../../packages/plateforme/server/journal-read"
import { usageSummary } from "../../packages/plateforme/server/usage"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"

const SETUP = 180_000
type Fixtures = ReturnType<typeof createLocalFixtures>

describe("the arguments of a call, read back", () => {
  let fx: Fixtures
  let ref: Awaited<ReturnType<Fixtures["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>

  beforeAll(async () => {
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
  }, SETUP)
  afterAll(async () => {
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  type Person = typeof ref.people.ada
  const sessionOf = async (person: Person) => connectMcp({ host: ref.host }, { id: person.id, email: person.email, accessToken: (await fx.sessionFor(person)).accessToken })

  it("should be for the author alone when the call was refused, or does not say its page, before and since the rule", async () => {
    const { lea, ada } = ref.people
    const session = await sessionOf(lea)
    const { code } = await session.openContext("Bonjour")
    const [member] = await sql<{ handle: string }[]>`select profile ->> 'handle' as handle from platform.members where org_id = ${ref.org.id} and user_id = ${lea.id}`
    const run = (tool: string, args: Record<string, unknown>) => session.call(tool, { ctx: code, ...args })
    const path = `private/${member.handle}/essai_lecture`
    expect((await run("write", { path, title: "MOTPRIVE titre", summary: "R.", ops: [{ op: "add_section", section: "MOTPRIVE section", text: "Texte." }] })).isError).toBe(false)
    const [node] = await sql<{ id: string; path: string }[]>`select id, path from platform.nodes where org_id = ${ref.org.id} and title = 'MOTPRIVE titre'`
    expect((await run("call", { function: "comment.add", arguments: { path: node.path, text: "Un avis." } })).isError).toBe(false)
    const [comment] = await sql<{ id: string }[]>`select id from platform.comments where org_id = ${ref.org.id} order by created_at desc limit 1`

    await session.flush()
    session.journal.length = 0
    const [{ last }] = await sql<{ last: string }[]>`select max(id) as last from platform.journal where org_id = ${ref.org.id}`
    const calls: [string, string, Record<string, unknown>, boolean][] = [
      ["a comment edited", "call", { function: "comment.edit", arguments: { comment: comment.id, text: "MOTPRIVE" } }, false],
      ["an unknown comment edited", "call", { function: "comment.edit", arguments: { comment: node.id, text: "MOTPRIVE" } }, true],
      ["a page by its id, stale", "write", { id: node.id, base_revision: 77, ops: [{ op: "append", section: "x", text: "MOTPRIVE" }] }, true],
      ["pages named past the cut", "call", { function: "node.write_many", arguments: { pages: [{ ops: [{ op: "add_section", section: "S", text: `MOTPRIVE ${"a".repeat(2_500)}` }], title: "Autre", summary: "R.", path: `private/${member.handle}/autre` }] } }, false],
    ]
    for (const [name, tool, args, isError] of calls) expect((await run(tool, args)).isError, name).toBe(isError)
    await session.flush()

    const screen = async (person: Person) => {
      const db = fx.as(person)
      const identity = await resolveIdentity(db, ref.host, { userId: person.id, email: person.email })
      const { detail } = (await readConversation(db, identity, code))!
      return { lines: detail.calls.filter((call) => call.id > Number(last)), usage: identity.member.role === "admin" ? await usageSummary(db, identity, { period: 7 }) : null }
    }
    const byRead = async (person: Person) => {
      const reader = await sessionOf(person)
      const { code: own } = await reader.openContext("Relire")
      return (await reader.call("read", { ctx: own, path: "journal", section: code })).text
    }
    const check = async () => {
      const forAda = await screen(ada)
      expect(forAda.lines).toHaveLength(calls.length)
      for (const line of forAda.lines) expect(line).toMatchObject({ args: null, hidden: true })
      expect(forAda.lines.map((line) => line.error)).toEqual([null, "not_found", "stale_revision", null])
      expect(JSON.stringify(forAda)).not.toContain("MOTPRIVE")
      expect(forAda.usage?.functions).toEqual(expect.arrayContaining([expect.objectContaining({ name: "comment.edit", lastError: expect.objectContaining({ message: "not_found" }) })]))
      expect(await byRead(ada)).not.toContain("MOTPRIVE")
      const forLea = await screen(lea)
      for (const line of forLea.lines) expect(JSON.stringify(line.args)).toContain("MOTPRIVE")
    }
    await check()
    // Les mêmes lignes, telles qu'écrites avant la clé.
    await sql`update platform.journal set args = args - '_refusal' where org_id = ${ref.org.id} and id > ${last}`
    await check()
  }, SETUP)
})
