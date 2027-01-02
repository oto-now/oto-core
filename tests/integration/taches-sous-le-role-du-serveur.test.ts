// @vitest-environment node
// Les tâches planifiées du paquet sous le rôle du serveur, sur une vraie base (`base-et-portabilite.md` § Port de
// base ; migrations `20261229193100` et `20270102060700`) : `journal purge`, `transit purge` et `comments notify` se connectent par la connexion du serveur
// (`PLATFORM_DATABASE_URL`, `platform_app`) et chaque transaction devient `platform_server` sans personne
// (`cli/server-task.mjs`). Ce rôle n'exécute que les fonctions de la tâche, et rien de plus : ni DDL, ni lecture des
// tables hors d'elles, ni suppression directe, ni les fonctions de purge de la connexion d'administration ; une
// transaction qui porte une personne ne les exécute pas. Le passage de `comments notify` sous ce rôle est joué par
// `commentaires-email.test.ts`, celui de `transit purge` par `purge-des-fichiers-en-transit.test.ts`. La purge, qui balaie toute la base, ne touche ici que des lignes de plus de cent ans ;
// au plancher de 12 mois, elle tourne dans une transaction annulée.
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { purgeCommand } from "../../packages/plateforme/cli/purge.mjs"
import { connectTask, taskSession } from "../../packages/plateforme/cli/server-task.mjs"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { codeOf, createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20270102060700"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "the scheduled tasks under the server role"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

/** Les fonctions des tâches, par leur signature. */
const TASK_FUNCTIONS = [
  "platform.purge_retention(integer,integer,integer)",
  "platform.purge_at_term()",
  "platform.purge_erasures()",
  "platform.transit_purge_rows(uuid[])",
  "platform.transit_purge_queue(timestamp with time zone,uuid,uuid,uuid[])",
  "platform.transit_purge_settle(uuid,timestamp with time zone,boolean,boolean,timestamp with time zone)",
  "platform.transit_purge_orgs(uuid[])",
  "platform.comment_digest_pending()",
  "platform.comment_digest_members(uuid[],uuid[])",
  "platform.comment_digest_readers(uuid[],uuid[])",
  "platform.comment_digest_assistant_reads(uuid[])",
  "platform.comment_digest_person_reads(uuid[])",
  "platform.comment_digest_orgs(uuid[])",
  "platform.comment_digest_claim(uuid,uuid,timestamp with time zone,timestamp with time zone)",
  "platform.comment_digest_failed(uuid,uuid,timestamp with time zone,timestamp with time zone,text,integer)",
  "platform.comment_digest_mark(uuid,uuid,uuid[],timestamp with time zone)",
]

/** Un appel de chaque fonction qui n'écrit rien, hors des accords et envois déjà à leur terme : aucune durée, aucun membre de ces identifiants. */
const HARMLESS_CALLS = [
  "select * from platform.purge_retention(null, null, null)",
  "select * from platform.purge_at_term()",
  "select * from platform.purge_erasures()",
  "select * from platform.transit_purge_rows('{}')",
  "select * from platform.transit_purge_queue(now(), null, null, '{}')",
  "select platform.transit_purge_settle(gen_random_uuid(), now(), false, true, now())",
  "select * from platform.transit_purge_orgs('{}')",
  "select count(*) from platform.comment_digest_pending()",
  "select * from platform.comment_digest_members('{}', '{}')",
  "select * from platform.comment_digest_readers('{}', '{}')",
  "select * from platform.comment_digest_assistant_reads('{}')",
  "select * from platform.comment_digest_person_reads('{}')",
  "select * from platform.comment_digest_orgs('{}')",
  "select platform.comment_digest_claim(gen_random_uuid(), gen_random_uuid(), now(), now())",
  "select platform.comment_digest_mark(gen_random_uuid(), gen_random_uuid(), '{}', now())",
]

/**
 * Le plancher de `purge_retention` sous le rôle du serveur, durée par durée : au plancher, admise ; juste en dessous,
 * refusée (22023). Le journal de l'équipe plateforme suit la durée du journal.
 */
const FLOORS = [
  { duration: "the journal", at: "365, null, null", below: "364, null, null" },
  { duration: "the admin journal (with the journal)", at: "365, null, null", below: "364, 400, 12" },
  { duration: "the feedback", at: "null, 365, null", below: "null, 364, null" },
  { duration: "the ledger", at: "null, null, 12", below: "null, null, 11" },
]

/** Annule la transaction de la tâche après son appel : la purge au plancher ne retire rien aux autres suites. */
class RolledBack extends Error {}

/** Une ligne du journal de O, datée de `age` avant maintenant. */
const JOURNAL_LINE = "insert into platform.journal (org_id, method, ts) values ($1, 'tools/call', now() - $2::interval)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 60_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let app: postgres.Sql

  /** `query` dans une transaction du serveur sans personne, sur la connexion du serveur : celle des tâches. */
  const asTask = (query: string, parameters: unknown[] = []) => taskSession(app, "server")((tx) => tx.unsafe(query, parameters as never[]))
  const journalOf = async () => (await fx.admin`select 1 from platform.journal where org_id = ${o.org.id}`).length

  beforeAll(async () => {
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    app = connectTask(postgres, { url: process.env.PLATFORM_DATABASE_URL ?? "", role: "server", name: "oto-platform tests" })
  }, 180_000)

  afterAll(async () => {
    await app?.end({ timeout: 5 })
    await fx?.cleanup()
  }, 180_000)

  it("should give the task functions to the server role alone, as security definer with an empty search_path", async () => {
    const rows = await fx.admin<{ fn: string; definer: boolean; path: string[]; server: boolean; app: boolean; authenticated: boolean; anon: boolean; public: boolean }[]>`
      select p.oid::regprocedure::text as fn, p.prosecdef as definer, p.proconfig as path,
             pg_catalog.has_function_privilege('platform_server', p.oid, 'EXECUTE') as server,
             pg_catalog.has_function_privilege('platform_app', p.oid, 'EXECUTE') as app,
             pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
             pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
             exists (select 1 from pg_catalog.aclexplode(p.proacl) a where a.grantee = 0) as public
        from pg_catalog.pg_proc p where p.oid = any (${TASK_FUNCTIONS}::regprocedure[])
       order by 1`
    expect(rows.map((row) => row.fn).sort()).toEqual([...TASK_FUNCTIONS].sort())
    for (const row of rows) {
      expect(row, row.fn).toEqual({ fn: row.fn, definer: true, path: ['search_path=""'], server: true, app: false, authenticated: false, anon: false, public: false })
    }
  })

  it("should run each task function in a server session without a person, and refuse it under a person (42501)", async () => {
    const ada = fx.as(o.people.ada)
    for (const call of HARMLESS_CALLS) {
      expect(await codeOf(asTask(call)), call).toBeNull()
      expect(await codeOf(ada.tx((sql) => sql.unsafe(call), "server")), `${call} (person, server)`).toBe("42501")
      expect(await codeOf(ada.tx((sql) => sql.unsafe(call))), `${call} (person)`).toBe("42501")
    }
  })

  it("should give the server session without a person no DDL, no row of the tables, no direct deletion nor the purge functions", async () => {
    await fx.admin.unsafe(JOURNAL_LINE, [o.org.id, "1 day"])
    const refused = [
      "create table platform.t_role_du_serveur (id integer)",
      "create function platform.f_role_du_serveur() returns integer language sql as 'select 1'",
      "alter table platform.journal disable row level security",
      `delete from platform.journal where org_id = '${o.org.id}'`,
      `insert into platform.admin_journal (org_id, method, tool, op) values ('${o.org.id}', 'cli', 'comments', 'notify')`,
      `insert into platform.comment_mail_items (comment_id, user_id, org_id) values (gen_random_uuid(), '${o.people.ada.id}', '${o.org.id}')`,
      `delete from platform.erased_files where org_id = '${o.org.id}'`,
      `delete from platform.file_removals where org_id = '${o.org.id}'`,
      "select platform.purge_expired(36500, null)",
      "select platform.purge_usage(1200)",
      "select * from platform.purge_terms_agreements()",
      "select platform.purge_connector_sends()",
      "select pg_catalog.set_config('role', 'postgres', true)",
    ]
    const codes = Object.fromEntries(await Promise.all(refused.map(async (query) => [query, await codeOf(asTask(query))])))
    expect(codes).toEqual(Object.fromEntries(refused.map((query) => [query, "42501"])))
    const seen = await asTask(
      `select (select count(*) from platform.members where org_id = $1)::int as members, (select count(*) from platform.nodes where org_id = $1)::int as nodes,
              (select count(*) from platform.journal where org_id = $1)::int as journal, (select count(*) from platform.accounts where org_id = $1)::int as accounts`,
      [o.org.id],
    )
    expect(seen).toEqual([{ members: 0, nodes: 0, journal: 0, accounts: 0 }])
    const [held] = await fx.admin<{ members: number; nodes: number }[]>`
      select (select count(*) from platform.members where org_id = ${o.org.id})::int as members, (select count(*) from platform.nodes where org_id = ${o.org.id})::int as nodes`
    expect(held.members).toBeGreaterThan(0)
    expect(held.nodes).toBeGreaterThan(0)
    expect(await journalOf()).toBe(1)
  })

  it.each(FLOORS)("should keep the server floor of 12 months for $duration: admitted at the floor, refused just below (22023)", async ({ at, below }) => {
    const call = (durations: string) => `select * from platform.purge_retention(${durations})`
    const admitted = taskSession(app, "server")(async (tx) => {
      await tx.unsafe(call(at))
      throw new RolledBack()
    })
    await expect(admitted).rejects.toBeInstanceOf(RolledBack)
    const refused = await asTask(call(below)).then(() => null, (error: { code?: string; message?: string }) => error)
    expect({ code: refused?.code, message: refused?.message }).toEqual({
      code: "22023",
      message: "retention below the server floor: 365 days for the journal and the feedback, 12 months for the ledger",
    })
  })

  it("should give the owner's connection no floor: purge_expired and purge_usage under 12 months", async () => {
    const owner = fx.admin.begin(async (tx) => {
      await tx`select * from platform.purge_expired(1, 1)`
      await tx`select platform.purge_usage(1)`
      throw new RolledBack()
    })
    await expect(owner).rejects.toBeInstanceOf(RolledBack)
  })

  it("should purge by journal purge under the server role, and still on the administration connection while the host moves", async () => {
    await fx.admin`delete from platform.journal where org_id = ${o.org.id}`
    await fx.admin.unsafe(JOURNAL_LINE, [o.org.id, "101 years"])
    await fx.admin.unsafe(JOURNAL_LINE, [o.org.id, "1 day"])
    // Un envoi au-delà de ses 90 jours, un autre en deçà : la purge des envois passe elle aussi par le rôle du serveur.
    // Comptés dans la transaction qui les pose : validés, une autre suite de la même base peut déjà purger le premier.
    const send = (tx: postgres.TransactionSql, age: string) => tx`
      insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, reserved_at)
      values (gen_random_uuid(), ${o.org.id}, ${o.people.claire.id}, gen_random_uuid(), 'messagerie', 'tiers', 'chat.send', 'reply', 'cible', now() - ${age}::interval)`
    const sendsOf = async (sql: postgres.Sql | postgres.TransactionSql = fx.admin) => (await sql`select 1 from platform.connector_sends where org_id = ${o.org.id}`).length
    const posed = await fx.admin.begin(async (tx) => {
      await send(tx, "91 days")
      await send(tx, "89 days")
      return sendsOf(tx)
    })
    expect(posed).toBe(2)
    const printed: string[] = []
    const out = { print: (line: string) => printed.push(line), printError: (line: string) => printed.push(`error: ${line}`) }

    expect(await purgeCommand({ dbUrl: process.env.PLATFORM_DATABASE_URL ?? "", role: "server", journalDays: "36500", ...out })).toBe(0)
    expect(await journalOf()).toBe(1)
    expect(await sendsOf()).toBe(1)
    await fx.admin.unsafe(JOURNAL_LINE, [o.org.id, "102 years"])
    expect(await purgeCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", role: "admin", journalDays: "36500", ...out })).toBe(0)
    expect(await journalOf()).toBe(1)
    expect(printed).toHaveLength(8)
    const [ledger, terms, sends, erasures] = [0, 1, 2, 3].map((rank) => printed.filter((_, i) => i % 4 === rank))
    for (const line of terms) expect(line).toMatch(/^journal purge : \d+ accord\(s\) effacé\(s\)/)
    for (const line of sends) expect(line).toMatch(/^journal purge : \d+ envoi\(s\) depuis un compte hébergé/)
    for (const line of erasures) expect(line).toMatch(/^journal purge : effacements de plus de 120 jours retirés de la base : \d+ déposé/)
    for (const line of ledger) expect(line).toMatch(/^journal purge : [1-9]\d* ligne\(s\) du journal, \d+ du journal de l'équipe plateforme, \d+ retour\(s\) retirés\.$/)
  })
})
