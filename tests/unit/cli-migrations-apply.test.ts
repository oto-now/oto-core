// @vitest-environment node
// `oto-platform migrations apply` sans base : le plan (ce qui part, ce qui est refusé), les instructions gardées dans
// l'historique et l'usage. L'application réelle, deux fois de suite, sur une base neuve : `tests/integration/migrations-apply.test.ts`.
import { spawnSync } from "child_process"
import path from "path"
import { describe, expect, it } from "vitest"
import { applyPlan, statementsOf } from "../../packages/plateforme/cli/migrations-apply.mjs"
import { sqlFiles } from "../../packages/plateforme/cli/migrations-sync.mjs"

const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")
const packageMigrations = path.resolve(__dirname, "../../packages/plateforme/migrations")

const FILES = ["20260928100000_base.sql", "20260928090000_trgm.sql", "20261001090000_v1_2_0.sql"]

describe("oto-platform migrations apply, plan", () => {
  it("should apply every package migration missing from the history, in the order of its name, older ones included, and ignore the host's own versions", () => {
    expect(applyPlan({ files: FILES, applied: [], platformExists: false })).toEqual({
      pending: [
        { file: "20260928090000_trgm.sql", version: "20260928090000", name: "trgm" },
        { file: "20260928100000_base.sql", version: "20260928100000", name: "base" },
        { file: "20261001090000_v1_2_0.sql", version: "20261001090000", name: "v1_2_0" },
      ],
      present: 0,
    })
    expect(applyPlan({ files: FILES, applied: ["20260928100000", "20990101000000"], platformExists: true })).toEqual({
      pending: [
        { file: "20260928090000_trgm.sql", version: "20260928090000", name: "trgm" },
        { file: "20261001090000_v1_2_0.sql", version: "20261001090000", name: "v1_2_0" },
      ],
      present: 1,
    })
    expect(applyPlan({ files: FILES, applied: FILES.map((file) => file.slice(0, 14)), platformExists: true })).toEqual({ pending: [], present: 3 })
  })

  it("should refuse a base that carries platform without any package version in its history, and say why", () => {
    const plan = applyPlan({ files: FILES, applied: ["20990101000000"], platformExists: true })
    expect(plan).toEqual({ problem: expect.stringMatching(/schéma platform existe déjà.*aucune version du paquet/) })
  })

  it("should refuse a file without a version and two files of the same version, naming them", () => {
    expect(applyPlan({ files: ["base.sql"], applied: [], platformExists: false })).toEqual({ problem: expect.stringContaining("base.sql") })
    expect(applyPlan({ files: ["20260928100000_a.sql", "20260928100000_b.sql"], applied: [], platformExists: false })).toEqual({
      problem: expect.stringMatching(/20260928100000_a\.sql et 20260928100000_b\.sql.*20260928100000/),
    })
  })

  it("should read every published migration as a versioned file, one version each", () => {
    const plan = applyPlan({ files: sqlFiles(packageMigrations), applied: [], platformExists: false })
    expect(plan).not.toHaveProperty("problem")
    expect("pending" in plan && plan.pending.length).toBe(sqlFiles(packageMigrations).length)
  })

  it("should keep the statements of a file as the Supabase CLI does: without the semicolon, a dollar body whole, a comment alone dropped", () => {
    const text = "create table platform.t (id int);\n-- seul\ncreate function platform.f() returns int language sql as $$ select 1; $$;\n"
    expect(statementsOf(text)).toEqual(["create table platform.t (id int)", "-- seul\ncreate function platform.f() returns int language sql as $$ select 1; $$"])
  })
})

describe("oto-platform migrations apply, usage", () => {
  it("should refuse migrations apply without the address of the database, or with an option of another command, code 2", () => {
    const env = { ...process.env, PLATFORM_ADMIN_DATABASE_URL: "" }
    const missing = spawnSync(process.execPath, [bin, "migrations", "apply"], { encoding: "utf8", env })
    expect(missing.status).toBe(2)
    expect(missing.stderr).toContain("« migrations apply » : adresse de la base absente")
    const foreign = spawnSync(process.execPath, [bin, "migrations", "apply", "--db-url", "postgresql://admin@db.example.invalid/app", "--from", "x"], { encoding: "utf8", env })
    expect(foreign.status).toBe(2)
    expect(foreign.stderr).toContain("option « --from » inconnue de « migrations apply »")
  })
})
