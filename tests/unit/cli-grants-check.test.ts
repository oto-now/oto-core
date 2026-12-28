// `oto-platform grants check` sans base : le SQL de correction de chaque sorte de droit, le rapport, et les codes de
// sortie que la commande rend avant toute lecture (adresse absente, option inconnue, base injoignable). Sur une vraie
// base : `tests/integration/droits-controle.test.ts`.
import { spawnSync } from "child_process"
import { randomBytes } from "crypto"
import path from "path"
import { describe, expect, it } from "vitest"
import { CODES, grantsCheckCommand, instruction, rapport } from "../../packages/plateforme/cli/grants-check.mjs"

const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")
const cli = (args: string[], env: Record<string, string | undefined>) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", env: { ...process.env, PLATFORM_DATABASE_URL: undefined, PLATFORM_ADMIN_DATABASE_URL: undefined, ...env } })
const TABLE = { derniere_migration: "20261222165359_v3_5_0" }
/** Un contrôle conforme, historique lu : chaque test n'en change que ce qu'il regarde. */
const CONTROLE = { code: CODES.conforme, manquants: [], enTrop: [], autres: [], absents: [], prerequis: [], inconnus: [], recentes: [], sansNom: [], droits: 445 }

describe("grants check, the correcting SQL", () => {
  it.each([
    ["schema platform : authenticated USAGE", true, "GRANT USAGE ON SCHEMA platform TO authenticated;"],
    ["table platform.nodes : authenticated SELECT", false, "REVOKE SELECT ON TABLE platform.nodes FROM authenticated;"],
    ["sequence platform.journal_id_seq : platform_server USAGE", true, "GRANT USAGE ON SEQUENCE platform.journal_id_seq TO platform_server;"],
    [
      "fonction platform.comment_digest_claim(uuid,uuid,timestamp with time zone,timestamp with time zone) : PUBLIC EXECUTE",
      false,
      "REVOKE EXECUTE ON FUNCTION platform.comment_digest_claim(uuid,uuid,timestamp with time zone,timestamp with time zone) FROM PUBLIC;",
    ],
    ["colonne platform.connector_consents(client_id) : platform_server INSERT", true, "GRANT INSERT (client_id) ON TABLE platform.connector_consents TO platform_server;"],
    ["table platform.nodes : authenticated SELECT WITH GRANT OPTION", true, "GRANT SELECT ON TABLE platform.nodes TO authenticated WITH GRANT OPTION;"],
    ["table platform.nodes : Rôle-Hôte SELECT WITH GRANT OPTION", false, 'REVOKE SELECT ON TABLE platform.nodes FROM "Rôle-Hôte";'],
  ])("should write %s as SQL (grant: %s)", (droit, donner, sql) => {
    expect(instruction(droit, donner)).toBe(sql)
  })

  it("should put the revocations before the grants, and say the SQL is never played", () => {
    const lignes = rapport(
      { ...CONTROLE, code: CODES.ecarts, manquants: ["table platform.nodes : authenticated SELECT"], enTrop: ["table platform.nodes : anon SELECT"] },
      TABLE,
    )
    expect(lignes).toEqual([
      "grants check : 1 droit(s) manquant(s), 1 en trop.",
      "manquant  table platform.nodes : authenticated SELECT",
      "en trop   table platform.nodes : anon SELECT",
      "-- SQL de correction, affiché et jamais joué : à relire, puis à jouer sous le propriétaire des tables.",
      "REVOKE SELECT ON TABLE platform.nodes FROM anon;",
      "GRANT SELECT ON TABLE platform.nodes TO authenticated;",
    ])
  })

  it("should say a database newer than the table first, and not to correct before the package is updated", () => {
    const [premiere] = rapport({ ...CONTROLE, code: CODES.plusRecente, inconnus: ["table platform.nouvelle"], recentes: ["20270101000000"] }, TABLE)
    expect(premiere).toBe(
      "grants check : la base est plus récente que la table des droits (objet(s) que la table ne nomme pas : table platform.nouvelle ; migration(s) du paquet après 20261222165359_v3_5_0 : 20270101000000) : mettez le paquet à jour avant de corriger quoi que ce soit.",
    )
  })
})

