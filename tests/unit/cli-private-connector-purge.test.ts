// @vitest-environment node
// `oto-platform private-connector purge-version` sans base (`connecteurs-prives.md` § Purge) : l'usage, et les refus
// rendus avant toute connexion (slug, espace, version ou place mal écrits), sans rien du mot de passe de l'URL. La purge
// elle-même se joue sur une vraie base (`tests/integration/connecteurs-prives.test.ts`).
import { spawnSync } from "child_process"
import { randomBytes } from "crypto"
import path from "path"
import { describe, expect, it } from "vitest"
import { privateConnectorPurgeCommand } from "../../packages/plateforme/cli/private-connector-purge.mjs"

const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")

function cli(args: string[]) {
  // Sans l'adresse que les suites portables posent dans leur environnement (`cli-db-url.test.ts`).
  const env = { ...process.env, PLATFORM_ADMIN_DATABASE_URL: undefined }
  const result = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", env })
  return { code: result.status, first: result.stderr.split("\n")[0] }
}

async function run(options: { org?: string; namespace?: string; version?: string | string[]; place?: string }) {
  // L'adresse à mot de passe se compose à l'exécution, sans sa forme en littéral, que `check-public` refuse.
  const dbUrl = new URL("postgresql://db.example.invalid:5432/app")
  dbUrl.username = "admin"
  dbUrl.password = randomBytes(8).toString("hex")
  const printed: string[] = []
  let connected = false
  const code = await privateConnectorPurgeCommand({
    dbUrl: dbUrl.toString(),
    org: options.org ?? "acme",
    namespace: options.namespace ?? "custom_erp",
    version: options.version ?? "2",
    place: options.place,
    yes: true,
    by: "staff@example.invalid",
    print: (line) => printed.push(line),
    printError: (line) => printed.push(line),
    connect: (() => {
      connected = true
      throw new Error("no connection expected")
    }) as never,
  })
  return { code, connected, printed: printed.join("\n"), password: dbUrl.password }
}

describe("oto-platform private-connector purge-version", () => {
  it("should ask for --org, --namespace and --version, for --by with --yes, and for the address of the database (code 2)", () => {
    const base = ["private-connector", "purge-version"]
    expect([
      cli(base),
      cli([...base, "--db-url", "postgresql://x", "--org", "acme", "--namespace", "custom_erp", "--version", "2", "--yes"]),
      cli([...base, "--org", "acme", "--namespace", "custom_erp", "--version", "2"]),
      // `--version` se répète, `--place` est admis : la ligne de commande passe jusqu'à l'adresse de la base.
      cli([...base, "--org", "acme", "--namespace", "custom_erp", "--version", "2", "--version", "3", "--place", "connector.headers.X-Token"]),
    ]).toEqual([
      { code: 2, first: "oto-platform : « private-connector purge-version » attend --org <slug>, --namespace <custom_…> et --version <n>" },
      { code: 2, first: "oto-platform : « private-connector purge-version --yes » attend --by <email>" },
      {
        code: 2,
        first: "oto-platform : « private-connector purge-version » : adresse de la base absente : PLATFORM_ADMIN_DATABASE_URL dans l'environnement, ou --db-url <url> sans mot de passe",
      },
      {
        code: 2,
        first: "oto-platform : « private-connector purge-version » : adresse de la base absente : PLATFORM_ADMIN_DATABASE_URL dans l'environnement, ou --db-url <url> sans mot de passe",
      },
    ])
  })

  it("should refuse a malformed slug, namespace, version (one of several) or place before any connection, without the password", async () => {
    const results = await Promise.all([
      run({ org: "Acme!" }),
      run({ namespace: "erp" }),
      run({ version: "0" }),
      run({ version: "2.5" }),
      run({ version: ["2", "3x"] }),
      run({ place: "connector..headers" }),
    ])
    expect(results.map(({ code, connected }) => [code, connected])).toEqual(results.map(() => [1, false]))
    expect(results.map(({ printed }) => printed.split(" : ")[1])).toEqual([
      "--org attend le slug d'une organisation (« Acme! »)",
      "--namespace attend l'espace servi d'un connecteur privé, custom_… (« erp »)",
      "--version attend un numéro de version, un entier à partir de 1 (« 0 »)",
      "--version attend un numéro de version, un entier à partir de 1 (« 2.5 »)",
      "--version attend un numéro de version, un entier à partir de 1 (« 3x »)",
      "--place attend une place de la définition en notation pointée, connector.headers.X-Token (« connector..headers »)",
    ])
    for (const { printed, password } of results) expect(printed).not.toContain(password)
  })
})
