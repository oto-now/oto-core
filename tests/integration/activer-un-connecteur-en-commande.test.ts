// @vitest-environment node
// `oto-platform connectors activate` (`connecteurs-et-comptes.md` § Catalogue et activation), lancée comme par un hôte : le
// vrai `bin`, un module de l'hôte qui déclare ses connecteurs (empaqueté ici par esbuild : Node seul ne lit pas le
// TypeScript du paquet), une vraie base. À blanc, elle juge le geste et n'écrit rien ; avec `--apply`, elle laisse la ligne
// d'activation et la ligne de journal de la route, au nom de `--by` ; chaque refus est nommé et n'active rien. Aucun réseau.
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "esbuild"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { hostedConnector } from "../factories/described-connector"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { portable, sqlConfigured, type SqlUser } from "../helpers/sql"

const CONNECTOR = `t${hex(4)}`
const BIN = path.resolve("packages/plateforme/cli/bin.mjs")
/** Sous l'`idle_timeout` du pool (20 s) : une commande qui attendrait les connexions ouvertes serait tuée, sans code. */
const ENDS_WITHIN = 15_000

/** Le module de l'hôte, qui garde une connexion ouverte (`setInterval`) ; `provider` : l'hôte nomme aussi le prestataire. */
const hostModule = (provider: boolean) => `
  import { registerConnectors } from "./packages/plateforme/server"
  import { hostedConnector, PROVIDER } from "./tests/factories/described-connector"
  setInterval(() => {}, 1_000)
  registerConnectors([hostedConnector("${CONNECTOR}")], { hostCredentials: { "${CONNECTOR}": () => ({ api_key: "k" }) }${provider ? `, providers: { "${CONNECTOR}": PROVIDER }` : ""} })
  export { activatingConnector } from "./packages/plateforme/server"`

