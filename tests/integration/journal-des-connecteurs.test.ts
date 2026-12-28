// @vitest-environment node
// Les appels de connecteurs au journal, par de vrais appels de Claire chez un tiers simulé, relus par l'administratrice à
// l'écran et par `read journal` : le texte envoyé reste à son auteur, la fonction, le compte et le résultat se voient.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { createAccount } from "../../packages/plateforme/server/connectors/accounts"
import { activateConnector } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { readConversation } from "../../packages/plateforme/server/journal-read"
import { describedConnector } from "../factories/described-connector"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"

const SETUP = 180_000
const MARK = "MOTPRIVE"

describe("connector calls, read by another administrator", () => {
  let fx: ReturnType<typeof createLocalFixtures>
  let ref: Awaited<ReturnType<ReturnType<typeof createLocalFixtures>["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>
  type Person = typeof ref.people.ada

  const connect = async (person: Person) =>
    connectMcp({ host: ref.host }, { id: person.id, email: person.email, accessToken: (await fx.sessionFor(person)).accessToken })
  const as = async (person: Person) => {
    const db = fx.as(person)
    return { db, identity: await resolveIdentity(db, ref.host, { userId: person.id, email: person.email }) }
  }

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", Buffer.alloc(32, 7).toString("base64"))
    registerConnectors([describedConnector()])
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
    const ada = await as(ref.people.ada)
    await activateConnector(ada.db, ada.identity, { connector: "crm" })
    const claire = await as(ref.people.claire)
    const account = await createAccount(claire.db, claire.identity, { connector: "crm", owner_kind: "user", label: "Crm", mode: "reel" })
    await setAccountSecret(claire.db, claire.identity, { account_id: account.id, input: { secret: { api_key: "key_test" } } })
    vi.stubGlobal("fetch", async () => Response.json({ items: [], has_more: false }))
  }, SETUP)
  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    registerConnectors([])
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  it("should keep what was sent to its author, and show the function and the outcome", async () => {
    const session = await connect(ref.people.claire)
    const { code } = await session.openContext("Écris")
    session.journal.length = 0
    const calls: [string, object][] = [
      ["crm.list_contacts", { cursor: MARK }],
      ["crm.rename_contact", { contact_id: "c-42", name: MARK }],
      ["table.rows", { table: "ventes/absente", q: MARK }],
      ["member.list", {}],
    ]
    const answers: boolean[] = []
    for (const [name, args] of calls) {
      const asked = { ctx: code, function: name, arguments: args }
      const first = await session.call("call", asked)
      const { status, confirm_token } = (first.result.structuredContent ?? {}) as { status?: string; confirm_token?: string }
      answers.push((status === "needs_confirmation" ? await session.call("call", { ...asked, confirm: confirm_token ?? true }) : first).isError)
    }
    await session.flush()
    // Une ligne d'une fonction disparue depuis, et d'un connecteur propre à une organisation.
    for (const target of ["ancien.envoyer", "custom_0a1b2c3d.create_note"]) {
      await sql`insert into platform.journal (org_id, user_id, method, ctx, tool, target, is_error, args)
        values (${ref.org.id}, ${ref.people.claire.id}, 'tools/call', ${code}, 'call', ${target}, false, ${sql.json({ arguments: { text: MARK } })})`
    }

    const read = async (person: Person) => {
      const { db, identity } = await as(person)
      return (await readConversation(db, identity, code))!.detail.calls.filter((line) => line.tool !== "context")
    }
    const [hers, others] = [await read(ref.people.claire), await read(ref.people.ada)]
    expect(JSON.stringify(hers)).toContain(MARK)
    expect(hers.map((line) => line.target)).toEqual([...calls.map(([name]) => name), "ancien.envoyer", "custom_0a1b2c3d.create_note"])
    expect(others.map((line) => [line.target, line.isError, line.ts])).toEqual(hers.map((line) => [line.target, line.isError, line.ts]))
    expect(JSON.stringify(others)).not.toContain(MARK)
    const sent = (line: (typeof others)[number]) => /^(crm|ancien|custom)/.test(line.target ?? "")
    expect(others.filter(sent).map((line) => [line.hidden, line.args])).toEqual([[true, null], [true, null], [true, null], [true, null]])
    expect(others.find((line) => line.target === "member.list")!.args).toEqual(hers.find((line) => line.target === "member.list")!.args)

    const assistant = await connect(ref.people.ada)
    const model = await assistant.call("read", { ctx: (await assistant.openContext("Relis")).code, path: "journal", section: code })
    expect(model.isError, model.text).toBe(false)
    expect(JSON.stringify(model.result)).toContain("crm.rename_contact")
    expect(JSON.stringify(model.result)).not.toContain(MARK)
    expect(answers.slice(0, 2)).toEqual([false, false])
  }, SETUP)
})
