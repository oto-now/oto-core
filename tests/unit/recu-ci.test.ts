// @vitest-environment node
import { execFileSync, spawnSync } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { commitsAVerifier, verdict } from "../../scripts/ci/recu.mjs"
import { arbreDeCodeDuCommit } from "../../scripts/lib/arbre-de-code.mjs"

/**
 * `scripts/ci/recu.mjs`, le job `recu` de la CI : chaque commit poussé porte le `Verified-tree:` de son arbre de code,
 * sauf s'il laisse inchangé celui de son parent, ou s'il fusionne une branche couverte sans en changer l'arbre ; en
 * avertissement (`--avertir`), il le dit sans échouer. Testé sur un dépôt jetable.
 */

const root = path.resolve(__dirname, "../..")
const SCRIPT = path.join(root, "scripts/ci/recu.mjs")
const ZERO = "0".repeat(40)

let dir: string

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "recu-ci-test-"))
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=test@test", "-c", "user.name=test", ...args], { encoding: "utf8", stdio: "pipe" }).trim()

/** Écrit `fichiers` et les commite ; `trailer` : `vrai` pose le `Verified-tree:` du commit, une chaîne pose celle-là. */
function commiter(depot: string, sujet: string, fichiers: Record<string, string>, trailer?: "vrai" | string) {
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    fs.mkdirSync(path.dirname(path.join(depot, chemin)), { recursive: true })
    fs.writeFileSync(path.join(depot, chemin), contenu)
  }
  git(depot, "add", "--all")
  git(depot, "commit", "--quiet", "--no-verify", "-m", sujet)
  if (trailer) {
    const arbre = trailer === "vrai" ? arbreDeCodeDuCommit(depot, "HEAD") : trailer
    git(depot, "commit", "--quiet", "--amend", "--no-verify", "-m", `${sujet}\n\nVerified-tree: ${arbre}`)
  }
  return git(depot, "rev-parse", "HEAD")
}

/** Un dépôt de quatre commits après une base : attesté, documents seuls, sans trailer, trailer faux. */
function monter() {
  const depot = fs.mkdtempSync(path.join(dir, "depot-"))
  git(depot, "init", "--quiet", "--initial-branch=main")
  const base = commiter(depot, "base", { "a.ts": "export const a = 1\n", "docs/changelog.md": "# Changelog\n" }, "vrai")
  const atteste = commiter(depot, "a vaut 2", { "a.ts": "export const a = 2\n" }, "vrai")
  const documents = commiter(depot, "changelog", { "docs/changelog.d/2026-11-26-a-vaut-2.md": "## [2026-11-26] — a vaut 2\n" })
  const absent = commiter(depot, "a vaut 3", { "a.ts": "export const a = 3\n" })
  const faux = commiter(depot, "a vaut 4", { "a.ts": "export const a = 4\n" }, arbreDeCodeDuCommit(depot, absent))
  return { depot, base, atteste, documents, absent, faux }
}

/** Fusionne `branche` dans `main` par un commit de fusion, comme le bouton de GitHub. */
function fusionner(depot: string, branche: string) {
  git(depot, "checkout", "--quiet", "main")
  git(depot, "merge", "--quiet", "--no-ff", "--no-verify", "-m", `Merge ${branche}`, branche)
  return git(depot, "rev-parse", "HEAD")
}

/**
 * Trois fusions sur `main` : une branche attestée, une branche sans reçu, une branche attestée pendant que `main` a
 * bougé ; puis un commit de documents seuls.
 */
function monterFusions() {
  const depot = fs.mkdtempSync(path.join(dir, "fusions-"))
  git(depot, "init", "--quiet", "--initial-branch=main")
  const base = commiter(depot, "base", { "a.ts": "export const a = 1\n", "docs/changelog.md": "# Changelog\n" }, "vrai")

  git(depot, "checkout", "--quiet", "-b", "attestee")
  const brancheAttestee = commiter(depot, "a vaut 2", { "a.ts": "export const a = 2\n" }, "vrai")
  const fusionAttestee = fusionner(depot, "attestee")

  git(depot, "checkout", "--quiet", "-b", "sans-recu")
  commiter(depot, "a vaut 3", { "a.ts": "export const a = 3\n" })
  const fusionSansRecu = fusionner(depot, "sans-recu")

  git(depot, "checkout", "--quiet", "-b", "depassee")
  commiter(depot, "b vaut 1", { "b.ts": "export const b = 1\n" }, "vrai")
  git(depot, "checkout", "--quiet", "main")
  commiter(depot, "c vaut 1", { "c.ts": "export const c = 1\n" }, "vrai")
  const fusionDepassee = fusionner(depot, "depassee")

  const documents = commiter(depot, "changelog", { "docs/changelog.md": "# Changelog\n\n## b et c\n" })
  return { depot, base, brancheAttestee, fusionAttestee, fusionSansRecu, fusionDepassee, documents }
}

