// @vitest-environment node
// Un connecteur « sur ouverture » (`application-oauth-d-une-organisation.md`), sur une vraie base et par les vraies portes :
// sans ouverture il n'existe pour personne dans l'organisation, ni dans les outils de l'assistant, ni par l'écran, ni par
// l'API, ni dans la page de connexion, ni en tâche de fond ; seule l'équipe plateforme l'ouvre et le referme, la base le
// garantit ; ouvrir et refermer se font en deux temps ; refermé, un compte se déconnecte encore. Fournisseur simulé,
// aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { OPENING_OPS } from "../../packages/plateforme/mcp/admin/tools/openings"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { loadActiveConnectors, loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { orgConnectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { closeConnector, listOpenings, openConnector } from "../../packages/plateforme/server/connectors/opening-changes"
import { filePickerStep } from "../../packages/plateforme/server/connectors/picked-files"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { runJobs } from "../../packages/plateforme/server/jobs/runner"
import { accepted, AGREEMENT, filePickerOf } from "../factories/described-connector"
import { applicationsSetup, clientOf, DOMAIN, VERSION, type ApplicationsSetup, type Organisation, type Person } from "../helpers/application-d-une-organisation"
import { connectMcp } from "../helpers/mcp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const pending = (await pendingMigrations()).includes(VERSION)
const suite = !sqlConfigured ? `opening a connector (${SQL_SKIP_REASON})` : pending ? `opening a connector (${pendingReason([VERSION])})` : "a connector that opens organisation by organisation"

