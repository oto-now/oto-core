// @vitest-environment node
// Un compte `session_login` au journal, par de vrais appels de l'assistant sur une vraie base et un tiers simulé : la ligne d'un
// appel réussi comme d'un mot de passe refusé porte la fonction et le résultat, jamais l'identifiant, le mot de passe ni le cookie.
import { randomBytes } from "crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { createAccount } from "../../packages/plateforme/server/connectors/accounts"
import { activateConnector } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { SESSION_BASE, sessionConnector } from "../factories/session-connector"
import { connectMcp } from "../helpers/mcp"
import { createLocalFixtures } from "../helpers/session-locale"
import { testAdminSql } from "../helpers/sql"

const SETUP = 180_000
const LOGIN = "robot@example.test"
const PASSWORD = `p_${randomBytes(12).toString("hex")}`
const COOKIE = `SID=${randomBytes(12).toString("hex")}`

describe("the journal of an account that signs in", () => {
  let fx: ReturnType<typeof createLocalFixtures>
  let ref: Awaited<ReturnType<ReturnType<typeof createLocalFixtures>["buildReferenceOrg"]>>
  let sql: ReturnType<typeof testAdminSql>
  let refused = false
  const sent: string[] = []

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    registerConnectors([sessionConnector()])
    fx = createLocalFixtures()
    sql = testAdminSql()
    ref = await fx.buildReferenceOrg()
    const as = async (person: typeof ref.people.ada) => {
      const db = fx.as(person)
      return { db, identity: await resolveIdentity(db, ref.host, { userId: person.id, email: person.email }) }
    }
    const ada = await as(ref.people.ada)
    await activateConnector(ada.db, ada.identity, { connector: "crm" })
    const claire = await as(ref.people.claire)
    for (const label of ["Accepté", "Refusé"]) {
      const account = await createAccount(claire.db, claire.identity, { connector: "crm", owner_kind: "user", label, mode: "reel" })
      await setAccountSecret(claire.db, claire.identity, { account_id: account.id, input: { secret: { login: LOGIN, password: PASSWORD } } })
    }
    vi.stubGlobal("fetch", async (url: string, init: Parameters<Fetch>[1]) => {
      sent.push(url)
      if (url !== `${SESSION_BASE}/api/v4/login`) return Response.json({ cookie: new Headers(init.headers).get("cookie") === COOKIE })
      return refused ? Response.json({ error: `${LOGIN} ${PASSWORD}` }, { status: 401 }) : Response.json({ cookie: COOKIE, duration: 3600 })
    })
  }, SETUP)
  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    registerConnectors([])
    await fx?.cleanup()
    await sql?.end({ timeout: 5 })
  }, SETUP)

  it("should keep the function and the outcome, never the login, the password or the cookie", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const claire = ref.people.claire
    const session = await connectMcp({ host: ref.host }, { id: claire.id, email: claire.email, accessToken: (await fx.sessionFor(claire)).accessToken })
    const { code } = await session.openContext("Lis")
    const answers = []
    for (const account of ["Accepté", "Refusé"]) {
      refused = account === "Refusé"
      answers.push(await session.call("call", { ctx: code, function: "crm.get_company", arguments: {}, account }))
    }
    await session.flush()
    expect([answers.map(({ isError }) => isError), sent.length]).toEqual([[false, true], 3])
    const rows = await sql`select * from platform.journal where org_id = ${ref.org.id} and target = 'crm.get_company' order by id`
    expect(rows.map((row) => [row.target, row.is_error])).toEqual([["crm.get_company", false], ["crm.get_company", true]])
    const kept = JSON.stringify([await sql`select * from platform.journal where org_id = ${ref.org.id}`, answers[1], logged.mock.calls])
    logged.mockRestore()
    for (const secret of [LOGIN, PASSWORD, COOKIE, COOKIE.slice(4)]) expect(kept).not.toContain(secret)
  })
})