describe("grants check, what the report warns about", () => {
  const CONFORME = "grants check : conforme à la table des droits (445 droit(s), jusqu'à 20261222165359_v3_5_0)."

  it("should say on a conform database that the history was not read, and nothing more when it was", () => {
    expect(rapport(CONTROLE, TABLE)).toEqual([CONFORME])
    expect(rapport({ ...CONTROLE, recentes: null }, TABLE)).toEqual([
      CONFORME,
      "grants check : historique des migrations non lu (absent, ou fermé à ce rôle) : une base plus récente que la table peut passer inaperçue.",
    ])
  })

  it("should carry the warning in the SQL, before its first instruction, when the history was not read", () => {
    const lignes = rapport({ ...CONTROLE, code: CODES.ecarts, enTrop: ["table platform.nodes : anon SELECT"], recentes: null }, TABLE)
    expect(lignes.slice(-4)).toEqual([
      "-- SQL de correction, affiché et jamais joué : à relire, puis à jouer sous le propriétaire des tables.",
      "-- ATTENTION : historique des migrations non lu (absent, ou fermé à ce rôle). Vérifiez d'abord, sous le propriétaire, que la base n'est pas plus récente que 20261222165359_v3_5_0 : sinon ce SQL retirerait des droits en service.",
      "--   select version, name from supabase_migrations.schema_migrations where version > '20261222165359' order by version;",
      "REVOKE SELECT ON TABLE platform.nodes FROM anon;",
    ])
  })

  it("should warn the same way about a later migration without a name", () => {
    const lignes = rapport({ ...CONTROLE, code: CODES.ecarts, enTrop: ["table platform.nodes : anon SELECT"], sansNom: ["20270101000000"] }, TABLE)
    expect(lignes[0]).toMatch(/^grants check : migration\(s\) sans nom dans l'historique après 20261222165359_v3_5_0 : 20270101000000 : /)
    expect(lignes.some((ligne) => ligne.startsWith("-- ATTENTION : migration(s) sans nom"))).toBe(true)
  })

  it("should put in the SQL of a newer database that it must not be played", () => {
    const lignes = rapport({ ...CONTROLE, code: CODES.plusRecente, enTrop: ["table platform.nodes : anon SELECT"], inconnus: ["table platform.nouvelle"] }, TABLE)
    expect(lignes.at(-2)).toBe("-- ATTENTION : la base est plus récente que la table, ce SQL retirerait des droits en service. Mettez le paquet à jour avant.")
  })

  it("should send an absent object to the migrations and a missing prerequisite to db prepare, without SQL", () => {
    expect(rapport({ ...CONTROLE, code: CODES.ecarts, absents: ["table platform.nouvelle"], prerequis: ["platform_app membre de platform_server"] }, TABLE)).toEqual([
      "grants check : 0 droit(s) manquant(s), 0 en trop, 1 objet(s) absent(s), 1 prérequis manquant(s).",
      "prérequis manquant  platform_app membre de platform_server",
      "  → se pose par « oto-platform db prepare »",
      "objet absent  table platform.nouvelle",
      "  → appliquez les migrations du paquet (« oto-platform migrations apply » ou « supabase db push »), puis relancez le contrôle",
    ])
  })
})

describe("grants check, the exit codes before any reading", () => {
  it("should refuse without PLATFORM_DATABASE_URL (2), never reading the administration address", () => {
    const run = cli(["grants", "check"], { PLATFORM_ADMIN_DATABASE_URL: "postgresql://postgres@127.0.0.1:1/postgres" })
    expect(run.status).toBe(2)
    expect(run.stderr.split("\n")[0]).toBe(
      "oto-platform : « grants check » : adresse de la base absente : PLATFORM_DATABASE_URL (la connexion du serveur de l'hôte, rôle platform_app) dans l'environnement",
    )
  })

  it("should refuse --db-url, unknown to grants check (2)", () => {
    const run = cli(["grants", "check", "--db-url", "postgresql://postgres@127.0.0.1:1/postgres"], {})
    expect([run.status, run.stderr.split("\n")[0]]).toEqual([2, "oto-platform : option « --db-url » inconnue de « grants check »"])
  })

  it("should exit 4 on an unreachable database, the password never written", async () => {
    const printed: string[] = []
    // Le mot de passe, tiré au hasard, posé sur l'URL à l'exécution.
    const url = new URL("postgresql://platform_app@127.0.0.1:1/app")
    url.password = randomBytes(8).toString("hex")
    const code = await grantsCheckCommand({ dbUrl: url.toString(), print: (line) => printed.push(line), printError: (line) => printed.push(line) })
    expect(code).toBe(CODES.illisible)
    expect(printed).toHaveLength(1)
    expect(printed[0]).toMatch(/^grants check : base illisible : /)
    expect(printed.join("\n")).not.toContain(url.password)
  })
})
