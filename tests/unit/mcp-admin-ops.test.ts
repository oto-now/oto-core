// @vitest-environment node
// Le MCP admin par InMemoryTransport sur une vraie base (E08-S02 : AC6 à AC9, AC12, AC13, AC20 à
// AC23 ; E01-S10, lot t1-d2b) : la session et son ancrage, la garde, la validation des opérations, le
// contrat de `op help`, les opérations d'`admin_context` et d'`admin_team` sur les services d'E05-S03,
// le journal à part. La base des tests admin (`seedAdminFixture`) est semée par la connexion
// d'administration : une graine pour le fichier, et une base à soi, sur la même connexion, pour chaque
// test qui change ce que lisent les autres (organisation, accès, équipes). Slug, préfixe, adresse et emails y sont jetables, et les textes
// attendus les portent. La RLS n'isole que les organisations : ce que le service ne filtre pas revient.
// Une panne ou une course qu'aucune donnée ne provoque, la base simulée la posait sur une requête : l'espion
// des deux faces du client de la session (`spyDb`) la pose de même, avant l'envoi de cette requête.
// En suite portable (`sqlConfigured`) : le projet, ou le Postgres nu du job `bare-postgres`.
// Les résultats des cinq outils d'E08-S06 (AC21, AC22) : une ligne `admin_journal` par opération, avec son
// organisation et sa cible ; le même texte dans les deux canaux, les données en champs ; une page qui tient sous le
// plafond de 45 000 caractères et dont la suite reprend après le dernier élément servi. La graine porte pour eux
// l'arbre d'acme, `mail` actif, un compte, une conversation et un ticket.
import { createHash } from "node:crypto"
import * as z from "zod/v4"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { day } from "../../packages/plateforme/mcp/admin/ops"
import { MAX_RESULT_CHARS } from "../../packages/plateforme/mcp/result"
import { adminTables, codes, connectAdminMcp, ORGS, PERSONS, TEAMS, type AdminPerson } from "../helpers/mcp-admin"
import { seedAdminFixture, type AdminFixtureSql } from "../helpers/mcp-admin-sql"
import { pendingMigrations } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { ERP, erpDefinition } from "../helpers/private-connectors"
import type { Row, Tables } from "../helpers/simulated-db"
import { isoInstants, seedWithAdmin, spyDb, sqlConfigured, type SeededData, type SentQuery, type SpyOptions, portable } from "../helpers/sql"
import "../helpers/mail-simule"

const CODE = /^ctx: ([0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}) \(admin session, valid 24 hours\)$/
const MISSING = "Missing or unknown admin ctx. Call admin_context first and pass its ctx code."
const STALE = "Admin ctx expired after 24 hours: call admin_context again, then retry this call."
const HOUR = 3600 * 1000
/** Ce que fait `create`, dans son contrat (`op help`). */
const CREATE_SUMMARY =
  "Creates an organisation with its root page, context page, personal spaces, your platform access (7 days, with the required reason, which its administrators read), its first address and, optional, its first administrator (admin_email): someone of the client, invited with the admin role by the invitation email of the web app (Équipes); never you nor a colleague."
const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000
/** La migration de la supervision (N9) : ses opérations se sautent tant que le projet ne l'a pas. */
const SUPERVISION = "20261119210949"
const supervisionPending = (await pendingMigrations()).includes(SUPERVISION)
/** La migration des connecteurs privés : leurs opérations se sautent tant que le projet ne l'a pas. */
const PRIVATE_CONNECTORS = "20261127170000"
const privateConnectorsPending = (await pendingMigrations()).includes(PRIVATE_CONNECTORS)

/** La résolution des adresses d'un connecteur privé : toutes publiques, les domaines de test ne se résolvant pas. */
vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  resolutionFault: async () => null,
}))

/** Une ligne d'ancrage d'`admin_context`, datée de `age` millisecondes. */
function anchor(code: string, userId: string, age: number): Row {
  const ts = new Date(Date.now() - age).toISOString()
  return { id: code, ts, user_id: userId, method: "tools/call", tool: "admin_context", op: "ctx", ctx: code, org_id: null, is_error: false }
}

/** Les éléments dans l'ordre du slug de leur organisation, celui de `listOrgs` : les slugs jetables sont tirés au hasard. */
function bySlug<T>(entries: [string, T][]): T[] {
  return [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([, item]) => item)
}

const HOUR_AGO = new Date(Date.now() - HOUR).toISOString()

/** Le rang que portent les arguments des appels servis, lu par un schéma plutôt qu'affirmé. */
const rankedCalls = z.array(z.object({ args: z.object({ rank: z.number() }) }))

/** `mail` actif, « Mail Ventes », une conversation d'un appel et un ticket d'acme ; l'outil appelé porte le préfixe, jetable, d'acme. */
function renderTables(prefix: string): Tables {
  const owner = { owner_kind: "team", owner_team_id: TEAMS.ventes.id, owner_user_id: null }
  return {
    connector_activations: [{ org_id: ORGS.acme.id, connector: "mail", state: "active", activated_by: PERSONS.ada.id, updated_at: HOUR_AGO }],
    accounts: [{ id: "c2000000-0000-4000-8000-000000000001", org_id: ORGS.acme.id, connector: "mail", label: "Mail Ventes", mode: "simule", status: "active", ...owner }],
    journal: [
      { id: 1, org_id: ORGS.acme.id, ts: HOUR_AGO, user_id: PERSONS.claire.id, team_id: null, ctx: "AAAA-0001", tool: `${prefix}_read`, target: "ventes", is_error: false, error: null, host: null, user_agent: null, account_id: null, duration_ms: 5, args: {} },
    ],
    feedback: [
      { id: 1, org_id: ORGS.acme.id, number: 12, created_at: HOUR_AGO, user_id: PERSONS.claire.id, ctx: null, type: "gap", target: null, text: "Missing.", state: "open", resolution: null, handled_by: null, handled_at: null },
    ],
  }
}

/** Le jour de création d'une organisation jetable (`seed.createOrg` : le jour du passage, à l'horloge de la base). */
async function createdDay(seed: SeededData, orgId: string): Promise<string> {
  const [row] = await seed.admin<{ day: string }[]>`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day from platform.orgs where id = ${orgId}`
  return row.day
}

describe("day", () => {
  it("should give the UTC date of an instant whatever its offset, near midnight included (M32)", () => {
    const instants = ["2026-09-27T23:30:00.123456+00:00", "2026-09-28T01:30:00+02:00", "2026-09-27T20:30:00-05:00"]
    expect(instants.map(day)).toEqual(["2026-09-27", "2026-09-27", "2026-09-28"])
  })
})

