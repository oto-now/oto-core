// Le moteur chez un hôte qui n'est pas Next (`docs/conception/moteur-hors-next.md`) : le paquet empaqueté (`pnpm pack`),
// installé depuis son `.tgz` dans un projet Node nu, ESM, avec ses seules dépendances paires obligatoires et `tsx`. Ni
// Next, ni React, ni Supabase ne doivent s'y trouver (dépendances paires facultatives) ; les faces `server`, `mcp`, `api`
// et `schemas` se chargent sous `tsx` par un import nommé, en ESM, et par `require` d'un hôte CommonJS ; la première
// transaction sans `PLATFORM_DATABASE_URL` lève `PlatformConfigError` (l'adresse se lit au premier appel, pas au
// chargement) ; la ligne de commande répond. Sans ce
// passage, un import de Next, de React, d'un `.css` ou de Supabase au chargement d'un module du moteur ne se verrait
// que chez un tel hôte : le build du workspace et `packed-host-build` ont Next et React installés. Puis la sonde HTTP
// (`moteur-hors-next-http.mjs`, `docs/conception/portes-http-hors-next.md`) : `createPlatformHandler` sur `node:http`,
// devant un émetteur OIDC local.
// Usage : `node scripts/ci/moteur-hors-next.mjs` depuis la racine ; code de sortie 1 au premier écart.
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "../..")
const PACKAGE = "@otomata_tech/oto_platform"
/** Les faces du moteur : tout ce qu'un hôte sans écrans importe. */
const ENGINE_FACES = ["server", "mcp", "api", "schemas"]
/** Ce qu'un hôte sans écrans n'installe pas : les dépendances paires de l'interface et de l'adaptateur Supabase. */
const ABSENT = ["next", "react", "react-dom", "@supabase/supabase-js", "@phosphor-icons/react", "react-hook-form", "@hookform/resolvers"]
/** Le chargeur TypeScript de l'hôte, épinglé : une version `latest` changerait l'essai sans commit. */
const TSX = "4.23.15"

