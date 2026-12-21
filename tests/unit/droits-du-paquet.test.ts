// @vitest-environment node
// La table des droits du paquet sans base (`packages/plateforme/cli/grants-table.mjs`) : la normalisation des lignes
// lues dans les ACL, une sortie stable quel que soit l'ordre des lignes, et le fichier publié tenu à jour, dans sa forme
// canonique et nommant la dernière migration du dépôt. L'égalité avec une base neuve :
// `tests/integration/droits-du-paquet.test.ts`.
import fs from "fs"
import path from "path"
import { describe, expect, it } from "vitest"
import {
  canonique,
  derniereMigration,
  droitsDe,
  ecarts,
  enJson,
  objetsDe,
  PAQUET,
  refusDeLaTable,
  sqlDesPrerequis,
  tableDesDroits,
} from "../../packages/plateforme/cli/grants-table.mjs"

const root = path.resolve(__dirname, "../..")
const FICHIER = path.join(root, "packages/plateforme/droits/platform.json")
const REGENERER = "run `pnpm droits:generer` (scripts/droits-generer.mjs) and commit packages/plateforme/droits/platform.json"

type Ligne = { sorte: string; objet: string; colonne: string | null; role: string | null; privilege: string | null; option: boolean | null }
/** Une ligne : `<sorte> <objet>`, puis le rôle et le privilège (absents pour un objet sans droit). */
const ligne = (objet: string, droit: [string, string] | null, extra: Partial<Ligne> = {}): Ligne => {
  const [sorte, nom] = objet.split(" ")
  return { sorte, objet: nom, colonne: null, role: droit?.[0] ?? null, privilege: droit?.[1] ?? null, option: droit ? false : null, ...extra }
}

/** Des lignes telles que `SQL_DES_DROITS` les rend, dans le désordre. */
const LIGNES: Ligne[] = [
  ligne("fonction platform.f(uuid)", ["authenticated", "EXECUTE"]),
  ligne("table platform.nodes", ["authenticated", "SELECT"]),
  ligne("colonne platform.nodes", ["authenticated", "UPDATE"], { colonne: "title" }),
  ligne("schema platform", ["anon", "USAGE"]),
  ligne("fonction platform.hook(jsonb)", ["supabase_auth_admin", "EXECUTE"]),
  ligne("fonction platform.g()", ["PUBLIC", "EXECUTE"]),
  ligne("table platform.vide", null),
  ligne("colonne platform.nodes", ["authenticated", "UPDATE"], { colonne: "parent_id" }),
  ligne("table platform.nodes", ["service_role", "SELECT"]),
  ligne("sequence platform.s", ["authenticated", "USAGE"], { option: true }),
  ligne("schema platform", ["authenticated", "USAGE"]),
  ligne("table platform.nodes", ["authenticated", "DELETE"]),
  ligne("schema platform", ["supabase_auth_admin", "USAGE"]),
  ligne("fonction platform.hook(jsonb)", null),
]