describe.skipIf(!sqlConfigured)(portable("admin MCP on a real database"), { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let admin: AdminFixtureSql
  /** Les bases à soi des tests, sur la connexion de la graine du fichier : défaites avec elle. */
  const own: AdminFixtureSql[] = []

  beforeAll(async () => {
    seed = seedWithAdmin()
    admin = await seedAdminFixture(seed, { tree: true })
    await admin.write(renderTables(admin.orgs.acme.prefix))
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    try {
      for (const fixture of [admin, ...own]) await fixture?.forgetJournal()
    } finally {
      await seed?.cleanup()
    }
  }, SETUP_TIMEOUT)

  beforeEach(() => {
    // `fromDatabaseError`, les conflits et l'ancrage manqué journalisent côté serveur.
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /**
   * Une base à soi (organisations et personnes nouvelles), pour un test qui change ce que lisent les
   * autres : organisation, accès, équipes ; sur la connexion de la graine du fichier, la seule de ce fichier.
   */
  async function ownSeed(): Promise<{ seed: SeededData; admin: AdminFixtureSql }> {
    const fixture = await seedAdminFixture(seed)
    own.push(fixture)
    return { seed, admin: fixture }
  }

  /** La session admin de `caller` sur la base `fixture`, ouverte ; son client passe par l'espion (`options` : `before`, `fail`). */
  async function opened(fixture: AdminFixtureSql = admin, caller: AdminPerson = "sam", options: SpyOptions = {}) {
    const person = await fixture.deps(caller)
    const session = await connectAdminMcp({ ...person, db: spyDb(person.db, options).db })
    const { code } = await session.openAdmin()
    return { session, code }
  }

  /** Le dernier identifiant du journal admin : les lignes d'un test sont celles d'après. */
  async function lastAdminLine(): Promise<number> {
    const [row] = await seed.admin<{ id: number }[]>`select coalesce(max(id), 0)::int as id from platform.admin_journal`
    return row.id
  }

  describe("admin session (AC6)", () => {
    it("should serve the code on the first line and in structuredContent, its anchor line written before the answer", async () => {
      const mark = await lastAdminLine()
      const session = await connectAdminMcp(await admin.deps("sam"))
      const result = await session.openAdmin()
      expect(result.text.split("\n")[0]).toMatch(CODE)
      expect(result.structured?.ctx).toBe(result.code)
      // Les lignes de Sam écrites depuis la marque : l'ancrage, seul (la base simulée comparait tout `admin_journal`).
      const lines = await seed.admin<Row[]>`
        select method, tool, op, ctx, user_id, org_id, is_error from platform.admin_journal where user_id = ${admin.persons.sam.id} and id > ${mark} order by id`
      expect(admin.readable([...lines])).toEqual([
        expect.objectContaining({ method: "tools/call", tool: "admin_context", op: "ctx", ctx: result.code, user_id: PERSONS.sam.id, org_id: null, is_error: false }),
      ])
      // L'ancrage est la ligne de l'appel : rien d'autre n'attend la fin de la requête.
      expect(session.deps.journal).toEqual([])
    })

    it("should serve no code when its anchor line cannot be written", async () => {
      // La base refuse l'ancrage d'une personne hors de l'équipe plateforme (`admin_journal_insert_staff`) :
      // une écriture qui échoue pour de vrai, sur les deux faces de la base.
      const session = await connectAdminMcp(await admin.deps("ada"))
      const refused = await session.call("admin_context", { op: "orgs" })
      expect(refused.isError).toBe(true)
      expect(refused.text).toBe("Could not open an admin session. Retry once.")
      expect(session.deps.journal).toEqual([
        expect.objectContaining({ tool: "admin_context", ctx: null, is_error: true, error: "internal: Could not open an admin session. Retry once." }),
      ])
    })
  })

  describe("admin ctx guard (AC7)", () => {
    it("should refuse a missing, foreign or expired code before reading the arguments", async () => {
      await admin.write({ admin_journal: [anchor("AAAA-BBBB", PERSONS.theo.id, HOUR), anchor("CCCC-DDDD", PERSONS.sam.id, 25 * HOUR)] })
      try {
        const session = await connectAdminMcp(await admin.deps("sam"))
        expect((await session.call("admin_org", { op: "frobnicate" })).text).toBe(MISSING)
        expect((await session.call("admin_org", { ctx: admin.id("AAAA-BBBB"), op: "list" })).text).toBe(MISSING)
        const stale = await session.call("admin_org", { ctx: admin.id("CCCC-DDDD"), op: "list" })
        expect(stale).toMatchObject({ isError: true, text: STALE })
        expect(session.deps.journal.map((line) => line.error)).toEqual([`ctx_missing: ${MISSING}`, `ctx_missing: ${MISSING}`, `ctx_stale: ${STALE}`])
      } finally {
        await seed.admin`delete from platform.admin_journal where ctx in ${seed.admin([admin.id("AAAA-BBBB"), admin.id("CCCC-DDDD")])}`
      }
    })
  })

  describe("operation and fields (AC8, AC9)", () => {
    it("should refuse an unknown op, a field the op does not use, and an invalid value, naming what is expected", async () => {
      const { session, code } = await opened()
      const acme = admin.orgs.acme.slug
      const unknown = await session.call("admin_org", { ctx: code, op: "delete", org: acme })
      expect(unknown.text).toBe("Unknown op delete for admin_org. Operations: help, list, get, create, update, add_host, remove_host, grant_access, revoke_access, add_admin, overview, members.")
      const extra = await session.call("admin_org", { ctx: code, op: "get", org: acme, name: "Acme" })
      expect(extra.text).toBe('Field name is not used by op get of admin_org. Fields of get: org. Call admin_org {"op": "help"} for details.')
      const invalid = await session.call("admin_org", { ctx: code, op: "create", org: "acme2", name: "Acme Deux", prefix: "2acme", reason: "Set-up", admin_email: "alice@example.com" })
      expect(invalid.text).toBe(
        'Invalid arguments for admin_org op create: prefix: 2 to 12 lowercase letters or digits, starting with a letter. Call admin_org {"op": "help"} for details.',
      )
      expect(codes(session.deps.journal)).toEqual(["invalid_arguments", "invalid_arguments", "invalid_arguments"])
    })

    it("should require org on an operation that targets an organisation", async () => {
      const { session, code } = await opened()
      const refused = await session.call("admin_team", { ctx: code, op: "list" })
      expect(refused).toMatchObject({ isError: true, text: 'op list of admin_team needs org = the organisation slug. List yours with admin_context {"op": "orgs"}.' })
      expect(codes(session.deps.journal)).toEqual(["invalid_arguments"])
    })
  })

  describe("op help (contract of the operations)", () => {
    it("should serve each operation with its two steps, required and optional fields, an example and its refusals", async () => {
      const { session, code } = await opened()
      const { text, isError } = await session.call("admin_org", { ctx: code, op: "help" })
      expect(isError).toBe(false)
      expect(text).toContain("- ctx_stale: Admin ctx expired after 24 hours: call admin_context again, then retry this call.")
      expect(text).toContain(
        [
          "Op create (two steps: without confirm: true it returns a summary and changes nothing)",
          `${CREATE_SUMMARY}`,
          "Required: org, name, prefix, reason. Optional: host, admin_email, confirm.",
          'Example: admin_org {"op":"create","ctx":"7K3Q-M2XA","org":"acme2","name":"Acme Deux","prefix":"acmedeux","host":"acme2.localhost","admin_email":"alice@example.com","reason":"Set-up requested by the client"}',
          "Possible refusals:",
          "- invalid_arguments: Inviting <admin_email> needs an address of <org> to sign in at: pass host, or leave admin_email out and name the administrator later with add_admin.",
          "- forbidden: <org> is the organisation of a client: a platform team member does not become its member or administrator, nor names a colleague.",
          "- conflict: Address <host> already opens another organisation.",
        ].join("\n"),
      )
      // Décision du 2026-10-14 : l'opération qui nomme un administrateur d'une organisation existante, ajoutée après revoke_access.
      expect(text).toContain(
        [
          "Op add_admin",
          "Names the first administrator of the organisation, someone of the client; once there is one, or one is invited, ask them to invite or promote anyone else. A member becomes an administrator; another email is invited with the admin role, by the invitation email of the web app (Équipes). You and your colleagues are refused, except in an organisation of the platform team itself, where your own email makes you a member with the admin role at once.",
          "Required: org, admin_email. Optional: none.",
          'Example: admin_org {"op":"add_admin","ctx":"7K3Q-M2XA","org":"acme","admin_email":"alice@example.com"}',
          "Possible refusals:",
          '- invalid_arguments: Inviting <admin_email> needs an address of <org> to sign in at: add one with admin_org {"op": "add_host"} first.',
          "- conflict: An invitation is already pending for <admin_email>. Revoke it to send another.",
          "- forbidden: <org> is the organisation of a client: a platform team member does not become its member or administrator, nor names a colleague.",
          "- forbidden: <org> is the organisation of a client: the platform team only names its first administrator, one at a time.",
          "- forbidden: op <op> of admin_org is reserved to platform team members who administer <org>.",
        ].join("\n"),
      )
      // La supervision (N9), ajoutée en dernier : members nomme l'organisation sans l'accès daté.
      expect(text.endsWith(
        [
          "Op members",
          "Reads any organisation of this platform, platform access or not: its members and their role, and its accounts by connector and owner (organisation, team or person), with their state and mode. Never a key, an account label nor any content.",
          "Required: org. Optional: none.",
          'Example: admin_org {"op":"members","ctx":"7K3Q-M2XA","org":"acme"}',
          "Possible refusals:",
          "- forbidden: <org> requires two-factor authentication, and this sign-in did not use it.",
          '- not_found: Unknown organisation <org>. List them all with admin_org {"op": "overview"}.',
        ].join("\n"),
      )).toBe(true)
      expect(text).toContain("Op get\nReads an organisation")
    })

    it("should say what the application does in the help of create and add_host when the host plugs a creation hook, the rest unchanged (E09-S02, AC7)", async () => {
      const deps = await admin.deps("sam")
      const help = async (session: Awaited<ReturnType<typeof connectAdminMcp>>) => {
        const { code } = await session.openAdmin()
        return (await session.call("admin_org", { ctx: code, op: "help" })).text
      }
      const without = await help(await connectAdminMcp(deps))
      const hooked = await help(await connectAdminMcp({ ...deps, orgCreation: { addresses: () => [], created: async () => [] } }))
      const summary = CREATE_SUMMARY
      const added = "The application may add its own addresses, for example a sub-domain of this cell: the summary lists them before anything is created."
      const addHost = "Adds an address (host) that opens the organisation, for its web app and its assistants."
      const checked = "The application checks the address first, as in create: if it refuses, nothing is added."
      expect(without).not.toContain(added)
      expect(without).not.toContain(checked)
      expect(hooked).toBe(without.replace(summary, `${summary} ${added}`).replace(addHost, `${addHost} ${checked}`))
    })
  })

  describe("admin_context (AC12, AC13)", () => {
    it("should say who calls, where they act (current access and membership, not a revoked access) and the admin tools", async () => {
      const { session } = await opened()
      const result = await session.openAdmin()
      const { acme, demo } = admin.orgs
      expect(result.text.split("\n").slice(1)).toEqual([
        `Signed in as ${admin.persons.sam.email}, in the platform team since 2026-09-01.`,
        "You can act on 2 organisations:",
        ...bySlug([
          [acme.slug, `- ${acme.slug} · Acme Test · platform access since 2026-09-20`],
          [demo.slug, `- ${demo.slug} · Démo · admin (member)`],
        ]),
        "Admin tools (pass ctx on every call, and org = the organisation slug):",
        "- admin_org: list, get, create, update, add_host, remove_host, grant_access, revoke_access, add_admin, overview, members",
        "- admin_team: list, create, rename, set_lead, add_lead, remove_lead, add_member, remove_member, delete",
        "- admin_node: move, publish, transfer_owner, rules, add_rule, remove_rule",
        "- admin_connector: catalogue, activate, deactivate, accounts, create_account, disable_account, account_rules, add_account_rule, remove_account_rule, host_api, refresh_host_api, private_connectors, private_connector, save_private_connector, restore_private_connector, remove_private_connector, seats, assign_seat, remove_seat, departed_accounts, delete_account, unshared_accounts, openings, open_connector, close_connector",
        "- admin_journal: conversations, conversation, admin_log",
        "- admin_feedback: list, set_state",
        "- admin_cell: version, migrations, health",
        "Call any admin tool with op help for the fields of its operations.",
      ])
      expect(isoInstants(result.structured?.orgs)).toEqual(
        bySlug([
          [acme.slug, { slug: acme.slug, name: "Acme Test", prefix: acme.prefix, access: "platform_access", since: "2026-09-20T08:00:00.000Z" }],
          [demo.slug, { slug: demo.slug, name: "Démo", prefix: demo.prefix, access: "member", role: "admin", since: "2026-09-10T08:00:00.000Z" }],
        ]),
      )
      const reach = await session.openAdmin({ op: "orgs" })
      expect(reach.text.split("\n").slice(1)).toEqual([
        "Organisations you can act on (2):",
        ...bySlug([
          [acme.slug, `- ${acme.slug} · Acme Test · prefix ${acme.prefix} · 1 address · platform access since 2026-09-20 (granted by ${admin.persons.theo.email})`],
          [demo.slug, `- ${demo.slug} · Démo · prefix ${demo.prefix} · 1 address · admin (member)`],
        ]),
      ])
    })

    it("should tell a platform team member without any access where to start", async () => {
      // Théo n'a qu'un accès, à other : retiré le temps du test, il n'agit nulle part ; puis rendu (sa ligne d'`adminTables`).
      await seed.admin`delete from platform.platform_grants where user_id = ${admin.persons.theo.id}`
      try {
        const session = await connectAdminMcp(await admin.deps("theo"))
        const result = await session.openAdmin({ op: "orgs" })
        expect(result.text.split("\n").slice(1)).toEqual([
          'You can act on no organisation yet. Create one with admin_org {"op": "create"}, or ask a colleague who has access to grant you one.',
        ])
      } finally {
        await admin.write({ platform_grants: adminTables().platform_grants.filter((row) => row.user_id === PERSONS.theo.id) })
      }
    })
  })

  describe("admin_org texts (AC14 to AC19)", () => {
    it("should list the organisations, read a sheet with the six tool names, summarise a creation without creating, and say each setting changed", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const org = (args: Record<string, unknown>) => session.call("admin_org", { ctx: code, ...args })
      const { acme, demo } = mine.admin.orgs
      const { ada, sam } = mine.admin.persons
      const created = { acme: await createdDay(mine.seed, acme.id), demo: await createdDay(mine.seed, demo.id) }
      const list = await org({ op: "list" })
      expect(list.text).toBe(
        [
          "Organisations you can act on (2):",
          ...bySlug([
            [
              acme.slug,
              `- ${acme.slug} · Acme Test · prefix ${acme.prefix} · addresses ${acme.host} · 3 members · 3 teams · created ${created.acme} · platform access: ${sam.email} since 2026-09-20`,
            ],
            [demo.slug, `- ${demo.slug} · Démo · prefix ${demo.prefix} · addresses ${demo.host} · 1 member · 0 teams · created ${created.demo} · no platform access`],
          ]),
        ].join("\n"),
      )
      expect(list.structured?.next_actions).toEqual(["admin_org get", "admin_team list"])
      const tools = ["context", "find", "read", "call", "write", "feedback"].map((tool) => `${acme.prefix}_${tool}`).join(", ")
      expect((await org({ op: "get", org: acme.slug })).text).toBe(
        [
          `Organisation ${acme.slug} (Acme Test), created ${created.acme}.`,
          `Tools (prefix ${acme.prefix}, which never changes): ${tools}.`,
          `Addresses: ${acme.host}.`,
          "Work domains: none.",
          "Brand: theme manuscrit, logo none.",
          "Routing: threshold 0.65, gap 0.1.",
          "Flags: none.",
          "Rules version: 1.",
          `Administrators: Ada Martin <${ada.email}>.`,
          `Contact (oldest administrator): Ada Martin <${ada.email}>.`,
          `Platform accesses in progress: ${sam.email} since 2026-09-20 (granted by Théo Staff, ends ${new Date(Date.now() + 7 * 24 * HOUR).toISOString().slice(0, 10)}).`,
          "Ended platform accesses (0): none.",
        ].join("\n"),
      )
      // Slug et adresse jetables : aucune organisation du projet partagé ne les porte.
      const draft = { org: `t${hex(4)}`, name: "Acme Deux", prefix: "acmedeux", host: `t${hex(4)}.example.invalid`, admin_email: "alice@example.com", reason: "Set-up requested by the client" }
      const preview = await org({ op: "create", ...draft })
      expect(preview).toMatchObject({ isError: false, structured: expect.objectContaining({ next_actions: [] }) })
      expect(preview.text).toBe(
        [
          `About to create organisation Acme Deux (slug ${draft.org}).`,
          "Its assistant tools will be named acmedeux_context, acmedeux_find, acmedeux_read, acmedeux_call, acmedeux_write, acmedeux_feedback, for good: the prefix never changes and no operation deletes an organisation.",
          `Address: ${draft.host}`,
          // Décision du 2026-10-14 : le récapitulatif dit lequel des deux cas se produira, ici une invitation.
          `First administrator: alice@example.com, invited with the admin role once it is created, by the invitation email of the web app (Équipes), with a link to https://${draft.host}, valid 7 days; they become a member when they sign in with that address.`,
          // E05-S13 (AC-7) : plus de promesse d'un écran client qui montre et révoque l'accès.
          "You get a platform access to it for 7 days, with your reason. Its administrators read this reason, and its journal, which records the changes you make in the web app and your calls to its MCP server; your calls to this admin server are in the admin journal, which the platform team reads.",
          "Nothing was created. Show this to the user and ask for explicit approval, then call again with confirm: true.",
        ].join("\n"),
      )
      const [{ count }] = await mine.seed.admin<{ count: number }[]>`select count(*)::int as count from platform.orgs where slug = ${draft.org}`
      expect(count).toBe(0)
      expect((await org({ op: "update", org: acme.slug, name: "Acme Énergies", routing_gap: 0.2 })).text).toBe(
        [
          `${acme.slug} updated: name Acme Test → Acme Énergies; routing_gap 0.1 → 0.2.`,
          "The tool descriptions changed: users see them after refreshing the connector (claude.ai « Actualiser la liste d'outils », ChatGPT « Actualiser »).",
        ].join("\n"),
      )
      expect((await org({ op: "update", org: acme.slug })).text).toBe(
        "Nothing to update: pass at least one of name, domains, display_name, theme, logo_url, routing_threshold, routing_gap.",
      )
    })

    it("should add an address, summarise its removal, grant an access and summarise the revocation of one's own", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const { acme } = mine.admin.orgs
      const { sam, theo } = mine.admin.persons
      const org = (args: Record<string, unknown>) => session.call("admin_org", { ctx: code, org: acme.slug, ...args })
      // Une adresse jetable : l'adresse d'une organisation est unique sur tout le projet partagé.
      const host = `t${hex(4)}.example.invalid`
      expect((await org({ op: "add_host", host })).text).toBe(
        `Address ${host} now opens ${acme.slug}. Its DNS record and its domain on the hosting side are set outside the platform.`,
      )
      expect((await org({ op: "remove_host", host: acme.host })).text).toBe(
        [
          `About to remove address ${acme.host} from ${acme.slug}: assistants connected through https://${acme.host}/api/mcp fail at their next call (unknown address), and the web app at this address shows « adresse inconnue ». Remaining addresses: ${host}.`,
          "Nothing was removed. Show this to the user and ask for explicit approval, then call again with confirm: true.",
        ].join("\n"),
      )
      const today = new Date().toISOString().slice(0, 10)
      const end = new Date(Date.now() + 7 * 24 * HOUR).toISOString().slice(0, 10)
      expect((await org({ op: "grant_access", email: theo.email })).isError).toBe(true)
      expect((await org({ op: "grant_access", email: theo.email, reason: "Support" })).text).toBe(
        `${theo.email} now has a platform access to ${acme.slug} until ${end} (granted by you on ${today}). They act as an administrator of ${acme.slug}, personal spaces and closed connector accounts (Google) excepted. Its journal, which its administrators read, records the changes they make in the web app and their calls to its MCP server; their calls to this admin server are in the admin journal, which the platform team reads.`,
      )
      expect((await org({ op: "revoke_access", email: sam.email })).text).toBe(
        [
          `About to revoke the platform access of ${sam.email} to ${acme.slug} (granted on 2026-09-20 by Théo Staff): they stop acting on ${acme.slug} at their next call; the dated line stays.`,
          `This is your own access: you will no longer act on ${acme.slug}.`,
          "Nothing was revoked. Show this to the user and ask for explicit approval, then call again with confirm: true.",
        ].join("\n"),
      )
      expect((await org({ op: "revoke_access", email: sam.email, confirm: true })).text).toBe(`Platform access of ${sam.email} to ${acme.slug} revoked.`)
    })

    it("should name an administrator: oneself refused at a client's and a member at once in an organisation of the platform team, a member promoted, an administrator unchanged (add_admin, 2026-10-14)", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const { acme } = mine.admin.orgs
      const { sam, claire, ada } = mine.admin.persons
      const named = (email: string) => session.call("admin_org", { ctx: code, op: "add_admin", org: acme.slug, admin_email: email })
      expect((await named(sam.email)).text).toBe(
        `${acme.slug} is the organisation of a client: a platform team member does not become its member or administrator, nor names a colleague. An administrator of ${acme.slug} can invite them; to work on it, use a platform access.`,
      )
      await mine.seed.admin`insert into platform.platform_orgs (org_id) values (${acme.id})`
      const self = await named(sam.email.toUpperCase())
      expect(self).toMatchObject({ isError: false, text: `You (${sam.email}) are now a member of ${acme.slug} with the admin role.` })
      expect(self.structured).toMatchObject({ admin: { email: sam.email, self: true, outcome: "joined" }, next_actions: ["admin_org get"] })
      expect((await named(sam.email)).text).toBe(`You (${sam.email}) are already an administrator of ${acme.slug}: nothing changed.`)
      expect((await named(claire.email)).text).toBe(`${claire.email} is now an administrator of ${acme.slug}: they were a member.`)
      expect((await named(ada.email)).text).toBe(`${ada.email} is already an administrator of ${acme.slug}: nothing changed.`)
      const roles = await mine.seed.admin<Row[]>`select user_id, role from platform.members where org_id = ${acme.id} and role = 'admin' order by user_id`
      expect(roles.map((row) => mine.admin.readable(row)).sort((a, b) => String(a.user_id).localeCompare(String(b.user_id)))).toEqual(
        [PERSONS.ada.id, PERSONS.claire.id, PERSONS.sam.id].sort().map((id) => ({ user_id: id, role: "admin" })),
      )
    })
  })

  describe("admin_org supervision (N9)", () => {
    it.skipIf(supervisionPending)("should list every organisation and read the members and accounts of one without a platform access, while get stays refused and list unchanged", async () => {
      // Théo, de l'équipe plateforme, n'a ni appartenance ni accès à acme : seul un accès en cours à other.
      const { session, code } = await opened(admin, "theo")
      const org = (args: Record<string, unknown>) => session.call("admin_org", { ctx: code, ...args })
      const { acme, other } = admin.orgs
      const { ada, claire, marc } = admin.persons
      const overview = await org({ op: "overview" })
      expect(overview.isError).toBe(false)
      const [header, ...lines] = overview.text.split("\n")
      expect(header).toMatch(/^All organisations of this platform \(\d+\), calls over the last 30 days:$/)
      expect(lines.length).toBeGreaterThan(0)
      for (const line of lines.filter((text) => !text.includes("requires two-factor authentication") && !text.startsWith("… and "))) {
        expect(line).toMatch(/^- \S+ · .+ · prefix [a-z0-9]+ · \d+ members? · \d+ teams? · \d+ calls? in 30 days · \d+ active connectors? · \d+ accounts? · created \d{4}-\d{2}-\d{2}$/)
      }
      expect(overview.structured?.next_actions).toEqual(["admin_org members"])

      const [{ calls }] = await seed.admin<{ calls: number }[]>`
        select count(*)::int as calls from platform.journal where org_id = ${acme.id} and method = 'tools/call' and ts >= now() - interval '30 days'`
      const members = await org({ op: "members", org: acme.slug })
      expect(members.text).toBe(
        [
          `Organisation ${acme.slug} (Acme Test): 3 members · 3 teams · ${calls} ${calls === 1 ? "call" : "calls"} in 30 days · 1 active connector · 1 account.`,
          "Members (3):",
          `- ${ada.email} · admin · since 2026-09-10`,
          `- ${claire.email} · member · since 2026-09-10`,
          `- ${marc.email} · member · since 2026-09-10`,
          "Accounts by connector and owner (1):",
          "- mail · team Ventes · active · simule · 1 account",
          'Its content, journal and settings need a platform access: admin_org {"op": "get"} tells whether you have one.',
        ].join("\n"),
      )
      // Ni libellé ni identifiant de compte, ni clé : le compte « Mail Ventes » ne se nomme pas.
      expect(JSON.stringify(members.structured)).not.toContain("Mail Ventes")
      expect(members.structured?.next_actions).toEqual(["admin_org overview", "admin_org get"])
      const unknown = await org({ op: "members", org: `t${hex(4)}` })
      expect(unknown).toMatchObject({ isError: true, text: expect.stringMatching(/^Unknown organisation t[0-9a-f]+\. List them all with admin_org \{"op": "overview"\}\.$/) })

      // La fiche, le contenu et l'administration restent derrière l'accès daté ; list ne nomme que ses organisations.
      const sheet = await org({ op: "get", org: acme.slug })
      expect(sheet).toMatchObject({ isError: true, text: expect.stringContaining(`Unknown organisation ${acme.slug}, or you have no platform access to it.`) })
      const list = await org({ op: "list" })
      expect(list.text).toContain(other.slug)
      expect(list.text).not.toContain(acme.slug)
      // La ligne de members nomme l'organisation visée, sans la résoudre par l'accès.
      const journal = session.deps.journal.filter((line) => line.op === "members")
      expect(journal.map((line) => ({ target: line.target, org_id: line.org_id, is_error: line.is_error ?? false }))).toEqual([
        { target: `org:${acme.slug}`, org_id: null, is_error: false },
        { target: expect.stringMatching(/^org:t[0-9a-f]+$/), org_id: null, is_error: true },
      ])
    })
  })

  describe("admin_team (AC20)", () => {
    it("should run each operation through the team services of E05-S03 and say what changed", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const { acme } = mine.admin.orgs
      const { claire, marc } = mine.admin.persons
      const team = (args: Record<string, unknown>) => session.call("admin_team", { ctx: code, org: acme.slug, ...args })
      // E05-S13 : les responsables se lisent sur `team_members.role`.
      const leads = async (slug: string) => {
        const rows = await mine.seed.admin<Row[]>`
          select tm.user_id from platform.team_members tm join platform.teams t on t.id = tm.team_id
           where t.org_id = ${acme.id} and t.slug = ${slug} and tm.role = 'lead'`
        return rows.map((row) => mine.admin.readable(row).user_id)
      }
      expect((await team({ op: "list" })).text).toBe(
        ["- conseil · Conseil · no lead · 0 members", "- support · Support · no lead · 1 member", `- ventes · Ventes · lead Claire Morel ${claire.email} · 1 member`].join("\n"),
      )
      expect((await team({ op: "create", name: "Achats", email: marc.email })).text).toBe(
        `Team Achats created in ${acme.slug} with the slug achats (folder achats, context page achats/contexte), lead Marc Petit ${marc.email}.`,
      )
      expect(await leads("achats")).toEqual([PERSONS.marc.id])
      expect((await team({ op: "rename", team: "conseil", name: "Conseil France" })).text).toBe("Team renamed: Conseil → Conseil France (slug conseil).")
      expect((await team({ op: "set_lead", team: "ventes", email: "" })).text).toBe("Team Ventes has no lead now.")
      expect((await team({ op: "set_lead", team: "ventes", email: marc.email })).text).toBe(`Marc Petit ${marc.email} now leads team Ventes.`)
      expect(await leads("ventes")).toEqual([PERSONS.marc.id])
      expect((await team({ op: "add_member", team: "support", email: claire.email })).text).toBe(`Claire Morel ${claire.email} added to team Support (2 members).`)
      expect((await team({ op: "remove_member", team: "support", email: marc.email })).text).toBe("Marc Petit removed from team Support (1 member; lead: none).")
    })

    // 2026-12-15 (décidé par JB) : les invités d'une équipe, et la règle sur son dossier qui part avec un membre retiré.
    it("should list the guests of each team, and remove with a member her own rule on the folder of the team, never a page rule", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const { acme } = mine.admin.orgs
      const { claire, marc } = mine.admin.persons
      const nodeOf = async (path: string) => {
        const [row] = await mine.seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${acme.id} and path = ${path}`
        return row.id
      }
      const [support, faq] = [await nodeOf("support"), await nodeOf("support/faq")]
      await mine.seed.admin`
        insert into platform.access_rules (org_id, node_id, subject_user_id, level)
        values (${acme.id}, ${support}, ${claire.id}, 'read'), (${acme.id}, ${support}, ${marc.id}, 'read'), (${acme.id}, ${faq}, ${marc.id}, 'write')`
      const team = (args: Record<string, unknown>) => session.call("admin_team", { ctx: code, org: acme.slug, ...args })

      const list = await team({ op: "list" })
      expect(list.text.split("\n")).toContain("- support · Support · no lead · 1 member · guests (read the whole team without being members): Claire Morel (read)")
      expect(list.structured).toMatchObject({ teams: expect.arrayContaining([expect.objectContaining({ slug: "support", guests: [{ kind: "person", name: "Claire Morel", level: "read" }] })]) })
      const removed = await team({ op: "remove_member", team: "support", email: marc.email })
      expect(removed.text).toBe(
        "Marc Petit removed from team Support (0 members; lead: none). Their own level on every page of the team (a rule on its folder) is removed too; the pages shared with them one by one stay.",
      )
      const rules = await mine.seed.admin<{ node_id: string }[]>`select node_id from platform.access_rules where org_id = ${acme.id} and subject_user_id = ${marc.id}`
      expect(rules.map((rule) => rule.node_id)).toEqual([faq])
    })

    it("should name its creator as the lead of a team created without email, unless she enters by a platform access (E11-S10, AC-c3)", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const { acme, demo } = mine.admin.orgs
      const { sam, marc } = mine.admin.persons
      const team = (org: string, args: Record<string, unknown>) => session.call("admin_team", { ctx: code, org, ...args })
      // La racine de Demo, comme à la création d'une organisation : une équipe y naît avec son dossier.
      await mine.admin.write({ nodes: [{ id: "node-demo", org_id: ORGS.demo.id, path: "guide", owner_kind: "org" }] })
      const roles = async (orgId: string, slug: string) => {
        const rows = await mine.seed.admin<Row[]>`
          select tm.user_id, tm.role from platform.team_members tm join platform.teams t on t.id = tm.team_id
           where t.org_id = ${orgId} and t.slug = ${slug} order by tm.role`
        return rows.map((row) => mine.admin.readable(row))
      }
      // Membre de Demo : Sam en est le responsable.
      expect((await team(demo.slug, { op: "create", name: "Achats" })).text).toBe(
        `Team Achats created in ${demo.slug} with the slug achats (folder achats, context page achats/contexte), lead Sam Staff ${sam.email} (you).`,
      )
      expect(await roles(demo.id, "achats")).toEqual([{ user_id: PERSONS.sam.id, role: "lead" }])
      // Entrée dans Acme par un accès plateforme, sans ligne `members` : personne n'entre.
      expect((await team(acme.slug, { op: "create", name: "Achats" })).text).toBe(
        `Team Achats created in ${acme.slug} with the slug achats (folder achats, context page achats/contexte), no lead yet.`,
      )
      expect(await roles(acme.id, "achats")).toEqual([])
      // Avec `email` : la personne nommée est la seule responsable, le créateur reste membre (HN-E11S10-9).
      await mine.seed.admin`insert into platform.members (org_id, user_id, role, email, name) values (${demo.id}, ${marc.id}, 'member', ${marc.email}, 'Marc Petit')`
      expect((await team(demo.slug, { op: "create", name: "Stock", email: marc.email })).text).toBe(
        `Team Stock created in ${demo.slug} with the slug stock (folder stock, context page stock/contexte), lead Marc Petit ${marc.email}.`,
      )
      expect(await roles(demo.id, "stock")).toEqual([
        { user_id: PERSONS.marc.id, role: "lead" },
        { user_id: PERSONS.sam.id, role: "member" },
      ])
    })

    it("should refuse an unknown team or email, a taken name and a person out of the team, and accept a member already in", async () => {
      const { session, code } = await opened()
      const acme = admin.orgs.acme.slug
      const { ada, marc } = admin.persons
      const team = (args: Record<string, unknown>) => session.call("admin_team", { ctx: code, org: acme, ...args })
      expect((await team({ op: "add_member", team: "nope", email: marc.email })).text).toBe(`Unknown team nope in ${acme}. Teams: conseil, support, ventes.`)
      expect((await team({ op: "add_member", team: "support", email: "nobody@acme.test" })).text).toBe(
        `No member of ${acme} has the email nobody@acme.test. Invite them first from the web app (Équipes).`,
      )
      expect((await team({ op: "create", name: "VENTES" })).text).toBe(`A team named VENTES (or with the slug ventes) already exists in ${acme}. Pick another name.`)
      expect((await team({ op: "remove_member", team: "support", email: ada.email })).text).toBe(`${ada.email} is not a member of team Support.`)
      const again = await team({ op: "add_member", team: "support", email: marc.email })
      expect(again).toMatchObject({ isError: false, text: `${marc.email} is already a member of team Support; nothing changed.` })
      expect(codes(session.deps.journal)).toEqual(["not_found", "not_found", "conflict", "not_found", null])
    })

    it("should say that a team was created without its lead when the lead cannot be set", async () => {
      const mine = await ownSeed()
      // La base ne répond pas à l'écriture du responsable, sur `team_members` (`57014`, comme la base simulée).
      const leadFails = (query: SentQuery) => (query.op === "update" && query.target === "team_members" ? { code: "57014" } : null)
      const { session, code } = await opened(mine.admin, "sam", { fail: leadFails })
      const { acme } = mine.admin.orgs
      const created = await session.call("admin_team", { ctx: code, org: acme.slug, op: "create", name: "Achats", email: mine.admin.persons.marc.email })
      expect(created).toMatchObject({
        isError: true,
        text: 'Team Achats was created (slug achats) but its lead could not be set: call admin_team {"op": "set_lead"}.',
      })
      const [{ count }] = await mine.seed.admin<{ count: number }[]>`select count(*)::int as count from platform.teams where org_id = ${acme.id} and slug = 'achats'`
      expect(count).toBe(1)
    })

    it("should tell how to create the first team of an organisation without any", async () => {
      // demo n'a aucune équipe, et Sam l'administre : la base simulée vidait celles d'acme.
      const { session, code } = await opened()
      const demo = admin.orgs.demo.slug
      const { text } = await session.call("admin_team", { ctx: code, org: demo, op: "list" })
      expect(text).toBe(`${demo} has no team yet. Create one with admin_team {"op": "create", "org": "${demo}", "name": "<Name>"}.`)
    })
  })

  describe("admin_team delete (AC21)", () => {
    it("should refuse to delete a team that owns a page, with or without confirm", async () => {
      const { session, code } = await opened()
      for (const confirm of [undefined, true]) {
        const refused = await session.call("admin_team", { ctx: code, org: admin.orgs.acme.slug, op: "delete", team: "support", confirm })
        expect(refused.text).toBe(
          "Team Support owns 1 page (support/faq): it cannot be deleted while it owns them. Transfer the pages to another owner first; a team that owns accounts cannot be deleted in V1.",
        )
      }
      expect(codes(session.deps.journal)).toEqual(["conflict", "conflict"])
    })

    it("should summarise the deletion without deleting, then delete once confirmed", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const { acme } = mine.admin.orgs
      const conseil = async () => {
        const [{ count }] = await mine.seed.admin<{ count: number }[]>`select count(*)::int as count from platform.teams where id = ${mine.admin.id(TEAMS.conseil.id)}`
        return count
      }
      // Ventes : Claire en est membre et c'est son équipe par défaut.
      const ventes = await session.call("admin_team", { ctx: code, org: acme.slug, op: "delete", team: "ventes" })
      expect(ventes.text).toBe(
        [
          `About to delete team Ventes (ventes) of ${acme.slug}: its 1 member (Claire Morel) lose this team; 0 access rules that name it are removed.`,
          "Nothing was deleted. Show this to the user and ask for explicit approval, then call again with confirm: true.",
        ].join("\n"),
      )
      const summary = await session.call("admin_team", { ctx: code, org: acme.slug, op: "delete", team: "conseil" })
      expect(summary.text).toBe(
        [
          `About to delete team Conseil (conseil) of ${acme.slug}: it has no member; 1 access rule that names it is removed.`,
          "Nothing was deleted. Show this to the user and ask for explicit approval, then call again with confirm: true.",
        ].join("\n"),
      )
      expect(summary.structured?.next_actions).toEqual([])
      expect(await conseil()).toBe(1)
      const deleted = await session.call("admin_team", { ctx: code, org: acme.slug, op: "delete", team: "conseil", confirm: true })
      expect(deleted.text).toBe(`Team Conseil deleted from ${acme.slug}.`)
      expect(await conseil()).toBe(0)
    })

    it("should serve the blocked text when a page is placed between the two steps", async () => {
      const mine = await ownSeed()
      const conseil = { org_id: ORGS.acme.id, owner_kind: "team", owner_team_id: TEAMS.conseil.id, owner_user_id: null }
      // `deleteTeam` relit l'équipe par son identifiant, puis ce qu'elle possède : la page arrive juste avant cette
      // lecture, après le récapitulatif (`meanwhile` de la base simulée).
      let placed = false
      const late = async (query: SentQuery) => {
        if (placed || query.op !== "select" || query.target !== "teams" || !/[?&]id=eq\.|\bwhere (?:t\.)?id = \?/.test(String(query.detail))) return
        placed = true
        await mine.admin.write({ nodes: [{ id: "node-late", path: "conseil/offre", ...conseil }] })
      }
      const { session, code } = await opened(mine.admin, "sam", { before: late })
      const refused = await session.call("admin_team", { ctx: code, org: mine.admin.orgs.acme.slug, op: "delete", team: "conseil", confirm: true })
      expect(refused.text).toBe(
        "Team Conseil owns 1 page (conseil/offre): it cannot be deleted while it owns them. Transfer the pages to another owner first; a team that owns accounts cannot be deleted in V1.",
      )
      expect(codes(session.deps.journal)).toEqual(["conflict"])
    })
  })

  describe("separate admin journal (AC22)", () => {
    it("should write one line per request of the caller in admin_journal, secrets masked, each operation with its organisation and target, and none in journal (E08-S06, AC21)", async () => {
      const before = await lastAdminLine()
      const { session, code } = await opened()
      const acme = admin.orgs.acme.slug
      const sam = admin.persons.sam.id
      await session.client.listTools()
      await session.call("admin_org", { ctx: code, op: "get", org: acme })
      await session.call("admin_org", { ctx: code, op: "get", org: acme, api_key: "sk-test" })
      await session.flush()
      const linesAfter = async (mark: number) =>
        admin.readable([
          ...(await seed.admin<Row[]>`
            select method, tool, op, is_error, user_id, user_agent, ctx, org_id, target, args, error, result_chars
              from platform.admin_journal where user_id in (${sam}, ${admin.persons.theo.id}) and id > ${mark} order by id`),
        ])
      const lines = await linesAfter(before)
      expect(lines.map((line) => [line.method, line.tool, line.op, line.is_error])).toEqual([
        ["tools/call", "admin_context", "ctx", false],
        ["tools/list", null, null, false],
        ["tools/call", "admin_org", "get", false],
        ["tools/call", "admin_org", "get", true],
      ])
      expect(lines.every((line) => line.user_id === PERSONS.sam.id && line.user_agent === "vitest")).toBe(true)
      expect(lines[2]).toMatchObject({ ctx: code, org_id: ORGS.acme.id, target: `org:${acme}`, args: { ctx: code, op: "get", org: acme } })
      expect(lines[3]).toMatchObject({ org_id: null, args: { ctx: code, op: "get", org: acme, "[unknown]": "[withheld]", _refusal: "before" }, error: "invalid_arguments: Refused before its arguments were accepted." })
      for (const line of lines.slice(2)) expect(line.result_chars).toBeGreaterThan(0)
      const [{ count }] = await seed.admin<{ count: number }[]>`select count(*)::int as count from platform.journal where user_id = ${sam}`
      expect(count).toBe(0)

      // Une ligne empilée au nom d'un autre part au nom de l'appelant : le journal n'écrit que ses lignes.
      const flushed = await lastAdminLine()
      session.deps.journal.splice(0, session.deps.journal.length, { user_id: admin.persons.theo.id, method: "tools/list" })
      await session.flush()
      expect(await linesAfter(flushed)).toEqual([expect.objectContaining({ method: "tools/list", user_id: PERSONS.sam.id })])

      // E08-S06 (AC21) : une ligne par opération des cinq outils, avec son organisation et sa cible.
      const mark = await lastAdminLine()
      const conversation = admin.id("AAAA-0001")
      const fresh = await opened()
      const call = (tool: string, args: Record<string, unknown>) => fresh.session.call(tool, { ctx: fresh.code, ...args })
      try {
        await call("admin_node", { op: "rules", org: acme, path: "ventes" })
        await call("admin_connector", { op: "activate", org: acme, connector: "mail" })
        await call("admin_connector", { op: "account_rules", org: acme, account: "Mail Ventes" })
        await call("admin_journal", { op: "conversation", org: acme, code: conversation })
        await call("admin_feedback", { op: "set_state", org: acme, ticket: "FB-0012", state: "resolved" })
        await call("admin_cell", { op: "version" })
        await fresh.session.flush()
        const operations = await seed.admin<Row[]>`
          select tool, op, org_id, target, is_error from platform.admin_journal
           where user_id = ${sam} and id > ${mark} and method = 'tools/call' and tool is distinct from 'admin_context' order by id`
        expect(admin.readable([...operations]).map((line) => [line.tool, line.op, line.org_id, line.target, line.is_error])).toEqual([
          ["admin_node", "rules", ORGS.acme.id, "ventes", false],
          ["admin_connector", "activate", ORGS.acme.id, "mail", false],
          ["admin_connector", "account_rules", ORGS.acme.id, "account:Mail Ventes", false],
          ["admin_journal", "conversation", ORGS.acme.id, `conversation:${conversation}`, false],
          ["admin_feedback", "set_state", ORGS.acme.id, "FB-0012", false],
          ["admin_cell", "version", null, "cell", false],
        ])
        const [{ count: after }] = await seed.admin<{ count: number }[]>`select count(*)::int as count from platform.journal where user_id = ${sam}`
        expect(after).toBe(0)
      } finally {
        // FB-0012 rendu à l'état de la graine (ouvert, sans décision) : la graine du fichier sert aux autres tests.
        await seed.admin`
          update platform.feedback set state = 'open', resolution = null, handled_by = null, handled_at = null where org_id = ${admin.orgs.acme.id} and number = 12`
      }
    })
  })

  describe("results (E08-S06, AC22)", () => {
    /** La session admin de Sam, ouverte ; `call` lui passe son code. */
    async function session() {
      const { session: mcp, code } = await opened()
      const call = (tool: string, args: Record<string, unknown>) => mcp.call(tool, { ctx: code, ...args })
      return { mcp, call }
    }

    it("should serve the same text in both channels, with the data in fields", async () => {
      const { call } = await session()
      const acme = admin.orgs.acme.slug
      const served = [
        [await call("admin_node", { op: "rules", org: acme, path: "ventes" }), "rules"],
        [await call("admin_connector", { op: "catalogue", org: acme }), "connectors"],
        [await call("admin_connector", { op: "accounts", org: acme }), "accounts"],
        [await call("admin_journal", { op: "conversations", org: acme }), "conversations"],
        [await call("admin_journal", { op: "conversation", org: acme, code: admin.id("AAAA-0001") }), "calls"],
        [await call("admin_journal", { op: "admin_log" }), "rows"],
        [await call("admin_feedback", { op: "list", org: acme }), "tickets"],
        [await call("admin_cell", { op: "migrations" }), "cell"],
      ] as const
      for (const [result, field] of served) {
        expect(result.isError, field).toBe(false)
        expect(result.structured?.text, field).toBe(result.text)
        expect(result.structured, field).toHaveProperty(field)
      }
    })

    it("should keep a long conversation under 45,000 characters and continue it right after the last call served", async () => {
      // 200 appels aux arguments longs : ils ne tiennent pas en une page ; retirés après le test.
      const calls: Row[] = Array.from({ length: 200 }, (_, index) => ({
        id: 100 + index,
        org_id: ORGS.acme.id,
        ts: HOUR_AGO,
        user_id: PERSONS.claire.id,
        team_id: null,
        ctx: "FFFF-0006",
        tool: `${admin.orgs.acme.prefix}_read`,
        target: "ventes",
        is_error: false,
        error: null,
        host: null,
        user_agent: null,
        account_id: null,
        duration_ms: 5,
        args: { rank: index, note: "x".repeat(280) },
      }))
      // Une seule écriture : la base tire les identifiants dans l'ordre des lignes, celui des rangs.
      await admin.write({ journal: calls })
      try {
        const { call } = await session()
        const acme = admin.orgs.acme.slug
        const code = admin.id("FFFF-0006")
        const first = await call("admin_journal", { op: "conversation", org: acme, code })
        expect(JSON.stringify(first.result.structuredContent).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
        expect(first.structured?.truncated).toBeUndefined()
        const shown = rankedCalls.parse(first.structured?.calls).map((entry) => entry.args.rank)
        expect(shown.length).toBeLessThan(200)
        expect(shown).toEqual(Array.from({ length: shown.length }, (_, index) => index))
        expect(first.text.split("\n").at(-1)).toBe(`next_cursor: ${String(first.structured?.next_cursor)}`)
        const second = await call("admin_journal", { op: "conversation", org: acme, code, cursor: first.structured?.next_cursor })
        expect(rankedCalls.parse(second.structured?.calls)[0].args.rank).toBe(shown.length)
      } finally {
        await seed.admin`delete from platform.journal where ctx = ${admin.id("FFFF-0006")}`
      }
    })
  })

  describe.skipIf(privateConnectorsPending)("private connectors (connecteurs privés)", () => {
    it("should check a definition at the first step, save it once confirmed, and write each version at the journal", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const org = mine.admin.orgs.acme.slug
      const call = (args: Record<string, unknown>) => session.call("admin_connector", { ctx: code, org, ...args })
      const mark = await lastAdminLine()

      const broken = erpDefinition()
      broken.connector.base_url = "http://erp.exemple.test/api"
      const refused = await call({ op: "save_private_connector", definition: JSON.stringify(broken) })
      expect(refused.text).toBe(
        [
          "The definition is refused (2 problems); nothing was saved. Fix them all, then call again.",
          "- custom_api_base_url_not_https at connector.base_url: the address must start with https://",
          "- private_connector_address_not_https at connector.base_url: the address must start with https://",
        ].join("\n"),
      )
      const first = await call({ op: "save_private_connector", definition: JSON.stringify(erpDefinition()) })
      expect(first.text).toBe(
        [
          `The definition is valid. About to create the private connector ${ERP} in ${org}, served at once; its members then set its keys in the Connectors screen.`,
          "Its keys will be sent to https://erp.exemple.test. Functions (2): search_produits, create_commande. Asking for confirmation: create_commande.",
          "Nothing was saved. Show this to the user and ask for explicit approval, then call again with confirm: true.",
        ].join("\n"),
      )
      expect((await call({ op: "private_connectors" })).text).toBe(`${org} has no private connector.`)
      expect((await call({ op: "save_private_connector", definition: JSON.stringify(erpDefinition()), confirm: true })).text).toBe(`Saved: ${ERP} of ${org} is served at version 1.`)
      const listed = await call({ op: "private_connectors" })
      expect(listed.text).toMatch(new RegExp(`^Private connectors of ${org}:\\n${ERP} \\(ERP\\): version 1, 2 functions, served since `))
      expect((await call({ op: "remove_private_connector", namespace: ERP, confirm: true })).text).toBe(`${ERP} of ${org} is no longer served; its versions are kept.`)
      expect((await call({ op: "restore_private_connector", namespace: ERP, version: 1, confirm: true })).text).toBe(`Back to version 1: ${ERP} of ${org} is served at version 2.`)
      const shown = await call({ op: "private_connector", namespace: ERP })
      expect(shown.text).toContain("Versions:\n- 2, saved ")
      expect(shown.text).toContain(", back to version 1\n- 1, saved ")

      await session.flush()
      const lines = await mine.seed.admin<{ op: string; target: string | null; is_error: boolean }[]>`
        select op, target, is_error from platform.admin_journal
         where user_id = ${mine.admin.persons.sam.id} and id > ${mark} and method = 'tools/call' and tool = 'admin_connector' order by id`
      // La définition n'est jamais copiée au journal : son empreinte et sa taille seulement (une purge n'a rien à y effacer).
      const text = JSON.stringify(erpDefinition())
      const [saved] = await mine.seed.admin<{ args: Record<string, unknown> }[]>`
        select args from platform.admin_journal
         where user_id = ${mine.admin.persons.sam.id} and id > ${mark} and op = 'save_private_connector' and target like 'private_connector:%' order by id`
      expect(saved.args.definition).toEqual({ sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) })
      expect(lines.map((line) => [line.op, line.target, line.is_error])).toEqual([
        ["save_private_connector", "private_connector", false],
        ["save_private_connector", "private_connector", false],
        ["private_connectors", "private_connectors", false],
        ["save_private_connector", `private_connector:${ERP} v1`, false],
        ["private_connectors", "private_connectors", false],
        ["remove_private_connector", `private_connector:${ERP} v1 removed`, false],
        ["restore_private_connector", `private_connector:${ERP} v2`, false],
        ["private_connector", `private_connector:${ERP}`, false],
      ])
    })

    it("should serve a definition longer than a page in parts, compact JSON, the next ones by next_cursor, the document out of the data", async () => {
      const mine = await ownSeed()
      const { session, code } = await opened(mine.admin)
      const org = mine.admin.orgs.acme.slug
      const call = (args: Record<string, unknown>) => session.call("admin_connector", { ctx: code, org, ...args })
      const big = erpDefinition()
      const [search] = big.functions
      // 90 lectures de 900 caractères de description : bien plus qu'une page de 45 000 caractères.
      big.functions = Array.from({ length: 90 }, (_, i) => ({ ...search, name: `search_${i}`, description: `Products, part ${i}. ${"x".repeat(880)}` }))
      expect((await call({ op: "save_private_connector", definition: JSON.stringify(big), confirm: true })).text).toBe(`Saved: ${ERP} of ${org} is served at version 1.`)

      const parts: string[] = []
      let page = await call({ op: "private_connector", namespace: ERP })
      expect(page.text).toContain("Definition of version 1, in 91 parts (the connector, then each function), compact JSON:")
      expect(page.structured?.private_connector).not.toHaveProperty("document")
      for (let turn = 0; turn < 10; turn++) {
        expect(JSON.stringify(page.structured ?? {}).length + page.text.length).toBeLessThan(45_000 * 2)
        parts.push(...page.text.split("\n").filter((line) => /^(connector|functions\[\d+\]): /.test(line)))
        const cursor = page.structured?.next_cursor
        if (!cursor) break
        expect(page.text.split("\n").at(-1)).toMatch(/^next_cursor: v1:\d+ /)
        page = await call({ op: "private_connector", namespace: ERP, cursor })
      }
      expect(parts.length).toBe(91)
      expect(JSON.parse(parts[0].slice("connector: ".length))).toEqual(big.connector)
      expect(parts.slice(1).map((line, i) => JSON.parse(line.slice(`functions[${i}]: `.length)))).toEqual(big.functions)
      expect((await call({ op: "private_connector", namespace: ERP, cursor: "v2:1" })).text).toMatch(/has no version 2/)
      expect((await call({ op: "private_connector", namespace: ERP, cursor: "page 2" })).text).toMatch(/cursor is not a next_cursor of private_connector/)

      // Une définition qui tient : entière, en JSON compact, et son document dans les données.
      const small = await call({ op: "remove_private_connector", namespace: ERP, confirm: true })
      expect(small.text).toBe(`${ERP} of ${org} is no longer served; its versions are kept.`)
      expect((await call({ op: "save_private_connector", definition: JSON.stringify(erpDefinition()), confirm: true })).text).toBe(`Saved: ${ERP} of ${org} is served at version 2.`)
      const whole = await call({ op: "private_connector", namespace: ERP })
      // Le document revient de la base (jsonb), ses clés dans l'ordre de la base : comparé en valeur.
      expect(JSON.parse(whole.text.split("\n").at(-1) ?? "")).toEqual(erpDefinition())
      expect(whole.structured?.private_connector).toMatchObject({ document: erpDefinition() })
    })
  })

  describe("long lists (AC23)", () => {
    it("should stop a list at 200 lines, then say how many more", async () => {
      const mine = await ownSeed()
      const sam = mine.admin.persons.sam
      // 200 organisations jetables de plus, dont Sam est membre, en deux écritures ; retirées avec leurs membres.
      const more = Array.from({ length: 200 }, () => `t${hex(4)}`).map((slug) => ({ name: `test_${slug.slice(1)}`, slug, prefix: slug }))
      const ids = (await mine.seed.admin<{ id: string }[]>`insert into platform.orgs ${mine.seed.admin(more)} returning id`).map((row) => row.id)
      try {
        const members = ids.map((orgId) => ({ org_id: orgId, user_id: sam.id, role: "member", email: sam.email }))
        await mine.seed.admin`insert into platform.members ${mine.seed.admin(members)}`
        const { session, code } = await opened(mine.admin)
        const lines = (await session.call("admin_org", { ctx: code, op: "list" })).text.split("\n")
        expect(lines[0]).toBe("Organisations you can act on (202):")
        expect(lines).toHaveLength(202)
        expect(lines.at(-1)).toBe("… and 2 more")
      } finally {
        await mine.seed.admin`delete from platform.orgs where id in ${mine.seed.admin(ids)}`
      }
    })
  })
})
