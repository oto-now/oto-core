// @vitest-environment node
// `oto-platform grants check` sur la base de test (`docs/conception/base-et-portabilite.md` § Table des droits du
// paquet) : le contrôle lit les catalogues sous `platform_app`, la connexion du serveur, comme le propriétaire les lit ;
// il trouve la base de test conforme à `droits/platform.json` (que `droits-du-paquet.test.ts` compare déjà) ; une
// dérive, simulée dans une transaction d'administration annulée, se lit en droits manquants, en trop, d'autres rôles
// (`--strict`), en objet inconnu ou absent, ou en prérequis manquant, avec son code de sortie et le SQL de correction,
// jamais joué. Un historique des migrations que `platform_app` ne lit pas se dit dans le rapport et dans le SQL. Les codes
// de la commande se lisent sur la base réelle, contre une table modifiée en mémoire.
import fs from "fs"
import path from "path"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { CODES, controler, grantsCheckCommand, rapport, sqlDeCorrection } from "../../packages/plateforme/cli/grants-check.mjs"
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

/** L'historique des migrations de `tx`, créé s'il manque (Postgres nu), avec la colonne du nom, comme la CLI Supabase le tient. */
async function historique(tx: postgres.TransactionSql): Promise<void> {
  await tx`create schema if not exists supabase_migrations`
  await tx`create table if not exists supabase_migrations.schema_migrations (version text not null primary key)`
  await tx`alter table supabase_migrations.schema_migrations add column if not exists name text`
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
    // Une seconde ligne quand `platform_app` ne lit pas l'historique des migrations, ce qui dépend de la base de test.
    for (const ligne of sortie.slice(1)) expect(ligne).toMatch(/^grants check : historique des migrations non lu /)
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
    // l'historique est d'ordinaire fermé), le tout annulé.
    const posterieure = await annulee(admin, async (tx) => {
      await historique(tx)
      await tx`insert into supabase_migrations.schema_migrations (version, name) values ('29991231000000', 'v99_0_0')`
      return controler(tx, table)
    })
    expect(posterieure).toMatchObject({ code: CODES.plusRecente, inconnus: [], recentes: ["29991231000000"] })
  })

  it("should not count a later migration of the host, and say one without a name", async () => {
    const [deLHote, sansNom] = await annulee(admin, async (tx) => {
      await historique(tx)
      await tx`insert into supabase_migrations.schema_migrations (version, name) values ('29991231000000', 'app_rappels')`
      const avant = await controler(tx, table)
      await tx`insert into supabase_migrations.schema_migrations (version) values ('29991231000001')`
      return [avant, await controler(tx, table)]
    })
    expect(deLHote).toMatchObject({ code: CODES.conforme, recentes: [], sansNom: [] })
    expect(sansNom).toMatchObject({ code: CODES.conforme, recentes: [], sansNom: ["29991231000001"] })
  })

  it("should warn, in the report and in the SQL, when platform_app cannot read the history: a newer migration then looks like a right too many", async () => {
    // Ce que ferait une migration plus récente du paquet, sur des objets que la table nomme déjà : un droit et une colonne.
    const [ferme, ouvert] = await annulee(admin, async (tx) => {
      await historique(tx)
      await tx`insert into supabase_migrations.schema_migrations (version, name) values ('29991231000000', 'v99_0_0')`
      await tx`grant insert on platform.file_removals to authenticated`
      await tx`alter table platform.file_removals add column t_grants_check text`
      await tx`grant update (t_grants_check) on platform.file_removals to authenticated`
      await tx`revoke all on schema supabase_migrations from public, platform_app, authenticated, anon, platform_server`
      await tx`grant platform_app to current_user`
      await tx`set local role platform_app`
      const sousApp = await controler(tx, table)
      await tx`reset role`
      return [sousApp, await controler(tx, table)]
    })
    expect(ouvert).toMatchObject({ code: CODES.plusRecente, recentes: ["29991231000000"] })
    expect(ferme).toMatchObject({
      code: CODES.ecarts,
      recentes: null,
      inconnus: [],
      enTrop: ["colonne platform.file_removals(t_grants_check) : authenticated UPDATE", "table platform.file_removals : authenticated INSERT"],
    })
    const lignes = rapport(ferme, table)
    expect(lignes[0]).toMatch(/^grants check : historique des migrations non lu .* une base plus récente que la table peut passer inaperçue\.$/)
    const attention = lignes.findIndex((ligne) => ligne.startsWith("-- ATTENTION : historique des migrations non lu"))
    expect(lignes[attention]).toContain(`n'est pas plus récente que ${table.derniere_migration}`)
    expect(attention).toBeGreaterThan(0)
    expect(attention).toBeLessThan(lignes.findIndex((ligne) => ligne.startsWith("REVOKE ")))
  })

  it("should name an object or a column absent from the database, even without a right, and never grant on it", async () => {
    const enAvance = copie()
    enAvance.tables["platform.t_absente"] = { authenticated: ["SELECT"], colonnes: { authenticated: { UPDATE: ["titre"] } } }
    enAvance.tables["platform.t_sans_droit"] = {}
    enAvance.tables["platform.file_removals"].colonnes = { authenticated: { UPDATE: ["t_absente"] } }
    const resultat = await annulee(admin, (tx) => controler(tx, enAvance))
    expect(resultat).toMatchObject({
      code: CODES.ecarts,
      manquants: [],
      enTrop: [],
      absents: ["colonne platform.file_removals(t_absente)", "table platform.t_absente", "table platform.t_sans_droit"],
    })
    expect(sqlDeCorrection(resultat)).toEqual([])
    // Une colonne présente, sans droit propre, reste un droit manquant.
    const [{ colonne }] = await admin<{ colonne: string }[]>`select attname::text as colonne from pg_catalog.pg_attribute where attrelid = 'platform.file_removals'::regclass and attnum = 1`
    enAvance.tables["platform.file_removals"].colonnes = { authenticated: { UPDATE: [colonne] } }
    expect((await annulee(admin, (tx) => controler(tx, enAvance))).manquants).toEqual([`colonne platform.file_removals(${colonne}) : authenticated UPDATE`])
  })

  it("should name the missing schema alone on a database without the migrations of the package", async () => {
    const resultat = await annulee(admin, async (tx) => {
      await tx`alter schema platform rename to t_grants_check`
      return controler(tx, table)
    })
    expect(resultat).toMatchObject({ code: CODES.ecarts, manquants: [], enTrop: [], absents: ["schema platform"], inconnus: [] })
  })

  it("should not find conform a database where the server cannot take its role", async () => {
    const sansRole = copie()
    sansRole.prerequis.appartenances.push({ role: "platform_app", membre_de: "t_grants_check" })
    const resultat = await annulee(admin, (tx) => controler(tx, sansRole))
    expect(resultat).toMatchObject({ code: CODES.ecarts, manquants: [], enTrop: [], prerequis: ["platform_app membre de t_grants_check"] })
    expect(rapport(resultat, sansRole)).toContain("prérequis manquant  platform_app membre de t_grants_check")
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
