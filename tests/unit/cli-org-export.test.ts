// @vitest-environment node
// `oto-platform org export` et `org import` sans base (`administration-et-cellule.md` § Export et import d'une
// organisation) : l'usage, et les refus rendus avant toute connexion. Le reste se joue sur une vraie base
// (`tests/integration/export-organisation.test.ts`, `import-organisation.test.ts`).
import { spawnSync } from "child_process"
import { mkdtempSync, rmSync } from "fs"
import { createServer } from "http"
import type { AddressInfo } from "net"
import { tmpdir } from "os"
import path from "path"
import { afterAll, describe, expect, it } from "vitest"
import { bucketObjects } from "../../packages/plateforme/cli/storage.mjs"

const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")
const dir = mkdtempSync(path.join(tmpdir(), "org-export-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function cli(args: string[]) {
  // Une adresse qui ne répond pas : un refus attendu avant la connexion ne la nomme jamais.
  const env = { ...process.env, PLATFORM_ADMIN_DATABASE_URL: "postgresql://db.example.invalid:5432/app" }
  const { status, stderr } = spawnSync(process.execPath, [bin, "org", ...args], { encoding: "utf8", env })
  return [status, stderr.split("\n")[0]]
}

describe("oto-platform org export and org import, without a base", { timeout: 60_000 }, () => {
  it("should ask for what each command needs, and refuse an option of the other (code 2)", () => {
    expect([cli(["export"]), cli(["import", "--org", "acme"]), cli(["import", "--org", "acme", "--in", dir, "--prefix", "acme", "--yes"])]).toEqual([
      [2, "oto-platform : « org export » attend --org <slug>"],
      [2, "oto-platform : « org import » attend --in <dossier> et --prefix <préfixe>"],
      [2, "oto-platform : « org import --yes » attend --by <email>"],
    ])
    expect(cli(["export", "--org", "acme", "--in", dir])[0]).toBe(2)
  })

  it("should refuse before any connection an export without a recipient, over an existing folder, or of private spaces without a reason (code 1)", () => {
    const full = ["--org", "acme", "--contact", "contact@example.invalid", "--by", "staff@example.invalid", "--public-key", path.join(dir, "cle.asc")]
    expect([cli(["export", "--org", "acme", "--out", path.join(dir, "neuf")]), cli(["export", ...full, "--out", dir]), cli(["export", "--org", "acme", "--dry-run", "--private-space", "ada@example.invalid"])]).toEqual([
      [1, "org export : attend --out <dossier>, --by <email>, --public-key <fichier> et --contact <adresse>, ou --dry-run"],
      [1, `org export : ${dir} existe déjà : rien ne s’écrase`],
      [1, "org export : --private-space attend l’adresse d’une personne, --reason <motif>, --request <référence de la demande> et --by <email>"],
    ])
  })

  it("should tell an object missing from the storage from one the key may not read, which stops the export", async () => {
    const server = createServer((request, response) => response.writeHead(request.url?.endsWith("/absent") ? 404 : 403).end())
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const at = bucketObjects({ endpoint, bucket: "b", region: "r", accessKeyId: "k", secretAccessKey: "s" })
    if (!("store" in at)) throw new Error(at.problem)
    try {
      expect(await at.store.read("org/absent")).toBeNull()
      await expect(at.store.read("org/refuse")).rejects.toThrow("HTTP 403")
    } finally {
      server.close()
    }
  })

  it("should check a private connector with the sources of today, brought together in one script (pnpm widgets:build)", async () => {
    const { workerDigest } = (await import("../../packages/plateforme/widgets/build.mjs")) as { workerDigest: (files: string[]) => string }
    // Le chemin en variable : le fichier n'existe qu'une fois le paquet construit, le contrôle des types ne le lit pas.
    const file = "../../packages/plateforme/cli/private-connector-check.generated.mjs"
    const { CHECK_INPUTS } = (await import(/* @vite-ignore */ file)) as { CHECK_INPUTS: { files: string[]; digest: string } }
    expect(CHECK_INPUTS.files).toEqual(expect.arrayContaining(["package.json", "server/private-connectors/validation.ts", "server/connectors/address-guard.ts"]))
    expect(workerDigest(CHECK_INPUTS.files), "the private connector check is stale: run pnpm widgets:build").toBe(CHECK_INPUTS.digest)
  })
})