describe.skipIf(!sqlConfigured)(portable("oto-platform connectors activate"), { timeout: 60_000 }, () => {
  let door: ConnectorDoor
  let dir: string
  let staff: SqlUser
  let outsider: SqlUser
  let member: SqlUser

  const bundle = (name: string, provider: boolean) =>
    build({
      stdin: { contents: hostModule(provider), resolveDir: process.cwd(), loader: "ts" },
      bundle: true,
      platform: "node",
      target: "node22",
      format: "esm",
      outfile: path.join(dir, name),
      logLevel: "silent",
      banner: { js: 'import { createRequire as hostRequire } from "node:module"; const require = hostRequire(import.meta.url);' },
    })

  type Call = { connector?: string; org?: string; by?: string; declaration?: string; apply?: boolean; env?: Record<string, string> }
  const cli = ({ connector = CONNECTOR, org = door.o.org.slug, by = staff.email, declaration = "host.mjs", apply = false, env = {} }: Call = {}) =>
    new Promise<{ code: unknown; out: string; err: string }>((done) => {
      const args = [BIN, "connectors", "activate", connector, "--org", org, "--by", by, "--declaration", declaration, ...(apply ? ["--apply"] : [])]
      execFile(process.execPath, args, { cwd: dir, timeout: ENDS_WITHIN, env: { ...process.env, ...env } }, (error, out, err) => done({ code: error ? error.code : 0, out: out.trim(), err: err.trim() }))
    })

  const activations = async () => [...(await door.admin`select state, activated_by from platform.connector_activations where org_id = ${door.o.org.id} and connector = ${CONNECTOR}`)]
  const lines = async () => [
    ...(await door.admin`
      select method, tool, target, args - '_started' as args, is_error, user_id, user_agent from platform.journal
       where org_id = ${door.o.org.id} and tool = 'POST admin/connectors/activation' order by id`),
  ]

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "oto-activation-"))
    await Promise.all([bundle("host.mjs", false), bundle("provider.mjs", true)])
    writeFileSync(path.join(dir, "without.mjs"), "export const nothing = true\n")
    registerConnectors([hostedConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) } })
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
    staff = await door.fx.createUser({ fullName: "Sol Équipe" })
    outsider = await door.fx.createUser({ fullName: "Noé Équipe" })
    member = await door.fx.createUser({ fullName: "Mia Membre" })
    // Membre avant d'entrer dans l'équipe plateforme : la base refuse une place à qui en est déjà.
    await door.admin`insert into platform.members (org_id, user_id, email, role) values (${door.o.org.id}, ${member.id}, ${member.email}, 'member')`
    for (const person of [staff, outsider, member]) await door.fx.makeStaff(person.id)
    await door.admin`insert into platform.platform_grants (org_id, user_id, reason, expires_at) values (${door.o.org.id}, ${staff.id}, 'test', now() + interval '1 hour')`
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    rmSync(dir, { recursive: true, force: true })
    await door?.cleanup()
  }, 180_000)

  beforeEach(async () => {
    await door.admin`delete from platform.connector_activations where org_id = ${door.o.org.id} and connector = ${CONNECTOR}`
    await door.admin`delete from platform.journal where org_id = ${door.o.org.id}`
  })

  it("should say what it would do and write nothing without --apply", async () => {
    const { label } = hostedConnector(CONNECTOR)
    expect(await cli()).toEqual({ code: 0, err: "", out: `connectors activate : ${label} (${CONNECTOR}), ${door.o.org.slug} : serait activé (jamais activé ni bloqué) ; rien n'est écrit sans --apply.` })
    expect([await activations(), await lines()]).toEqual([[], []])
  })

  it("should activate with --apply in the name of --by, unblock, then change nothing, each with the journal line of the route", async () => {
    const said = async () => (await cli({ apply: true })).out.split(" : ").at(-1)
    const first = await said()
    expect(await activations()).toEqual([{ state: "active", activated_by: staff.id }])
    await door.admin`update platform.connector_activations set state = 'inactive' where org_id = ${door.o.org.id} and connector = ${CONNECTOR}`
    expect([first, await said(), await said()]).toEqual(["activé.", "débloqué.", "déjà actif, rien n'est changé."])

    const line = { tool: "POST admin/connectors/activation", target: CONNECTOR, is_error: false }
    const byCommand = { ...line, user_id: staff.id, user_agent: "oto-platform connectors activate" }
    expect(await lines()).toEqual(["adopted", "unblocked", "unchanged"].flatMap((gesture) => [{ ...byCommand, method: "cli:started", args: {} }, { ...byCommand, method: "cli", args: { gesture } }]))
    // La route écrit la même : outil, cible et geste.
    await door.gate("ada", `admin/connectors/${CONNECTOR}/activation`, {})
    expect((await lines()).at(-1)).toMatchObject({ ...line, method: "api", args: { gesture: "unchanged" } })
  })

  it("should leave --connector to the other commands: the agreements are still counted for the connector asked", async () => {
    const args = [BIN, "agreements", "count", "--by", staff.email, "--connector", CONNECTOR, "--version", "1"]
    const said = await new Promise<string>((done, fail) => execFile(process.execPath, args, { timeout: ENDS_WITHIN, env: process.env }, (error, out) => (error ? fail(error) : done(out))))
    expect(JSON.parse(said)).toMatchObject({ connector: CONNECTOR, version: "1", connected: 0 })
  })

  it("should refuse by name, with code 1, and activate nothing", async () => {
    const { slug, name } = door.o.org
    const reserved = expect.stringContaining(`at ${name} is reserved to its administrators`)
    const webOnly = expect.stringContaining("from their own web session. Nothing was opened.")
    const unknown = expect.stringMatching(/^Unknown connector nowhere\./)
    const cases: [Call, unknown][] = [
      [{ connector: "nowhere", apply: true }, unknown],
      [{ connector: "nowhere" }, unknown],
      [{ org: "nowhere-at-all" }, "organisation inconnue : nowhere-at-all"],
      [{ by: door.o.people.ada.email }, expect.stringContaining("n'est pas un membre de l'équipe plateforme")],
      [{ by: outsider.email, apply: true }, `${outsider.email} n'est pas membre de ${slug} et n'y a pas d'accès en cours : ouvrez-en un (oto-platform access open)`],
      [{ by: member.email }, reserved],
      [{ by: member.email, apply: true }, reserved],
      [{ declaration: "provider.mjs", apply: true }, webOnly],
      [{ declaration: "provider.mjs" }, webOnly],
      [{ env: { PLATFORM_STAFF_SECOND_FACTOR: "1" }, apply: true }, expect.stringContaining("two-factor authentication")],
      [{ declaration: "without.mjs" }, expect.stringContaining("n'exporte pas activatingConnector")],
      [{ declaration: "absent.mjs" }, expect.stringContaining("absent.mjs ne se charge pas")],
    ]
    for (const [call, message] of cases) {
      const { code, err } = await cli(call)
      expect([code, err.replace("connectors activate : ", "")], JSON.stringify(call)).toEqual([1, message])
    }
    expect(await activations()).toEqual([])
    // Un geste demandé puis refusé se journalise comme à la route ; un essai à blanc, ou une personne sans accès, jamais.
    expect((await lines()).filter((line) => line.method === "cli").map(({ user_id, is_error }) => [user_id, is_error])).toEqual([
      [staff.id, true],
      [member.id, true],
      [staff.id, true],
    ])
  })
})
