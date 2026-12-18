// Les types du moteur chez un hôte Node nu (`docs/conception/moteur-hors-next.md`) : le paquet empaqueté (`pnpm pack`),
// installé par npm depuis son `.tgz` dans un projet ESM, avec ses dépendances paires obligatoires, le SDK MCP que l'hôte
// déclare pour ses propres outils, et TypeScript, sans Next, React ni Supabase ; puis `tsc --noEmit`, en 5.9 puis en 6, sur un
// fichier qui importe les faces du moteur. `skipLibCheck` n'écarte que les `.d.ts` : tsc vérifie chaque `.ts` du paquet qu'il atteint.
// Sans ce passage, un type importé d'une dépendance facultative (TS2307), un type que TypeScript 5.9 ou 6 resserre, ou une
// dépendance dont le peer exact contredit un épinglage du paquet (npm ERESOLVE, `npm ls` en erreur) ne se verraient que
// chez un tel hôte : le workspace vérifie ses types en 5.8, avec Supabase installé, sous pnpm ; `engine-without-next`
// charge le moteur sous `tsx`, qui ne vérifie aucun type.
// Usage : `node scripts/ci/moteur-tsc-hote-nu.mjs` depuis la racine, après `pnpm install` ; code de sortie 1 au premier écart.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "../..")
const PACKAGE = "@otomata_tech/oto_platform"
/** Ce qu'un hôte sans écrans n'a pas : leurs types ne doivent pas manquer à tsc. */
const ABSENT = ["next", "react", "@supabase/supabase-js"]
const CONNECTORS = "@otomata_tech/connectors"
/** Les faces du moteur : tout ce qu'un hôte sans écrans importe. */
const ENGINE_FACES = ["server", "mcp", "api", "schemas"]
/**
 * Les TypeScript de l'hôte, épinglés, dans l'ordre : 5.9, qui a resserré `BlobPart` et `BodyInit`, installée avec l'hôte ;
 * puis 6, qui infère un tuple d'un tableau littéral étalé suivi d'un élément (`sql([...colonnes, "x"])`, TS2769), posée
 * sans toucher au manifeste. Une plus récente s'ajoute par commit.
 */
const TYPESCRIPTS = ["5.9.3", "6.0.3"]
/** Ce que l'hôte vérifie : ESM, résolution des bundlers (`module: preserve`) que suppose un paquet aux imports sans extension. */
const TSCONFIG = {
  compilerOptions: { target: "esnext", module: "preserve", strict: true, skipLibCheck: true, noEmit: true, types: ["node"] },
  include: ["engine.ts"],
}

// `shell` : sous Windows, pnpm et npm sont des scripts `.cmd`, que Node ne lance pas sans shell ; une seule chaîne (DEP0190).
function run(command, cwd) {
  console.log(`\n> ${command}  (${cwd})`)
  const { status } = spawnSync(command, { cwd, stdio: "inherit", shell: true })
  if (status !== 0) throw new Error(`« ${command} » a échoué (code ${status}).`)
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"))

/** L'archive de `dir` dont le nom commence par `prefix`. */
function tarballIn(dir, prefix) {
  const tarball = readdirSync(dir).find((name) => name.startsWith(prefix) && name.endsWith(".tgz"))
  if (!tarball) throw new Error(`aucune archive ${prefix}*.tgz dans ${dir}.`)
  return tarball
}

const work = mkdtempSync(path.join(tmpdir(), "oto-moteur-tsc-"))
try {
  run(`pnpm pack --pack-destination "${work}"`, path.join(ROOT, "packages/plateforme"))
  // La lib de connecteurs vient de git, sous un sous-dossier que seul pnpm sait installer : son archive se fait depuis la
  // copie que `pnpm install` a posée, au commit qu'épingle le paquet.
  run(`npm pack --ignore-scripts --pack-destination "${work}" "${realpathSync(path.join(ROOT, "node_modules", CONNECTORS))}"`, ROOT)

  const host = path.join(work, "host")
  mkdirSync(host)
  const root = readJson(path.join(ROOT, "package.json"))
  const pkg = readJson(path.join(ROOT, "packages/plateforme/package.json"))
  const manifest = {
    name: "hote-nu-types",
    private: true,
    type: "module",
    dependencies: {
      [PACKAGE]: `file:../${tarballIn(work, "otomata_tech-oto_platform-")}`,
      [CONNECTORS]: `file:../${tarballIn(work, "otomata_tech-connectors-")}`,
      zod: root.dependencies.zod,
      // Un hôte qui sert ses propres outils déclare le SDK : à la version du paquet, une dépendance du paquet qui en exige
      // une autre fait échouer npm (ERESOLVE).
      "@modelcontextprotocol/sdk": pkg.dependencies["@modelcontextprotocol/sdk"],
      typescript: TYPESCRIPTS[0],
      "@types/node": root.devDependencies["@types/node"],
    },
  }
  writeFileSync(path.join(host, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(path.join(host, "tsconfig.json"), `${JSON.stringify(TSCONFIG, null, 2)}\n`)
  // Chaque face entière, et nommément le gestionnaire HTTP unique de l'hôte sans Next (`createPlatformHandler`, face `api`).
  const imports = ENGINE_FACES.map((face, i) => `import * as face${i} from "${PACKAGE}/${face}"`)
  imports.push(`import { createPlatformHandler } from "${PACKAGE}/api"`)
  writeFileSync(path.join(host, "engine.ts"), `${imports.join("\n")}\nexport const faces = [${ENGINE_FACES.map((_, i) => `face${i}`).join(", ")}, createPlatformHandler]\n`)

  run("npm install --no-audit --no-fund", host)
  const present = ABSENT.filter((name) => existsSync(path.join(host, "node_modules", name)))
  if (present.length) throw new Error(`installées chez l'hôte nu, qui ne devrait pas les avoir : ${present.join(", ")}`)
  // Un peer non satisfait sous une installation réussie : `npm ls` le dit (ELSPROBLEMS).
  run("npm ls --all", host)
  for (const [i, version] of TYPESCRIPTS.entries()) {
    if (i > 0) run(`npm install --no-save --no-audit --no-fund typescript@${version}`, host)
    run("npx tsc --version", host)
    run("npx tsc -p .", host)
  }
  console.log(`\nmoteur-tsc-hote-nu: les faces ${ENGINE_FACES.join(", ")} passent tsc ${TYPESCRIPTS.join(" et ")} chez un hôte npm sans Next, React ni Supabase.`)
} catch (error) {
  console.error(`\nmoteur-tsc-hote-nu: ${error.message}`)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}
