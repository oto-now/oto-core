// @vitest-environment node
// À qui sert un compte connecté par l'application OAuth de l'organisation (`application-oauth-d-une-organisation.md`) : à
// son titulaire et aux personnes dont l'adresse vérifiée est dans les domaines de l'ouverture. Le prêt à une autre est
// refusé ; déjà fait, l'usage est refusé par chaque porte, tâche de fond comprise ; une adresse absente est hors domaine ;
// un compte connecté par l'application de l'hôte garde les règles ordinaires. Sur une vraie base, aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { setAccountRule } from "@otomata_tech/oto_platform/server"
import { runJobs } from "../../packages/plateforme/server/jobs/runner"
import { applicationsSetup, clientOf, VERSION, type ApplicationsSetup, type Organisation, type Person } from "../helpers/application-d-une-organisation"
import { connectMcp } from "../helpers/mcp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { asCaller, SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const pending = (await pendingMigrations()).includes(VERSION)
const suite = !sqlConfigured ? `lending by domain (${SQL_SKIP_REASON})` : pending ? `lending by domain (${pendingReason([VERSION])})` : "lending an account connected through the organisation's application"

type Refusal = { code?: string; message?: string; details?: Record<string, unknown> }
const refusal = (run: Promise<unknown>) => run.then((): Refusal => ({}), (error: Refusal) => error)
const OUTSIDE = { code: "forbidden", details: { reason: "outside_domains" } }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let my: ApplicationsSetup
  let here: Organisation

  beforeAll(async () => {
    my = await applicationsSetup()
    here = await my.organisation()
  }, 180_000)
  afterAll(() => my?.close(), 180_000)
  beforeEach(async () => {
    my.fresh()
    for (const name of [my.CALENDAR, my.DRIVE]) await my.openTo(here.staff, name, "org")
    await my.setApplication(here.ada, clientOf("100"))
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await my.clear()
  })

  const lend = (accountId: string, to: Person) => setAccountRule(here.lea.db, here.lea.identity, { accountId, subject: { kind: "user", id: to.identity.user.id }, level: "write" })
  const lendToAll = (accountId: string) => setAccountRule(here.lea.db, here.lea.identity, { accountId, subject: { kind: "org" }, level: "write" })
  const uses = (person: Person, account: string, fn?: string) => refusal(my.call(person, my.CALENDAR, { account, ...(fn ? { function: fn } : {}) }))

  it("should refuse the loan to a member of another domain, with the reason and no address, and allow it to a member of the domain", async () => {
    const { id } = await my.connect(here.lea, my.CALENDAR)
    const refused = await refusal(lend(id, here.outsider))
    expect(refused).toMatchObject(OUTSIDE)
    expect(refused.message).toContain("verified email address")
    expect(refused.message).not.toContain(here.outsider.email)
    expect(await my.admin`select 1 from platform.access_rules where account_id = ${id}`).toHaveLength(0)
    await lend(id, here.claire)
    expect(await uses(here.claire, id)).toEqual({})
  })

  it("should refuse the use through every door, to a background job too, when the loan was made before or to everyone", async () => {
    const { id } = await my.connect(here.lea, my.CALENDAR)
    await lendToAll(id)
    const sent = my.provider().sent.length
    expect(await uses(here.outsider, id)).toMatchObject(OUTSIDE)
    const mcp = await connectMcp({ host: here.outsider.host }, { id: here.outsider.identity.user.id, email: here.outsider.email, accessToken: here.outsider.token })
    const { code } = await mcp.openContext("contacts")
    const called = await mcp.call("call", { ctx: code, function: `${my.CALENDAR}.list_contacts`, arguments: {}, account: id })
    expect([called.isError, called.text]).toEqual([true, expect.stringContaining("Nothing was sent")])
    const probed = await my.gate(here.outsider, "POST", `admin/accounts/${id}/probe`, {})
    expect(probed.status).toBeGreaterThanOrEqual(400)

    // En tâche de fond : refusé à la mise en file ou à l'exécution, jamais envoyé.
    const queued = await uses(here.outsider, id, "prepare")
    await runJobs({ limit: 5 })
    const [line] = await my.admin<{ error: string }[]>`select error from platform.journal where user_id = ${here.outsider.identity.user.id} and is_error order by id desc limit 1`
    expect([queued.code ?? "queued", line.error]).toEqual([expect.stringMatching(/^(queued|forbidden)$/), expect.stringMatching(/^forbidden: .*verified email address/)])
    expect(my.provider().sent).toHaveLength(sent)
    // La même règle sert aux personnes du domaine.
    expect(await uses(here.claire, id)).toEqual({})
  })

  it("should refuse a job queued before its author's address left the domains", async () => {
    const { id } = await my.connect(here.lea, my.CALENDAR)
    await lendToAll(id)
    expect(await uses(here.claire, id, "prepare")).toEqual({})
    await my.openTo(here.staff, my.CALENDAR, "org", ["elsewhere.test"])
    const sent = my.provider().sent.length
    await runJobs({ limit: 5 })
    const [line] = await my.admin<{ error: string }[]>`select error from platform.journal where user_id = ${here.claire.identity.user.id} and is_error order by id desc limit 1`
    expect([line.error, my.provider().sent.length]).toEqual([expect.stringMatching(/^forbidden: /), sent])
    // Son titulaire s'en sert encore : le compte a été jugé à sa connexion.
    expect(await uses(here.lea, id)).toEqual({})
  })

  it("should take a missing address, a lookalike or a sub-domain for outside", async () => {
    const { id } = await my.connect(here.lea, my.CALENDAR)
    await lendToAll(id)
    for (const email of [undefined, "", "claire", "claire@sub.example.invalid", "claire@example.invalid.partner.test", "a@example.invalid@partner.test"]) {
      const person = { ...here.claire, db: asCaller(here.claire.identity.user.id, email) }
      expect(await uses(person, id), String(email)).toMatchObject(OUTSIDE)
    }
    expect(await uses({ ...here.claire, db: asCaller(here.claire.identity.user.id, "Claire@Example.INVALID") }, id)).toEqual({})
  })

  it("should keep the ordinary loan rules for an account connected through this application", async () => {
    await my.openTo(here.staff, my.CALENDAR, "host")
    const { id } = await my.connect(here.lea, my.CALENDAR)
    await lend(id, here.outsider)
    expect(await uses(here.outsider, id)).toEqual({})
  })
})
