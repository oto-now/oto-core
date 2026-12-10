import { existsSync, readFileSync } from "fs"
import path from "path"
import { parseEnv } from "util"
import { defineConfig } from "vitest/config"
import react from "@vitejs/plugin-react"
import { modeLocal } from "./scripts/lib/base-de-verify.mjs"
import { localUrls } from "./scripts/lib/test-db-local.mjs"

// Les suites propres à Supabase tournent sur un Supabase jetable (job `supabase-local` de la CI) : elles lisent l'URL, la clé
// anon et la clé secrète dans `.env` puis `.env.local` (le second l'emporte, l'environnement du
// processus l'emporte sur les deux). Seules `NEXT_PUBLIC_*`, `SUPABASE_SECRET_KEY` et
// `SUPABASE_DB_URL` passent : le jeton d'accès reste hors des tests. L'URL de la base ne sert que la
// connexion d'administration des tests (`tests/helpers/admin-sql.ts`, E01-S09) : lectures de
// catalogue et sessions aux claims choisis, que PostgREST ne sert pas. Le port de base (E01-S10) : la
// connexion du serveur (`PLATFORM_DATABASE_URL`) et celle d'administration des suites portables
// (`PLATFORM_ADMIN_DATABASE_URL`, `tests/helpers/sql.ts`). `util.parseEnv` (Node) plutôt
// que `loadEnv` de Vite : la lecture ne dépend pas de la version de Vite que la racine déclare pour Vitest.
function loadTestEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const file of [".env", ".env.local"]) {
    const filePath = path.resolve(__dirname, file)
    if (!existsSync(filePath)) continue
    const parsed = parseEnv(readFileSync(filePath, "utf8"))
    for (const [key, value] of Object.entries(parsed)) {
      const kept =
        key.startsWith("NEXT_PUBLIC_") ||
        ["SUPABASE_SECRET_KEY", "SUPABASE_DB_URL", "PLATFORM_DATABASE_URL", "PLATFORM_ADMIN_DATABASE_URL"].includes(key)
      if (kept && value !== undefined && process.env[key] === undefined) env[key] = value
    }
  }
  return env
}

// Base de test locale (M62), le défaut : les suites tournent sur la base du checkout dans le Postgres du poste
// (`pnpm db:local`) ; les deux connexions y pointent, et les variables de Supabase sont retirées, pour que ses
// suites (Auth, `auth.users`, Data API) se sautent. Seul `PLATFORM_TEST_DB=external`, lu dans l'environnement du
// processus et jamais dans `.env.local`, garde les connexions données : jobs de CI et base d'un `pnpm verify`.
const SUPABASE_VARIABLES = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_DB_URL"]
const testEnv = loadTestEnv()
const localDb = modeLocal(process.env.PLATFORM_TEST_DB)
if (localDb) {
  const urls = localUrls(__dirname)
  for (const key of SUPABASE_VARIABLES) {
    delete testEnv[key]
    // Une variable de l'environnement du processus passerait aux suites : vide, elle les fait sauter.
    if (process.env[key] !== undefined) testEnv[key] = ""
  }
  testEnv.PLATFORM_DATABASE_URL = urls.app
  testEnv.PLATFORM_ADMIN_DATABASE_URL = urls.admin
}

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    globalSetup: localDb ? ["./tests/local-db.setup.ts"] : [],
    include: ["tests/**/*.test.{ts,tsx}", "src/**/*.test.{ts,tsx}", "packages/**/*.test.{ts,tsx}"],
    env: testEnv,
    // Délais par défaut portés de 5 à 20 s (test) et de 10 à 30 s (hook) : sous la charge de
    // plusieurs agents sur la machine partagée, un test sans délai explicite a dépassé 5 s le
    // 2026-09-24 (`tests/unit/package-faces.test.ts > should resolve the mcp face` : 5 061 ms, import
    // du SDK MCP, contre 1 966 ms lancé seul) et fait échouer `pnpm verify` (M04). 20 s laisse près
    // de quatre fois le pire temps mesuré. Les délais explicites (`SPAWN_TIMEOUT`, `NETWORK_TIMEOUT`)
    // restent la règle des tests qui lancent des processus ou appellent le réseau.
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
