// @vitest-environment node
// `oto-platform grants check` sur la base de test (`docs/conception/base-et-portabilite.md` § Table des droits du
// paquet) : le contrôle lit les catalogues sous `platform_app`, la connexion du serveur, comme le propriétaire les lit ;
// il trouve la base de test conforme à `droits/platform.json` (que `droits-du-paquet.test.ts` compare déjà) ; une
// dérive, simulée dans une transaction d'administration annulée, se lit en droits manquants, en trop, d'autres rôles
// (`--strict`) ou en objet inconnu, avec son code de sortie et le SQL de correction, jamais joué. Les codes de la commande
// se lisent sur la base réelle, contre une table modifiée en mémoire.
import fs from "fs"
import path from "path"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { CODES, controler, grantsCheckCommand, sqlDeCorrection } from "../../packages/plateforme/cli/grants-check.mjs"
import { lireLesDroits } from "../../packages/plateforme/cli/grants-table.mjs"
import { portable, sqlConfigured, testAdminSql, type TestSql } from "../helpers/sql"

const FICHIER = path.resolve(__dirname, "../../packages/plateforme/droits/platform.json")
const table = JSON.parse(fs.readFileSync(FICHIER, "utf8"))
/** Une copie de la table, à modifier sans toucher l'originale. */
const copie = () => JSON.parse(JSON.stringify(table))

/** Rend la transaction annulée : la dérive simulée ne sort jamais d'elle. */
class Annulee extends Error {}

/** `fn` dans une transaction d'administration, annulée à la fin ; rend ce que `fn` a rendu. */
async function annulee<T>(admin: TestSql, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  let rendu: T | undefined
  await admin
    .begin(async (tx) => {
      rendu = await fn(tx)
      throw new Annulee()
    })
    .catch((error: unknown) => {
      if (!(error instanceof Annulee)) throw error
    })
  return rendu as T
}

/** Les lignes lues, dans un ordre stable, pour comparer deux lectures. */
const triees = (lu: { lignes: object[]; conditionnels: string[] }) => ({ ...lu, lignes: lu.lignes.map((ligne) => JSON.stringify(ligne)).sort() })

