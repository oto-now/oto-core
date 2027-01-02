// @vitest-environment node
// La migration de l'accord avant tout branchement (20261230233100) sur une base que la version d'avant a remplie : une base
// neuve du même serveur, menée jusqu'à la migration précédente, garnie de comptes, de demandes, d'accords et de textes, puis
// migrée. Aucune ligne n'est réécrite, et ce que le paquet d'avant écrit passe encore : elle s'applique avant le code.
import { randomBytes, randomUUID } from "crypto"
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

const VERSION = "20261230233100"
const packageMigrations = path.resolve(__dirname, "../../packages/plateforme/migrations")
const database = `oto_accord_${randomBytes(4).toString("hex")}`
const databaseUrl = () => {
  const url = new URL(process.env.PLATFORM_ADMIN_DATABASE_URL ?? "")
  url.pathname = `/${database}`
  return url.href
}

describe.skipIf(!sqlConfigured)(portable("the migration of the agreement, on a database filled before it"), () => {
  let server: TestSql
  let target: TestSql
  let dir: string
  let ids: { org: string; user: string; linked: string; keyed: string; signed: string; off: string; agreement: string }
  const apply = async (from: string) => {
    const errors: string[] = []
    expect(await applyMigrations({ dbUrl: databaseUrl(), from, print: () => {}, printError: (line) => errors.push(line) }), errors.join("\n")).toBe(0)
  }
  /** Chaque ligne des tables touchées, sans les colonnes que la migration ajoute, ni celles de migrations d'après (`application_id`, `address`, `provider_org_id`, `access_level`). */
  const everything = async () =>
    Object.fromEntries(
      await Promise.all(
        ["accounts", "terms_agreements", "terms_texts", "hosted_link_requests", "connector_consents"].map(async (table) => {
          const rows = await target.unsafe<{ row: object }[]>(`select to_jsonb(t) - 'shares_unconfirmed_at' - 'wording' - 'application_id' - 'address' - 'provider_org_id' - 'access_level' as row from platform.${table} t order by to_jsonb(t)::text`)
          return [table, rows.map(({ row }) => (table === "connector_consents" ? { ...row, terms_agreement_id: undefined } : row))]
        }),
      ),
    )
  const dated = async (id: string) => (await target<{ disconnected_at: Date | null }[]>`select disconnected_at from platform.terms_agreements where id = ${id}`)[0].disconnected_at !== null

  beforeAll(async () => {
    server = testAdminSql()
    await server.unsafe(`create database ${database}`)
    target = postgres(databaseUrl(), { max: 1, ...sslOption(databaseUrl()), onnotice: () => {} })
    expect(await prepareDatabase({ dbUrl: databaseUrl(), password: randomBytes(12).toString("hex"), print: () => {}, printError: () => {} })).toBe(0)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "accord-migration-"))
    for (const file of sqlFiles(packageMigrations)) if (file.slice(0, 14) < VERSION) fs.copyFileSync(path.join(packageMigrations, file), path.join(dir, file))
    await apply(dir)

    const user = randomUUID()
    const [{ id: org }] = await target<{ id: string }[]>`insert into platform.orgs (slug, name, prefix) values ('essai', 'Essai', 'essai') returning id`
    await target`insert into platform.members (org_id, user_id, role, email) values (${org}, ${user}, 'admin', 'l@example.invalid')`
    await target`insert into platform.connectors (name, label) values ('crm', 'Crm')`
    await target`insert into platform.terms_texts (connector, version, content) values ('crm', 'v1', ${target.json({ text: { fr: "Texte", en: "Text" }, checks: [] })})`
    const [{ id: agreement }] = await target<{ id: string }[]>`
      insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale) values (${user}, 'l@example.invalid', ${org}, 'crm', 'v1', '{read}', 'fr') returning id`
    const account = async (label: string, more: Record<string, unknown>) =>
      (await target<{ id: string }[]>`insert into platform.accounts ${target({ org_id: org, connector: "crm", owner_kind: "user", owner_user_id: user, label, mode: "reel", ...more })} returning id`)[0].id
    const terms = { terms_version: "v1", terms_accepted_at: new Date("2026-12-20T10:00:00Z"), terms_agreements: [agreement] }
    ids = {
      org, user, agreement,
      linked: await account("Rattaché", { linked_id: "acc-1", linked_at: new Date("2026-12-20T10:00:00Z"), ...terms }),
      keyed: await account("À clé", {}),
      signed: await account("À consentement", {}),
      off: await account("Désactivé", { status: "disabled" }),
    }
    await target`update platform.accounts set secret_ciphertext = 'v1.x', secret_fields = '{api_key}', secret_updated_at = now() where id = ${ids.keyed}`
    await target`update platform.accounts set token_ciphertext = 'v1.y', token_expires_at = now() where id = ${ids.signed}`
    await target`insert into platform.hosted_link_requests (org_id, user_id, connector, kind, expires_at, terms_agreement_id, terms_version, terms_accepted_at) values (${org}, ${user}, 'crm', 'create', now() + interval '10 minutes', ${agreement}, 'v1', now())`
    await target`insert into platform.connector_consents (state_hash, org_id, user_id, connector, expires_at) values (${randomBytes(32).toString("hex")}, ${org}, ${user}, 'crm', now() + interval '10 minutes')`
  }, 120_000)
  afterAll(async () => {
    await target?.end({ timeout: 5 })
    await server?.unsafe(`drop database if exists ${database} with (force)`)
    await server?.end({ timeout: 5 })
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  it("should rewrite no row, then let what the package before it writes pass, the new column left empty", async () => {
    const before = await everything()
    expect(before.accounts).toHaveLength(4)
    await apply(packageMigrations)
    expect(await everything()).toEqual(before)

    // Les écritures du paquet d'avant : l'archivage à trois paramètres, un accord, une demande sans accord, un compte lié.
    const asServer = <T,>(run: (tx: postgres.TransactionSql) => Promise<T>) =>
      target.begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ids.user, role: "authenticated" })}, true)`
        await tx`set local role platform_server`
        return run(tx)
      })
    const second = await asServer(async (tx) => {
      const [{ same }] = await tx`select platform.archive_terms_text('crm', 'v2', ${tx.json({ text: { fr: "Neuf", en: "New" } })}) as same`
      const [{ other }] = await tx`select platform.archive_terms_text('crm', 'v2', ${tx.json({ text: { fr: "Autre", en: "Other" } })}) as other`
      expect([same, other]).toEqual([true, false])
      return (await tx<{ id: string }[]>`select platform.record_terms_agreement(${ids.org}::uuid, 'crm', 'v2', '{read}'::text[], 'fr', 'l@example.invalid') as id`)[0].id
    })
    await target`update platform.accounts set terms_version = 'v2', terms_accepted_at = now(), terms_agreements = terms_agreements || ${second}::uuid where id = ${ids.linked}`
    expect([await dated(ids.agreement), await dated(second)]).toEqual([false, false])
    await target`update platform.accounts set status = 'disabled' where id = ${ids.linked}`
    expect([await dated(ids.agreement), await dated(second)]).toEqual([true, true])
    await target`update platform.accounts set status = 'active' where id = ${ids.linked}`
    expect([await dated(ids.agreement), await dated(second)]).toEqual([false, false])
    await target`select * from platform.purge_terms_agreements()`
    expect(await target`select 1 from platform.terms_agreements`).toHaveLength(2)
  }, 60_000)

  it("should then admit a version with its digest, and keep a longer one out", async () => {
    const versionOf = (length: number) => `v3+${"a".repeat(length - 3)}`
    const write = (length: number) => target`update platform.accounts set terms_version = ${versionOf(length)} where id = ${ids.linked}`
    await write(105)
    await expect(write(121)).rejects.toMatchObject({ code: "23514" })
  })
})
