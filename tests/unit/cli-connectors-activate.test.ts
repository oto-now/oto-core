// @vitest-environment node
// L'usage d'`oto-platform connectors activate` (code 2, avant toute connexion) ; la commande elle-même se joue sur une vraie
// base (`tests/integration/activer-un-connecteur-en-commande.test.ts`).
import { spawnSync } from "node:child_process"
import path from "node:path"
import { expect, it } from "vitest"

const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")

function cli(args: string[]) {
  const env = { ...process.env, PLATFORM_ADMIN_DATABASE_URL: undefined }
  const { status, stderr } = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", env })
  return [status, stderr.split("\n")[0].replace("oto-platform : ", "")]
}

// Sept processus, chacun d'une fraction de seconde.
it("should ask for the connector, --org, --by even without --apply, --declaration and the address, and take one connector only", { timeout: 30_000 }, () => {
  const base = ["connectors", "activate"]
  const [org, by, declaration] = [["--org", "acme"], ["--by", "staff@example.invalid"], ["--declaration", "host.mjs"]]
  const asked = [2, "« connectors activate » attend <nom>, --org <slug>, --by <email> et --declaration <module>"]
  expect({
    noName: cli([...base, ...org, ...by, ...declaration]),
    noOrg: cli([...base, "crm", ...by, ...declaration]),
    noPerson: cli([...base, "crm", ...org, ...declaration]),
    noDeclaration: cli([...base, "crm", ...org, ...by]),
    twoNames: cli([...base, "crm", "mail", ...org, ...by, ...declaration]),
    otherCommand: cli(["grants", "check", "crm"]),
    noAddress: cli([...base, "crm", ...org, ...by, ...declaration]),
  }).toEqual({
    noName: asked,
    noOrg: asked,
    noPerson: asked,
    noDeclaration: asked,
    twoNames: [2, "argument en trop « mail »"],
    otherCommand: [2, "argument en trop « crm »"],
    noAddress: [2, expect.stringContaining("« connectors activate » : adresse de la base absente")],
  })
})