describe.skipIf(!sqlConfigured)(portable("oto-platform grants check, against the test database"), { timeout: 60_000 }, () => {
  let admin: TestSql
  let app: postgres.Sql
  const sortie: string[] = []
  const out = { print: (ligne: string) => sortie.push(ligne), printError: (ligne: string) => sortie.push(`erreur : ${ligne}`) }

  beforeAll(() => {
    admin = testAdminSql()
    app = postgres(process.env.PLATFORM_DATABASE_URL ?? "", { max: 1, prepare: false, onnotice: () => {} })
  })

  afterAll(async () => {
    await app?.end({ timeout: 5 })
    await admin?.end({ timeout: 5 })
  })

  it("should read the catalogs under platform_app as the owner reads them, in a read-only transaction", async () => {
    const [{ role }] = await app<{ role: string }[]>`select current_user::text as role`
    expect(role).toBe("platform_app")
    const [sousApp, sousAdmin] = await Promise.all([lireLesDroits(app), lireLesDroits(admin)])
    expect(sousApp.lignes.length).toBeGreaterThan(0)
    expect(triees(sousApp)).toEqual(triees(sousAdmin))
    await expect(app.begin("read only", (tx) => tx`create table platform.t_grants_check (id integer)`)).rejects.toMatchObject({ code: "25006" })
  })

  it("should find the test database conform under PLATFORM_DATABASE_URL, and exit 0", async () => {
    sortie.length = 0
    expect(await grantsCheckCommand({ dbUrl: process.env.PLATFORM_DATABASE_URL ?? "", ...out })).toBe(CODES.conforme)
    expect(sortie).toHaveLength(1)
    expect(sortie[0]).toMatch(new RegExp(`^grants check : conforme à la table des droits \\(\\d+ droit\\(s\\), jusqu'à ${table.derniere_migration}\\)\\.$`))
  })

  it("should name a missing right and a right too many, with the SQL that corrects them, and exit 1", async () => {
    const resultat = await annulee(admin, async (tx) => {
      await tx`revoke select on platform.file_removals from authenticated`
      await tx`grant insert on platform.file_removals to anon`
      return controler(tx, table)
    })
    expect(resultat).toMatchObject({
      code: CODES.ecarts,
      manquants: ["table platform.file_removals : authenticated SELECT"],
      enTrop: ["table platform.file_removals : anon INSERT"],
      autres: [],
      inconnus: [],
    })
    expect(sqlDeCorrection(resultat)).toEqual(["REVOKE INSERT ON TABLE platform.file_removals FROM anon;", "GRANT SELECT ON TABLE platform.file_removals TO authenticated;"])
    expect((await admin`select pg_catalog.has_table_privilege('authenticated', 'platform.file_removals', 'SELECT') as lu`)[0].lu).toBe(true)
  })

  it("should report a right given to another role with --strict only", async () => {
    const [simple, strict] = await annulee(admin, async (tx) => {
      await tx`grant select on platform.file_removals to platform_app`
      return [await controler(tx, table), await controler(tx, table, { strict: true })]
    })
    expect(simple).toMatchObject({ code: CODES.conforme, autres: [] })
    expect(strict).toMatchObject({ code: CODES.ecarts, manquants: [], enTrop: [], autres: ["table platform.file_removals : platform_app SELECT"] })
    expect(sqlDeCorrection(strict)).toEqual(["REVOKE SELECT ON TABLE platform.file_removals FROM platform_app;"])
  })

  it("should exit 3 when the database is newer than the table: an object it does not name, or a later migration", async () => {
    const inconnu = await annulee(admin, async (tx) => {
      await tx`create table platform.t_grants_check (id integer)`
      return controler(tx, table)
    })
    expect(inconnu).toMatchObject({ code: CODES.plusRecente, inconnus: ["table platform.t_grants_check"] })
    // Une migration de l'historique après la dernière de la table, lue par l'administration (sous platform_app,
    // l'historique est d'ordinaire fermé) ; l'historique créé s'il manque (Postgres nu), le tout annulé.
    const posterieure = await annulee(admin, async (tx) => {
      await tx`create schema if not exists supabase_migrations`
      await tx`create table if not exists supabase_migrations.schema_migrations (version text not null primary key)`
      await tx`insert into supabase_migrations.schema_migrations (version) values ('29991231000000')`
      return controler(tx, table)
    })
    expect(posterieure).toMatchObject({ code: CODES.plusRecente, inconnus: [], recentes: ["29991231000000"] })
  })

  it("should give the exit codes of the command on the real database, against a table changed in memory", async () => {
    const dbUrl = process.env.PLATFORM_DATABASE_URL ?? ""
    const sansUnDroit = copie()
    delete sansUnDroit.tables["platform.file_removals"].authenticated
    sortie.length = 0
    expect(await grantsCheckCommand({ dbUrl, table: sansUnDroit, ...out })).toBe(CODES.ecarts)
    expect(sortie).toContain("en trop   table platform.file_removals : authenticated SELECT")
    expect(sortie).toContain("REVOKE SELECT ON TABLE platform.file_removals FROM authenticated;")
    const sansUnObjet = copie()
    delete sansUnObjet.tables["platform.file_removals"]
    sortie.length = 0
    expect(await grantsCheckCommand({ dbUrl, table: sansUnObjet, ...out })).toBe(CODES.plusRecente)
    expect(sortie[0]).toMatch(/^grants check : la base est plus récente que la table des droits \(objet\(s\) que la table ne nomme pas : table platform\.file_removals\)/)
    expect((await admin`select pg_catalog.has_table_privilege('authenticated', 'platform.file_removals', 'SELECT') as lu`)[0].lu).toBe(true)
  })
})