const lancer = (depot: string, ...args: string[]) => {
  const result = spawnSync("node", [SCRIPT, ...args], { cwd: depot, encoding: "utf8" })
  return { status: result.status, output: result.stdout + result.stderr }
}

// Chaque test lance git et node sans rendre la main : un tour de boucle d'événements entre deux tests laisse Vitest
// traiter ses appels internes (`onTaskUpdate`, expirés passé 60 s cumulées). Le fichier a duré 70 s dans un
// `pnpm verify` complet sur la machine chargée, contre 11 s lancé seul.
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

// 60 s : un test a dépassé 30 s dans un `pnpm verify` complet sur la machine chargée ; le plafond d'un test synchrone.
describe("receipt of pushed commits", { timeout: 60_000 }, () => {
  // Un seul dépôt pour le bloc : aucun test n'y écrit (le verdict se calcule dans un dépôt jetable, objets lus
  // chez lui), et le monter coûtait environ 5 s par test, une quarantaine de lancements de git (fichier de 29 à
  // 11 s, lancé seul le 2026-10-21).
  let cas: ReturnType<typeof monter>
  beforeAll(() => {
    cas = monter()
  }, 30_000)

  it("should accept an attested commit and a commit that leaves the code tree unchanged, and flag the others", () => {
    expect(verdict(cas.depot, cas.atteste).etat).toBe("atteste")
    expect(verdict(cas.depot, cas.documents).etat).toBe("inchange")
    expect(verdict(cas.depot, cas.absent).etat).toBe("absent")
    expect(verdict(cas.depot, cas.faux).etat).toBe("faux")
  })

  it("should read the pushed range, or only the head after a new branch or a rewritten history", () => {
    expect(commitsAVerifier(cas.depot, cas.base, cas.faux)).toEqual([cas.atteste, cas.documents, cas.absent, cas.faux])
    expect(commitsAVerifier(cas.depot, ZERO, cas.faux)).toEqual([cas.faux])
    expect(commitsAVerifier(cas.depot, "", cas.faux)).toEqual([cas.faux])
    // `before` d'un push forcé : n'est pas un ancêtre de la tête.
    expect(commitsAVerifier(cas.depot, cas.faux, cas.atteste)).toEqual([cas.atteste])
  })

  it("should fail on a commit without a valid receipt, and only warn with --avertir", () => {
    const bloquant = lancer(cas.depot, "--depuis", cas.base, "--jusqua", cas.faux)
    expect(bloquant.status, bloquant.output).toBe(1)
    expect(bloquant.output).toMatch(/^::error title=Reçu du commit::.* a vaut 3 : sans `Verified-tree:`/m)
    expect(bloquant.output).toMatch(/^::error title=Reçu du commit::.* a vaut 4 : `Verified-tree:` ne correspond pas/m)
    expect(bloquant.output).toContain("4 commit(s) lus, 2 sans reçu valable.")

    const avertir = lancer(cas.depot, "--depuis", cas.base, "--jusqua", cas.faux, "--avertir")
    expect(avertir.status, avertir.output).toBe(0)
    expect(avertir.output).toMatch(/^::warning title=Reçu du commit::.* a vaut 3/m)
    expect(avertir.output).not.toContain("::error")
  })

  it("should pass a range whose commits are all covered, and say its usage without --jusqua", () => {
    const vert = lancer(cas.depot, "--depuis", cas.base, "--jusqua", cas.documents)
    expect(vert.status, vert.output).toBe(0)
    expect(vert.output).toContain("2 commit(s) lus, 0 sans reçu valable.")

    const usage = lancer(cas.depot, "--depuis", cas.base)
    expect(usage.status).toBe(2)
    expect(usage.output).toContain("usage")
  })
})

