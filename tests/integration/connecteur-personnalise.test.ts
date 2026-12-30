// @vitest-environment node
// L'écran « Connecteur personnalisé » sur une vraie base et par la vraie porte HTTP (`docs/conception/connecteurs-prives.md`
// § Création à l'écran) : d'un document à une version servie, une version suivante, un retour ; un administrateur
// de l'organisation refusé partout ; deux personnes qui partent de la même version ; et le journal d'administration, qui
// nomme l'auteur de chaque version sans garder la définition. Organisation de référence jetable. Suite portable.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { PrivateConnectorProposal } from "@otomata_tech/oto_platform/schemas"
import { ordersDocument } from "../helpers/openapi-document"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  resolutionFault: async () => null,
}))

const SUITE = "the screen that creates a private connector, on a real database"
const NAMESPACE = "custom_orders"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: 60_000 }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let tokens: { sam: string; ada: string }

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    const sam = await fx.createUser({ fullName: "Sam Staff" })
    await fx.makeStaff(sam.id)
    await fx.grantPlatformAccess(o.org.id, sam.id, null)
    tokens = { sam: (await fx.sessionFor(sam)).accessToken, ada: (await fx.sessionFor(o.people.ada)).accessToken }
  }, 180_000)

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  afterAll(async () => {
    if (o) await fx.admin`delete from platform.admin_journal where org_id = ${o.org.id}`
    await fx?.cleanup()
  })

  async function call(who: "sam" | "ada", method: "GET" | "POST", path: string, body?: unknown) {
    const origin = `https://${o.host}`
    const tasks: (() => Promise<void>)[] = []
    const request = new Request(`${origin}/api/platform/admin/private-connectors/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin, "x-forwarded-proto": "https", "content-type": "application/json" },
    })
    const response = await handlePlateforme(request, { accessToken: tokens[who], host: o.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) })
    for (const task of tasks) await task()
    return { status: response.status, body: await response.json() }
  }

  const draftFrom = ({ draft, functions }: PrivateConnectorProposal, names: string[]) => ({
    ...draft,
    functions: functions.map((fn) => fn.definition).filter((fn) => names.includes(String(fn.name))),
  })

  it("should go from a document to a served version, a second one, then back, each named in the staff journal without its definition", async () => {
    const { body: proposed } = await call("sam", "POST", "proposal", { text: JSON.stringify(ordersDocument()) })
    const draft = draftFrom(proposed.data.proposal, ["list_orders", "get_order"])
    expect((await call("sam", "POST", "check", { draft, base: null })).body.data.verdict).toMatchObject({ problems: [], changes: { added: ["list_orders", "get_order"], reads: 2 } })
    expect((await call("sam", "GET", NAMESPACE)).status).toBe(404)

    const saved = await call("sam", "POST", "save", { draft, base: null })
    expect(saved.body.data.written).toMatchObject({ kind: "saved", mode: "key", hosts: [{ role: null, host: "orders.exemple.test" }], connector: { namespace: NAMESPACE, version: 1 } })
    expect((await call("sam", "POST", "save", { draft, base: 1 })).body.data.written.kind).toBe("unchanged")

    const { body: again } = await call("sam", "POST", "proposal", { text: JSON.stringify(ordersDocument()), namespace: NAMESPACE })
    expect(again.data.proposal.base).toBe(1)
    const wider = draftFrom(again.data.proposal, ["list_orders", "get_order", "create_order"])
    // Partie d'une version dépassée, ou d'aucune : rien n'est écrit.
    expect((await call("sam", "POST", "save", { draft: wider, base: null })).status).toBe(409)
    expect((await call("sam", "POST", "save", { draft: wider, base: 1 })).body.data.written).toMatchObject({ kind: "saved", connector: { version: 2, functions: 3 } })
    expect((await call("sam", "POST", "save", { draft, base: 1 })).status).toBe(409)

    expect((await call("sam", "POST", `${NAMESPACE}/restore-check`, { version: 1, base: 2 })).body.data.verdict.changes).toMatchObject({ removed: ["create_order"], functions: 2 })
    expect((await call("sam", "POST", `${NAMESPACE}/restore`, { version: 1, base: 1 })).status).toBe(409)
    expect((await call("sam", "POST", `${NAMESPACE}/restore`, { version: 1, base: 2 })).body.data.written).toMatchObject({ kind: "saved", connector: { version: 3, functions: 2 } })
    expect((await call("sam", "GET", NAMESPACE)).body.data.connector.versions).toMatchObject([{ version: 3, restoredFrom: 1 }, { version: 2 }, { version: 1 }])

    const lines = await fx.admin<{ op: string; target: string; args: Record<string, unknown> }[]>`
      select op, target, args from platform.admin_journal where org_id = ${o.org.id} and tool = 'private_connector_screen' order by ts`
    expect(lines.map(({ op, target }) => [op, target])).toEqual([["save", `private_connector:${NAMESPACE} v1`], ["save", `private_connector:${NAMESPACE} v2`], ["restore", `private_connector:${NAMESPACE} v3`]])
    for (const { args } of lines) expect(Object.keys(args)).toEqual(["definition"])
    const [{ leaks }] = await fx.admin<{ leaks: number }[]>`
      select count(*)::int as leaks from platform.journal where org_id = ${o.org.id} and args::text ~ '(orders.exemple.test|Lists the orders|X-Orders-Key)'`
    expect(leaks).toBe(0)
  })

  it("should refuse every door to an administrator of the organisation", async () => {
    const draft = draftFrom((await call("sam", "POST", "proposal", { text: JSON.stringify(ordersDocument()) })).body.data.proposal, ["list_orders"])
    const doors: ["GET" | "POST", string, unknown?][] = [
      ["GET", NAMESPACE],
      ["POST", "proposal", { text: "{}" }],
      ["POST", "check", { draft, base: null }],
      ["POST", "save", { draft, base: null }],
      ["POST", `${NAMESPACE}/restore-check`, { version: 1, base: 1 }],
      ["POST", `${NAMESPACE}/restore`, { version: 1, base: 1 }],
    ]
    for (const [method, path, body] of doors) expect(await call("ada", method, path, body), path).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } })
  })
})
