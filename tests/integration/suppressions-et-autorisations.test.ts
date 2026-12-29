// @vitest-environment node
// Supprimer une organisation ou oublier une personne en révoquant chez le tiers (`connecteurs-et-comptes.md` 1 Déconnecter
// et supprimer), sur une vraie base : une seule révocation par autorisation, aucune tant qu'un compte qui reste y tient ;
// sans confirmation du tiers, rien ne s'efface et la relance finit ; une trace en nombres, sans identité ; rien n'est demandé au tiers sans confirmation, après un refus,
// sans la clé du coffre ou sans la déclaration ; un connecteur privé, un compte sans empreinte et un compte à clé ne sont
// jamais révoqués. Deux organisations, deux clients d'un même groupe, un fournisseur simulé, aucun réseau.
import { randomBytes } from "crypto"
import postgres from "postgres"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { callFunction, revokingAuthorizations } from "@otomata_tech/oto_platform/server"
import { deleteOrganization, forgetPerson } from "@otomata_tech/oto_platform/operator"
import { orgDeleteCommand } from "../../packages/plateforme/cli/org-delete.mjs"
import { WITHOUT_CONNECTORS } from "../../packages/plateforme/cli/live-grants.mjs"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { JOURNAL_OPS } from "../../packages/plateforme/mcp/admin/tools/journal"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { encryptToken } from "../../packages/plateforme/server/connectors/vault"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { memoryFileStore } from "../../packages/plateforme/server/files/memory"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { describedConnector, REVOKE_URL, REVOCABLE_APPLICATION, revocableConsentConnector } from "../factories/described-connector"
import { outcomes } from "../helpers/issues-du-journal"
import { oauthProvider } from "../helpers/oauth-provider"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type SqlUser, type TestSql } from "../helpers/sql"

const VERSION = "20261229170900"
const pending = (await pendingMigrations()).includes(VERSION)
/** Deux connecteurs du même groupe chez le même fournisseur, chacun avec son client, et un à clé. */
const [CALENDAR, SHEETS, KEYED] = [1, 2, 3].map(() => `t${hex(4)}`)
const NAMES = [CALENDAR, SHEETS, KEYED]
const APPLICATION = REVOCABLE_APPLICATION
const SECOND = { ...APPLICATION, clientId: "client-second", clientSecret: "secret-second" }

type Person = { db: PlatformDb; identity: Identity; token: string; host: string }

