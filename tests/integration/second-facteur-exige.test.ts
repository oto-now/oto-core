// @vitest-environment node
// Le second facteur qu'une organisation exige (`docs/conception/second-facteur-exige.md`), sur une vraie base et par les vraies
// portes : un jeton de l'émetteur de test, avec ou sans le claim qui prouve un second facteur. L'essai des routes part de la
// table de la porte (`RESOURCES`) et de la liste de ses branches : une route neuve y entre d'elle-même, ou le fait échouer.
import { randomBytes, randomUUID } from "crypto"
import { readdirSync, readFileSync } from "fs"
import { join } from "path"
import ts from "typescript"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme, RESOURCES } from "../../packages/plateforme/api/handler"
import { handleAdminMcp, openAdminRequest } from "../../packages/plateforme/mcp/admin/handler"
import { makeVerifyToken, verifiedCaller } from "../../packages/plateforme/mcp/auth"
import { resolveMcpRequest } from "../../packages/plateforme/mcp/handler"
import { listPlatformOrgs } from "../../packages/plateforme/server/admin/supervision"
import { cellStatus } from "../../packages/plateforme/server/cell"
import { createPlatformDb, type PlatformDb } from "../../packages/plateforme/server/db"
import { identityInOrg, resolveIdentity } from "../../packages/plateforme/server/identity"
import { readSecondFactor, setSecondFactor } from "../../packages/plateforme/server/second-factor"
import { checkStaffSecondFactor } from "../../packages/plateforme/server/second-factor-refusal"
import { withRunnerSession } from "../../packages/plateforme/server/sql"
import { connectDeps } from "../helpers/mcp"
import { connectAdminMcp } from "../helpers/mcp-admin"
import { testIssuer, type TestIssuer } from "../helpers/oidc-issuer"
import { codeOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData, type SeededOrg, type SeededPerson } from "../helpers/sql"

const CLAIM = "second_factor_checked"
const REFUSED = { code: "forbidden", details: { reason: "second_factor" } }
const hex = () => randomBytes(4).toString("hex")
type Subject = SeededPerson & { subject: string }

