// @vitest-environment node
// La table des droits du paquet (`packages/plateforme/droits/platform.json`), comparée à la base de test : neuve et
// migrée par `pnpm verify`, par psql dans le job `bare-postgres`, par `supabase db push` dans le job `supabase-local`
// (`docs/conception/base-et-portabilite.md` § Table des droits du paquet). Une migration qui ajoute, retire ou change
// un droit d'`anon`, `authenticated`, `platform_server` ou `PUBLIC` sur `platform`, ou qui y crée un objet, sans
// régénérer le fichier, fait échouer ce test : chaque écart y est nommé, « manquant » (dans le fichier, pas dans la
// base) ou « en trop » (dans la base, pas dans le fichier). La section `si_le_role_existe` ne se compare que sur une
// base où son rôle existe (Supabase) ; tout autre bénéficiaire (`service_role`, un rôle de l'hôte) est hors de la table.
import fs from "fs"
import path from "path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { droitsDe, ecarts, lireLesDroits, objetsDe, refusDeLaTable, sqlDesPrerequis, tableDesDroits } from "../../packages/plateforme/cli/grants-table.mjs"
import { portable, sqlConfigured, testAdminSql, type TestSql } from "../helpers/sql"

const FICHIER = path.resolve(__dirname, "../../packages/plateforme/droits/platform.json")
const fichier = JSON.parse(fs.readFileSync(FICHIER, "utf8"))

const REGENERER =
  "packages/plateforme/droits/platform.json differs from the rights the migrations grant on a fresh database: run `pnpm droits:generer` " +
  "(a fresh base on the local Postgres) and review its diff in the pull request; a right of supabase_auth_admin regenerates on a base where that role exists (scripts/droits-generer.mjs)."

describe.skipIf(!sqlConfigured)(portable("the rights table of the package, against the fresh test database"), () => {
  let admin: TestSql
  let lu: { lignes: object[]; conditionnels: string[] }

  beforeAll(async () => {
    admin = testAdminSql()
    lu = await lireLesDroits(admin)
  })

  afterAll(async () => {
    await admin?.end({ timeout: 5 })
  })

  it("should be a table of format 1", () => {
    expect(refusDeLaTable(fichier)).toEqual([])
  })

  it("should hold exactly the rights of the package roles on platform, and name every object of platform", () => {
    const reel = tableDesDroits(lu.lignes, { derniereMigration: fichier.derniere_migration })
    const options = { conditionnels: lu.conditionnels }
    const { manquants, enTrop } = ecarts([...droitsDe(fichier, options), ...objetsDe(fichier)], [...droitsDe(reel, options), ...objetsDe(reel)])
    expect([...manquants.map((droit: string) => `manquant : ${droit}`), ...enTrop.map((droit: string) => `en trop : ${droit}`)], REGENERER).toEqual([])
  })

  it("should find the prerequisites of the table in place: memberships of platform_app and platform_server, USAGE on auth and extensions", async () => {
    const lignes = await admin.unsafe<{ prerequis: string; tenu: boolean }[]>(sqlDesPrerequis(fichier.prerequis))
    expect(lignes).toHaveLength(fichier.prerequis.appartenances.length + fichier.prerequis.usages.length)
    expect(lignes.filter((ligne) => !ligne.tenu).map((ligne) => ligne.prerequis)).toEqual([])
  })
})