// `shell` : sous Windows, pnpm est un script `.cmd`, que Node ne lance pas sans shell ; une seule chaîne (DEP0190).
function run(command, cwd, env = process.env) {
  console.log(`\n> ${command}  (${cwd})`)
  const { status } = spawnSync(command, { cwd, stdio: "inherit", shell: true, env })
  if (status !== 0) throw new Error(`« ${command} » a échoué (code ${status}).`)
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"))

// Le script que l'hôte nu exécute sous tsx : un import nommé de chaque face, comme l'écrit un hôte ESM, et son espace de
// noms sans `default`, c'est-à-dire chargée en ESM : chargée en CommonJS, ses noms ne sont visibles d'un import statique
// que si le chargeur les rend détectables (tsx 4.21.1 et après), et l'import nommé échoue sous un tsx plus ancien. Des
// imports statiques : tsx réécrit `import()`, qui rend les noms même d'un module CommonJS. Puis une transaction sans
// adresse de base.
const PROBE = `
import { createAnonPlatformDb, PlatformConfigError } from "${PACKAGE}/server"
import { handleMcpPost } from "${PACKAGE}/mcp"
import { createPlatformHandler } from "${PACKAGE}/api"
import { inviteSchema } from "${PACKAGE}/schemas"
${ENGINE_FACES.map((face) => `import * as ${face} from "${PACKAGE}/${face}"`).join("\n")}
for (const [name, value] of Object.entries({ createAnonPlatformDb, handleMcpPost, createPlatformHandler, "inviteSchema.parse": inviteSchema.parse })) {
  if (typeof value !== "function") throw new Error(name + " : pas une fonction (" + typeof value + ")")
}
for (const [face, namespace] of Object.entries({ ${ENGINE_FACES.join(", ")} })) {
  if ("default" in namespace) throw new Error("face " + face + " chargée en CommonJS : un default dans son espace de noms")
}
console.log("faces ${ENGINE_FACES.join(", ")} : chargées en ESM, imports nommés résolus")
const refusal = await createAnonPlatformDb().tx(async () => "inattendu").catch((error) => error)
if (!(refusal instanceof PlatformConfigError) || !/PLATFORM_DATABASE_URL/.test(refusal.message)) {
  console.error("sans PLATFORM_DATABASE_URL, la première transaction devait lever PlatformConfigError ; reçu :", refusal)
  process.exit(1)
}
console.log("première transaction sans PLATFORM_DATABASE_URL : PlatformConfigError")
`
// Un hôte CommonJS (`require`) sous le même tsx : les mêmes noms.
const PROBE_CJS = `
const faces = { server: "createAnonPlatformDb", mcp: "handleMcpPost", api: "createPlatformHandler", schemas: "inviteSchema" }
for (const [face, name] of Object.entries(faces)) {
  if (!require("${PACKAGE}/" + face)[name]) throw new Error("require de la face " + face + " : " + name + " absent")
}
console.log("faces ${ENGINE_FACES.join(", ")} : require résolu")
`

const work = mkdtempSync(path.join(tmpdir(), "oto-moteur-hors-next-"))
try {
  run(`pnpm pack --pack-destination "${work}"`, path.join(ROOT, "packages/plateforme"))
  const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"))
  if (!tarball) throw new Error("pnpm pack n'a produit aucune archive.")

  // Les dépendances paires obligatoires, aux versions du dépôt : zod (racine), le moteur des connecteurs (le paquet).
  const host = path.join(work, "host")
  mkdirSync(host)
  const root = readJson(path.join(ROOT, "package.json"))
  const pkg = readJson(path.join(ROOT, "packages/plateforme/package.json"))
  const manifest = {
    name: "hote-sans-next",
    private: true,
    type: "module",
    dependencies: {
      [PACKAGE]: `file:../${tarball}`,
      "@otomata_tech/connectors": pkg.devDependencies["@otomata_tech/connectors"],
      zod: root.dependencies.zod,
      tsx: TSX,
    },
  }
  writeFileSync(path.join(host, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  // esbuild, sous tsx, pose son binaire par un script d'installation.
  writeFileSync(path.join(host, "pnpm-workspace.yaml"), "allowBuilds:\n  esbuild: true\n")
  writeFileSync(path.join(host, "probe.mjs"), PROBE)
  writeFileSync(path.join(host, "probe.cjs"), PROBE_CJS)
  // La sonde HTTP et le pont `node:http` qu'elle monte, celui des tests et de l'exemple de la documentation.
  copyFileSync(path.join(ROOT, "scripts/ci/moteur-hors-next-http.mjs"), path.join(host, "probe-http.mjs"))
  copyFileSync(path.join(ROOT, "tests/helpers/pont-node.ts"), path.join(host, "pont-node.ts"))
  run("pnpm install", host)

  // Résolues depuis le paquet installé, comme ses modules les résoudraient : aucune ne doit l'être.
  const fromPackage = createRequire(path.join(host, "node_modules", PACKAGE, "package.json"))
  const present = ABSENT.filter((name) => {
    try {
      fromPackage.resolve(`${name}/package.json`)
      return true
    } catch {
      return false
    }
  })
  if (present.length) throw new Error(`installées chez un hôte sans écrans, alors qu'elles devraient être facultatives : ${present.join(", ")}`)
  console.log(`\nabsentes de l'hôte : ${ABSENT.join(", ")}`)

  const env = { ...process.env }
  delete env.PLATFORM_DATABASE_URL
  run("node --import tsx probe.mjs", host, env)
  run("node --import tsx probe.cjs", host, env)
  run("node --import tsx probe-http.mjs", host, env)
  run("pnpm exec oto-platform --help", host)
  console.log(`\nmoteur-hors-next: ${tarball} se charge chez un hôte Node sans Next, React ni Supabase, et sert ses portes HTTP.`)
} catch (error) {
  console.error(`\nmoteur-hors-next: ${error.message}`)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}