const name = "a second factor required by an organisation"
describe.skipIf(!sqlConfigured)(sqlConfigured ? name : `${name} (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let seed: SeededData
  let issuer: TestIssuer
  let org: SeededOrg
  let other: SeededOrg
  let ada: Subject
  let lea: Subject
  let staff: Subject

  const known = async (): Promise<Subject> => {
    const person = { ...seed.person(), subject: `s-${hex()}` }
    await seed.admin`insert into platform.identities (issuer, subject, user_id) values (${issuer.issuer}, ${person.subject}, ${person.id})`
    return person
  }
  const audience = () => `https://${org.host}/api/mcp`
  const token = (person: Subject, proof: unknown = undefined) =>
    issuer.sign({ sub: person.subject, email: person.email, email_verified: true, ...(proof === undefined ? {} : { [CLAIM]: proof }) }, { audience: audience() })
  const claimsOf = async (bearer: string) => (await makeVerifyToken()(new Request(audience(), { method: "POST" }), bearer))?.extra
  const dbOf = async (person: Subject, proof?: unknown): Promise<PlatformDb> => createPlatformDb({ caller: verifiedCaller(await claimsOf(await token(person, proof))) ?? undefined })
  const enter = async (person: Subject, proof?: unknown, at = org) => resolveIdentity(await dbOf(person, proof), at.host, { email: person.email })
  const require = (at = org) => seed.admin`insert into platform.second_factor_orgs (org_id) values (${at.id}) on conflict do nothing`

  beforeAll(async () => {
    seed = seedWithAdmin()
    issuer = await testIssuer()
    org = await seed.createOrg()
    other = await seed.createOrg()
    ;[ada, lea, staff] = [await known(), await known(), await known()]
    await seed.addMember(org.id, ada, "admin")
    await seed.addMember(org.id, lea)
    await seed.addMember(other.id, lea)
    await seed.admin`insert into platform.platform_staff (user_id, email, name) values (${staff.id}, ${staff.email}, 'Sam')`
  }, 180_000)

  beforeEach(async () => {
    vi.stubEnv("PLATFORM_OIDC_ISSUER", issuer.issuer)
    vi.stubEnv("PLATFORM_OIDC_AUDIENCE", audience())
    vi.stubEnv("PLATFORM_OIDC_SECOND_FACTOR_CLAIM", CLAIM)
    vi.stubGlobal("fetch", issuer.fetch)
    await seed.admin`delete from platform.second_factor_orgs where org_id in ${seed.admin([org.id, other.id])}`
    await seed.admin`delete from platform.journal where org_id = ${org.id}`
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await seed?.cleanup()
  }, 180_000)

  it("should change nothing for an organisation that does not require it", async () => {
    expect((await enter(lea)).member.role).toBe("member")
    expect((await enter(ada, true)).member.role).toBe("admin")
  })

  it("should refuse every member without the proof, in that organisation only, and let in who has it", async () => {
    await require()
    await expect(enter(lea)).rejects.toMatchObject(REFUSED)
    await expect(enter(ada)).rejects.toMatchObject(REFUSED)
    expect((await enter(lea, true)).user.id).toBe(lea.id)
    expect((await enter(lea, undefined, other)).org.id).toBe(other.id)
    // Une valeur qui ressemble à la preuve n'en est pas une.
    for (const proof of ["true", 1, false, null, {}]) await expect(enter(lea, proof)).rejects.toMatchObject(REFUSED)
    // Un hôte qui ne nomme pas le claim ne prouve rien : fermé, jamais ouvert.
    vi.stubEnv("PLATFORM_OIDC_SECOND_FACTOR_CLAIM", "")
    await expect(enter(lea, true)).rejects.toMatchObject(REFUSED)
    // Qui n'est pas membre n'apprend pas l'exigence.
    await expect(enter(await known(), true)).rejects.toMatchObject({ code: "not_member" })
  })

  it("should keep the membership of a person who accepts an invitation, then ask for the second factor", async () => {
    await require()
    const nora = await known()
    await seed.admin`insert into platform.invitations (org_id, email, role, invited_by) values (${org.id}, ${nora.email}, 'member', ${ada.id})`
    await expect(enter(nora)).rejects.toMatchObject(REFUSED)
    expect(await seed.admin`select role from platform.members where org_id = ${org.id} and user_id = ${nora.id}`).toEqual([{ role: "member" }])
    expect((await enter(nora, true)).user.id).toBe(nora.id)
  })

  describe("at every gate", () => {
    const call = async (method: string, path: string, proof?: unknown) => {
      const origin = `https://${org.host}`
      const request = new Request(`${origin}${path}`, {
        method,
        body: method === "POST" || method === "PATCH" ? "{}" : undefined,
        headers: { origin, "x-forwarded-proto": "https", "content-type": "application/json" },
      })
      const response = await handlePlateforme(request, { accessToken: await token(ada, proof), host: org.host, defer: () => {} })
      return { status: response.status, text: response.status === 204 ? "" : await response.text() }
    }
    const refused = /requires two-factor authentication/

    it("should refuse each route of the API table, whatever its method, and answer the reads with the proof", async () => {
      await require()
      const routes = Object.entries(RESOURCES).flatMap(([resource, methods]) =>
        Object.entries(methods).flatMap(([method, found]) =>
          [found].flat().map((route) => ({
            method,
            path: `/api/platform/${[resource, ...Array.from({ length: route.params }, (_, at) => route.fixed?.[at] ?? randomUUID())].join("/")}`,
          })),
        ),
      )
      expect(routes.length).toBeGreaterThan(80)
      const open: string[] = []
      for (const { method, path } of routes) {
        const answer = await call(method, path)
        if (answer.status !== 403 || !refused.test(answer.text)) open.push(`${method} ${path}: ${answer.status}`)
      }
      expect(open).toEqual([])
      const closed: string[] = []
      for (const { method, path } of routes.filter((route) => route.method === "GET")) if (refused.test((await call(method, path, true)).text)) closed.push(path)
      expect(closed).toEqual([])
    })

    it("should refuse each branch served before the table that reads the organisation, and know them all", async () => {
      await require()
      // Lues dans l'arbre de la porte, non par la forme de leur condition : tout ce qu'elle rend avant d'avoir jugé la personne
      // (`sessionIdentity`), quelle que soit la façon d'écrire la route. Une réponse de plus : dire ici ce qu'elle rend de
      // l'organisation, et l'essayer ci-dessous.
      const file = ts.createSourceFile("handler.ts", readFileSync(join(process.cwd(), "packages/plateforme/api/handler.ts"), "utf8"), ts.ScriptTarget.Latest, true)
      const gate = file.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "handlePlateforme")
      if (!gate?.body) throw new Error("no gate")
      const answers: { at: number; by: string }[] = []
      const judged: number[] = []
      const visit = (node: ts.Node): void => {
        if (ts.isFunctionLike(node)) return
        if (ts.isCallExpression(node) && node.expression.getText() === "sessionIdentity") judged.push(node.getStart())
        if (ts.isReturnStatement(node)) {
          const value = node.expression && ts.isAwaitExpression(node.expression) ? node.expression.expression : node.expression
          answers.push({ at: node.getStart(), by: value && ts.isCallExpression(value) ? value.expression.getText() : (value?.getText() ?? "") })
        }
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(gate.body, visit)
      expect(judged).toHaveLength(1)
      expect(answers.filter((answer) => answer.at < judged[0]).map((answer) => answer.by)).toEqual([
        "publicResponse", // un lien public, ouvert à dessein
        "fileHtmlResponse",
        "connectorLogoResponse",
        "uploadResponse", // un ticket de quinze minutes, né d'une entrée déjà jugée
        "uploadFormResponse",
        "consentReturnResponse", // l'adresse où revenir ; la suite passe par la porte
        "errorResponse", // sans jeton
        "Response.json", // l'état de la cellule, à l'équipe plateforme : aucune organisation
        "signupResponse", // l'organisation que la personne crée : rien n'y est encore exigé
        "errorResponse", // route inconnue
      ])
      // Puis : l'identité refusée, et ce que sert la table, essayée ci-dessus.
      expect(answers.filter((answer) => answer.at > judged[0]).map((answer) => answer.by)).toEqual(["errorResponse", "served.response", "errorResponse"])
      for (const [method, path] of [
        ["GET", "/api/platform/connectors/mail/logo"],
        ["GET", `/api/platform/files/${randomUUID()}/html`],
        ["POST", `/api/platform/uploads/${randomBytes(32).toString("base64url")}/form`],
        ["GET", `/f/${randomUUID()}`],
      ] as const) {
        expect(await call(method, path)).toMatchObject({ status: 403, text: expect.stringMatching(refused) })
      }
    })

    it("should tell an assistant why it is refused, on every tool, without a 401 nor the content of the organisation", async () => {
      await require()
      const via = async (proof?: unknown) => {
        const bearer = await token(ada, proof)
        const resolved = await resolveMcpRequest({ accessToken: bearer, claims: await claimsOf(bearer), host: org.host, origin: `https://${org.host}`, userAgent: "vitest" })
        if (resolved.kind === "unknown_org") throw new Error("no organisation")
        return { kind: resolved.kind, session: await connectDeps(resolved.deps) }
      }
      const closed = await via()
      expect(closed.kind).toBe("not_member")
      const { tools } = await closed.session.client.listTools()
      expect(tools.length).toBeGreaterThan(0)
      for (const tool of tools) {
        const answer = await closed.session.client.callTool({ name: tool.name, arguments: { phrase: "x", ctx: "x", path: "x", function: "x" } })
        expect(answer.isError).toBe(true)
        expect(JSON.stringify(answer.content)).toMatch(refused)
      }
      // Rien de l'organisation que son nom : ni ses domaines de travail, ni ses connecteurs.
      await seed.admin`update platform.orgs set settings = settings || '{"domains": "freight and customs"}' where id = ${org.id}`
      const quiet = await via()
      expect(JSON.stringify(await quiet.session.client.listTools())).not.toContain("freight")
      const open = await via(true)
      expect(open.kind).toBe("member")
      expect(JSON.stringify(await open.session.client.listTools())).toContain("freight")
    })

    it("should hold the platform team to it, by an access, at each call of the admin assistant and in the supervision", async () => {
      await seed.admin`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${org.id}, ${staff.id}, ${staff.id}, 'essai')`
      await require()
      const via = async (proof?: unknown) => {
        const bearer = await token(staff, proof)
        const session = await connectAdminMcp(await openAdminRequest({ accessToken: bearer, claims: await claimsOf(bearer), userAgent: "vitest", origin: "https://cell.example.test" }))
        const { code } = await session.openAdmin()
        return (op: string) => session.call("admin_org", { ctx: code, op, org: org.slug })
      }
      const [without, proven] = [await via(), await via(true)]
      for (const op of ["get", "members"]) {
        expect(await without(op)).toMatchObject({ isError: true, text: expect.stringMatching(refused) })
        expect((await proven(op)).isError).toBe(false)
      }
      const seen = async (proof?: unknown) => (await listPlatformOrgs(await dbOf(staff, proof), staff)).find((one) => one.id === org.id)
      // Son nom, et rien d'autre : ni chiffre, ni membre, ni connecteur, ni adresse.
      expect(await seen()).toEqual({ id: org.id, slug: org.slug, name: expect.any(String), withheld: true })
      const open = await seen(true)
      expect(open?.withheld).toBeUndefined()
      expect(open && !open.withheld && open.people.length).toBeGreaterThan(0)
    })

    it("should name the organisation and nothing more in the lists of the admin assistant, and leave its lines out of the admin journal", async () => {
      await seed.admin`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${org.id}, ${staff.id}, ${staff.id}, 'essai') on conflict do nothing`
      const mark = `mark-${hex()}`
      await seed.admin`insert into platform.admin_journal (user_id, method, tool, op, org_id, target) values
        (${staff.id}, 'tools/call', 'admin_node', 'get', ${org.id}, ${`${mark}-closed`}), (${staff.id}, 'tools/call', 'admin_node', 'get', ${other.id}, ${`${mark}-open`})`
      // Un geste commencé que rien n'achève, dans l'organisation qui l'exige : tu comme ses autres lignes.
      await seed.admin`insert into platform.admin_journal (user_id, method, tool, op, org_id, target, args) values
        (${staff.id}, 'tools/call:started', 'admin_node', 'move', ${org.id}, ${`${mark}-begun`}, ${seed.admin.json({ _started: mark })})`
      const via = async (proof?: unknown) => {
        const bearer = await token(staff, proof)
        const session = await connectAdminMcp(await openAdminRequest({ accessToken: bearer, claims: await claimsOf(bearer), userAgent: "vitest", origin: "https://cell.example.test" }))
        const { code } = await session.openAdmin()
        return (tool: string, op: string) => session.call(tool, { ctx: code, op })
      }
      const lineOf = (text: string) => text.split("\n").find((line) => line.includes(org.slug)) ?? ""
      const lists = [["admin_org", "list"], ["admin_org", "overview"], ["admin_context", "orgs"]] as const
      const leftOut = /left out: this sign-in did not use it/

      const free = await via()
      for (const [tool, op] of lists) expect(lineOf((await free(tool, op)).text)).not.toMatch(/two-factor/)
      expect((await free("admin_journal", "admin_log")).text).toContain(`${mark}-closed`)

      await require()
      const [without, proven] = [await via(), await via(true)]
      for (const [tool, op] of lists) {
        const closed = lineOf((await without(tool, op)).text)
        expect(closed).toMatch(/requires two-factor authentication/)
        expect(closed).not.toMatch(/prefix|member\w* ·|\d+ (member|team|call|account|address)|@/)
        expect(lineOf((await proven(tool, op)).text)).not.toMatch(/two-factor/)
      }
      const log = (await without("admin_journal", "admin_log")).text
      expect(log).not.toContain(`${mark}-closed`)
      expect(log).not.toContain(`${mark}-begun`)
      expect(log).toContain(`${mark}-open`)
      expect(log).toMatch(leftOut)
      const whole = (await proven("admin_journal", "admin_log")).text
      expect(whole).toContain(`${mark}-closed`)
      expect(whole.split("\n").find((line) => line.includes(`${mark}-begun`))).toContain("STARTED, end unknown")
      expect(whole).not.toMatch(leftOut)
    })

    it("should let the server finish what an admitted person started, from two places only", async () => {
      await require()
      const { org: identityOrg } = await enter(lea, true)
      const person = { userId: lea.id, email: lea.email }
      await expect(identityInOrg(createPlatformDb({ caller: person }), identityOrg, person)).rejects.toMatchObject(REFUSED)
      expect((await identityInOrg(createPlatformDb({ caller: person, admitted: true }), identityOrg, person)).user.id).toBe(lea.id)
      const root = join(process.cwd(), "packages/plateforme")
      const users = ["api", "mcp", "server"].flatMap((folder) =>
        readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
          .filter((file) => file.endsWith(".ts") && /admitted: true/.test(readFileSync(join(root, folder, file), "utf8")))
          .map((file) => `${folder}/${file.replaceAll("\\", "/")}`),
      )
      expect(users.sort()).toEqual(["server/jobs/runner.ts", "server/uploads.ts"])
    })

    // `admitted` vaut pour un travail parce qu'il finit : un jour au plus après la demande. Un travail qui se répéterait, ou se
    // relancerait sans fin, garderait l'entrée d'une personne qui n'a plus la preuve : ces deux essais le refusent.
    it("should end a job a day after it was asked for, however many times it was taken back", async () => {
      const job = async (age: string, state: "queued" | "claimed") => {
        const [row] = await seed.admin<{ id: string }[]>`
          insert into platform.jobs (org_id, user_id, function, origin, timeout_ms, digest, arguments_ciphertext, state, created_at, lease_token, lease_until)
          values (${org.id}, ${lea.id}, 'job.essai', 'https://x.example.test', 1000, ${hex()}, 'x', ${state}, now() - ${age}::interval,
                  ${state === "claimed" ? randomUUID() : null}, ${state === "claimed" ? new Date(Date.now() - 1000) : null}) returning id`
        return row.id
      }
      const [old, taken, young] = [await job("25 hours", "queued"), await job("25 hours", "claimed"), await job("23 hours", "claimed")]
      await withRunnerSession((sql) => sql`select 1 from platform.sweep_jobs()`)
      const states = await seed.admin<{ id: string; state: string; reason: string | null }[]>`select id, state, reason from platform.jobs where id in ${seed.admin([old, taken, young])}`
      const of = (id: string) => states.find((row) => row.id === id)
      expect(of(old)).toMatchObject({ state: "failed", reason: "not_started" })
      expect(of(taken)).toMatchObject({ state: "failed", reason: "not_started" })
      expect(of(young)).toMatchObject({ state: "queued" })
      await seed.admin`delete from platform.jobs where org_id = ${org.id}`
    })

    it("should know every way a job is created or taken back, and none that repeats it or makes it younger", async () => {
      const sources = await seed.admin<{ name: string; body: string }[]>`
        select p.proname as name, p.prosrc as body from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'platform' and p.prosrc ~ 'platform\\.jobs'`
      const writing = (pattern: RegExp) => sources.filter((one) => pattern.test(one.body)).map((one) => one.name).sort()
      expect(writing(/insert into platform\.jobs/i)).toEqual(["enqueue_job"])
      expect(writing(/set state = 'queued'/i)).toEqual(["sweep_jobs"])
      expect(writing(/created_at\s*=/i)).toEqual([])
      const columns = await seed.admin<{ name: string }[]>`select column_name as name from information_schema.columns where table_schema = 'platform' and table_name = 'jobs'`
      expect(columns.map((column) => column.name).filter((column) => /cron|sched|repeat|recur|every|next|interval|run_at|not_before/.test(column))).toEqual([])
      // Un seul endroit du service met en file, à la demande d'une personne dont l'entrée vient d'être jugée.
      const root = join(process.cwd(), "packages/plateforme")
      const callers = readdirSync(join(root, "server"), { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".ts") && /\benqueueJob\(/.test(readFileSync(join(root, "server", file), "utf8")))
      expect(callers.map((file) => file.replaceAll("\\", "/")).sort()).toEqual(["calls.ts", "jobs/queue.ts"])
    })
  })

  describe("for the platform team, when the instance requires it", () => {
    beforeEach(async () => {
      vi.stubEnv("PLATFORM_STAFF_SECOND_FACTOR", "1")
      await seed.admin`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${org.id}, ${staff.id}, ${staff.id}, 'essai') on conflict do nothing`
    })
    const TEAM = { code: "forbidden", details: { reason: "second_factor", scope: "platform_team" } }

    it("should refuse them by an access, by a seat of their own and at the cell, and change nothing for anyone else", async () => {
      const seated = await seed.createOrg()
      await seed.addMember(seated.id, staff)
      for (const at of [org, seated]) {
        await expect(enter(staff, undefined, at)).rejects.toMatchObject(TEAM)
        expect((await enter(staff, true, at)).isStaff).toBe(true)
      }
      await expect(cellStatus(await dbOf(staff))).rejects.toMatchObject(TEAM)
      expect((await cellStatus(await dbOf(staff, true))).health.database.ok).toBe(true)
      await expect(listPlatformOrgs(await dbOf(staff), staff)).rejects.toMatchObject(TEAM)
      expect((await enter(lea)).user.id).toBe(lea.id)
      // Qui n'est pas de l'équipe n'apprend rien de cette règle.
      await expect(cellStatus(await dbOf(lea))).rejects.toMatchObject({ code: "forbidden", details: undefined })
    })

    it("should answer the admin assistant a 403 that says why, never a 401 that would start the authorisation over", async () => {
      const post = async (person: Subject, proof?: unknown) =>
        handleAdminMcp(
          new Request("https://cell.example.test/api/mcp-admin", {
            method: "POST",
            headers: { authorization: `Bearer ${await token(person, proof)}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
          }),
          { verifyToken: makeVerifyToken(), defer: () => {} },
        )
      vi.stubEnv("PLATFORM_OIDC_AUDIENCE", audience())
      const refusedTeam = await post(staff)
      expect(refusedTeam.status).toBe(403)
      expect(refusedTeam.headers.get("www-authenticate")).toBeNull()
      expect(await refusedTeam.text()).toMatch(/platform team must sign in with two-factor/)
      expect((await post(staff, true)).status).toBe(200)
      expect((await post(lea)).status).toBe(401)
    })

    it("should refuse to start on any other value than 1, or without the claim of the issuer", () => {
      const claim = { PLATFORM_OIDC_SECOND_FACTOR_CLAIM: "second_factor" }
      for (const value of [undefined, "", " "]) expect(() => checkStaffSecondFactor({ PLATFORM_STAFF_SECOND_FACTOR: value })).not.toThrow()
      expect(() => checkStaffSecondFactor({ ...claim, PLATFORM_STAFF_SECOND_FACTOR: "1" })).not.toThrow()
      for (const value of ["0", "false", "required"]) expect(() => checkStaffSecondFactor({ ...claim, PLATFORM_STAFF_SECOND_FACTOR: value })).toThrow(/only "1"/)
      expect(() => checkStaffSecondFactor({ PLATFORM_STAFF_SECOND_FACTOR: "1" })).toThrow(/SECOND_FACTOR_CLAIM/)
    })

    it("should be off when unset, on for any other value, and judged wherever the team is", async () => {
      vi.stubEnv("PLATFORM_STAFF_SECOND_FACTOR", " ")
      expect((await enter(staff)).viaGrant).toBe(true)
      vi.stubEnv("PLATFORM_STAFF_SECOND_FACTOR", "requird")
      await expect(enter(staff)).rejects.toMatchObject(TEAM)
      // Une lecture de plus de l'équipe plateforme : la juger aussi, ou dire ici pourquoi non.
      const root = join(process.cwd(), "packages/plateforme/server")
      const reading = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && /select[^`]*platform\.is_staff\(\)|exists \(select 1 from platform\.platform_staff where user_id/.test(readFileSync(join(root, file), "utf8")))
      expect(reading.map((file) => file.replaceAll("\\", "/")).sort()).toEqual(["admin/context.ts", "cell.ts", "identity.ts"])
      for (const file of reading) expect(readFileSync(join(root, file), "utf8")).toMatch(/refuseStaffWithoutSecondFactor\(/)
    })
  })

  describe("turning it on and off", () => {
    it("should let an administrator who has a second factor do it, at once for everyone, with a dated line and its author", async () => {
      const db = await dbOf(ada, true)
      const identity = await enter(ada, true)
      expect(await readSecondFactor(db, identity)).toEqual({ required: false, since: null, canChange: true, history: [] })
      expect(await setSecondFactor(db, identity, true)).toEqual({ changed: true })
      expect(await setSecondFactor(db, identity, true)).toEqual({ changed: false })
      await expect(enter(lea)).rejects.toMatchObject(REFUSED)
      expect(await setSecondFactor(db, identity, false)).toEqual({ changed: true })
      expect((await enter(lea)).user.id).toBe(lea.id)
      const view = await readSecondFactor(db, identity)
      expect(view).toMatchObject({ required: false, since: null })
      expect(view.history.map((line) => line.required)).toEqual([false, true])
      expect(view.history.every((line) => line.byName !== null && !Number.isNaN(Date.parse(line.at)))).toBe(true)
    })

    it("should refuse who would lock themselves out, a member, an access of the platform team, and a former colleague", async () => {
      const identity = await enter(ada)
      await expect(setSecondFactor(await dbOf(ada), identity, true)).rejects.toMatchObject(REFUSED)
      expect((await readSecondFactor(await dbOf(ada), identity)).canChange).toBe(false)
      // Fini par le serveur n'est pas prouvé : ce geste-là veut la personne.
      await expect(setSecondFactor(createPlatformDb({ caller: { userId: ada.id }, admitted: true }), identity, true)).rejects.toMatchObject(REFUSED)

      const member = await enter(lea, true)
      await expect(setSecondFactor(await dbOf(lea, true), member, true)).rejects.toMatchObject({ code: "forbidden", details: { reason: "not_allowed" } })
      await expect(readSecondFactor(await dbOf(lea, true), member)).rejects.toMatchObject({ code: "forbidden" })

      const byAccess = await enter(staff, true)
      expect(byAccess.viaGrant).toBe(true)
      await expect(setSecondFactor(await dbOf(staff, true), byAccess, true)).rejects.toMatchObject({ code: "forbidden", details: { reason: "not_allowed" } })

      const former = await known()
      await seed.addMember(org.id, former, "admin")
      await seed.admin`insert into platform.former_platform_staff (user_id) values (${former.id})`
      await expect(setSecondFactor(await dbOf(former, true), await enter(former, true), true)).rejects.toMatchObject({ code: "forbidden" })
      expect(await seed.admin`select 1 from platform.second_factor_orgs where org_id = ${org.id}`).toEqual([])
      expect(await seed.admin`select 1 from platform.journal where org_id = ${org.id}`).toEqual([])

      // Dans une organisation de l'équipe elle-même, elle le règle.
      await seed.admin`insert into platform.platform_orgs (org_id) values (${org.id})`
      await setSecondFactor(await dbOf(former, true), await enter(former, true), true)
      expect(await seed.admin`select 1 from platform.second_factor_orgs where org_id = ${org.id}`).toHaveLength(1)
    })

    it("should keep the setting out of the reach of a session", async () => {
      const db = await dbOf(ada, true)
      expect(await codeOf(db.tx((sql) => sql`select platform.set_second_factor(${org.id}, true)`))).toBe("42501")
      expect(await codeOf(db.tx((sql) => sql`insert into platform.second_factor_orgs (org_id) values (${org.id})`))).toBe("42501")
      await require()
      // Une ligne que la session ne voit pas ; la fonction, elle, répond.
      expect(await db.tx((sql) => sql`select 1 from platform.second_factor_orgs`)).toEqual([])
      const [read] = await db.tx((sql) => sql<{ required: boolean }[]>`select platform.second_factor_since(${org.id}) is not null as required`)
      expect(read.required).toBe(true)
      expect(await codeOf(db.tx((sql) => sql`delete from platform.second_factor_orgs`))).toBe("42501")
    })
  })
})
