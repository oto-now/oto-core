// @vitest-environment node
import { execFileSync, spawnSync } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { controler } from "../../scripts/ci/migrations-posterieures.mjs"

/**
 * `scripts/ci/migrations-posterieures.mjs` : toute migration ajoutée est postérieure à la dernière de la branche visée
 * (pull request) ou de l'état d'avant le push. Testé sur un dépôt jetable.
 */

const root = path.resolve(__dirname, "../..")
const SCRIPT = path.join(root, "scripts/ci/migrations-posterieures.mjs")
const MIGRATIONS = "packages/plateforme/migrations"
const V1 = "20260101000000_v1_0_0.sql"
const A = "20260102000000_platform_a.sql"
const B = "20260103000000_platform_b.sql"

let dir: string

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "migrations-posterieures-test-"))
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=test@test", "-c", "user.name=test", ...args], { encoding: "utf8", stdio: "pipe" }).trim()

/** Un commit qui ajoute et retire des migrations, chacune à son propre contenu. */
function commiter(depot: string, { ajoute = [], retire = [] }: { ajoute?: string[]; retire?: string[] }) {
  fs.mkdirSync(path.join(depot, MIGRATIONS), { recursive: true })
  for (const nom of retire) fs.rmSync(path.join(depot, MIGRATIONS, nom))
  for (const nom of ajoute) fs.writeFileSync(path.join(depot, MIGRATIONS, nom), `select '${nom}';\n`)
  git(depot, "add", "--all")
  git(depot, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", "migrations")
  return git(depot, "rev-parse", "HEAD")
}

/** `main` porte V1, A et B ; la branche `pr` en part. */
function monter() {
  const depot = fs.mkdtempSync(path.join(dir, "depot-"))
  git(depot, "init", "--quiet", "--initial-branch=main")
  const v1 = commiter(depot, { ajoute: [V1] })
  const main = commiter(depot, { ajoute: [A, B] })
  git(depot, "checkout", "--quiet", "-b", "pr")
  return { depot, v1, main }
}

/** Le contrôle d'une pull request : la fusion de `pr` dans `cible`, comme GitHub la calcule, contre son premier parent. */
function pullRequest(depot: string, cible = "main") {
  git(depot, "checkout", "--quiet", "--detach", cible)
  git(depot, "merge", "--quiet", "--no-ff", "--no-verify", "-m", "fusion", "pr")
  const ref = git(depot, "rev-parse", "HEAD")
  return controler(depot, { ref, base: `${ref}^1` })
}

describe("migrations-posterieures (order of the added migrations)", () => {
  it("should accept migrations added after the last one of the target branch, and a change without any", () => {
    const { depot } = monter()
    commiter(depot, {})
    expect(pullRequest(depot)).toEqual({ derniere: B, ajoutees: [], refusees: [] })
    git(depot, "checkout", "--quiet", "pr")
    const ajoute = ["20260104000000_platform_c.sql", "20260105000000_platform_d.sql"]
    commiter(depot, { ajoute })
    expect(pullRequest(depot)).toEqual({ derniere: B, ajoutees: ajoute, refusees: [] })
  })

  it("should refuse an older migration and one with the same timestamp, whatever its name", () => {
    const { depot } = monter()
    const ajoute = ["20260102120000_platform_ancienne.sql", "20260103000000_platform_z.sql"]
    commiter(depot, { ajoute: [...ajoute, "20260104000000_platform_c.sql"] })
    expect(pullRequest(depot)).toMatchObject({ derniere: B, refusees: ajoute })
  })

  it("should compare with the target branch as it is now, not as the pull request left it", () => {
    const { depot } = monter()
    commiter(depot, { ajoute: ["20260104000000_platform_c.sql"] })
    git(depot, "checkout", "--quiet", "main")
    commiter(depot, { ajoute: ["20260105000000_platform_d.sql"] })
    expect(pullRequest(depot)).toEqual({
      derniere: "20260105000000_platform_d.sql",
      ajoutees: ["20260104000000_platform_c.sql"],
      refusees: ["20260104000000_platform_c.sql"],
    })
  })

  it("should accept a version that replaces its parts by one later file", () => {
    const { depot } = monter()
    commiter(depot, { ajoute: ["20260103000100_v1_1_0.sql"], retire: [A, B] })
    expect(pullRequest(depot)).toEqual({ derniere: B, ajoutees: ["20260103000100_v1_1_0.sql"], refusees: [] })
  })

  it("should count a renamed migration as added", () => {
    const { depot } = monter()
    git(depot, "mv", `${MIGRATIONS}/${B}`, `${MIGRATIONS}/20260102120000_platform_b.sql`)
    commiter(depot, {})
    expect(pullRequest(depot)).toMatchObject({ refusees: ["20260102120000_platform_b.sql"] })
    git(depot, "checkout", "--quiet", "pr")
    git(depot, "mv", `${MIGRATIONS}/20260102120000_platform_b.sql`, `${MIGRATIONS}/20260104000000_platform_b.sql`)
    commiter(depot, {})
    expect(pullRequest(depot)).toMatchObject({ ajoutees: ["20260104000000_platform_b.sql"], refusees: [] })
  })

  it("should compare a release branch with itself, not with main", () => {
    const { depot, v1 } = monter()
    git(depot, "branch", "release/1.0.1", v1)
    git(depot, "checkout", "--quiet", "-B", "pr", v1)
    commiter(depot, { ajoute: ["20260101120000_v1_0_1.sql"] })
    expect(pullRequest(depot, "release/1.0.1")).toMatchObject({ derniere: V1, refusees: [] })
  })

  // Une dizaine de lancements de git et de node : plus que les 5 s par défaut sur une machine chargée.
  it("should exit 1 with the file, the last migration and the remedy, and say a base it cannot find", { timeout: 30_000 }, () => {
    const { depot, main } = monter()
    const lancer = (cwd: string, ...args: string[]) => spawnSync("node", [SCRIPT, ...args], { cwd, encoding: "utf8" })
    const ancienne = "20260102120000_platform_ancienne.sql"
    const ref = commiter(depot, { ajoute: [ancienne] })

    // Le push sur `main` : l'état d'avant, contre le commit poussé.
    const refus = lancer(depot, "--ref", ref, "--base", main)
    expect(refus.status).toBe(1)
    for (const dit of [ancienne, B, "horodatage neuf"]) expect(refus.stderr).toContain(dit)
    expect(lancer(depot, "--ref", main, "--base", main).status).toBe(0)

    // Premier push d'une branche (`before` à zéro), puis fusion lue dans un historique tronqué, sans son parent.
    const tronque = path.join(dir, "tronque")
    git(dir, "clone", "--quiet", "--depth=1", "--branch=pr", `file://${depot}`, tronque)
    for (const essai of [lancer(depot, "--ref", ref, "--base", "0".repeat(40)), lancer(tronque, "--ref", ref, "--base", `${ref}^1`)]) {
      expect(essai.status).toBe(1)
      expect(essai.stderr).toContain("base introuvable")
    }
    expect(lancer(depot, "--ref", ref, "--base", "").status).toBe(2)
  })

  it("should be run by ci.yml in a job with the whole history, its base chosen by the event name", () => {
    const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n")
    const job = ci.split("\n  build:")[1].split("\n  style-et-types:")[0]
    expect(job).toContain("fetch-depth: 0")
    expect(job).toContain("BASE: ${{ github.event_name == 'pull_request' && format('{0}^1', github.sha) || github.event.before }}")
    expect(job).toContain('run: node scripts/ci/migrations-posterieures.mjs --ref "$GITHUB_SHA" --base "$BASE"')
  })
})
