// @vitest-environment node
// `oto-platform migrations apply` sur une vraie base, sans la CLI Supabase : une base neuve du même serveur que la
// connexion d'administration des suites portables, préparée par `db prepare` comme chez un hôte, puis supprimée. Les
// migrations du paquet s'y appliquent une fois, l'historique de la CLI Supabase les porte, un second passage n'applique
// rien ; une migration en échec est annulée entière, ses voisines d'avant restent ; une base qui porte `platform` sans
// historique est refusée. Le plan et l'usage, sans base : `tests/unit/cli-migrations-apply.test.ts`.
import { randomBytes } from "crypto"
import fs from "fs"
import os from "os"
import path from "path"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { prepareDatabase } from "../../packages/plateforme/cli/db-prepare.mjs"
import { applyMigrations } from "../../packages/plateforme/cli/migrations-apply.mjs"
import { sqlFiles } from "../../packages/plateforme/cli/migrations-sync.mjs"
import { sslOption } from "../../packages/plateforme/cli/ssl-option.mjs"
import { portable, sqlConfigured, testAdminSql, type TestSql } from "../helpers/sql"

const packageMigrations = path.resolve(__dirname, "../../packages/plateforme/migrations")
const database = `oto_apply_${randomBytes(4).toString("hex")}`

/** L'adresse d'administration, sur la base neuve du test. */
function databaseUrl(): string {
  const url = new URL(process.env.PLATFORM_ADMIN_DATABASE_URL ?? "")
  url.pathname = `/${database}`
  return url.href
}

/** `applyMigrations` sur la base neuve, ses lignes rendues. */
async function apply(from = packageMigrations) {
  const printed: string[] = []
  const errors: string[] = []
  const code = await applyMigrations({ dbUrl: databaseUrl(), from, print: (line) => printed.push(line), printError: (line) => errors.push(line) })
  return { code, printed, errors }
}

let server: TestSql
let target: TestSql
let dir: string

describe.skipIf(!sqlConfigured)(portable("oto-platform migrations apply, on a new database"), () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "migrations-apply-"))
    server = testAdminSql()
    await server.unsafe(`create database ${database}`)
    target = postgres(databaseUrl(), { max: 1, ...sslOption(databaseUrl()), onnotice: () => {} })
    // Les rôles du serveur existent déjà (ceux des suites portables) : le mot de passe ne sert qu'à un rôle absent.
    const prepared = await prepareDatabase({ dbUrl: databaseUrl(), password: randomBytes(12).toString("hex"), print: () => {}, printError: () => {} })
    expect(prepared).toBe(0)
  }, 60_000)

  afterAll(async () => {
    await target?.end({ timeout: 5 })
    await server?.unsafe(`drop database if exists ${database} with (force)`)
    await server?.end({ timeout: 5 })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("should apply every package migration once, recorded in the Supabase CLI history with its name and statements, then apply nothing", async () => {
    const first = await apply()
    expect(first.errors).toEqual([])
    expect(first.code).toBe(0)
    const files = sqlFiles(packageMigrations)
    expect(first.printed.at(-1)).toBe(`migrations apply : ${files.length} appliquée(s), 0 déjà présente(s).`)

    const history = await target<{ version: string; name: string; statements: number }[]>`
      select version, name, coalesce(array_length(statements, 1), 0) as statements from supabase_migrations.schema_migrations order by version`
    expect(history.map(({ version, name }) => `${version}_${name}.sql`)).toEqual(files)
    expect(history.every(({ statements }) => statements > 0)).toBe(true)
    const [{ platform }] = await target<{ platform: boolean }[]>`select to_regclass('platform.nodes') is not null as platform`
    expect(platform).toBe(true)

    const second = await apply()
    expect(second.code).toBe(0)
    expect(second.printed).toEqual([`migrations apply : 0 appliquée(s), ${files.length} déjà présente(s).`])
  }, 120_000)

  it("should roll back a failing migration entirely, keep the ones before it, name it, and resume from it on the next pass", async () => {
    const from = fs.mkdtempSync(path.join(dir, "from-"))
    for (const file of sqlFiles(packageMigrations)) fs.copyFileSync(path.join(packageMigrations, file), path.join(from, file))
    fs.writeFileSync(path.join(from, "20990101000000_essai_a.sql"), "create table platform.essai_apply_a (id int);\n")
    fs.writeFileSync(path.join(from, "20990101000001_essai_b.sql"), "create table platform.essai_apply_b (id int);\nselect 1 / 0;\n")

    const failed = await apply(from)
    expect(failed.code).toBe(1)
    expect(failed.errors.join("\n")).toMatch(/20990101000001_essai_b\.sql annulée : division by zero/)
    const tables = async () =>
      (await target<{ name: string }[]>`select tablename as name from pg_tables where schemaname = 'platform' and tablename like 'essai_apply_%' order by 1`).map(({ name }) => name)
    expect(await tables()).toEqual(["essai_apply_a"])
    const versions = async () =>
      (await target<{ version: string }[]>`select version from supabase_migrations.schema_migrations where version like '2099%' order by 1`).map(({ version }) => version)
    expect(await versions()).toEqual(["20990101000000"])

    fs.writeFileSync(path.join(from, "20990101000001_essai_b.sql"), "create table platform.essai_apply_b (id int);\n")
    const resumed = await apply(from)
    expect(resumed.code).toBe(0)
    expect(resumed.printed[0]).toBe("appliquée  20990101000001_essai_b.sql")
    expect(await tables()).toEqual(["essai_apply_a", "essai_apply_b"])
    expect(await versions()).toEqual(["20990101000000", "20990101000001"])
  }, 120_000)

  it("should refuse a database that carries platform without any package version in its history, and apply nothing", async () => {
    await target.unsafe("drop schema supabase_migrations cascade")
    const refused = await apply()
    expect(refused.code).toBe(1)
    expect(refused.errors.join("\n")).toMatch(/schéma platform existe déjà.*aucune version du paquet/)
    const [{ count }] = await target<{ count: number }[]>`select count(*)::int as count from supabase_migrations.schema_migrations`
    expect(count).toBe(0)
  }, 60_000)
})