const suite = !sqlConfigured ? `revoking before a deletion (${SQL_SKIP_REASON})` : pending ? `revoking before a deletion (${pendingReason([VERSION])})` : "revoking at the provider before a deletion"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let admin: TestSql
  let staff: SqlUser
  let here: SqlReferenceOrg
  let there: SqlReferenceOrg
  let lea: Person
  let claire: Person
  let elsewhere: Person
  let provider: ReturnType<typeof oauthProvider>
  let printed: string[]
  let who: string
  const savedKey = process.env.PLATFORM_VAULT_KEY
  const said = { print: (line: string) => printed.push(line), printError: (line: string) => printed.push(line) }

  const register = (names = [CALENDAR, SHEETS]) =>
    registerConnectors([...names.map((name) => revocableConsentConnector(name)), describedConnector(KEYED)], {
      oauthApplications: Object.fromEntries(names.map((name) => [name, name === SHEETS ? SECOND : APPLICATION])),
    })

  const personOf = async (org: SqlReferenceOrg, name: "lea" | "claire"): Promise<Person> => {
    const user = org.people[name]
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }), token: (await fx.sessionFor(user)).accessToken, host: org.host }
  }

  async function gate(person: Person, method: string, path: string, body?: unknown): Promise<Response> {
    const request = new Request(`https://${person.host}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: `https://${person.host}`, "x-forwarded-proto": "https", "content-type": "application/json" },
    })
    return handlePlateforme(request, { accessToken: person.token, host: person.host, verifyToken: fx.verifyToken, defer: (task) => void task() })
  }

  /** La personne connecte le compte `who` du fournisseur ; rend l'identifiant du compte rangé. */
  async function connect(person: Person, connector: string, account = who): Promise<string> {
    const started = (await (await gate(person, "POST", "connector-consent", { connector })).json()) as { data: { url: string } }
    const back = await gate(person, "GET", `connector-consent/callback?${new URLSearchParams(provider.authorize(started.data.url, account)).toString()}`)
    expect(new URL(back.headers.get("location") ?? "").searchParams.get("consent")).toBe("connected")
    const [row] = await admin<{ id: string }[]>`
      select id from platform.accounts where org_id = ${person.identity.org.id} and connector = ${connector} and owner_user_id = ${person.identity.user.id}`
    return row.id
  }

  const revocations = () => provider.sent.filter((request) => request.url === REVOKE_URL).length
  const left = async (ids: string[]) => (await admin`select 1 from platform.accounts where id = any(${ids}::uuid[]) and provider_grant is not null`).length
  const orgExists = async (org: SqlReferenceOrg) => (await admin`select 1 from platform.orgs where id = ${org.org.id}`).length === 1
  const runs = (person: Person, connector: string) => callFunction(person.db, person.identity, { function: `${connector}.list_contacts` }, { origin: `https://${person.host}` }).then((result) => result.status)
  const deleteHere = (more: Partial<Parameters<typeof deleteOrganization>[0]> = {}) => deleteOrganization({ org: here.org.slug, by: staff.email, withoutStorage: true, yes: true, authorizations: revokingAuthorizations, ...said, ...more })
  const forget = (person: Person, more: Partial<Parameters<typeof forgetPerson>[0]> = {}) => forgetPerson({ person: person.identity.user.id, by: staff.email, yes: true, authorizations: revokingAuthorizations, ...said, ...more })
  /** Le tiers répond ainsi, à son adresse de révocation, selon le corps reçu ; `null` : comme d'habitude. */
  const revocationAnswers = (answer: (body: string) => Response | null) =>
    vi.stubGlobal("fetch", (async (address, init) => (address === REVOKE_URL ? answer(String(init.body)) : null) ?? provider.fetcher(address, init)) satisfies Fetch)
  /** Les lignes que l'équipe plateforme lit au journal d'administration pour ces gestes, les plus anciennes d'abord. */
  const traces = async (tool: string) =>
    outcomes(await admin<{ user_id: string; org_id: string | null; target: string | null; args: unknown; is_error: boolean; error: string | null }[]>`
      select user_id, org_id, target, args, is_error, error from platform.admin_journal where method = 'cli' and tool = ${tool} and user_id = ${staff.id} order by id`)
  /** Les lignes « commencé » de ces gestes, chacune avec le nombre de lignes qui l'achèvent. */
  const started = async (tool: string) =>
    admin<{ org_id: string | null; target: string | null; keys: string[]; ends: number }[]>`
      select j.org_id, j.target, array(select jsonb_object_keys(j.args)) as keys,
             (select count(*)::int from platform.admin_journal f where f.method = 'cli' and f.args ->> '_started' = j.args ->> '_started') as ends
        from platform.admin_journal j where j.method = 'cli:started' and j.tool = ${tool} and j.user_id = ${staff.id} order by j.id`
  const outcome = (confirmed: number, kept: number, alive: number) => expect.stringContaining(`${confirmed} révoquée(s), ${kept} gardée(s) (un compte qui reste y tient), ${alive} laissée(s) vivante(s)`)

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    fx = createLocalFixtures()
    admin = testAdminSql()
    staff = await fx.createUser()
    await fx.makeStaff(staff.id)
    for (const name of NAMES) await admin`insert into platform.connectors (name, label) values (${name}, 'Crm')`
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    try {
      await fx?.cleanup()
      await admin`delete from platform.connectors where name = any(${NAMES}::text[])`
    } finally {
      await admin?.end({ timeout: 5 })
    }
  }, 180_000)

  beforeEach(async () => {
    register()
    printed = []
    who = `p-${hex(4)}@contoso.test`
    ;[here, there] = [await fx.buildReferenceOrg(), await fx.buildReferenceOrg()]
    for (const org of [here, there]) for (const name of NAMES) await fx.addActivation(org.org.id, name)
    lea = await personOf(here, "lea")
    claire = await personOf(here, "claire")
    elsewhere = await personOf(there, "lea")
    provider = oauthProvider({
      application: APPLICATION,
      second: SECOND,
      tokenUrl: "https://login.crm.example.test/token",
      revokeUrl: REVOKE_URL,
      scope: "offline_access contacts.read",
      resources: (url, account) => (url.startsWith("https://crm.example.test/v2/contacts") ? { items: [], has_more: false } : { sub: `id-${account}`, email: account }),
    })
    vi.stubGlobal("fetch", provider.fetcher)
    for (const level of ["error", "warn", "log", "info"] as const) vi.spyOn(console, level).mockImplementation((...line) => void printed.push(JSON.stringify(line)))
  }, 60_000)

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await admin`delete from platform.accounts where connector = any(${NAMES}::text[])`
  })

  it("should revoke once an authorization whose accounts all go with the organisation, through both clients, and print numbers only", async () => {
    await connect(lea, CALENDAR)
    await connect(lea, SHEETS)
    await connect(claire, CALENDAR, `q-${hex(4)}@contoso.test`)
    const grants = await admin<{ provider_grant: string }[]>`select provider_grant from platform.accounts where org_id = ${here.org.id} and provider_grant is not null`
    expect(await deleteHere()).toBe(0)
    expect([revocations(), await orgExists(here)]).toEqual([2, false])
    expect(printed).toContainEqual(expect.stringContaining("2 tenue(s) par ces comptes, dont 0 impossible(s)"))
    expect(printed).toContainEqual(outcome(2, 0, 0))
    for (const secret of [...provider.issued(), who, ...grants.map((row) => row.provider_grant)]) expect(printed.join("\n")).not.toContain(secret)
  })

  it("should leave the authorization alone while an account of another organisation lives on it", async () => {
    await connect(lea, CALENDAR)
    await connect(elsewhere, SHEETS)
    expect(await deleteHere()).toBe(0)
    expect([revocations(), await orgExists(here), await runs(elsewhere, SHEETS)]).toEqual([0, false, "done"])
    expect(printed).toContainEqual(outcome(0, 1, 0))
  })

  it("should forget a person and revoke once what all their accounts held, sparing what another person holds", async () => {
    const mine = [await connect(lea, CALENDAR), await connect(lea, SHEETS)]
    expect(await forget(lea)).toBe(0)
    expect([revocations(), (await admin`select 1 from platform.accounts where id = any(${mine}::uuid[])`).length]).toEqual([1, 0])
    expect(await admin`select 1 from platform.members where user_id = ${lea.identity.user.id}`).toHaveLength(0)
    expect(printed).toContainEqual(outcome(1, 0, 0))

    const shared = `s-${hex(4)}@contoso.test`
    await connect(claire, CALENDAR, shared)
    await connect(elsewhere, CALENDAR, shared)
    expect(await forget(claire)).toBe(0)
    expect([revocations(), await runs(elsewhere, CALENDAR)]).toEqual([1, "done"])
  })

  it("should delete nothing while the provider does not confirm, keep what it takes to revoke, and finish on a second run", async () => {
    const ids = [await connect(lea, CALENDAR), await connect(lea, SHEETS)]
    revocationAnswers(() => new Response("down", { status: 503 }))
    const store = memoryFileStore()
    await store.put(`${here.org.id}/${hex(8)}`, new Uint8Array([1]), "text/plain")
    const command = { dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", org: here.org.slug, by: staff.email, yes: true, withoutStorage: false, env: {}, store, authorizations: revokingAuthorizations, ...said }
    expect([await orgDeleteCommand(command), await forget(lea)]).toEqual([1, 1])
    expect(printed).toContainEqual(outcome(0, 0, 1))
    expect(printed.at(-1)).toContain("Relancez la commande")
    expect([await left(ids), await orgExists(here), store.objects.size, await runs(lea, CALENDAR)]).toEqual([2, true, 1, "done"])

    vi.stubGlobal("fetch", provider.fetcher)
    expect(await orgDeleteCommand(command)).toBe(0)
    expect([revocations(), await orgExists(here), store.objects.size]).toEqual([1, false, 0])
    expect(printed).toContainEqual(outcome(1, 0, 0))
  })

  it("should keep what was confirmed when another authorization was not, trace it, and only ask for the rest on a second run", async () => {
    const [confirmed, refused] = [await connect(lea, CALENDAR), await connect(claire, CALENDAR, `q-${hex(4)}@contoso.test`)]
    const [, token] = provider.latest()
    revocationAnswers((body) => (body.includes(token) ? new Response("down", { status: 503 }) : null))
    expect(await deleteHere()).toBe(1)
    expect([await left([confirmed]), await left([refused]), await orgExists(here), await runs(claire, CALENDAR)]).toEqual([0, 1, true, "done"])
    vi.stubGlobal("fetch", provider.fetcher)
    expect(await deleteHere()).toBe(0)
    expect([revocations(), await orgExists(here)]).toEqual([2, false])
    const target = `org:${here.org.slug}`
    expect((await traces("org")).filter((line) => line.target === target).map(({ args, is_error }) => [args, is_error])).toEqual([
      [{ revoked: 1, kept: 0, left: 1, unmarked: 0 }, true],
      [{ org_id: here.org.id, revoked: 1, kept: 0, left: 0, unmarked: 0 }, false],
    ])
  })

  it("should go past a provider that says the token is already dead only when told to accept it", async () => {
    const ids = [await connect(lea, CALENDAR)]
    provider.revokeAll()
    revocationAnswers(() => new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 }))
    expect([await forget(lea), await forget(lea)]).toEqual([1, 1])
    expect(printed.at(-1)).toContain("--accept-unrevoked")
    expect(await left(ids)).toBe(1)
    expect(await forget(lea, { acceptUnrevoked: true })).toBe(0)
    expect(printed).toContainEqual(outcome(0, 0, 1))
    expect(await admin`select 1 from platform.accounts where id = any(${ids}::uuid[])`).toHaveLength(0)
  })

  it("should revoke with another account of the same authorization when the first one's token is refused", async () => {
    await connect(lea, CALENDAR)
    await connect(lea, SHEETS)
    const asked: string[] = []
    revocationAnswers((body) => new Response("{}", { status: asked.push(body) === 1 ? 400 : 200 }))
    expect(await forget(lea)).toBe(0)
    expect([asked.length, new Set(asked).size]).toEqual([2, 2])
    expect(printed).toContainEqual(outcome(1, 0, 0))
  })

  it("should write who, when and how many in the staff journal, and nothing of the person forgotten", async () => {
    await connect(lea, CALENDAR)
    await connect(elsewhere, CALENDAR)
    await connect(lea, SHEETS, `q-${hex(4)}@contoso.test`)
    const before = (await traces("person")).length
    const { id, email } = lea.identity.user
    expect(await forget(lea)).toBe(0)
    const lines = (await traces("person")).slice(before)
    expect(lines).toEqual([{ user_id: staff.id, org_id: null, target: null, args: { revoked: 1, kept: 1, left: 0, unmarked: 0 }, is_error: false, error: null }])
    // La même ligne, par l'outil `admin_journal` de l'équipe plateforme.
    const deps = { db: fx.as(staff), caller: { userId: staff.id, email: staff.email }, origin: "https://admin.example.invalid" } satisfies AdminDeps
    const read = await JOURNAL_OPS.admin_log.run({ deps, identity: null, input: { email: staff.email, days: 1 }, ctx: "" })
    const [row] = (read.data as { rows: unknown[] }).rows
    expect(row).toMatchObject({ email: staff.email, tool: "person", target: null, org: null, is_error: false })
    for (const told of [id, email ?? "?", who, here.org.id, here.org.slug]) expect(JSON.stringify([lines, row]) + read.text.split("\n").find((line) => line.includes("person"))).not.toContain(told)
    // La personne ne peut pas être oubliée en son propre nom : la ligne la nommerait.
    expect(await forget({ ...lea, identity: { ...lea.identity, user: { ...lea.identity.user, id: staff.id } } })).toBe(1)
  })

  it("should write a started line before the provider is asked, ended by the outcome, and ask nothing when it cannot be written", async () => {
    await connect(lea, CALENDAR)
    const target = `org:${here.org.slug}`
    const [orgs, people] = [(await started("org")).length, (await started("person")).length]
    const seen: { org: unknown[]; person: unknown[] }[] = []
    vi.stubGlobal("fetch", (async (address, init) => {
      if (address === REVOKE_URL) seen.push({ org: (await started("org")).slice(orgs), person: (await started("person")).slice(people) })
      return address === REVOKE_URL ? new Response("down", { status: 503 }) : provider.fetcher(address, init)
    }) satisfies Fetch)

    const unjournaled = ((url: string, options: postgres.Options<Record<string, never>>) =>
      new Proxy(postgres(url, options), {
        apply(sql, self, args) {
          if (Array.isArray(args[0]) && args[0].join("?").includes("insert into platform.admin_journal")) return Promise.reject(new Error("journal down"))
          return Reflect.apply(sql, self, args)
        },
      })) as unknown as typeof postgres
    const command = { dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", org: here.org.slug, by: staff.email, yes: true, withoutStorage: true, env: {}, authorizations: revokingAuthorizations, ...said }
    expect(await orgDeleteCommand({ ...command, connect: unjournaled })).toBe(1)
    expect(printed.at(-1)).toContain("rien n'est révoqué ni supprimé")
    expect([seen, await orgExists(here), await runs(lea, CALENDAR)]).toEqual([[], true, "done"])

    expect([await deleteHere(), await forget(lea)]).toEqual([1, 1])
    const open = { org_id: null, keys: ["_started"], ends: 0 }
    expect(seen[0]).toEqual({ org: [{ ...open, target }], person: [] })
    expect(seen.at(-1)).toEqual({ org: [{ ...open, target, ends: 1 }], person: [{ ...open, target: null }] })
    expect((await started("person")).slice(people)).toEqual([{ ...open, target: null, ends: 1 }])
    expect((await traces("person")).at(-1)).toMatchObject({ args: { revoked: 0, kept: 0, left: 1, unmarked: 0 }, is_error: true })
  })

  it("should read a deletion that nothing ended as started, end unknown", async () => {
    await connect(lea, CALENDAR)
    const interrupted = { ...revokingAuthorizations, revoke: () => Promise.reject(new Error("stopped")) }
    expect(await forget(lea, { authorizations: interrupted })).toBe(1)
    const deps = { db: fx.as(staff), caller: { userId: staff.id, email: staff.email }, origin: "https://admin.example.invalid" } satisfies AdminDeps
    const read = await JOURNAL_OPS.admin_log.run({ deps, identity: null, input: { email: staff.email, days: 1 }, ctx: "" })
    expect((read.data as { rows: unknown[] }).rows[0]).toMatchObject({ tool: "person", target: null, is_error: null, unfinished: true })
  })

  it("should revoke once when two deletions that share an authorization run together", async () => {
    await connect(lea, CALENDAR)
    await connect(elsewhere, SHEETS)
    const other = deleteOrganization({ org: there.org.slug, by: staff.email, withoutStorage: true, yes: true, authorizations: revokingAuthorizations, ...said })
    expect(await Promise.all([deleteHere(), other])).toEqual([0, 0])
    expect([revocations(), await orgExists(here), await orgExists(there)]).toEqual([1, false, false])
    expect(printed.filter((line) => line.includes("1 révoquée(s)"))).toHaveLength(1)
  })

  it("should ask nothing of the provider without the confirmation, nor when the deletion is refused", async () => {
    const ids = [await connect(lea, CALENDAR)]
    expect(await deleteHere({ yes: false })).toBe(0)
    expect(await deleteHere({ by: "nobody@example.invalid" })).toBe(1)
    expect(await forget(lea, { yes: false, by: undefined })).toBe(0)
    for (const by of [undefined, "nobody@example.invalid", lea.identity.user.email ?? ""]) expect(await forget(lea, { by })).toBe(1)
    expect(printed.at(-1)).toContain("n'est pas un membre de l'équipe plateforme")
    expect(await forget({ ...lea, identity: { ...lea.identity, user: { ...lea.identity.user, id: "not-an-id" } } })).toBe(1)
    // Une page d'équipe rangée sous une page de la personne : la base refuserait l'oubli.
    const page = `p${hex(3)}`
    const space = await fx.createNode(here.org.id, { parentId: here.nodes.ventes, path: `ventes/${page}`, title: "Page de la personne", ownerKind: "user", ownerUserId: lea.identity.user.id })
    await fx.createNode(here.org.id, { parentId: space, path: `ventes/${page}/equipe`, title: "Équipe", ownerKind: "team", ownerTeamId: here.teams.support })
    expect(await forget(lea)).toBe(1)
    expect(printed.at(-1)).toContain("nodes of other owners")
    expect([revocations(), await left(ids), await orgExists(here), await runs(lea, CALENDAR)]).toEqual([0, 1, true, "done"])
  })

  it("should refuse, and say why, without the vault key, with another key, without the declaration, and from the command alone; then delete when told to accept it", async () => {
    const ids = [await connect(lea, CALENDAR)]
    const key = process.env.PLATFORM_VAULT_KEY
    const refusals: [string, () => void][] = [
      ["PLATFORM_VAULT_KEY", () => delete process.env.PLATFORM_VAULT_KEY],
      ["illisible sous la clé du coffre", () => (process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64"))],
      [`${CALENDAR} : non déclaré par ce processus`, () => register([SHEETS])],
    ]
    for (const [reason, breakIt] of refusals) {
      printed = []
      breakIt()
      expect([await deleteHere(), await forget(lea)], reason).toEqual([1, 1])
      expect(printed.join("\n")).toContain(reason)
      expect(printed.join("\n")).toContain("Rien n'est supprimé")
      process.env.PLATFORM_VAULT_KEY = key
      register()
    }
    const alone = { dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", org: here.org.slug, by: staff.email, yes: true, withoutStorage: true, env: {}, ...said }
    expect(await orgDeleteCommand(alone)).toBe(1)
    expect(printed.join("\n")).toContain("ne connaît pas les connecteurs de l'hôte")
    expect([revocations(), await left(ids), await orgExists(here)]).toEqual([0, 1, true])

    expect(await orgDeleteCommand({ ...alone, acceptUnrevoked: true })).toBe(0)
    expect([revocations(), await orgExists(here)]).toEqual([0, false])
    expect(printed).toContainEqual(outcome(0, 0, 1))
  })

  it("should tell an authorization kept for an account that stays from one left alive, with the connectors and from the command alone", async () => {
    await connect(lea, CALENDAR)
    await connect(elsewhere, CALENDAR)
    await connect(lea, SHEETS, `q-${hex(4)}@contoso.test`)
    const counting = { dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", org: here.org.slug, by: staff.email, yes: true, withoutStorage: true, env: {}, ...said }
    const sql = admin as unknown as Parameters<typeof WITHOUT_CONNECTORS.revoke>[0]
    expect(await WITHOUT_CONNECTORS.revoke(sql, { orgId: here.org.id }, true)).toEqual({ confirmed: 0, kept: 1, left: 1 })
    revocationAnswers(() => new Response("down", { status: 503 }))
    expect(await orgDeleteCommand({ ...counting, authorizations: revokingAuthorizations, acceptUnrevoked: true })).toBe(0)
    expect(printed).toContainEqual(outcome(0, 1, 1))
    expect((await traces("org")).at(-1)).toMatchObject({ args: { revoked: 0, kept: 1, left: 1, unmarked: 0 }, is_error: false })
    expect(await runs(elsewhere, CALENDAR)).toBe("done")
  })

  it("should undo the deletion when an account was connected again after the revocation, and finish on a second run", async () => {
    await connect(lea, CALENDAR)
    const reconnecting = {
      ...revokingAuthorizations,
      async revoke(...asked: Parameters<typeof revokingAuthorizations.revoke>) {
        const done = await revokingAuthorizations.revoke(...asked)
        await connect(lea, CALENDAR)
        return done
      },
    }
    const command = { dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", org: here.org.slug, by: staff.email, yes: true, withoutStorage: true, env: {}, ...said }
    expect(await orgDeleteCommand({ ...command, authorizations: reconnecting })).toBe(1)
    expect([revocations(), await orgExists(here), await runs(lea, CALENDAR)]).toEqual([1, true, "done"])
    expect(await deleteHere()).toBe(0)
    expect([revocations(), await orgExists(here)]).toEqual([2, false])
  })

  it("should still revoke an authorization one of whose doomed accounts belongs to a connector no longer declared", async () => {
    await connect(lea, CALENDAR)
    await connect(lea, SHEETS)
    register([SHEETS])
    expect(await deleteHere()).toBe(0)
    expect(revocations()).toBe(1)
    expect(printed).toContainEqual(outcome(1, 0, 0))
  })

  it("should never revoke an account without a fingerprint, with a key, or of a private connector", async () => {
    const unmarked = await connect(lea, CALENDAR)
    await admin`update platform.accounts set provider_grant = null where id = ${unmarked}`
    const keyed = await fx.createAccount(here.org.id, { connector: KEYED, ownerKind: "user", ownerUserId: lea.identity.user.id, label: "Clé", mode: "reel" })
    await admin`update platform.accounts set token_ciphertext = ${encryptToken(keyed, "k")} where id = ${keyed}`
    expect(await deleteHere({ yes: false })).toBe(0)
    expect(printed.join("\n")).toContain("0 tenue(s)")
    expect(printed.join("\n")).toContain("1 compte(s) connecté(s) avant l'empreinte")

    // Un connecteur privé du même nom qu'un connecteur déclaré, son empreinte posée à la main : même là, rien ne part.
    await connect(claire, SHEETS)
    await admin`
      with c as (insert into platform.private_connectors (org_id, name, namespace, version) values (${here.org.id}, ${`custom_${hex(4)}`}, 'custom_erp', 1) returning id, org_id, name),
           v as (insert into platform.private_connector_versions (private_connector_id, org_id, version, document) select id, org_id, 1, '{}'::jsonb from c),
           n as (insert into platform.connectors (name, label) select name, 'Privé' from c on conflict do nothing)
      select 1`
    const [{ name }] = await admin<{ name: string }[]>`select name from platform.private_connectors where org_id = ${here.org.id}`
    await admin`update platform.accounts set connector = ${name} where org_id = ${here.org.id} and connector = ${SHEETS}`
    expect(await deleteHere()).toBe(1)
    expect(printed.join("\n")).toContain("un connecteur privé ne révoque jamais")
    expect(await deleteHere({ acceptUnrevoked: true })).toBe(0)
    expect([revocations(), await orgExists(here)]).toEqual([0, false])
  })
})