describe("the rights table of the package, from the lines of the ACLs", () => {
  const table = tableDesDroits(LIGNES, { derniereMigration: "20990101000000_essai" })

  it("should file each right of a package role by object, columns apart, name an object without rights, and set the conditional roles apart", () => {
    expect(table.paquet).toBe(PAQUET)
    expect(table.tables).toEqual({
      "platform.nodes": { authenticated: ["DELETE", "SELECT"], colonnes: { authenticated: { UPDATE: ["parent_id", "title"] } } },
      "platform.vide": {},
    })
    expect(table.fonctions).toEqual({ "platform.f(uuid)": { authenticated: ["EXECUTE"] }, "platform.g()": { PUBLIC: ["EXECUTE"] }, "platform.hook(jsonb)": {} })
    expect(table.sequences).toEqual({ "platform.s": { authenticated: ["USAGE WITH GRANT OPTION"] } })
    expect(table.si_le_role_existe).toEqual({
      supabase_auth_admin: { fonctions: { "platform.hook(jsonb)": { supabase_auth_admin: ["EXECUTE"] } }, schemas: { platform: { supabase_auth_admin: ["USAGE"] } } },
    })
    expect(refusDeLaTable(table)).toEqual([])
  })

  it("should list the rights one per line, the conditional ones only for the roles named, and ignore any other grantee", () => {
    expect(droitsDe(table)).toEqual([
      "colonne platform.nodes(parent_id) : authenticated UPDATE",
      "colonne platform.nodes(title) : authenticated UPDATE",
      "fonction platform.f(uuid) : authenticated EXECUTE",
      "fonction platform.g() : PUBLIC EXECUTE",
      "schema platform : anon USAGE",
      "schema platform : authenticated USAGE",
      "sequence platform.s : authenticated USAGE WITH GRANT OPTION",
      "table platform.nodes : authenticated DELETE",
      "table platform.nodes : authenticated SELECT",
    ])
    expect(droitsDe(table, { conditionnels: ["supabase_auth_admin"] })).toHaveLength(11)
    expect(droitsDe(table).join("\n")).not.toContain("service_role")
    expect(objetsDe(table)).toEqual(["fonction platform.f(uuid)", "fonction platform.g()", "fonction platform.hook(jsonb)", "schema platform", "sequence platform.s", "table platform.nodes", "table platform.vide"])
  })

  it("should write the same text whatever the order of the lines, and read back what it wrote", () => {
    const texte = enJson(table)
    for (const ordre of [[...LIGNES].reverse(), [...LIGNES].sort((a, b) => (a.privilege ?? "").localeCompare(b.privilege ?? ""))]) {
      expect(enJson(tableDesDroits(ordre, { derniereMigration: "20990101000000_essai" }))).toBe(texte)
    }
    expect(enJson(JSON.parse(texte))).toBe(texte)
    expect(Object.keys(canonique(JSON.parse(texte)))).toEqual(["format", "paquet", "derniere_migration", "roles", "schemas", "tables", "sequences", "fonctions", "si_le_role_existe", "prerequis"])
    expect(texte).toContain('"authenticated": ["DELETE", "SELECT"]')
    expect(texte).toContain('"UPDATE": [\n            "parent_id",\n            "title"\n          ]')
  })

  it("should name what is missing and what is in excess", () => {
    expect(ecarts(["a", "b", "c"], ["b", "c", "d"])).toEqual({ manquants: ["a"], enTrop: ["d"] })
  })

  it("should refuse an unknown format and a conditional role outside the list", () => {
    expect(refusDeLaTable({ ...table, format: 2 })).toEqual(["format 2 inconnu : 1 attendu"])
    expect(refusDeLaTable({ ...table, si_le_role_existe: { service_role: {} } })).toEqual(["si_le_role_existe : rôles hors de supabase_auth_admin : service_role"])
  })

  it("should check each prerequisite without raising on a missing role or schema", () => {
    const sql = sqlDesPrerequis({ appartenances: [{ role: "platform_app", membre_de: "anon" }], usages: [{ role: "anon", schema: "auth" }] })
    expect(sql).toContain("pg_catalog.to_regrole('platform_app') is null")
    expect(sql).toContain("pg_catalog.has_schema_privilege('anon', 'auth', 'USAGE')")
  })

  it("should find the last migration among the files of the package, README aside", () => {
    expect(derniereMigration(["README.md", "20261219033238_v3_3_0.sql", "20260928100000_platform_base_v1.sql"])).toBe("20261219033238_v3_3_0")
    expect(derniereMigration(["README.md"])).toBeNull()
  })
})

describe("the published file packages/plateforme/droits/platform.json", () => {
  const texte = fs.readFileSync(FICHIER, "utf8").replace(/\r\n/g, "\n")
  const fichier = JSON.parse(texte)

  it("should be a table of format 1, in its canonical form", () => {
    expect(refusDeLaTable(fichier)).toEqual([])
    expect(enJson(fichier) === texte, `not in its canonical form: ${REGENERER}`).toBe(true)
  })

  it("should name the last migration of the package: a new migration regenerates it", () => {
    const derniere = derniereMigration(fs.readdirSync(path.join(root, "packages/plateforme/migrations")))
    expect(fichier.derniere_migration, `derniere_migration is not ${derniere}: ${REGENERER}`).toBe(derniere)
  })

  it("should be published by the package", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "packages/plateforme/package.json"), "utf8"))
    expect(pkg.files).toContain("droits")
    expect(pkg.exports["./droits/*"]).toBe("./droits/*")
  })
})