const codeOf = (run: Promise<unknown>) => run.then(() => "done", (error: { code?: string }) => error.code)

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let my: ApplicationsSetup
  let here: Organisation
  let there: Organisation

  beforeAll(async () => {
    my = await applicationsSetup()
    here = await my.organisation()
    there = await my.organisation()
  }, 180_000)
  afterAll(() => my?.close(), 180_000)
  beforeEach(() => my.fresh())
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await my.clear()
  })

  const mcpOf = (person: Person) => connectMcp({ host: person.host }, { id: person.identity.user.id, email: person.email, accessToken: person.token })

  /** Ce que chaque porte dit de ce connecteur à cette personne : refus nommés, et vrai là où son nom paraît. */
  async function doors(person: Person, connector: string) {
    const mcp = await mcpOf(person)
    const { code, text } = await mcp.openContext("list contacts")
    const found = await mcp.call("find", { ctx: code, query: `${connector} list contacts` })
    const called = await mcp.call("call", { ctx: code, function: `${connector}.list_contacts`, arguments: {} })
    const linked = await mcp.call("call", { ctx: code, function: "connector.connect", arguments: { connector } })
    const seen = async (path: string) => {
      const response = await my.gate(person, "GET", path)
      return `${response.status} ${(await response.text()).includes(connector)}`
    }
    return {
      context: text.includes(connector),
      find: found.text.includes(`${connector}.`),
      call: called.isError,
      connect: linked.isError,
      host: await codeOf(my.call(person, connector)),
      background: await codeOf(my.call(person, connector, { function: "prepare" })),
      consent: (await my.start(person, connector)).error?.code ?? "started",
      page: await codeOf(connectionStep(person.db, person.identity, { connector }, { origin: `https://${person.host}` })),
      logo: (await my.gate(person, "GET", `connectors/${connector}/logo`)).status,
      screen: await seen("admin/org"),
      usable: [(await loadOpenConnectors(person.db, person.identity.org.id)).has(connector), (await loadActiveConnectors(person.db, person.identity.org.id)).has(connector)],
      activation: (await my.gate(person, "PUT", `admin/connectors/${connector}/activation`, {})).status >= 400,
    }
  }

  it("should not exist through any door without an opening, for a member and for an administrator, and say it like an unknown name", async () => {
    for (const person of [here.lea, here.ada]) {
      const closed = await doors(person, my.CALENDAR)
      expect(closed).toMatchObject({ context: false, find: false, call: true, connect: true, host: "not_found", background: "not_found", consent: "invalid_arguments", page: "not_found", logo: 404, usable: [false, false], activation: true })
      expect(closed.screen).toMatch(/ false$/)
      const unknown = await doors(person, "nowhere")
      expect({ ...closed, screen: "" }).toEqual({ ...unknown, screen: "" })
    }
    expect(my.provider().sent).toEqual([])
    // Le connecteur du même tiers qui n'est pas « sur ouverture » reste ouvert.
    expect(await doors(here.lea, my.ALWAYS)).toMatchObject({ find: true, consent: "started", page: "done", usable: [true, false] })
  })

  it("should show neither its account form, nor its file picker, nor the text to accept without an opening, and refuse them like an unknown name", async () => {
    my.register({ filePickers: { [my.CALENDAR]: filePickerOf(my.CALENDAR) }, agreement: AGREEMENT })
    const { db, identity } = here.lea
    const seen = async (connector: string) => {
      const said = (run: Promise<unknown>) => run.then(() => "done", (error: { code?: string; message?: string }) => `${error.code}: ${error.message?.replaceAll(connector, "<name>")}`)
      const accepting = await my.gate(here.lea, "POST", "hosted-link/terms", { connector, terms: accepted(my.CALENDAR) })
      return {
        form: (await orgConnectorAccountForms(db, identity)).some((form) => form.connector === connector),
        picker: await said(filePickerStep(db, identity, { connector })),
        consent: JSON.stringify((await my.start(here.lea, connector)).error).replaceAll(connector, "<name>"),
        accepting: `${accepting.status} ${(await accepting.text()).replaceAll(connector, "<name>")}`,
      }
    }
    try {
      const closed = await seen(my.CALENDAR)
      expect(closed).toEqual(await seen("nowhere"))
      expect(closed).toMatchObject({ form: false, picker: expect.stringMatching(/^not_found/) })
      expect(JSON.stringify(closed)).not.toContain("terms_required")
      await my.openTo(here.staff, my.CALENDAR, "host")
      expect(await seen(my.CALENDAR)).toMatchObject({ form: true, picker: "done", consent: expect.stringContaining("terms_required") })
    } finally {
      my.register()
    }
  })

  it("should not leave its functions' names in the journal of a refused call without an opening, and keep them once open", async () => {
    const name = `${my.CALENDAR}.list_contacts`
    const mcp = await mcpOf(here.lea)
    const { code } = await mcp.openContext("list contacts")
    const targets = async () => {
      mcp.journal.length = 0
      await mcp.call("call", { ctx: code, function: name, arguments: {}, unknown: 1 })
      await mcp.call("call", { ctx: "ZZZZ-ZZZZ", function: name })
      await mcp.call("read", { ctx: "ZZZZ-ZZZZ", path: name, arguments: {} })
      await codeOf(callFunction(here.lea.db, here.lea.identity, { function: name, team: "nowhere" }, { origin: `https://${here.lea.host}` }))
      const [host] = await my.admin<{ target: string; args: unknown }[]>`select target, args from platform.journal where user_id = ${here.lea.identity.user.id} and is_error order by id desc limit 1`
      return { targets: [...mcp.journal.map((line) => line.target), host.target], whole: JSON.stringify([mcp.journal, host]) }
    }
    const closed = await targets()
    expect(closed.targets).toEqual(["[unknown]", "[unknown]", "[unknown]", "[unknown]"])
    expect(closed.whole).not.toContain(my.CALENDAR)
    await my.openTo(here.staff, my.CALENDAR, "host")
    expect((await targets()).targets).toEqual([name, name, name, name])
  })

  it("should exist through every door once open, for that organisation only", async () => {
    await my.openTo(here.staff, my.CALENDAR, "host")
    expect(await doors(here.lea, my.CALENDAR)).toMatchObject({ find: true, connect: false, consent: "started", page: "done", logo: 404, usable: [true, false] })
    expect(await doors(there.lea, my.CALENDAR)).toMatchObject({ find: false, host: "not_found", consent: "invalid_arguments", page: "not_found", usable: [false, false] })
  })

  it("should keep an administrator free to block what is open to the organisation, never to open it", async () => {
    await my.openTo(here.staff, my.CALENDAR, "host")
    expect((await my.gate(here.ada, "DELETE", `admin/connectors/${my.CALENDAR}/activation`)).status).toBe(200)
    expect((await my.start(here.lea, my.CALENDAR)).error?.code).toBe("not_enabled")
    await closeConnector(here.staff.db, here.staff.identity, { connector: my.CALENDAR })
    expect((await my.gate(here.ada, "PUT", `admin/connectors/${my.CALENDAR}/activation`, {})).status).toBe(404)
    await my.admin`delete from platform.connector_activations where connector = ${my.CALENDAR}`
  })

  it("should let the platform team only write an opening: the service refuses anyone else, and the base refuses past it", async () => {
    for (const person of [here.ada, here.lea]) {
      expect(await codeOf(openConnector(person.db, person.identity, { connector: my.CALENDAR, application: "host" }))).toBe("forbidden")
      expect(await codeOf(closeConnector(person.db, person.identity, { connector: my.CALENDAR }))).toBe("forbidden")
      expect(await codeOf(listOpenings(person.db, person.identity))).toBe("forbidden")
      const org = person.identity.org.id
      const insert = (role?: "server") => person.db.tx((sql) => sql`insert into platform.connector_openings (org_id, connector, application) values (${org}, ${my.CALENDAR}, 'host')`, role)
      expect([await codeOf(insert()), await codeOf(insert("server"))]).toEqual(["42501", "42501"])
    }
    await my.openTo(here.staff, my.CALENDAR, "org")
    const changed = await here.ada.db.tx((sql) => sql`update platform.connector_openings set domains = '{partner.test}' returning connector`, "server")
    const removed = await here.ada.db.tx((sql) => sql`delete from platform.connector_openings returning connector`, "server")
    expect([changed.length, removed.length]).toEqual([0, 0])
    // Une organisation où l'équipe n'a pas d'accès en cours.
    const [other] = await my.admin<{ id: string }[]>`insert into platform.orgs (slug, name, prefix) select slug || 'x', name, prefix || 'x' from platform.orgs where id = ${there.org.org.id} returning id`
    expect(await codeOf(here.staff.db.tx((sql) => sql`insert into platform.connector_openings (org_id, connector, application) values (${other.id}, ${my.CALENDAR}, 'host')`, "server"))).toBe("42501")
    await my.admin`delete from platform.orgs where id = ${other.id}`
  })

  it("should refuse an opening through the organisation's own application without a domain, or with something that is not one", async () => {
    const asked = (input: object) => codeOf(openConnector(here.staff.db, here.staff.identity, { connector: my.CALENDAR, application: "org", ...input }))
    expect([await asked({}), await asked({ domains: [] }), await asked({ domains: ["not a domain"] })]).toEqual(["invalid_arguments", "invalid_arguments", "invalid_arguments"])
    expect(await codeOf(openConnector(here.staff.db, here.staff.identity, { connector: "nowhere", application: "host" }))).toBe("not_found")
    expect(await listOpenings(here.staff.db, here.staff.identity)).toMatchObject([my.ALWAYS, my.CALENDAR, my.DRIVE].sort().map((connector) => ({ connector, opening: null })))
  })

  it("should open and close in two steps through the platform team's tool, with the number of live authorizations, never an account", async () => {
    const deps = { db: here.staff.db, caller: { userId: my.staffUser.id, email: my.staffUser.email }, origin: "https://admin.example.invalid" } satisfies AdminDeps
    const run = (op: string, input: object) => OPENING_OPS[op].run({ deps, identity: here.staff.identity, input: { org: here.org.org.slug, connector: my.CALENDAR, ...input }, ctx: "" })
    const opening = { application: "org", domains: DOMAIN }
    expect((await run("open_connector", opening)).text).toContain("About to open")
    expect((await listOpenings(here.staff.db, here.staff.identity)).filter((view) => view.opening)).toEqual([])
    expect((await run("open_connector", { ...opening, confirm: true })).text).toContain(DOMAIN)
    expect((await run("openings", {})).text).toContain("its application is missing")

    await my.setApplication(here.ada, clientOf("100"))
    await my.connect(here.lea, my.CALENDAR)
    const asked = await run("close_connector", {})
    expect(asked.text).toContain("1 connected account (1 live authorization at the provider)")
    expect(asked.text + JSON.stringify(asked.data)).not.toContain(here.lea.email)
    expect(await codeOf(my.call(here.lea, my.CALENDAR))).toBe("done")
    await run("close_connector", { confirm: true })
    expect(await codeOf(my.call(here.lea, my.CALENDAR))).toBe("not_found")
  })

  it("should stop a job queued before the closing, and still let the account be disconnected, its authorization revoked", async () => {
    await my.openTo(here.staff, my.CALENDAR, "org")
    await my.setApplication(here.ada, clientOf("100"))
    const account = await my.connect(here.lea, my.CALENDAR)
    await my.call(here.lea, my.CALENDAR, { function: "prepare" })
    await closeConnector(here.staff.db, here.staff.identity, { connector: my.CALENDAR })
    const before = my.provider().sent.length
    await runJobs({ limit: 5 })
    expect(my.provider().sent).toHaveLength(before)
    const [line] = await my.admin<{ error: string }[]>`select error from platform.journal where user_id = ${here.lea.identity.user.id} and is_error order by id desc limit 1`
    expect(line.error).toMatch(/^not_found/)
    expect([await my.disconnect(here.lea, account.id), my.revocations()]).toEqual([200, 1])
    expect(await my.accountsOf(here.lea, my.CALENDAR)).toEqual([])
  })

  it("should give the accounts back when the connector opens again", async () => {
    await my.openTo(here.staff, my.CALENDAR, "org")
    await my.setApplication(here.ada, clientOf("100"))
    await my.connect(here.lea, my.CALENDAR)
    await closeConnector(here.staff.db, here.staff.identity, { connector: my.CALENDAR })
    expect(await codeOf(my.call(here.lea, my.CALENDAR))).toBe("not_found")
    await my.openTo(here.staff, my.CALENDAR, "org")
    expect((await my.call(here.lea, my.CALENDAR)).status).toBe("done")
  })
})
