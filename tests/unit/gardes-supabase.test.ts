// @vitest-environment node
import { execFileSync } from "child_process"
import fs from "fs"
import path from "path"
import { describe, expect, it } from "vitest"

// Liste fermée des fichiers de `tests/` gardés par Supabase (E11-S14, AC-a7) : une suite du paquet prend
// ses personnes dans `createSqlFixtures`, ses jetons dans `createLocalFixtures` et se garde par
// `sqlConfigured` ; seuls les fichiers ci-dessous, chacun avec sa raison, importent un nom qui exige le
// projet. Un fichier nouveau qui en importe un échoue ici en se nommant ; une ligne dont le fichier n'en
// importe plus échoue aussi, et sort de la liste. Fichiers lus comme `rg` : suivis, ou nouveaux non ignorés.

const root = path.resolve(__dirname, "../..")
const GUARDED_NAMES = new Set(["supabaseConfigured", "projectConfigured", "onProject", "createFixtures", "authAdminClient"])

/** Aides : elles définissent la garde du projet ou servent les suites OAuth. */
const HELPERS: Record<string, string> = {
  "tests/helpers/sql.ts": "defines projectConfigured and onProject from supabaseConfigured",
  "tests/helpers/oauth-pending.ts": "poses pending requests of the OAuth server of Supabase, accounts by the Auth admin API",
}

/** Suites de l'adaptateur Supabase, sautées en entier hors de Supabase : les lignes de `scripts/sauts-toleres.txt`. */
const SUPABASE_ONLY: Record<string, string> = {
  "tests/integration/data-api-platform.test.ts": "the Data API of the project, closed to the platform schema",
  "tests/integration/oauth-clients.test.ts": "the OAuth administration API of Supabase",
  "tests/integration/oauth-consent.test.ts": "the OAuth server of Supabase and the auth schema",
  "tests/integration/oauth-lectures.test.ts": "the OAuth server of Supabase and the auth schema",
}

/** Suites mixtes : seule leur partie Supabase se saute ; le job `supabase-local` les joue en entier. */
const MIXED: Record<string, string> = {
  "tests/integration/mcp-core.test.ts": "one describe proves a real Auth token checked by the JWKS of the project",
  "tests/integration/portabilite-schema.test.ts": "AC1 and AC2 read auth.users and auth.oauth_*, absent from a bare Postgres",
  "tests/integration/oauth-consent-page.test.tsx": "one describe drives the OAuth server of Supabase",
  "tests/integration/platform-staff-script.test.ts": "one describe runs the script in its Supabase mode",
  "tests/unit/server-oauth.test.ts": "one describe drives the OAuth server of Supabase",
  "tests/integration/org-transfer.test.ts": "one describe reads a real Auth account through the admin API; the rest is portable",
  "tests/integration/demo-seed.test.ts": "the smoke test and the guard run the Demo script in its Supabase mode, E2E account by the Auth admin API (the replayed sections are portable)",
  "tests/integration/test-cleanup.test.ts": "the smoke test runs the script, which lists and deletes Auth accounts (forgetting members without an account is portable)",
}

/**
 * Suites sans garde du projet dont un cas lit l'historique de la CLI de Supabase, que seul `supabase db push` pose :
 * sautées ailleurs, le job `supabase-local` les joue en entier.
 */
const CLI_HISTORY: Record<string, string> = {
  "tests/integration/role-plateforme.test.ts": "applied_migrations() reads supabase_migrations.schema_migrations",
}

/**
 * Suites portables dont un cas ne se compare en entier que sur Supabase, qui porte un rôle absent d'un Postgres nu :
 * le job `supabase-local` les joue aussi.
 */
const SUPABASE_ROLES: Record<string, string> = {
  "tests/integration/droits-du-paquet.test.ts": "the rights of supabase_auth_admin (si_le_role_existe) are compared only where that role exists",
}

/** Les fichiers qui importent un nom de `GUARDED_NAMES`, et pourquoi ils gardent le projet. */
const SUPABASE_GUARDED: Record<string, string> = { ...HELPERS, ...SUPABASE_ONLY, ...MIXED }

/** Les fichiers de `tests/` que `rg` lirait : suivis, ou nouveaux et non ignorés. */
function testFiles(): string[] {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "tests"], { cwd: root, encoding: "utf8" })
  return [...new Set(listed.split("\0").filter(Boolean))].filter((file) => /\.(ts|tsx|mjs|js)$/.test(file) && fs.existsSync(path.join(root, file)))
}

/**
 * Les noms entre accolades d'un `import { … } from`, d'un `export { … } from` ou d'un import dynamique
 * déstructuré (`const { … } = await import(…)`), alias (`as`, `:`) et `type` retirés.
 */
function importedNames(source: string): string[] {
  const clauses = [
    ...source.matchAll(/\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'][^"']+["']/g),
    ...source.matchAll(/\bconst\s*\{([^}]*)\}\s*=\s*await\s+import\(/g),
  ]
  return clauses.flatMap(([, names]) =>
    names
      .split(",")
      .map((name) => name.trim().replace(/^type\s+/, "").split(/\s+as\s+|\s*:\s*/)[0])
      .filter(Boolean),
  )
}

describe("the files of tests/ guarded by Supabase (E11-S14, AC-a7)", () => {
  it("should find the Supabase guards imported by the listed files only, each listed file still importing one", () => {
    const guarded = testFiles()
      .filter((file) => importedNames(fs.readFileSync(path.join(root, file), "utf8")).some((name) => GUARDED_NAMES.has(name)))
      .sort()

    expect(guarded).toEqual(Object.keys(SUPABASE_GUARDED).sort())
  })
})

describe("the supabase-local job of the CI", () => {
  const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n")
  // Le job, commentaires retirés : un commentaire qui renvoie à ce fichier n'est pas une suite jouée.
  const job = ci
    .slice(ci.indexOf("\n  supabase-local:\n"))
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n")

  it("should play the lines of scripts/sauts-toleres.txt, which are the Supabase-only suites", () => {
    const lines = fs
      .readFileSync(path.join(root, "scripts/sauts-toleres.txt"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
    expect(lines.sort()).toEqual(Object.keys(SUPABASE_ONLY).sort())
    expect(job).toContain("< scripts/sauts-toleres.txt")
  })

  it("should play the mixed suites, those reading the CLI history and those comparing a Supabase role in full, and no other test file", () => {
    const added = job.match(/fichiers\+=\(\n([^)]*)\)/)
    expect(added).not.toBeNull()
    const listed = added![1].split("\n").map((line) => line.trim()).filter(Boolean)
    expect(listed.sort()).toEqual(Object.keys({ ...MIXED, ...CLI_HISTORY, ...SUPABASE_ROLES }).sort())
    const cited = [...new Set(job.match(/tests\/[\w./-]+\.test\.tsx?/g) ?? [])]
    expect(cited.sort()).toEqual(listed)
  })
})
