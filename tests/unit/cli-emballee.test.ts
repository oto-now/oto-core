// @vitest-environment node
// La CLI emballée par un hôte en un seul module (esbuild, `widgets.mjs` laissé dehors) et posée hors du dossier du paquet :
// ses commandes s'y chargent toutes. Un module qui lirait un fichier voisin par `import.meta.url` y échouerait (`ENOENT`),
// alors qu'il marche depuis le paquet. Chaque commande part vers une base que rien n'écoute : elle doit aller jusqu'à la
// connexion, ou jusqu'à un refus de la commande elle-même (une ligne « oto-platform : » vient du seul routage), jamais échouer sur un fichier.
// Hors de l'essai, ce qui lit par nature les fichiers du paquet et se lance depuis lui : `migrations`, `db prepare`,
// `grants check` et `widgets build`.
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "esbuild"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import packageJson from "../../packages/plateforme/package.json"

const NOWHERE = "postgresql://nobody@127.0.0.1:1/none?sslmode=disable"
const EXPORT = ["org", "export", "--org", "acme", "--by", "staff@example.test", "--reason", "Essai", "--request", "Essai", "--contact", "contact@example.test"]

/** Une commande par module chargé. */
const COMMANDS: [string, string[]][] = [
  ["org export", [...EXPORT, "--dry-run"]],
  ["org import", ["org", "import", "--in", "archive", "--org", "acme", "--prefix", "acme"]],
  ["org delete", ["org", "delete", "--org", "acme", "--without-storage"]],
  ["accounts reseal", ["accounts", "reseal"]],
  ["accounts secret", ["accounts", "secret", "--account", "00000000-0000-4000-8000-000000000000"]],
  ["journal purge", ["journal", "purge"]],
  ["transit purge", ["transit", "purge"]],
  ["storage check", ["storage", "check", "--origin", "https://acme.test"]],
  ["comments notify", ["comments", "notify"]],
  ["origins forget", ["origins", "forget", "--org", "acme"]],
  ["agreements read", ["agreements", "read", "--by", "staff@example.test", "--org", "acme"]],
  ["agreements count", ["agreements", "count", "--by", "staff@example.test", "--connector", "essai", "--version", "1"]],
  ["access count", ["access", "count"]],
  ["private-connector purge-version", ["private-connector", "purge-version", "--org", "acme", "--namespace", "essai", "--version", "1", "--by", "staff@example.test"]],
  ["connectors activate", ["connectors", "activate", "essai", "--org", "acme", "--by", "staff@example.test", "--declaration", "hote.mjs"]],
]

describe("the command line bundled by a host in one module, away from the package", () => {
  let dir: string
  let bundled: string

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "oto-cli-emballee-"))
    mkdirSync(path.join(dir, "hote"))
    bundled = path.join(dir, "hote", "oto-platform.mjs")
    await build({
      entryPoints: [path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")],
      bundle: true,
      platform: "node",
      target: "node22",
      format: "esm",
      outfile: bundled,
      logLevel: "silent",
      external: ["*/widgets.mjs"],
      banner: { js: 'import { createRequire as hostRequire } from "node:module"; const require = hostRequire(import.meta.url);' },
    })
  }, 60_000)

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function cli(args: string[]) {
    const env = { PATH: process.env.PATH, HOME: dir, PLATFORM_DATABASE_URL: NOWHERE, PLATFORM_ADMIN_DATABASE_URL: NOWHERE }
    const { status, stdout, stderr } = spawnSync(process.execPath, [bundled, ...args], { cwd: dir, encoding: "utf8", timeout: 20_000, input: "", env: env as unknown as NodeJS.ProcessEnv })
    return { status, output: `${stdout}${stderr}` }
  }

  it("should reach the database with org export, and carry the version of the package its archive names", () => {
    const { status, output } = cli([...EXPORT, "--dry-run"])
    expect({ status, output }).toEqual({ status: 1, output: expect.stringContaining("ECONNREFUSED") })
    expect(readFileSync(bundled, "utf8")).toContain(`version: "${packageJson.version}"`)
  })

  it.each(COMMANDS)("should load %s without a file of the package", (_name, args) => {
    const { status, output } = cli(args)
    expect(status).not.toBeNull()
    expect(output).not.toMatch(/ENOENT|ERR_MODULE_NOT_FOUND|Cannot find|is not defined|^oto-platform : /m)
  })
})
