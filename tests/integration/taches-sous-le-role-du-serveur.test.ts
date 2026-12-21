// @vitest-environment node
// Les deux tâches planifiées du paquet sous le rôle du serveur, sur une vraie base (`base-et-portabilite.md` § Port de
// base ; migration `20261219192742`) : `journal purge` et `comments notify` se connectent par la connexion du serveur
// (`PLATFORM_DATABASE_URL`, `platform_app`) et chaque transaction devient `platform_server` sans personne
// (`cli/server-task.mjs`). Ce rôle n'exécute que les fonctions de la tâche, et rien de plus : ni DDL, ni lecture des
// tables hors d'elles, ni suppression directe, ni les fonctions de purge de la connexion d'administration ; une
// transaction qui porte une personne ne les exécute pas. Le passage de `comments notify` sous ce rôle est joué par
// `commentaires-email.test.ts`. La purge, qui balaie toute la base, ne touche ici que des lignes de plus de cent ans.
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { purgeCommand } from "../../packages/plateforme/cli/purge.mjs"
import { connectTask, taskSession } from "../../packages/plateforme/cli/server-task.mjs"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { codeOf, createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261219192742"
const pending = (await pendingMigrations()).includes(VERSION)
const SUITE = "the scheduled tasks under the server role"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

/** Les fonctions des deux tâches, par leur signature. */
const TASK_FUNCTIONS = [
  "platform.purge_retention(integer,integer,integer)",
  "platform.comment_digest_pending()",
  "platform.comment_digest_members(uuid[],uuid[])",
  "platform.comment_digest_readers(uuid[],uuid[])",
  "platform.comment_digest_orgs(uuid[])",
  "platform.comment_digest_claim(uuid,uuid,timestamp with time zone,timestamp with time zone)",
  "platform.comment_digest_failed(uuid,uuid,timestamp with time zone,timestamp with time zone,text,integer)",
  "platform.comment_digest_mark(uuid,uuid,uuid[],timestamp with time zone)",
]

/** Un appel de chaque fonction qui n'écrit rien : aucune durée, aucun membre de ces identifiants. */
const HARMLESS_CALLS = [
  "select * from platform.purge_retention(null, null, null)",
  "select count(*) from platform.comment_digest_pending()",
  "select * from platform.comment_digest_members('{}', '{}')",
  "select * from platform.comment_digest_readers('{}', '{}')",
  "select * from platform.comment_digest_orgs('{}')",
  "select platform.comment_digest_claim(gen_random_uuid(), gen_random_uuid(), now(), now())",
  "select platform.comment_digest_mark(gen_random_uuid(), gen_random_uuid(), '{}', now())",
]

/** Une ligne du journal de O, datée de `age` avant maintenant. */
const JOURNAL_LINE = "insert into platform.journal (org_id, method, ts) values ($1, 'tools/call', now() - $2::interval)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 60_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let app: postgres.Sql

  /** `query` dans une transaction du serveur sans personne, sur la connexion du serveur : celle des deux tâches. */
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
      "select platform.purge_expired(36500, null)",
      "select platform.purge_usage(1200)",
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

  it("should purge by journal purge under the server role, and still on the administration connection while the host moves", async () => {
    await fx.admin`delete from platform.journal where org_id = ${o.org.id}`
    await fx.admin.unsafe(JOURNAL_LINE, [o.org.id, "101 years"])
    await fx.admin.unsafe(JOURNAL_LINE, [o.org.id, "1 day"])
    const printed: string[] = []
    const out = { print: (line: string) => printed.push(line), printError: (line: string) => printed.push(`error: ${line}`) }

    expect(await purgeCommand({ dbUrl: process.env.PLATFORM_DATABASE_URL ?? "", role: "server", journalDays: "36500", ...out })).toBe(0)
    expect(await journalOf()).toBe(1)
    await fx.admin.unsafe(JOURNAL_LINE, [o.org.id, "102 years"])
    expect(await purgeCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", role: "admin", journalDays: "36500", ...out })).toBe(0)
    expect(await journalOf()).toBe(1)
    expect(printed).toHaveLength(2)
    for (const line of printed) expect(line).toMatch(/^journal purge : [1-9]\d* ligne\(s\) du journal, \d+ du journal de l'équipe plateforme, \d+ retour\(s\) retirés\.$/)
  })
})