describe("receipt of merge commits", { timeout: 60_000 }, () => {
  let cas: ReturnType<typeof monterFusions>
  beforeAll(() => {
    cas = monterFusions()
  }, 30_000)

  it("should accept a merge whose second parent carries a valid receipt and whose code tree is that parent's", () => {
    expect(verdict(cas.depot, cas.brancheAttestee).etat).toBe("atteste")
    expect(verdict(cas.depot, cas.fusionAttestee).etat).toBe("fusion")
  })

  it("should flag a merge whose second parent has no receipt", () => {
    expect(verdict(cas.depot, cas.fusionSansRecu).etat).toBe("absent")
  })

  it("should flag a merge of a covered branch when main moved meanwhile, its code tree never verified", () => {
    expect(verdict(cas.depot, cas.fusionDepassee).etat).toBe("ecart")
  })

  it("should still accept an ordinary commit that leaves the code tree unchanged", () => {
    expect(verdict(cas.depot, cas.documents).etat).toBe("inchange")
  })

  it("should say each merge's verdict, and only warn with --avertir", () => {
    const avertir = lancer(cas.depot, "--depuis", cas.base, "--jusqua", cas.documents, "--avertir")
    expect(avertir.status, avertir.output).toBe(0)
    expect(avertir.output).toMatch(/^✔ .* Merge attestee : fusion d'une branche couverte par son reçu/m)
    expect(avertir.output).toMatch(/^::warning title=Reçu du commit::.* Merge sans-recu : sans `Verified-tree:`/m)
    expect(avertir.output).toMatch(/^::warning title=Reçu du commit::.* Merge depassee : fusion d'une branche couverte, mais/m)
    expect(avertir.output).not.toContain("::error")
  })
})

describe("receipt of a documentation-only commit", { timeout: 60_000 }, () => {
  // `pnpm commit:export` sur un reçu doc pose `Verified-tree:` et `Verified: docs seule, …` : `check:framework` seul a
  // tourné. La CI ne l'accepte que si le commit ne change, par rapport à son premier parent, que de la documentation
  // de méthode (CLAUDE.md, skills, conventions, docs) ou des chemins exclus.
  const commitDoc = (depot: string, sujet: string, fichiers: Record<string, string>) => {
    const sha = commiter(depot, sujet, fichiers)
    const arbre = arbreDeCodeDuCommit(depot, sha)
    git(depot, "commit", "--quiet", "--amend", "--no-verify", "-m", `${sujet}\n\nVerified-tree: ${arbre}\nVerified: docs seule, check:framework, 2026-11-26T10:00:00.000Z`)
    return git(depot, "rev-parse", "HEAD")
  }

  it("should accept a docs receipt on a commit that changes documentation only, and flag one that changes code", () => {
    const depot = fs.mkdtempSync(path.join(dir, "docs-"))
    git(depot, "init", "--quiet", "--initial-branch=main")
    const base = commiter(depot, "base", { "a.ts": "export const a = 1\n", "CLAUDE.md": "# Méthode\n" }, "vrai")
    const doc = commitDoc(depot, "méthode", { "CLAUDE.md": "# Méthode v2\n", ".claude/skills/dev/SKILL.md": "skill\n" })
    const code = commitDoc(depot, "a vaut 2", { "a.ts": "export const a = 2\n", "CLAUDE.md": "# Méthode v3\n" })

    expect(verdict(depot, doc).etat).toBe("atteste")
    expect(verdict(depot, code).etat).toBe("docHorsDoc")
    const sortie = lancer(depot, "--depuis", base, "--jusqua", code)
    expect(sortie.status, sortie.output).toBe(1)
    expect(sortie.output).toMatch(/^::error title=Reçu du commit::.* a vaut 2 : reçu doc/m)
    expect(sortie.output).toContain("2 commit(s) lus, 1 sans reçu valable.")
  })
})

/**
 * Le job `recu` de `.github/workflows/ci.yml` (#85) : bloquant sur une pull request, où `base..head` sont les commits
 * de la branche qui portent le reçu ; en avertissement sur un push, où la fusion en squash l'enfouit.
 */
describe("recu job of the CI workflow", () => {
  it("should pass --avertir on a push only, never on a pull request", () => {
    const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8")
    const job = ci.slice(ci.indexOf("\n  recu:\n"), ci.indexOf("\n  bare-postgres:\n"))
    expect(job).toContain(`AVERTIR: \${{ github.event_name != 'pull_request' && '--avertir' || '' }}`)
    expect(job).toContain('run: node scripts/ci/recu.mjs --depuis "$DEPUIS" --jusqua "$JUSQUA" $AVERTIR\n')
    expect(job.match(/--avertir/g)).toHaveLength(2)
  })
})
